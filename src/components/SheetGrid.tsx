'use client';

import {
  CompactSelection,
  DataEditor,
  type DataEditorRef,
  type EditableGridCell,
  type GridCell,
  GridCellKind,
  type GridColumn,
  type GridSelection,
  type Item,
  type Rectangle,
} from '@glideapps/glide-data-grid';
import '@glideapps/glide-data-grid/dist/index.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addColumn,
  appendRows,
  clearColumnRanges,
  clearValidationRanges,
  getRows,
  getValidatedRowIds,
  setCellsValidated,
  setCellValidated,
  setColumnWidth,
  updateCell,
  updateColumnCells,
} from '@/lib/duckdb/engine';
import type { CellValue, ColumnInfo, ColumnMeta, RowPage } from '@/lib/duckdb/types';

/** Rows fetched from DuckDB per request while scrolling. */
const PAGE_SIZE = 500;
/** Pages kept in memory before least-recently-used eviction. */
const MAX_CACHED_PAGES = 60;

interface HeaderMenu {
  columnIndex: number;
  bounds: Rectangle;
}

interface CellMenu {
  columnIndex: number;
  rowIndex: number;
  bounds: Rectangle;
}

/** Cell tint for user-validated cells: the app's lime, at grid subtlety. */
const VALIDATED_CELL_THEME = {
  bgCell: '#edf7df',
  bgCellMedium: '#e4f1d0',
  textDark: '#2f5314',
};

const VALIDATED_CELL_THEME_DARK = {
  bgCell: '#26331a',
  bgCellMedium: '#2e3d20',
  textDark: '#a3e86b',
};

/**
 * Glide theme matched to the design tokens in globals.css: warm paper cells,
 * hairline grid lines, ink headers at weight 500, and the cobalt info-border
 * as the cell selection/focus ring (the system's focused-input outline
 * color). The grid paints to <canvas>, so it can't read the CSS variables —
 * the dark variant mirrors the dark-mode tokens by hand.
 */
const GRID_THEME = {
  accentColor: '#2d5bff',
  accentFg: '#ffffff',
  accentLight: 'rgba(45, 91, 255, 0.12)',
  textDark: '#33373d',
  textMedium: '#5c5f66',
  textLight: '#a29b90',
  textHeader: '#1a1a1a',
  bgCell: '#fbfaf7',
  bgCellMedium: '#f4f1e9',
  bgHeader: '#f0ede4',
  bgHeaderHasFocus: '#e7e3d9',
  bgHeaderHovered: '#f4f1e9',
  borderColor: '#e4e1d9',
  headerFontStyle: '500 13px',
  baseFontStyle: '13px',
};

const GRID_THEME_DARK = {
  ...GRID_THEME,
  accentColor: '#6e93ff',
  accentLight: 'rgba(110, 147, 255, 0.22)',
  textDark: '#cbc7bc',
  textMedium: '#9a968c',
  textLight: '#6e6a60',
  textHeader: '#edeae1',
  bgCell: '#17150f',
  bgCellMedium: '#1f1d16',
  bgHeader: '#1f1d16',
  bgHeaderHasFocus: '#2c2920',
  bgHeaderHovered: '#1f1d16',
  borderColor: '#33302a',
};

