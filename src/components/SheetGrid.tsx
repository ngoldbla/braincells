'use client';

import {
  DataEditor,
  type DataEditorRef,
  type EditableGridCell,
  type GridCell,
  GridCellKind,
  type GridColumn,
  type Item,
  type Rectangle,
} from '@glideapps/glide-data-grid';
import '@glideapps/glide-data-grid/dist/index.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getPage, updateCell } from '@/lib/duckdb/engine';
import type { CellValue, ColumnInfo, RowPage } from '@/lib/duckdb/types';

/** Rows fetched from DuckDB per request while scrolling. */
const PAGE_SIZE = 500;
/** Pages kept in memory before least-recently-used eviction. */
const MAX_CACHED_PAGES = 60;

interface HeaderMenu {
  columnIndex: number;
  bounds: Rectangle;
}

export function SheetGrid({
  sheetId,
  columns,
  totalRows,
  onRenameColumn,
  onDropColumn,
}: {
  sheetId: string;
  columns: ColumnInfo[];
  totalRows: number;
  onRenameColumn: (name: string) => void;
  onDropColumn: (name: string) => void;
}) {
  const gridRef = useRef<DataEditorRef>(null);
  const pagesRef = useRef(new Map<number, RowPage>());
  const inFlightRef = useRef(new Set<number>());
  const [menu, setMenu] = useState<HeaderMenu | null>(null);

  // Reset the cache when the sheet or its schema changes; the prop change
  // itself triggers a repaint.
  // biome-ignore lint/correctness/useExhaustiveDependencies: cache is keyed by these
  useEffect(() => {
    pagesRef.current.clear();
    inFlightRef.current.clear();
  }, [sheetId, columns]);

  const gridColumns = useMemo<GridColumn[]>(
    () =>
      columns.map((c) => ({
        id: c.name,
        title: c.name,
        width: 160,
        hasMenu: true,
      })),
    [columns],
  );

  const loadPage = useCallback(
    async (pageIndex: number) => {
      if (pagesRef.current.has(pageIndex) || inFlightRef.current.has(pageIndex)) return;
      inFlightRef.current.add(pageIndex);
      try {
        const page = await getPage(sheetId, pageIndex * PAGE_SIZE, PAGE_SIZE);
        pagesRef.current.set(pageIndex, page);
        if (pagesRef.current.size > MAX_CACHED_PAGES) {
          const oldest = pagesRef.current.keys().next().value;
          if (oldest !== undefined) pagesRef.current.delete(oldest);
        }
        // Repaint the freshly loaded rows.
        const damage: Item[] = [];
        for (let r = 0; r < page.rows.length; r++) {
          for (let c = 0; c < columns.length; c++) {
            damage.push([c, pageIndex * PAGE_SIZE + r]);
          }
        }
        gridRef.current?.updateCells(damage.map((item) => ({ cell: item })));
      } finally {
        inFlightRef.current.delete(pageIndex);
      }
    },
    [sheetId, columns.length],
  );

  useEffect(() => {
    loadPage(0);
  }, [loadPage]);

  const onVisibleRegionChanged = useCallback(
    (range: Rectangle) => {
      const firstPage = Math.floor(range.y / PAGE_SIZE);
      const lastPage = Math.floor((range.y + range.height) / PAGE_SIZE);
      for (let p = Math.max(0, firstPage); p <= lastPage; p++) loadPage(p);
    },
    [loadPage],
  );

  const getCellContent = useCallback((cell: Item): GridCell => {
    const [col, row] = cell;
    const page = pagesRef.current.get(Math.floor(row / PAGE_SIZE));
    const value: CellValue | undefined = page?.rows[row % PAGE_SIZE]?.[col];
    if (page === undefined || value === undefined) {
      return {
        kind: GridCellKind.Loading,
        allowOverlay: false,
      };
    }
    const display = value === null ? '' : String(value);
    return {
      kind: GridCellKind.Text,
      data: display,
      displayData: display,
      allowOverlay: true,
    };
  }, []);

  const onCellEdited = useCallback(
    async (cell: Item, newValue: EditableGridCell) => {
      if (newValue.kind !== GridCellKind.Text) return;
      const [col, row] = cell;
      const pageIndex = Math.floor(row / PAGE_SIZE);
      const page = pagesRef.current.get(pageIndex);
      const rowId = page?.rowIds[row % PAGE_SIZE];
      const column = columns[col];
      if (page === undefined || rowId === undefined || column === undefined) return;
      const text = newValue.data;
      const cellRow = page.rows[row % PAGE_SIZE];
      if (cellRow) cellRow[col] = text === '' ? null : text;
      await updateCell(sheetId, rowId, column.name, text === '' ? null : text);
    },
    [sheetId, columns],
  );

  const onHeaderMenuClick = useCallback((col: number, bounds: Rectangle) => {
    setMenu({ columnIndex: col, bounds });
  }, []);

  const menuColumn = menu === null ? undefined : columns[menu.columnIndex];

  return (
    <div className="relative h-full w-full">
      <DataEditor
        ref={gridRef}
        width="100%"
        height="100%"
        columns={gridColumns}
        rows={totalRows}
        rowMarkers="both"
        getCellContent={getCellContent}
        onCellEdited={onCellEdited}
        onVisibleRegionChanged={onVisibleRegionChanged}
        onHeaderMenuClick={onHeaderMenuClick}
        getCellsForSelection={true}
        smoothScrollX
        smoothScrollY
        overscrollX={0}
        overscrollY={0}
      />
      {menu && menuColumn && (
        <>
          <button
            aria-label="Close column menu"
            className="fixed inset-0 z-40 cursor-default"
            onClick={() => setMenu(null)}
          />
          <div
            className="absolute z-50 w-40 rounded-lg border border-stone-200 bg-white py-1 shadow-lg"
            style={{ left: menu.bounds.x, top: menu.bounds.y + menu.bounds.height }}
          >
            <button
              className="block w-full px-3 py-1.5 text-left text-sm hover:bg-stone-50"
              onClick={() => {
                setMenu(null);
                onRenameColumn(menuColumn.name);
              }}
            >
              Rename column
            </button>
            <button
              className="block w-full px-3 py-1.5 text-left text-sm text-red-700 hover:bg-red-50"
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