/** Track prefers-color-scheme so the canvas theme follows the page theme. */
function usePrefersDark(): boolean {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    setDark(query.matches);
    const onChange = (e: MediaQueryListEvent) => setDark(e.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return dark;
}

export function SheetGrid({
  sheetId,
  columns,
  columnMeta,
  totalRows,
  dataVersion = 0,
  revealColumn = null,
  onRenameColumn,
  onDropColumn,
  onConfigureAI,
  onViewPrompt,
  onSheetMutated,
  onError,
  onNotice,
}: {
  sheetId: string;
  columns: ColumnInfo[];
  columnMeta: ColumnMeta[];
  totalRows: number;
  /** Bump to signal that cell data changed outside the grid (e.g. an AI
   * generation run wrote a batch) — visible pages are refetched. */
  dataVersion?: number;
  /** Scroll this column into view once (pass a fresh object per request).
   * Set when a column is created or generation starts on one — on narrow
   * screens a column appended at the far right is otherwise invisible. */
  revealColumn?: { name: string } | null;
  onRenameColumn: (name: string) => void;
  onDropColumn: (name: string) => void;
  /** Open the AI column dialog for this column. */
  onConfigureAI: (name: string) => void;
  /** Show the exact prompt that applies to an AI-column cell. */
  onViewPrompt?: (column: string, rowId: number) => void;
  /** Re-read sheet metadata after grid-driven writes (paste / clear) that
   * may have added columns or rows. */
  onSheetMutated?: () => void | Promise<void>;
  /** A cell edit failed to persist; the grid has rolled the cell back. */
  onError: (message: string) => void;
  /** Non-error information, e.g. a column being converted to text. */
  onNotice: (message: string) => void;
}) {
  const gridRef = useRef<DataEditorRef>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const pagesRef = useRef(new Map<number, RowPage>());
  const inFlightRef = useRef(new Set<number>());
  /** Bumped on every cache reset; a fetch started under an older epoch is
   * stale and must not land in the cache. */
  const epochRef = useRef(0);
  /** Last row range Glide reported visible, so a cache reset can refetch
   * exactly what's on screen (not just page 0). */
  const visibleRowsRef = useRef({ first: 0, last: 0 });
  const prefersDark = usePrefersDark();
  const [menu, setMenu] = useState<HeaderMenu | null>(null);
  const [cellMenu, setCellMenu] = useState<CellMenu | null>(null);
  const [selection, setSelection] = useState<GridSelection>({
    columns: CompactSelection.empty(),
    rows: CompactSelection.empty(),
  });
  // column name -> row ids the user marked as correct (validate-to-teach).
  const [validations, setValidations] = useState<Map<string, Set<number>>>(new Map());

  // Scroll a just-created (or just-regenerating) column into view: appended
  // columns land at the far right, which a phone-width viewport never shows.
  // Each request is a fresh object; it's consumed once, as soon as the
  // column exists in the schema, so later refreshes don't re-scroll.
  const revealedRef = useRef<{ name: string } | null>(null);
  useEffect(() => {
    if (!revealColumn || revealedRef.current === revealColumn) return;
    const index = columns.findIndex((c) => c.name === revealColumn.name);
    if (index === -1) return; // schema refresh hasn't landed yet; retry then
    revealedRef.current = revealColumn;
    gridRef.current?.scrollTo(index, 0, 'horizontal');
  }, [revealColumn, columns]);

  // Widths: persisted values from _columns, overlaid with unsaved resizes.
  const [localWidths, setLocalWidths] = useState<Map<string, number>>(new Map());
  const savedWidths = useMemo(
    () =>
      new Map(
        columnMeta
          .filter((m) => m.width !== null)
          .map((m) => [m.name, m.width as number]),
      ),
    [columnMeta],
  );

  const aiColumns = useMemo(
    () => new Set(columnMeta.filter((m) => m.kind === 'ai').map((m) => m.name)),
    [columnMeta],
  );

  // Validated cells only exist for AI columns; (re)load them per column.
  useEffect(() => {
    let stale = false;
    (async () => {
      const next = new Map<string, Set<number>>();
      for (const name of aiColumns) {
        next.set(name, new Set(await getValidatedRowIds(sheetId, name)));
      }
      if (!stale) setValidations(next);
    })().catch(() => {
      // Validation display is cosmetic here; generation reads its own copy.
    });
    return () => {
      stale = true;
    };
  }, [sheetId, aiColumns]);

  const gridColumns = useMemo<GridColumn[]>(
    () =>
      columns.map((c) => ({
        id: c.name,
        title: aiColumns.has(c.name) ? `✨ ${c.name}` : c.name,
        width: localWidths.get(c.name) ?? savedWidths.get(c.name) ?? 160,
        hasMenu: true,
      })),
    [columns, localWidths, savedWidths, aiColumns],
  );

  const onColumnResize = useCallback((column: GridColumn, newSize: number) => {
    if (!column.id) return;
    const name = column.id;
    setLocalWidths((prev) => new Map(prev).set(name, newSize));
  }, []);

  const onColumnResizeEnd = useCallback(
    (column: GridColumn, newSize: number) => {
      if (!column.id) return;
      setColumnWidth(sheetId, column.id, Math.round(newSize)).catch(() => {
        // Width persistence is cosmetic; the local state still applies.
      });
    },
    [sheetId],
  );

  const columnNames = useMemo(() => columns.map((c) => c.name), [columns]);

  const loadPage = useCallback(
    async (pageIndex: number) => {
      if (pagesRef.current.has(pageIndex) || inFlightRef.current.has(pageIndex)) return;
      inFlightRef.current.add(pageIndex);
      const epoch = epochRef.current;
      try {
        const page = await getRows(
          sheetId,
          columnNames,
          pageIndex * PAGE_SIZE,
          PAGE_SIZE,
        );
        // The cache was reset while this fetch was in flight; the reset
        // already refetched what's visible, so this result is stale.
        if (epoch !== epochRef.current) return;
        pagesRef.current.set(pageIndex, page);
        if (pagesRef.current.size > MAX_CACHED_PAGES) {
          const oldest = pagesRef.current.keys().next().value;
          if (oldest !== undefined) pagesRef.current.delete(oldest);
        }
        // Repaint the freshly loaded rows.
        const damage: Item[] = [];
        for (let r = 0; r < page.rows.length; r++) {
          for (let c = 0; c < columnNames.length; c++) {
            damage.push([c, pageIndex * PAGE_SIZE + r]);
          }
        }
        gridRef.current?.updateCells(damage.map((item) => ({ cell: item })));
      } finally {
        inFlightRef.current.delete(pageIndex);
      }
    },
    [sheetId, columnNames],
  );

  // Reset the cache when the sheet or its schema changes, or when outside
  // writes bump dataVersion (a generation run landing a batch), then refetch
  // the pages that are actually on screen — each refetch repaints its cells,
  // so results stream into the grid while a slow on-device run is going.
  // biome-ignore lint/correctness/useExhaustiveDependencies: cache is keyed by these
  useEffect(() => {
    epochRef.current++;
    pagesRef.current.clear();
    inFlightRef.current.clear();
    const { first, last } = visibleRowsRef.current;
    const firstPage = Math.max(0, Math.floor(first / PAGE_SIZE));
    const lastPage = Math.floor(last / PAGE_SIZE);
    for (let p = firstPage; p <= lastPage; p++) loadPage(p);
  }, [sheetId, columns, dataVersion, loadPage]);

  const onVisibleRegionChanged = useCallback(
    (range: Rectangle) => {
      visibleRowsRef.current = { first: range.y, last: range.y + range.height };
      const firstPage = Math.floor(range.y / PAGE_SIZE);
      const lastPage = Math.floor((range.y + range.height) / PAGE_SIZE);
      for (let p = Math.max(0, firstPage); p <= lastPage; p++) {
        // Refresh recency for cached visible pages so eviction is LRU (Map
        // iteration order is insertion order), then fetch any misses.
        const cached = pagesRef.current.get(p);
        if (cached) {
          pagesRef.current.delete(p);
          pagesRef.current.set(p, cached);
        } else {
          loadPage(p);
        }
      }
    },
    [loadPage],
  );

  const getCellContent = useCallback(
    (cell: Item): GridCell => {
      const [col, row] = cell;
      const page = pagesRef.current.get(Math.floor(row / PAGE_SIZE));
      const value: CellValue | undefined = page?.rows[row % PAGE_SIZE]?.[col];
      if (page === undefined || value === undefined) {
        return {
          kind: GridCellKind.Loading,
          allowOverlay: false,
        };
      }
      const rowId = page.rowIds[row % PAGE_SIZE];
      const column = columnNames[col];
      const validated =
        rowId !== undefined &&
        column !== undefined &&
        (validations.get(column)?.has(rowId) ?? false);
      const display = value === null ? '' : String(value);
      return {
        kind: GridCellKind.Text,
        data: display,
        displayData: display,
        allowOverlay: true,
        ...(validated
          ? {
              themeOverride: prefersDark
                ? VALIDATED_CELL_THEME_DARK
                : VALIDATED_CELL_THEME,
            }
          : {}),
      };
    },
    [columnNames, validations, prefersDark],
  );

  const setLocalValidation = useCallback(
    (column: string, rowId: number, validated: boolean) => {
      setValidations((prev) => {
        const next = new Map(prev);
        const set = new Set(next.get(column) ?? []);
        if (validated) set.add(rowId);
        else set.delete(rowId);
        next.set(column, set);
        return next;
      });
    },
    [],
  );

  const setLocalValidationMany = useCallback(
    (column: string, rowIds: number[], validated: boolean) => {
      if (!rowIds.length) return;
      setValidations((prev) => {
        const next = new Map(prev);
        const set = new Set(next.get(column) ?? []);
        for (const rowId of rowIds) {
          if (validated) set.add(rowId);
          else set.delete(rowId);
        }
        next.set(column, set);
        return next;
      });
    },
    [],
  );

  const removeLocalValidationsInRanges = useCallback(
    (column: string, ranges: [number, number][]) => {
      if (!ranges.length) return;
      setValidations((prev) => {
        const existing = prev.get(column);
        if (!existing?.size) return prev;
        const next = new Map(prev);
        const set = new Set(existing);
        for (const rowId of set) {
          if (ranges.some(([start, end]) => rowId >= start && rowId < end)) {
            set.delete(rowId);
          }
        }
        next.set(column, set);
        return next;
      });
    },
    [],
  );

  /** Apply values to the in-memory page cache so a paste/clear repaints at
   * once, before the parent's schema refresh refetches the visible pages. */
  const patchCachedCells = useCallback(
    (cells: { columnIndex: number; rowIndex: number; value: CellValue }[]) => {
      const damage: Item[] = [];
      for (const { columnIndex, rowIndex, value } of cells) {
        const page = pagesRef.current.get(Math.floor(rowIndex / PAGE_SIZE));
        const offset = rowIndex % PAGE_SIZE;
        const row = page?.rows[offset];
        if (!page || !row || columnIndex >= row.length) continue;
        row[columnIndex] = value;
        damage.push([columnIndex, rowIndex]);
      }
      if (damage.length) {
        gridRef.current?.updateCells(damage.map((cell) => ({ cell })));
      }
    },
    [],
  );

  /** Multi-cell clipboard paste (TSV/CSV from a spreadsheet or table).
   * Glide's built-in paste drops into existing cells only and doesn't grow
   * the sheet, so we apply it ourselves: auto-add missing columns/rows,
   * write each column in one statement, and validate pasted AI cells. */
  const handlePaste = useCallback(
    (target: Item, values: readonly (readonly string[])[]): boolean => {
      void (async () => {
        try {
          const parsedRows = values.map((row) => [...row]);
          while (
            parsedRows.length > 1 &&
            parsedRows[parsedRows.length - 1]?.every((v) => v === '')
          ) {
            parsedRows.pop();
          }
          const [startCol, startRow] = target;
          if (startCol < 0 || startRow < 0 || parsedRows.length === 0) return;
          const width = parsedRows.reduce((max, row) => Math.max(max, row.length), 0);
          if (width === 0) return;

          const columnNames = columns.map((c) => c.name);
          while (columnNames.length < startCol + width) {
            columnNames.push(await addColumn(sheetId));
          }
          if (startRow + parsedRows.length > totalRows) {
            await appendRows(sheetId, startRow + parsedRows.length - totalRows);
          }

          const updatesByColumn = new Map<
            number,
            { rowId: number; value: string | null }[]
          >();
          const cacheCells: {
            columnIndex: number;
            rowIndex: number;
            value: CellValue;
          }[] = [];
          parsedRows.forEach((row, r) => {
            for (let c = 0; c < row.length; c++) {
              const columnIndex = startCol + c;
              const rowIndex = startRow + r;
              const raw = row[c] ?? '';
              const value = raw === '' ? null : raw;
              const list = updatesByColumn.get(columnIndex) ?? [];
              list.push({ rowId: rowIndex, value });
              updatesByColumn.set(columnIndex, list);
              cacheCells.push({ columnIndex, rowIndex, value });
            }
          });

          const touchedAI: { name: string; filled: number[]; cleared: number[] }[] = [];
          for (const [columnIndex, updates] of updatesByColumn) {
            const name = columnNames[columnIndex];
            if (!name) continue;
            await updateColumnCells(sheetId, name, updates);
            if (aiColumns.has(name)) {
              touchedAI.push({
                name,
                filled: updates.filter((u) => u.value !== null).map((u) => u.rowId),
                cleared: updates.filter((u) => u.value === null).map((u) => u.rowId),
              });
            }
          }
          for (const { name, filled, cleared } of touchedAI) {
            if (filled.length) {
              await setCellsValidated(sheetId, name, filled, true);
              setLocalValidationMany(name, filled, true);
            }
            if (cleared.length) {
              await setCellsValidated(sheetId, name, cleared, false);
              setLocalValidationMany(name, cleared, false);
            }
          }
          patchCachedCells(cacheCells);
          onNotice(`Pasted ${parsedRows.length} × ${width} cells.`);
          await onSheetMutated?.();
        } catch (err) {
          onError(`Paste failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      })();
      return false;
    },
    [
      sheetId,
      columns,
      totalRows,
      aiColumns,
      setLocalValidationMany,
      patchCachedCells,
      onSheetMutated,
      onError,
      onNotice,
    ],
  );

  /** Delete/Backspace clears the selected cells (and their AI validations). */
  const handleDeleteSelection = useCallback(
    (sel: GridSelection): boolean => {
      void (async () => {
        try {
          const rangesByColumn = new Map<number, [number, number][]>();
          const addRange = (columnIndex: number, start: number, end: number) => {
            const rowStart = Math.max(0, Math.floor(start));
            const rowEnd = Math.min(totalRows, Math.floor(end));
            if (columnIndex < 0 || columnIndex >= columns.length || rowEnd <= rowStart) {
              return;
            }
            const list = rangesByColumn.get(columnIndex) ?? [];
            list.push([rowStart, rowEnd]);
            rangesByColumn.set(columnIndex, list);
          };
          const addRect = (rect: Rectangle) => {
            const colStart = Math.max(0, rect.x);
            const colEnd = Math.min(columns.length, rect.x + rect.width);
            const rowStart = Math.max(0, rect.y);
            const rowEnd = Math.min(totalRows, rect.y + rect.height);
            for (let c = colStart; c < colEnd; c++) addRange(c, rowStart, rowEnd);
          };
          if (sel.current) {
            for (const rect of sel.current.rangeStack) addRect(rect);
            addRect(sel.current.range);
          }
          if (sel.rows.items.length) {
            for (let c = 0; c < columns.length; c++) {
              for (const [start, end] of sel.rows.items) addRange(c, start, end);
            }
          }
          if (sel.columns.items.length) {
            for (const [start, end] of sel.columns.items) {
              for (let c = Math.max(0, start); c < Math.min(columns.length, end); c++) {
                addRange(c, 0, totalRows);
              }
            }
          }
          if (!rangesByColumn.size) return;

          const cacheCells: {
            columnIndex: number;
            rowIndex: number;
            value: CellValue;
          }[] = [];
          for (const [columnIndex, ranges] of rangesByColumn) {
            for (const [pageIndex, page] of pagesRef.current) {
              for (let i = 0; i < page.rows.length; i++) {
                const rowIndex = pageIndex * PAGE_SIZE + i;
                if (
                  page.rows[i]?.[columnIndex] !== null &&
                  page.rows[i]?.[columnIndex] !== undefined &&
                  ranges.some(([start, end]) => rowIndex >= start && rowIndex < end)
                ) {
                  cacheCells.push({ columnIndex, rowIndex, value: null });
                }
              }
            }
          }

          let cleared = 0;
          for (const [columnIndex, ranges] of rangesByColumn) {
            const name = columns[columnIndex]?.name;
            if (!name) continue;
            cleared += ranges.reduce((n, [start, end]) => n + (end - start), 0);
            await clearColumnRanges(sheetId, name, ranges);
            if (aiColumns.has(name)) {
              await clearValidationRanges(sheetId, name, ranges);
              removeLocalValidationsInRanges(name, ranges);
            }
          }
          patchCachedCells(cacheCells);
          if (cleared > 0) {
            onNotice(`Cleared ${cleared} cell${cleared === 1 ? '' : 's'}.`);
          }
          await onSheetMutated?.();
        } catch (err) {
          onError(`Clear failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      })();
      return false;
    },
    [
      sheetId,
      columns,
      totalRows,
      aiColumns,
      removeLocalValidationsInRanges,
      patchCachedCells,
      onSheetMutated,
      onError,
      onNotice,
    ],
  );

  const onCellEdited = useCallback(
    (cell: Item, newValue: EditableGridCell) => {
      if (newValue.kind !== GridCellKind.Text) return;
      const [col, row] = cell;
      const pageIndex = Math.floor(row / PAGE_SIZE);
      const page = pagesRef.current.get(pageIndex);
      const rowId = page?.rowIds[row % PAGE_SIZE];
      const column = columns[col];
      if (page === undefined || rowId === undefined || column === undefined) return;
      const value = newValue.data === '' ? null : newValue.data;
      const cellRow = page.rows[row % PAGE_SIZE];
      if (!cellRow) return;
      const previous = cellRow[col];
      cellRow[col] = value;
      updateCell(sheetId, rowId, column.name, value)
        .then(({ promotedColumn }) => {
          if (promotedColumn) {
            onNotice(
              `Column "${promotedColumn}" was converted to text to accept this value.`,
            );
          }
          // A hand-written value in an AI column is ground truth: validate it
          // so regeneration keeps it and future prompts learn from it
          // (validate-to-teach). Clearing the cell clears the validation.
          if (!aiColumns.has(column.name)) return;
          const wasValidated = validations.get(column.name)?.has(rowId) ?? false;
          // These writes back the promise made in the notice — if they fail,
          // the user must know the cell will NOT teach (or stop teaching)
          // future generations, not be told the opposite.
          if (value !== null && !wasValidated) {
            setCellValidated(sheetId, column.name, rowId, true)
              .then(() => {
                setLocalValidation(column.name, rowId, true);
                onNotice(
                  `Your edit in "${column.name}" was marked correct — it now teaches future generations. Right-click the cell to unmark.`,
                );
              })
              .catch((err) =>
                onError(
                  `The edit was saved, but marking it as a teaching example failed — it may be regenerated later. (${
                    err instanceof Error ? err.message : String(err)
                  })`,
                ),
              );
          } else if (value === null && wasValidated) {
            setCellValidated(sheetId, column.name, rowId, false)
              .then(() => setLocalValidation(column.name, rowId, false))
              .catch((err) =>
                onError(
                  `Could not remove this cell's validation: ${
                    err instanceof Error ? err.message : String(err)
                  }`,
                ),
              );
          }
        })
        .catch((err) => {
          // The write didn't persist: roll the optimistic update back so the
          // grid never shows a value the database doesn't have.
          cellRow[col] = previous ?? null;
          gridRef.current?.updateCells([{ cell }]);
          onError(
            `Could not save the edit: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
    },
    [sheetId, columns, aiColumns, validations, setLocalValidation, onError, onNotice],
  );

  // Glide reports bounds in viewport coordinates; the menus are positioned
  // absolutely inside the grid's container, so translate before storing.
  const toLocalBounds = useCallback((bounds: Rectangle): Rectangle => {
    const host = containerRef.current?.getBoundingClientRect();
    return host ? { ...bounds, x: bounds.x - host.x, y: bounds.y - host.y } : bounds;
  }, []);

  const onHeaderMenuClick = useCallback(
    (col: number, bounds: Rectangle) => {
      setMenu({ columnIndex: col, bounds: toLocalBounds(bounds) });
    },
    [toLocalBounds],
  );

  // Right-clicking a cell in an AI column offers validate-to-teach; other
  // columns keep the browser's default context menu.
  const onCellContextMenu = useCallback(
    (cell: Item, event: { bounds: Rectangle; preventDefault: () => void }) => {
      const [col, row] = cell;
      const column = columns[col];
      if (!column || !aiColumns.has(column.name)) return;
      event.preventDefault();
      setCellMenu({
        columnIndex: col,
        rowIndex: row,
        bounds: toLocalBounds(event.bounds),
      });
    },
    [columns, aiColumns, toLocalBounds],
  );

  const cellMenuState = useMemo(() => {
    if (!cellMenu) return null;
    const column = columns[cellMenu.columnIndex];
    const page = pagesRef.current.get(Math.floor(cellMenu.rowIndex / PAGE_SIZE));
    const rowId = page?.rowIds[cellMenu.rowIndex % PAGE_SIZE];
    const value = page?.rows[cellMenu.rowIndex % PAGE_SIZE]?.[cellMenu.columnIndex];
    if (!column || rowId === undefined) return null;
    return {
      column: column.name,
      rowId,
      hasValue: value !== null && value !== undefined && value !== '',
      validated: validations.get(column.name)?.has(rowId) ?? false,
      bounds: cellMenu.bounds,
    };
  }, [cellMenu, columns, validations]);

  const toggleValidated = useCallback(
    (column: string, rowId: number, validated: boolean) => {
      setCellMenu(null);
      setCellValidated(sheetId, column, rowId, validated)
        .then(() => {
          setLocalValidation(column, rowId, validated);
          onNotice(
            validated
              ? `Marked as correct — this cell now teaches future generations of "${column}" and won't be regenerated.`
              : `Validation removed — this cell can be regenerated again.`,
          );
        })
        .catch((err) =>
          onError(
            `Could not save the validation: ${
              err instanceof Error ? err.message : String(err)
            }`,
          ),
        );
    },
    [sheetId, setLocalValidation, onNotice, onError],
  );

  // Keyboard path for validate-to-teach — the context menu is mouse/touch
  // only. Ctrl/Cmd+Shift+V toggles validation on the selected AI-column cell.
  const onGridKeyDown = useCallback(
    (e: {
      key: string;
      shiftKey: boolean;
      ctrlKey: boolean;
      metaKey: boolean;
      cancel: () => void;
    }) => {
      if (!(e.shiftKey && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v')) {
        return;
      }
      const cell = selection.current?.cell;
      if (!cell) return;
      const [col, row] = cell;
      const column = columns[col];
      if (!column || !aiColumns.has(column.name)) return;
      const page = pagesRef.current.get(Math.floor(row / PAGE_SIZE));
      const rowId = page?.rowIds[row % PAGE_SIZE];
      if (rowId === undefined) return;
      e.cancel();
      const validated = validations.get(column.name)?.has(rowId) ?? false;
      const value = page?.rows[row % PAGE_SIZE]?.[col];
      const hasValue = value !== null && value !== undefined && value !== '';
      if (!validated && !hasValue) {
        onNotice('Only a filled cell can be a teaching example.');
        return;
      }
      toggleValidated(column.name, rowId, !validated);
    },
    [selection, columns, aiColumns, validations, toggleValidated, onNotice],
  );

  /**
   * Keep the absolutely-positioned menus inside the grid container — a menu
   * opened on the rightmost column or bottom row used to overflow off-screen.
   */
  const clampMenuPosition = useCallback(
    (bounds: Rectangle, width: number, height: number) => {
      const hostW = containerRef.current?.clientWidth ?? Number.POSITIVE_INFINITY;
      const hostH = containerRef.current?.clientHeight ?? Number.POSITIVE_INFINITY;
      const left = Math.max(0, Math.min(bounds.x, hostW - width - 4));
      let top = bounds.y + bounds.height;
      if (top + height > hostH) top = Math.max(0, bounds.y - height);
      return { left, top };
    },
    [],
  );

  const menuColumn = menu === null ? undefined : columns[menu.columnIndex];

  // The grid paints to <canvas>, so the next/font hashed family name has to
  // be resolved from a computed style rather than referenced as a CSS var.
  const theme = useMemo(
    () => ({
      ...(prefersDark ? GRID_THEME_DARK : GRID_THEME),
      fontFamily:
        typeof document === 'undefined'
          ? 'sans-serif'
          : getComputedStyle(document.body).fontFamily,
    }),
    [prefersDark],
  );

  return (
    <div ref={containerRef} className="relative h-full w-full">
      <DataEditor
        ref={gridRef}
        theme={theme}
        width="100%"
        height="100%"
        columns={gridColumns}
        rows={totalRows}
        rowMarkers="both"
        getCellContent={getCellContent}
        onCellEdited={onCellEdited}
        onPaste={handlePaste}
        onDelete={handleDeleteSelection}
        onVisibleRegionChanged={onVisibleRegionChanged}
        onColumnResize={onColumnResize}
        onColumnResizeEnd={onColumnResizeEnd}
        onHeaderMenuClick={onHeaderMenuClick}
        onCellContextMenu={onCellContextMenu}
        gridSelection={selection}
        onGridSelectionChange={setSelection}
        onKeyDown={onGridKeyDown}
        getCellsForSelection={true}
        smoothScrollX
        smoothScrollY
        overscrollX={0}
        overscrollY={0}
      />
      {cellMenuState && (
        <>
          <button
            aria-label="Close cell menu"
            className="fixed inset-0 z-40 cursor-default"
            onClick={() => setCellMenu(null)}
          />
          <div
            className="absolute z-50 w-64 rounded-md border border-hairline bg-canvas py-1 shadow-sm"
            style={clampMenuPosition(cellMenuState.bounds, 256, onViewPrompt ? 84 : 48)}
          >
            {onViewPrompt && (
              <button
                className="block w-full px-4 py-1.5 text-left text-sm text-body active:bg-surface-strong"
                onClick={() => {
                  const { column, rowId } = cellMenuState;
                  setCellMenu(null);
                  onViewPrompt(column, rowId);
                }}
              >
                View prompt…
              </button>
            )}
            {cellMenuState.validated ? (
              <button
                className="block w-full px-4 py-1.5 text-left text-sm text-body active:bg-surface-strong"
                onClick={() =>
                  toggleValidated(cellMenuState.column, cellMenuState.rowId, false)
                }
              >
                Remove validation
              </button>
            ) : (
              <button
                className="block w-full px-4 py-1.5 text-left text-sm text-body active:bg-surface-strong disabled:opacity-50"
                disabled={!cellMenuState.hasValue}
                title={
                  cellMenuState.hasValue
                    ? undefined
                    : 'Only a filled cell can be a teaching example'
                }
                onClick={() =>
                  toggleValidated(cellMenuState.column, cellMenuState.rowId, true)
                }
              >
                ✓ Mark as correct example
                <span className="float-right text-muted">⌃⇧V</span>
              </button>
            )}
          </div>
        </>
      )}
      {menu && menuColumn && (
        <>
          <button
            aria-label="Close column menu"
            className="fixed inset-0 z-40 cursor-default"
            onClick={() => setMenu(null)}
          />
          <div
            className="absolute z-50 w-44 rounded-md border border-hairline bg-canvas py-1 shadow-sm"
            style={clampMenuPosition(menu.bounds, 176, 110)}
          >
            <button
              className="block w-full px-4 py-1.5 text-left text-sm text-body active:bg-surface-strong"
              onClick={() => {
                setMenu(null);
                onConfigureAI(menuColumn.name);
              }}
            >
              {aiColumns.has(menuColumn.name) ? '✨ Edit AI column' : '✨ Fill with AI…'}
            </button>
            <button
              className="block w-full px-4 py-1.5 text-left text-sm text-body active:bg-surface-strong"
              onClick={() => {
                setMenu(null);
                onRenameColumn(menuColumn.name);
              }}
            >
              Rename column
            </button>
            <button
              className="block w-full px-4 py-1.5 text-left text-sm text-signature-coral active:bg-surface-strong"
              onClick={() => {
                setMenu(null);
                onDropColumn(menuColumn.name);
              }}
            >
              Delete column
            </button>
          </div>
        </>
      )}
    </div>
  );
}
