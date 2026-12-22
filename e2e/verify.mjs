/**
 * Brain Cells end-to-end verification.
 *
 * Runs the static export (`out/`) in headless Chromium and exercises the real
 * product flows: DuckDB-WASM boot, 100k-row CSV import, grid scroll + cell
 * edit, OPFS persistence across reload, CSV/XLSX/Parquet export, backup
 * download/replace/delete-and-restore, the OpenRouter PKCE round-trip, and
 * AI column generation with batched completions — with openrouter.ai fully
 * mocked at the network layer (the real OAuth flow needs a human).
 *
 * The DuckDB-WASM bundles already ship same-origin in the build; this
 * harness additionally stages the Parquet extension locally, so the whole
 * suite runs with zero external network — which also proves the app's
 * offline capability. In production only the Parquet extension loads from
 * extensions.duckdb.org.
 *
 * Usage:  pnpm build && node e2e/verify.mjs
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'out');
const CACHE = path.join(ROOT, 'e2e', '.cache');
const PORT = 4173;
const BASE = `http://localhost:${PORT}`;
// DuckDB library version embedded in the pinned @duckdb/duckdb-wasm — the
// extension repository is keyed by it. Check `PRAGMA version` after upgrades.
const DUCKDB_LIB_VERSION = 'v1.4.3';

if (!fs.existsSync(path.join(OUT, 'index.html'))) {
  console.error('out/ not found — run `pnpm build` first');
  process.exit(1);
}

// The DuckDB-WASM bundles ship inside out/duckdb-dist — the build stages them
// same-origin (scripts/stage-duckdb.mjs). Only the Parquet extension has to
// be staged here: in production it loads from extensions.duckdb.org.
const extName = 'parquet.duckdb_extension.wasm';
const extCached = path.join(CACHE, extName);
const extUrl = `https://extensions.duckdb.org/${DUCKDB_LIB_VERSION}/wasm_eh/${extName}`;
if (!fs.existsSync(extCached)) {
  fs.mkdirSync(CACHE, { recursive: true });
  console.log(`fetching ${extUrl} …`);
  execFileSync('curl', ['-fsSL', '-o', extCached, extUrl], { stdio: 'inherit' });
}
const extDir = path.join(OUT, 'extensions', DUCKDB_LIB_VERSION, 'wasm_eh');
fs.mkdirSync(extDir, { recursive: true });
fs.copyFileSync(extCached, path.join(extDir, extName));

// --- test fixtures ----------------------------------------------------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'braincells-e2e-'));
const bigCsv = path.join(tmp, 'big.csv');
{
  const cats = ['alpha', 'beta', 'gamma', 'delta'];
  const lines = ['id,name,score,category'];
  for (let i = 0; i < 100000; i++) {
    lines.push(`${i},item_${i},${Math.round(Math.sin(i) * 1000) / 10},${cats[i % 4]}`);
  }
  fs.writeFileSync(bigCsv, `${lines.join('\n')}\n`);
}

// --- static server ----------------------------------------------------------
// Run the local `serve` package directly instead of through `npx`: the npx
// shim is `npx.cmd` on Windows, which `spawn` cannot execute.
const served = spawn(
  process.execPath,
  [path.join(ROOT, 'node_modules', 'serve', 'build', 'main.js'), OUT, '-l', String(PORT)],
  { cwd: ROOT, stdio: 'ignore' },
);
await new Promise((resolve, reject) => {
  const started = Date.now();
  const poll = async () => {
    try {
      const res = await fetch(BASE);
      if (res.ok) return resolve(undefined);
    } catch {}
    if (Date.now() - started > 30000) return reject(new Error('serve did not start'));
    setTimeout(poll, 300);
  };
  poll();
});

// --- checks -----------------------------------------------------------------
const results = [];
const ok = (name) => {
  results.push(['PASS', name]);
  console.log('PASS', name);
};
const fail = (name, err) => {
  results.push(['FAIL', `${name} — ${err}`]);
  console.log('FAIL', name, err);
};

// Pre-mark the guided walkthrough as seen for most scenarios; the dedicated
// guide test opens a fresh profile without this so the tour actually appears.
// The page-count question is answered "no" for the same reason: its banner
// would sit on top of the controls. It has its own check below.
const answerConsent = () => {
  try {
    if (localStorage.getItem('site-consent')) return;
    localStorage.setItem(
      'site-consent',
      JSON.stringify({ v: 1, analytics: false, at: Date.now() }),
    );
  } catch {}
};
const skipGuide = () => {
  try {
    localStorage.setItem('braincells.guide.v1', 'seen');
    if (localStorage.getItem('site-consent')) return;
    localStorage.setItem(
      'site-consent',
      JSON.stringify({ v: 1, analytics: false, at: Date.now() }),
    );
  } catch {}
};

// Secondary sheet actions live in the overflow menu so the header stays
// focused on the primary "+ AI column" action.
const clickExport = async (targetPage, format) => {
  const label = format === 'parquet' ? 'Parquet' : format.toUpperCase();
  await targetPage.click('button[aria-label="More actions"]');
  await targetPage.click(`[role="menuitem"]:has-text("Export ${label}")`);
};

const browser = await chromium.launch({
  executablePath: process.env.E2E_CHROMIUM || undefined,
});
const context = await browser.newContext();
await context.grantPermissions(['clipboard-read', 'clipboard-write']);
const page = await context.newPage();
page.on('pageerror', (e) => console.log('  [pageerror]', e.message.slice(0, 200)));

// The DuckDB bundles are same-origin by default; only the Parquet extension
// repository needs redirecting to the locally staged copy (zero network).
await page.addInitScript(() => {
  globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO = `${location.origin}/extensions`;
});
await page.addInitScript(skipGuide);

// Stub the on-device engine through its injection point: no WebGPU or
// gigabyte weight download in CI, but the full zero-key product flow runs.
// Answers use the same deterministic echo scheme as the OpenRouter mock,
// under a 'local:' prefix so the two paths can't be confused.
await page.addInitScript(() => {
  globalThis.BRAINCELLS_LOCAL_ENGINE_FACTORY = async (_modelId, onProgress) => {
    onProgress('preparing on-device model — 100%');
    return {
      complete: async ({ prompt }) => {
        // Section 12b installs a gate to hold completions mid-run; a real
        // on-device model takes seconds per row, so the grid must paint
        // finished cells while later rows are still generating.
        if (globalThis.__E2E_LOCAL_GATE) await globalThis.__E2E_LOCAL_GATE();
        const rowsMatch = prompt.match(/# Rows\n(\[.*\])\s*$/s);
        if (rowsMatch) {
          return JSON.stringify(
            JSON.parse(rowsMatch[1]).map((row) => `local:${row.col_a ?? '?'}`),
          );
        }
        return 'local:single';
      },
    };
  };
});

// 1. Home page + engine boot
try {
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.waitForSelector('text=No sheets yet', { timeout: 60000 });
  ok('home page loads; DuckDB engine boots and reports an empty sheet list');
} catch (e) {
  fail('home page load', e.message);
}

// 2. 100k-row CSV import — and it opens the new sheet directly instead of
// leaving the user on the home page (where the sheet list is below the fold).
try {
  await page.locator('input[type=file][accept*=".csv"]').setInputFiles(bigCsv);
  await page.waitForSelector('canvas', { timeout: 120000 });
  await page.waitForSelector('text=100,000 rows', { timeout: 120000 });
  if (!page.url().includes('/sheet/'))
    throw new Error(`did not open sheet: ${page.url()}`);
  ok('imported a 100k-row CSV entirely client-side and opened the sheet');
} catch (e) {
  fail('100k CSV import', e.message);
}

// 3. Grid: deep scroll, edit a cell
let canvasBox = null;
try {
  await page.waitForTimeout(1500);
  canvasBox = await page.locator('canvas').first().boundingBox();
  ok('sheet page opens and the grid canvas renders');
} catch (e) {
  fail('open sheet', e.message);
}

try {
  await page.mouse.move(
    canvasBox.x + canvasBox.width / 2,
    canvasBox.y + canvasBox.height / 2,
  );
  for (let i = 0; i < 30; i++) await page.mouse.wheel(0, 20000);
  await page.waitForTimeout(2000);
  for (let i = 0; i < 30; i++) await page.mouse.wheel(0, -20000);
  await page.waitForTimeout(1000);
  ok('scrolled to deep rows and back (virtualized page fetching)');
} catch (e) {
  fail('deep scroll', e.message);
}

try {
  // Double-click the first data cell: opens the overlay editor with the
  // current value selected, so typing replaces it.
  await page.mouse.dblclick(canvasBox.x + 120, canvasBox.y + 36 + 16);
  await page.waitForTimeout(600);
  await page.keyboard.type('EDITED_CELL_VALUE', { delay: 25 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1500);
  ok('edited a cell through the grid overlay editor');
} catch (e) {
  fail('cell edit', e.message);
}

// 4. OPFS persistence across reload
try {
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.waitForSelector('text=100,000 rows', { timeout: 60000 });
  ok('sheet survives a full page reload (OPFS persistence)');
} catch (e) {
  fail('OPFS persistence after reload', e.message);
}

// 5. Exports
try {
  await page.click('a:has-text("big")');
  await page.waitForSelector('canvas', { timeout: 30000 });
  await page.waitForTimeout(1000);

  const dl = async (format) => {
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 120000 }),
      clickExport(page, format),
    ]);
    return fs.readFileSync(await download.path());
  };

  const csv = await dl('csv').then((b) => b.toString('utf8'));
  if (!csv.includes('EDITED_CELL_VALUE')) {
    throw new Error('exported CSV is missing the edited value');
  }
  if (csv.trim().split('\n').length !== 100001) {
    throw new Error('exported CSV row count mismatch');
  }
  ok('CSV export has all 100k rows and the edited cell value');

  const xlsx = await dl('xlsx');
  if (xlsx.length < 1000 || xlsx[0] !== 0x50 || xlsx[1] !== 0x4b) {
    throw new Error('XLSX export is not a zip container');
  }
  ok('XLSX export produced a valid workbook container');

  const parquet = await dl('parquet');
  if (parquet.subarray(0, 4).toString() !== 'PAR1') {
    throw new Error('Parquet export missing PAR1 magic');
  }
  ok('Parquet export produced a valid Parquet file');
} catch (e) {
  fail('exports', e.message);
}

// 6. Backup + restore
try {
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.waitForSelector('text=100,000 rows', { timeout: 60000 });
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 180000 }),
    page.click('button:has-text("Download backup")'),
  ]);
  const backupPath = path.join(tmp, 'backup.zip');
  await download.saveAs(backupPath);
  const size = fs.statSync(backupPath).size;
  if (size < 10000) throw new Error(`backup zip suspiciously small: ${size}`);
  ok(`backup zip downloaded (${Math.round(size / 1024)} KB)`);

  // Restoring on the browser that made the backup replaces the sheet (same
  // id) instead of duplicating it.
  await page.locator('input[type=file][accept=".zip"]').setInputFiles(backupPath);
  await page
    .waitForSelector('button:has-text("Restoring…")', { timeout: 5000 })
    .catch(() => {});
  await page.waitForSelector('button:has-text("Restore backup")', { timeout: 180000 });
  const afterRestore = await page.evaluate(
    () => (document.body.innerText.match(/100,000 rows/g) ?? []).length,
  );
  if (afterRestore !== 1) {
    throw new Error(`expected 1 sheet after idempotent restore, saw ${afterRestore}`);
  }
  ok('restore on the same browser replaces the sheet (no duplicate)');

  // Disaster recovery: delete the sheet, restore it from the zip.
  await page.click('li:has-text("100,000 rows") >> button:has-text("Delete")');
  await page.click('button:has-text("Delete sheet")');
  await page.waitForSelector('text=No sheets yet', { timeout: 60000 });
  await page.locator('input[type=file][accept=".zip"]').setInputFiles(backupPath);
  await page.waitForSelector('text=100,000 rows', { timeout: 180000 });
  ok('deleted sheet restored from the backup zip with an identical row count');
} catch (e) {
  fail('backup/restore', e.message);
}

// 7. Import the other formats: Parquet and XLSX round-trip, plus TSV. Each
// import now navigates straight into the new sheet.
try {
  await page.click('a:has-text("big")');
  await page.waitForSelector('canvas', { timeout: 30000 });
  await page.waitForTimeout(1000);
  const saved = {};
  for (const fmt of ['parquet', 'xlsx']) {
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 120000 }),
      clickExport(page, fmt),
    ]);
    saved[fmt] = path.join(tmp, `roundtrip.${fmt}`);
    await download.saveAs(saved[fmt]);
  }

  const importAndCheck = async (file, expectedRows) => {
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=100,000 rows', { timeout: 60000 });
    await page.locator('input[type=file][accept*=".csv"]').setInputFiles(file);
    await page.waitForSelector('canvas', { timeout: 180000 });
    await page.waitForSelector(`text=${expectedRows} rows`, { timeout: 180000 });
    if (!page.url().includes('/sheet/')) {
      throw new Error(`import did not open the sheet: ${page.url()}`);
    }
  };

  await importAndCheck(saved.parquet, '100,000');
  ok('Parquet import round-trips with all 100k rows');

  await importAndCheck(saved.xlsx, '100,000');
  ok('XLSX import round-trips with all 100k rows');

  const tsv = path.join(tmp, 'tiny.tsv');
  fs.writeFileSync(tsv, 'col_a\tcol_b\nx\t1\ny\t2\nz\t3\n');
  await importAndCheck(tsv, '3');
  ok('TSV import parses tab-delimited data');
} catch (e) {
  fail('format imports', e.message);
}

// 7b. Paste-to-import, multi-cell grid paste (auto-growing rows/columns),
// and Delete clearing cells. These are the spreadsheet basics a visitor
// tries first.
try {
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.waitForSelector('text=100,000 rows', { timeout: 60000 });
  await page.click('button:has-text("Paste a table")');
  await page.fill('input[type="text"]', 'pasted');
  await page.fill('textarea', 'k\tv\na\t1\nb\t2');
  await page.click('button:has-text("Import table")');
  await page.waitForSelector('canvas', { timeout: 60000 });
  await page.waitForSelector('text=2 rows', { timeout: 60000 });
  if (!page.url().includes('/sheet/')) throw new Error('paste-import did not open sheet');
  ok('paste-to-import created a sheet from a pasted TSV table and opened it');

  // 3x2 paste from B2 must add a column and two rows, and split cells.
  const box = await page.locator('canvas').first().boundingBox();
  await page.mouse.click(box.x + 32 + 1 * 160 + 80, box.y + 36 + 1 * 34 + 17);
  await page.waitForTimeout(200);
  await page.evaluate(() => navigator.clipboard.writeText('x1\ty1\nx2\ty2\nx3\ty3'));
  await page.keyboard.press('Control+V');
  await page.waitForFunction(
    () => (document.querySelector('header')?.innerText ?? '').includes('4 rows'),
    undefined,
    { timeout: 30000 },
  );
  const [pasteDl] = await Promise.all([
    page.waitForEvent('download', { timeout: 60000 }),
    clickExport(page, 'csv'),
  ]);
  const pasteCsv = fs.readFileSync(await pasteDl.path(), 'utf8');
  for (const line of ['k,v,A', 'a,1,', 'b,x1,y1', ',x2,y2', ',x3,y3']) {
    if (
      !pasteCsv
        .split('\n')
        .some((l) => l.trimEnd() === line || l.trimEnd().startsWith(`${line},`))
    ) {
      throw new Error(`pasted CSV missing row "${line}":\n${pasteCsv.slice(0, 300)}`);
    }
  }
  if (pasteCsv.includes('"x1\ty1')) throw new Error('TSV paste stayed in one cell');
  ok('grid paste splits cells and auto-adds missing columns and rows');

  // Delete clears the selected cell and persists.
  await page.keyboard.press('Escape');
  await page.click('button:has-text("Dismiss")').catch(() => {});
  await page.waitForTimeout(200);
  const box2 = await page.locator('canvas').first().boundingBox();
  await page.mouse.click(box2.x + 32 + 0 * 160 + 80, box2.y + 36 + 1 * 34 + 17);
  await page.waitForTimeout(200);
  await page.keyboard.press('Delete');
  await page.waitForTimeout(1200);
  const [delDl] = await Promise.all([
    page.waitForEvent('download', { timeout: 60000 }),
    clickExport(page, 'csv'),
  ]);
  const delCsv = fs.readFileSync(await delDl.path(), 'utf8');
  if (!delCsv.split('\n').some((l) => l.trimEnd() === ',x1,y1')) {
    throw new Error(`Delete did not clear cell A2:\n${delCsv.slice(0, 300)}`);
  }
  ok('Delete key clears the selected cell');
} catch (e) {
  fail('paste-import / grid paste / delete', e.message);
}

// 8. OpenRouter PKCE round-trip, fully mocked
// User messages sent to the mocked completions endpoint, oldest first — the
// validate-to-teach check asserts few-shot examples appear in the prompt.
const capturedPrompts = [];
try {
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.waitForSelector('button:has-text("Connect OpenRouter")', {
    timeout: 60000,
  });
  let sawChallenge = null;
  await context.route('https://openrouter.ai/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/auth') {
      sawChallenge = url.searchParams.get('code_challenge');
      const cb = new URL(url.searchParams.get('callback_url'));
      cb.searchParams.set('code', 'mock-auth-code');
      return route.fulfill({ status: 302, headers: { location: cb.toString() } });
    }
    if (url.pathname === '/api/v1/auth/keys') {
      const body = route.request().postDataJSON();
      if (body.code !== 'mock-auth-code' || !body.code_verifier) {
        return route.fulfill({ status: 400, body: 'bad exchange request' });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ key: 'sk-or-v1-mocked-key' }),
      });
    }
    if (url.pathname === '/api/v1/models') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            { id: 'paid/model', name: 'Paid' },
            // A tool-only endpoint first in catalog order (as OpenRouter's
            // live catalog currently leads with!) must not become the default.
            {
              id: 'scaledown/toolcall-fast:free',
              name: 'Toolcall Fast',
              architecture: { modality: 'text->text' },
              supported_parameters: ['tool_choice', 'tools'],
            },
            { id: 'mock/mock-model:free', name: 'Mock Free' },
          ],
        }),
      });
    }
    if (url.pathname === '/api/v1/chat/completions') {
      if (route.request().headers().authorization !== 'Bearer sk-or-v1-mocked-key') {
        return route.fulfill({ status: 401, body: 'wrong key' });
      }
      // AI-column batch prompts carry a '# Rows' JSON section; answer each
      // row deterministically so the test can assert cell contents.
      const req = route.request().postDataJSON();
      const userMsg =
        [...(req.messages ?? [])].reverse().find((m) => m.role === 'user')?.content ?? '';
      capturedPrompts.push(userMsg);
      const rowsMatch = userMsg.match(/# Rows\n(\[.*\])\s*$/s);
      const content = rowsMatch
        ? JSON.stringify(
            JSON.parse(rowsMatch[1]).map((row) => `echo:${row.col_a ?? '?'}`),
          )
        : 'Brain Cells is connected.';
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          model: 'mock/mock-model:free',
          choices: [{ message: { content } }],
        }),
      });
    }
    return route.fulfill({ status: 404, body: 'unmocked' });
  });

  await page.click('button:has-text("Connect OpenRouter")');
  await page.waitForSelector('text=Connected', { timeout: 30000 });
  if (!sawChallenge || sawChallenge.length < 40) {
    throw new Error('auth redirect missing S256 code_challenge');
  }
  ok('PKCE round-trip: redirect → callback → client-side key exchange → Connected');

  const stored = await page.evaluate(() =>
    localStorage.getItem('braincells.openrouter.key'),
  );
  if (stored !== 'sk-or-v1-mocked-key') throw new Error('key not in localStorage');
  ok('exchanged key stored in localStorage only');

  await page.click('button:has-text("Run test completion")');
  await page.waitForSelector('text=Completion succeeded', { timeout: 30000 });
  const testCardText = await page
    .locator('section:has-text("OpenRouter")')
    .last()
    .innerText();
  if (
    !testCardText.includes('mock/mock-model:free') ||
    testCardText.includes('toolcall')
  ) {
    throw new Error(
      `test completion picked the wrong model: ${testCardText.slice(0, 300)}`,
    );
  }
  ok(':free model list fetched, tool-only model skipped, test completion succeeded');

  await page.click('button:has-text("Disconnect")');
  await page.waitForSelector('button:has-text("Connect OpenRouter")', {
    timeout: 10000,
  });
  const cleared = await page.evaluate(() =>
    localStorage.getItem('braincells.openrouter.key'),
  );
  if (cleared !== null) throw new Error('key not cleared on disconnect');
  ok('disconnect clears the stored key');
} catch (e) {
  fail('OpenRouter PKCE flow', e.message);
}

// 9. AI column: prompt template → batched mock completions → cells + export
try {
  // Reconnect (section 8 ended disconnected; openrouter.ai is still mocked).
  await page.click('button:has-text("Connect OpenRouter")');
  await page.waitForSelector('text=Connected', { timeout: 30000 });

  await page.click('a:has-text("tiny")');
  await page.waitForSelector('canvas', { timeout: 30000 });
  await page.click('button:has-text("AI column")');
  // The model dropdown must filter out the tool-only free model that leads the
  // mocked catalog, and default to the usable free model instead.
  await page.waitForFunction(
    () =>
      document.querySelector('select[aria-label="Model"]')?.value ===
      'mock/mock-model:free',
    null,
    { timeout: 15000 },
  );
  const freeOptionValues = await page
    .locator('select[aria-label="Model"] option')
    .evaluateAll((els) => els.map((el) => el.value));
  if (freeOptionValues.includes('scaledown/toolcall-fast:free')) {
    throw new Error('tool-only free model should not be offered for column autofill');
  }
  if (!freeOptionValues.includes('mock/mock-model:free')) {
    throw new Error('usable free model missing from dropdown');
  }
  ok('AI column dialog filters tool-only free models and defaults to a usable one');
  // Click-to-insert reference chips replace typing {{col_a}} by hand.
  await page.click('button:has-text("{{col_a}}")');
  if ((await page.locator('textarea').inputValue()) !== '{{col_a}}') {
    throw new Error('reference chip did not insert {{col_a}}');
  }
  // One-click starter prompts fill both the template and an empty column name.
  await page.click('button:has-text("Summarize")');
  const starterTemplate = await page.locator('textarea').inputValue();
  const starterName = await page.locator('input[placeholder="sentiment"]').inputValue();
  if (!starterTemplate.includes('{{col_a}}') || starterName !== 'summary') {
    throw new Error(
      `starter prompt did not prefill: name="${starterName}" template="${starterTemplate}"`,
    );
  }
  await page.click('button:has-text("Classify")');
  if (!(await page.locator('textarea').inputValue()).includes('sentiment of {{col_a}}')) {
    throw new Error('Classify starter did not replace the template');
  }
  if ((await page.locator('input[placeholder="sentiment"]').inputValue()) !== 'summary') {
    throw new Error('starter replaced the column name the user already had');
  }
  ok('starter prompts prefill template and column name without overwriting user input');
  await page.fill('input[placeholder="sentiment"]', 'echo');
  await page.fill('textarea', 'Echo the value of {{col_a}}.');
  await page.selectOption('select[aria-label="Model"]', 'mock/mock-model:free');
  await page.click('button:has-text("Create & generate")');
  await page.waitForSelector('text=3 cells generated', { timeout: 60000 });
  ok('AI column generated all cells through one batched mocked request');

  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60000 }),
    clickExport(page, 'csv'),
  ]);
  const aiCsvPath = path.join(tmp, 'ai-column.csv');
  await download.saveAs(aiCsvPath);
  const aiCsv = fs.readFileSync(aiCsvPath, 'utf8');
  for (const expected of ['echo', 'echo:x', 'echo:y', 'echo:z']) {
    if (!aiCsv.includes(expected)) {
      throw new Error(`CSV export missing "${expected}"`);
    }
  }
  ok('AI column values persisted and present in the CSV export');

  // The prompt/model config survives reload via the _columns catalog.
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('canvas', { timeout: 60000 });
  const budget = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('braincells.openrouter.budget') ?? 'null'),
  );
  if (!budget || budget.used < 1) {
    throw new Error(`daily budget not recorded: ${JSON.stringify(budget)}`);
  }
  ok(`request budget recorded (${budget.used} used of ${budget.limit})`);
} catch (e) {
  fail('AI column generation', e.message);
}

// 10. Validate-to-teach: validated cells survive regeneration and become
// few-shot examples in the prompt
try {
  // Still on the tiny sheet (3 rows; columns col_a, col_b, echo at 160px
  // each behind a 32px row marker; 36px header, 34px rows). Banners above
  // the grid shift the canvas, so re-measure it before every raw click.
  const freshBox = () => page.locator('canvas').first().boundingBox();
  const colX = (box, i) => box.x + 32 + i * 160 + 80; // center of data column i
  const rowY = (box, i) => box.y + 36 + i * 34 + 17; // center of data row i

  // Hand-editing an AI cell validates it automatically.
  let box = await freshBox();
  await page.mouse.dblclick(colX(box, 2), rowY(box, 1));
  await page.waitForTimeout(600);
  await page.keyboard.type('MANUAL_TRUTH', { delay: 25 });
  await page.keyboard.press('Enter');
  await page.waitForSelector('text=was marked correct', { timeout: 15000 });
  ok('editing an AI-column cell auto-validates it');
  await page.click('button:has-text("Dismiss")');

  // Right-click → "Mark as correct example" validates without editing.
  box = await freshBox();
  await page.mouse.click(colX(box, 2), rowY(box, 2), { button: 'right' });
  await page.click('button:has-text("Mark as correct example")');
  await page.waitForSelector('text=Marked as correct', { timeout: 15000 });
  ok('cell context menu marks a generated cell as a correct example');
  await page.click('button:has-text("Dismiss")');

  // Prompt inspection: right-click an AI cell → View prompt shows the
  // instruction, that row's substituted values, and validated examples.
  box = await freshBox();
  await page.mouse.click(colX(box, 2), rowY(box, 0), { button: 'right' });
  await page.click('button:has-text("View prompt")');
  await page.waitForSelector('text=User prompt', { timeout: 15000 });
  const promptDialogText = await page.locator('[role="dialog"]').innerText();
  for (const expected of [
    'The user marked these outputs as correct',
    'MANUAL_TRUTH',
    'Echo the value of x.',
  ]) {
    if (!promptDialogText.includes(expected)) {
      throw new Error(
        `prompt dialog missing "${expected}": ${promptDialogText.slice(0, 300)}`,
      );
    }
  }
  ok('AI cell context menu shows the exact prompt including row values and examples');
  await page.click('[role="dialog"] button:has-text("Close")');

  // Regenerate the whole column with overwrite: the two validated cells
  // must be skipped, and the prompt must carry them as few-shot examples.
  box = await freshBox();
  await page.mouse.click(box.x + 32 + 3 * 160 - 15, box.y + 18); // echo header menu
  await page.click('button:has-text("Edit AI column")');
  await page.check('input[type="checkbox"]');
  await page.click('button:has-text("Save & generate")');
  await page.waitForSelector('text=1 cell generated', { timeout: 60000 });
  ok('overwrite regeneration only touched the one unvalidated cell');

  const lastPrompt = capturedPrompts.at(-1) ?? '';
  if (!lastPrompt.includes('# Example 1') || !lastPrompt.includes('MANUAL_TRUTH')) {
    throw new Error(`prompt lacks validated examples: ${lastPrompt.slice(0, 300)}`);
  }
  ok('validated cells were sent as few-shot examples in the prompt');

  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60000 }),
    clickExport(page, 'csv'),
  ]);
  const csv = fs.readFileSync(await download.path(), 'utf8');
  if (!csv.includes('MANUAL_TRUTH') || !csv.includes('echo:z')) {
    throw new Error('validated cell values were regenerated away');
  }
  if (csv.includes('echo:x')) {
    throw new Error('unvalidated cell was not regenerated');
  }
  ok('validated cells kept their values; the unvalidated one was regenerated');
} catch (e) {
  fail('validate-to-teach', e.message);
}

// 11. Persistent job queue: an interrupted run auto-resumes on reopen
try {
  // Exhaust today's budget so the next run stops before its first request,
  // leaving the job queued — the same state a closed tab leaves behind.
  await page.evaluate(() => {
    const today = new Date().toISOString().slice(0, 10);
    localStorage.setItem(
      'braincells.openrouter.budget',
      JSON.stringify({ date: today, used: 50, limit: 50 }),
    );
  });
  await page.click('button:has-text("AI column")');
  await page.fill('input[placeholder="sentiment"]', 'resume_col');
  await page.fill('textarea', 'Echo {{col_a}} again.');
  await page.selectOption('select[aria-label="Model"]', 'mock/mock-model:free');
  await page.click('button:has-text("Create & generate")');
  await page.waitForSelector('text=resumes on its own', { timeout: 60000 });
  ok('generation stopped on an exhausted budget with the job left queued');

  // Budget is back (a new day, in real life): reopening the sheet resumes
  // the queued job with no Generate click.
  await page.evaluate(() => {
    const today = new Date().toISOString().slice(0, 10);
    localStorage.setItem(
      'braincells.openrouter.budget',
      JSON.stringify({ date: today, used: 0, limit: 50 }),
    );
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('text=3 cells generated', { timeout: 60000 });
  ok('queued job auto-resumed on reopen and filled every cell');

  // The job is done now; another reload must not regenerate anything.
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('canvas', { timeout: 60000 });
  await page.waitForTimeout(3000);
  const idleText = await page.evaluate(() => document.body.innerText);
  if (idleText.includes('cells generated') || idleText.includes('Generating')) {
    throw new Error('a completed job ran again on reload');
  }
  ok('completed job stays done — no spurious regeneration on reload');
} catch (e) {
  fail('job queue auto-resume', e.message);
}

// 12. Zero-key on-device generation (WebLLM path, engine stubbed)
try {
  // Disconnect OpenRouter: the on-device path must work with no key at all.
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.click('button:has-text("Disconnect")');
  await page.waitForSelector('button:has-text("Connect OpenRouter")', {
    timeout: 10000,
  });

  await page.click('a:has-text("tiny")');
  await page.waitForSelector('canvas', { timeout: 30000 });
  const promptsBefore = capturedPrompts.length;

  await page.click('button:has-text("AI column")');
  await page.waitForSelector('optgroup[label*="On this device"]', {
    state: 'attached',
    timeout: 10000,
  });
  await page.waitForSelector('text=on-device models still work', { timeout: 10000 });
  ok('AI column dialog offers on-device models with no key connected');

  await page.fill('input[placeholder="sentiment"]', 'ondevice');
  await page.fill('textarea', 'Echo {{col_a}} locally.');
  await page.selectOption(
    'select[aria-label="Model"]',
    'local/Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
  );
  // Local models default to 20 rows per request; open Advanced to use a
  // larger batch than the sheet's 3 rows against the stubbed engine.
  await page.click('summary:has-text("Advanced options")');
  await page.selectOption('label:has-text("Rows per request") select', '20');
  await page.click('button:has-text("Create & generate")');
  await page.waitForSelector('text=AI column "ondevice": 3 cells generated', {
    timeout: 60000,
  });
  ok('on-device model generated all cells with no key');

  if (capturedPrompts.length !== promptsBefore) {
    throw new Error('on-device generation sent requests to openrouter.ai');
  }
  ok('no network requests left the browser during on-device generation');

  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60000 }),
    clickExport(page, 'csv'),
  ]);
  const csv = fs.readFileSync(await download.path(), 'utf8');
  for (const expected of ['local:x', 'local:y', 'local:z']) {
    if (!csv.includes(expected)) throw new Error(`CSV export missing "${expected}"`);
  }
  ok('on-device results persisted and present in the CSV export');
} catch (e) {
  fail('zero-key on-device generation', e.message);
}

// 12b. Slow on-device runs paint cells as they finish: with the first row
// answered and the rest gated, the first cell's text must already be on the
// grid canvas — the bug this guards against showed an empty column until the
// whole run completed.
try {
  await page.evaluate(() => {
    let calls = 0;
    const releases = [];
    globalThis.__E2E_RELEASE_LOCAL = () => {
      for (const release of releases.splice(0)) release();
    };
    globalThis.__E2E_LOCAL_GATE = () => {
      calls++;
      if (calls <= 1) return undefined; // first row answers immediately
      return new Promise((resolve) => releases.push(resolve));
    };
  });

  await page.click('button:has-text("AI column")');
  await page.fill('input[placeholder="sentiment"]', 'streamcol');
  await page.fill('textarea', 'Echo {{col_a}} slowly.');
  await page.selectOption(
    'select[aria-label="Model"]',
    'local/Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
  );
  // Open Advanced and choose 1 row per request so the gate holds one row at a
  // time and can prove mid-run painting.
  await page.click('summary:has-text("Advanced options")');
  await page.selectOption('label:has-text("Rows per request") select', '1');
  await page.click('button:has-text("Create & generate")');
  await page.waitForSelector('text=1/3 cells', { timeout: 30000 });
  await page.waitForTimeout(1000); // give the repaint a beat

  // The grid draws to canvas, so assert by pixels: the streamcol column
  // (6th data column: col_a, col_b, echo, resume_col, ondevice, streamcol at
  // 160px each behind the 32px row marker) must contain dark text pixels in
  // its first data row. An empty cell is white with #dddddd grid lines only.
  const darkPixels = await page.evaluate(() => {
    const dpr = window.devicePixelRatio || 1;
    let most = 0;
    for (const canvas of document.querySelectorAll('canvas')) {
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;
      const img = ctx.getImageData(
        Math.round((32 + 5 * 160 + 6) * dpr),
        Math.round(40 * dpr),
        Math.round(148 * dpr),
        Math.round(24 * dpr),
      );
      let dark = 0;
      for (let i = 0; i < img.data.length; i += 4) {
        if (img.data[i] < 100 && img.data[i + 3] > 200) dark++;
      }
      most = Math.max(most, dark);
    }
    return most;
  });
  if (darkPixels < 30) {
    throw new Error(
      `first generated cell not painted mid-run (${darkPixels} dark pixels)`,
    );
  }
  ok('generated cells paint into the grid while the run is still going');

  // Release the held rows until the run completes.
  const releaseLoop = setInterval(() => {
    page.evaluate(() => globalThis.__E2E_RELEASE_LOCAL?.()).catch(() => {});
  }, 250);
  try {
    await page.waitForSelector('text=AI column "streamcol": 3 cells generated', {
      timeout: 60000,
    });
  } finally {
    clearInterval(releaseLoop);
  }
  await page.evaluate(() => {
    delete globalThis.__E2E_LOCAL_GATE;
  });
  ok('gated on-device run completed after release');
} catch (e) {
  fail('mid-run cell painting', e.message);
}

// 12b2. Stop cancels an in-flight on-device request promptly, and the result
// banner's Generate again finishes the column once the user is ready.
try {
  await page.evaluate(() => {
    const pending = [];
    globalThis.__E2E_RELEASE_LOCAL = () => {
      for (const resolve of pending.splice(0)) resolve();
    };
    globalThis.__E2E_LOCAL_GATE = () => new Promise((resolve) => pending.push(resolve));
  });

  await page.click('button:has-text("AI column")');
  await page.fill('input[placeholder="sentiment"]', 'stopcol');
  await page.fill('textarea', 'Echo {{col_a}} until stopped.');
  await page.selectOption(
    'select[aria-label="Model"]',
    'local/Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
  );
  await page.click('summary:has-text("Advanced options")');
  await page.selectOption('label:has-text("Rows per request") select', '20');
  await page.click('button:has-text("Create & generate")');
  await page.waitForSelector('text=generating rows 1–3 of 3', { timeout: 30000 });

  const stopAt = Date.now();
  await page.click('button:has-text("Stop")');
  await page.waitForSelector('text=before you stopped it', { timeout: 10000 });
  const stopMs = Date.now() - stopAt;
  if (stopMs > 5000) throw new Error(`Stop took ${stopMs}ms`);
  ok('Stop cancels an in-flight on-device run and offers Generate again');

  await page.evaluate(() => {
    globalThis.__E2E_RELEASE_LOCAL?.();
    delete globalThis.__E2E_LOCAL_GATE;
  });
  await page.click('button:has-text("Generate again")');
  await page.waitForSelector('text=AI column "stopcol": 3 cells generated', {
    timeout: 60000,
  });
  ok('Generate again finishes the column after Stop');
  await page.click('button:has-text("Dismiss")');
} catch (e) {
  fail('Stop and retry', e.message);
}

// 12c. Phone-width viewport, blank-sheet flow from the bug report: the first
// AI column on a factory-fresh sheet reuses the empty column A (renamed) so
// the output lands on screen; a second AI column is appended past the screen
// edge and the grid must scroll it into view, or the run finishes invisibly
// ("20 cells generated" over an unchanged grid).
try {
  const phone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  await phone.addInitScript(skipGuide);
  const p = await phone.newPage();
  await p.addInitScript(() => {
    globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO = `${location.origin}/extensions`;
    let n = 0;
    globalThis.BRAINCELLS_LOCAL_ENGINE_FACTORY = async (_modelId, onProgress) => {
      onProgress('preparing on-device model — 100%');
      return {
        complete: async ({ prompt }) => {
          // List-mode batch prompts ask for N distinct values (the default
          // 10 rows per request on a 20-row blank sheet); answer with N fresh
          // cities so both batches fill every row.
          const batch = prompt.match(/Generate exactly (\d+) distinct values/);
          if (batch) {
            const count = Number(batch[1]);
            return JSON.stringify({
              values: Array.from({ length: count }, () => `City ${++n}`),
            });
          }
          return `City ${++n}`;
        },
      };
    };
  });
  // Fresh context, fresh OPFS: a blank sheet (columns A/B/C, 20 rows).
  await p.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await p.waitForSelector('text=No sheets yet', { timeout: 60000 });
  await p.click('button:has-text("New blank sheet")');
  await p.waitForSelector('canvas', { timeout: 30000 });
  if (!p.url().includes('/sheet/')) {
    throw new Error(`New blank sheet did not open the sheet: ${p.url()}`);
  }
  await p.waitForTimeout(1000);
  ok('New blank sheet opens the new sheet directly (no dead-end home click)');

  await p.click('button:has-text("AI column")');
  // A fresh sheet has only empty default columns: starter templates must
  // explain that before a 0-cell run instead of silently skipping every row.
  await p.waitForSelector('text=This sheet has no data yet', { timeout: 10000 });
  await p.click('button:has-text("Summarize")');
  await p.waitForSelector('text=Column A is empty on this sheet', { timeout: 10000 });
  if (!(await p.locator('[role="dialog"] button.btn-primary').isDisabled())) {
    throw new Error('empty-column template should not be submittable');
  }
  ok('blank-sheet starters explain referenced empty columns and block a 0-cell run');
  await p.fill('input[placeholder="sentiment"]', 'Cities');
  await p.fill('textarea', 'Name one large world city.');
  await p.waitForSelector('text=Column A is empty on this sheet', {
    state: 'detached',
    timeout: 10000,
  });
  if (await p.locator('[role="dialog"] button.btn-primary').isDisabled()) {
    throw new Error('list prompt on a blank sheet should be submittable');
  }
  await p.selectOption(
    'select[aria-label="Model"]',
    'local/Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
  );
  // On-device/local models default to a 20-row batch so a new 20-row blank
  // sheet fills in one request (verified against real Qwen 0.5B).
  const localBatchDefault = await p
    .locator('label:has-text("Rows per request") select')
    .inputValue();
  if (localBatchDefault !== '20') {
    throw new Error(
      `expected 20 rows per request for local models, got ${localBatchDefault}`,
    );
  }
  // The submit button can sit below the fold on a phone viewport; click via
  // the DOM to sidestep Playwright's viewport actionability check.
  await p.$eval('[role="dialog"] button.btn-primary', (el) => el.click());
  await p.waitForSelector('text=AI column "Cities": 20 cells generated', {
    timeout: 60000,
  });
  await p.waitForTimeout(500);

  // The pristine sheet's empty column A was renamed, not supplemented: the
  // dialog's insertable chips must be Cities, B, C — no fourth column.
  await p.click('button:has-text("AI column")');
  await p.waitForSelector('button[title^="Insert {{"]', { timeout: 10000 });
  const chips = await p.locator('button[title^="Insert {{"]').allInnerTexts();
  if (chips.join(',') !== '{{Cities}},{{B}},{{C}}') {
    throw new Error(`unexpected column chips: ${chips.join(',')}`);
  }
  ok('first AI column on a blank sheet reuses the empty first column');

  // A second AI column really is appended: Cities2 becomes the 4th 160px
  // column behind the 32px row marker (ends at 672px) — visible on a 390px
  // screen only if the grid scrolled right.
  await p.fill('input[placeholder="sentiment"]', 'Cities2');
  await p.fill('textarea', 'Name one large world city.');
  await p.selectOption(
    'select[aria-label="Model"]',
    'local/Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
  );
  await p.$eval('[role="dialog"] button.btn-primary', (el) => el.click());
  await p.waitForSelector('text=AI column "Cities2": 20 cells generated', {
    timeout: 60000,
  });
  await p.waitForTimeout(500);

  const scrollLeft = await p.evaluate(
    () => document.querySelector('.dvn-scroller')?.scrollLeft ?? 0,
  );
  if (scrollLeft < 282) {
    throw new Error(`grid did not scroll the new column into view (${scrollLeft}px)`);
  }
  ok('new AI column is scrolled into view on a phone-width viewport');
  await phone.close();
} catch (e) {
  fail('phone-width column reveal', e.message);
}

// 12d. Local OpenAI-compatible server: custom URL (Ollama's 11434 rather
// than the old hardcoded 8080), optional bearer key, and generation through
// the configured endpoint. Mocked at the network layer so no server is needed.
try {
  let endpointAuth = null;
  let endpointCompletions = 0;
  const endpointHandler = async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === 'OPTIONS') {
      return route.fulfill({
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        },
      });
    }
    endpointAuth = req.headers().authorization ?? endpointAuth;
    if (url.pathname.endsWith('/models')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Access-Control-Allow-Origin': '*' },
        body: JSON.stringify({ data: [{ id: 'mock-local' }] }),
      });
    }
    if (url.pathname.endsWith('/chat/completions')) {
      endpointCompletions++;
      const body = req.postDataJSON();
      const userMsg =
        [...(body.messages ?? [])].reverse().find((m) => m.role === 'user')?.content ??
        '';
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Access-Control-Allow-Origin': '*' },
        body: JSON.stringify({
          choices: [{ message: { content: `edge:${userMsg}` } }],
        }),
      });
    }
    return route.fulfill({ status: 404, body: 'unmocked' });
  };
  await context.route('http://localhost:11434/**', endpointHandler);

  await page.click('button:has-text("AI column")');
  await page.fill('input[placeholder="sentiment"]', 'edgecol');
  await page.fill('textarea', 'Echo {{col_a}} via server.');
  await page.click('button:has-text("Your endpoint")');
  await page.selectOption('select[aria-label="Endpoint provider"]', 'local');

  // Remote hosts must be rejected before any request is made (CSP policy).
  await page.fill('input[aria-label="Local server URL"]', 'http://api.example.com/v1');
  await page.click('button:has-text("Save & check server")');
  await page.waitForSelector('text=Only local servers', { timeout: 10000 });
  ok('local server settings reject non-localhost URLs');

  await page.fill('input[aria-label="Local server URL"]', 'http://localhost:11434/v1/');
  await page.fill('input[aria-label="Local server API key"]', 'e2e-local-secret');
  await page.click('button:has-text("Save & check server")');
  await page.waitForSelector('text=Connected — found 1 model', { timeout: 10000 });
  const chosenModel = await page.locator('select[aria-label="Model"]').inputValue();
  if (chosenModel !== 'endpoint/mock-local') {
    throw new Error(`endpoint model not selected: ${chosenModel}`);
  }
  if (endpointAuth !== 'Bearer e2e-local-secret') {
    throw new Error(`missing bearer key on probe: ${endpointAuth}`);
  }
  ok('custom local server URL + bearer key probe adds and selects its model');

  await page.click('button:has-text("Create & generate")');
  await page.waitForSelector('text=AI column "edgecol": 3 cells generated', {
    timeout: 60000,
  });
  if (endpointCompletions < 3) {
    throw new Error(`expected per-row completions, saw ${endpointCompletions}`);
  }
  if (endpointAuth !== 'Bearer e2e-local-secret') {
    throw new Error(`missing bearer key on completion: ${endpointAuth}`);
  }
  const [edgeDl] = await Promise.all([
    page.waitForEvent('download', { timeout: 60000 }),
    clickExport(page, 'csv'),
  ]);
  const edgeCsv = fs.readFileSync(await edgeDl.path(), 'utf8');
  for (const expected of [
    'edge:Echo x via server.',
    'edge:Echo y via server.',
    'edge:Echo z via server.',
  ]) {
    if (!edgeCsv.includes(expected)) {
      throw new Error(`endpoint CSV missing "${expected}"`);
    }
  }
  ok('local server model generated every row with the configured auth header');
  await context.unroute('http://localhost:11434/**', endpointHandler);
} catch (e) {
  fail('local server endpoint configuration', e.message);
}

// 12e. A WebGPU adapter without shader-f16 should be offered the 32-bit
// compatibility model up front instead of failing on a q4f16 shader compile.
try {
  const compat = await browser.newContext({
    viewport: { width: 1280, height: 850 },
  });
  await compat.addInitScript(skipGuide);
  const cp = await compat.newPage();
  await cp.addInitScript(() => {
    globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO = `${location.origin}/extensions`;
    Object.defineProperty(navigator, 'gpu', {
      configurable: true,
      value: {
        requestAdapter: async () => ({ features: { has: () => false } }),
      },
    });
  });
  await cp.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await cp.waitForSelector('text=No sheets yet', { timeout: 60000 });
  await cp.click('button:has-text("Paste a table")');
  await cp.fill('input[type="text"]', 'compat');
  await cp.fill('textarea', 'name\nalice');
  await cp.click('button:has-text("Import table")');
  await cp.waitForSelector('canvas', { timeout: 60000 });
  await cp.click('button:has-text("AI column")');
  await cp.waitForSelector('text=compatibility model is selected', {
    timeout: 12000,
  });
  const compatModel = await cp.locator('select[aria-label="Model"]').inputValue();
  if (compatModel !== 'local/Qwen2.5-0.5B-Instruct-q4f32_1-MLC') {
    throw new Error(`expected compatibility model, got ${compatModel}`);
  }
  ok('WebGPU without shader-f16 offers the q4f32 compatibility model');
  await compat.close();
} catch (e) {
  fail('WebGPU compatibility detection', e.message);
}

// 13. Failure path: an invalid restore zip surfaces an error and leaves the
// app (and existing sheets) intact
try {
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.waitForSelector('text=100,000 rows', { timeout: 60000 });
  const sheetsBefore = await page.evaluate(
    () => (document.body.innerText.match(/[\d,]+ rows/g) ?? []).length,
  );
  const bogusZip = path.join(tmp, 'not-a-backup.zip');
  fs.writeFileSync(bogusZip, 'this is not even a zip file');
  await page.locator('input[type=file][accept=".zip"]').setInputFiles(bogusZip);
  await page.waitForSelector('[role="alert"]', { timeout: 30000 });
  ok('invalid restore zip shows an error banner instead of failing silently');

  const sheetsAfter = await page.evaluate(
    () => (document.body.innerText.match(/[\d,]+ rows/g) ?? []).length,
  );
  if (sheetsAfter !== sheetsBefore) {
    throw new Error(
      `sheet list changed by the failed restore (${sheetsBefore} → ${sheetsAfter})`,
    );
  }
  await page.click('a:has-text("big")');
  await page.waitForSelector('canvas', { timeout: 30000 });
  ok('app stays fully usable after the failed restore');
} catch (e) {
  fail('invalid restore zip', e.message);
}

// 14. Failure path: a generation run whose requests all fail stops with a
// visible failure and parks the job (no auto-resume loop)
try {
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.click('button:has-text("Connect OpenRouter")');
  await page.waitForSelector('text=Connected', { timeout: 30000 });

  // Non-transient failures from the completions endpoint (a transient 5xx
  // would be backoff-retried for minutes — correct in production, wrong in
  // a test). Registered after the main mock, so it intercepts first.
  const failCompletions = async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/v1/chat/completions') {
      return route.fulfill({ status: 401, body: 'key revoked' });
    }
    return route.fallback();
  };
  await context.route('https://openrouter.ai/**', failCompletions);

  await page.click('a:has-text("tiny")');
  await page.waitForSelector('canvas', { timeout: 30000 });
  await page.click('button:has-text("AI column")');
  await page.fill('input[placeholder="sentiment"]', 'failcol');
  await page.fill('textarea', 'Echo {{col_a}} while failing.');
  await page.selectOption('select[aria-label="Model"]', 'mock/mock-model:free');
  await page.click('button:has-text("Create & generate")');
  await page.waitForSelector('text=repeated request failures', { timeout: 120000 });
  ok('failing generation run stops with a visible too-many-failures banner');

  // The failed job must be parked 'stopped', not left 'queued': a reload
  // must not auto-resume it into the same wall of failures.
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('canvas', { timeout: 60000 });
  await page.waitForTimeout(3000);
  const idle = await page.evaluate(() => document.body.innerText);
  if (idle.includes('Generating')) {
    throw new Error('failed job auto-resumed on reload');
  }
  ok('failed job stays parked on reload (no auto-resume loop)');
  await context.unroute('https://openrouter.ai/**', failCompletions);
} catch (e) {
  fail('generation failure path', e.message);
}

// 14b. OpenRouter data-policy 404: free models can be blocked by the account's
// privacy settings. Stop on the first request and show the settings link.
try {
  let policyRequests = 0;
  const dataPolicy = async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/v1/chat/completions') {
      policyRequests++;
      return route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            message:
              'No endpoints found matching your data policy (Free model training). Configure: https://openrouter.ai/settings/privacy',
            code: 404,
          },
        }),
      });
    }
    return route.fallback();
  };
  await context.route('https://openrouter.ai/**', dataPolicy);
  await page.click('button:has-text("AI column")');
  await page.fill('input[placeholder="sentiment"]', 'policycol');
  await page.fill('textarea', 'Echo {{col_a}} under policy.');
  await page.selectOption('select[aria-label="Model"]', 'mock/mock-model:free');
  await page.click('button:has-text("Create & generate")');
  await page.waitForSelector('text=openrouter.ai/settings/privacy', { timeout: 30000 });
  if (policyRequests !== 1) {
    throw new Error(
      `data-policy error retried instead of stopping (${policyRequests} requests)`,
    );
  }
  ok('data-policy 404 stops at once with the privacy-settings fix');
  await context.unroute('https://openrouter.ai/**', dataPolicy);
  // Once the account privacy setting is fixed, the banner's one-click retry
  // finishes the parked column without re-entering the dialog.
  await page.click('button:has-text("Generate again")');
  await page.waitForSelector('text=AI column "policycol": 3 cells generated', {
    timeout: 60000,
  });
  ok('Generate again finishes the column after the failure is fixed');
  await page.click('button:has-text("Dismiss")');
} catch (e) {
  fail('OpenRouter data-policy failure path', e.message);
}

// 15. First-run example: home → Try an example opens a prepared sheet with
// the Classify starter pre-filled, and Create & generate fills all 8 reviews.
try {
  const exampleCtx = await browser.newContext({ acceptDownloads: true });
  await exampleCtx.addInitScript(skipGuide);
  const ep = await exampleCtx.newPage();
  try {
    await ep.addInitScript(() => {
      globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO = `${location.origin}/extensions`;
      globalThis.BRAINCELLS_LOCAL_ENGINE_FACTORY = async (_modelId, onProgress) => {
        onProgress('preparing on-device model — 100%');
        return {
          complete: async ({ prompt }) => {
            const rowsMatch = prompt.match(/# Rows\n(\[.*\])\s*$/s);
            if (rowsMatch) {
              return JSON.stringify(
                JSON.parse(rowsMatch[1]).map((row) =>
                  row.review ? 'local:review' : 'local:?',
                ),
              );
            }
            return 'local:single';
          },
        };
      };
    });
    await ep.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await ep.waitForSelector('button:has-text("Try an example")', {
      timeout: 60000,
    });
    await ep.click('button:has-text("Try an example")');
    await ep.waitForSelector('canvas', { timeout: 30000 });
    await ep.waitForSelector('text=Ready to try', { timeout: 15000 });
    // The one-shot deep-link params must be stripped without remounting the
    // page (Vercel normalizes the path and router.replace() closed the dialog).
    await ep.waitForTimeout(1200);
    if ((await ep.locator('[role="dialog"]').count()) !== 1) {
      throw new Error('prefilled starter dialog disappeared shortly after opening');
    }
    await ep.waitForFunction(
      () =>
        !location.search.includes('starter=') &&
        !location.search.includes('example=') &&
        !location.search.includes('ai='),
      null,
      { timeout: 5000 },
    );
    const exName = await ep.locator('input[placeholder="sentiment"]').inputValue();
    const exTemplate = await ep.locator('textarea').inputValue();
    if (
      exName !== 'sentiment' ||
      exTemplate !==
        'Classify the sentiment of {{review}} as positive, negative, or mixed.'
    ) {
      throw new Error(`example preset wrong: name="${exName}" template="${exTemplate}"`);
    }
    if (
      (await ep.locator('button:has-text("Classify")').getAttribute('aria-pressed')) !==
      'true'
    ) {
      throw new Error('Classify starter chip should be highlighted by the preset');
    }
    await ep.waitForFunction(
      () =>
        document
          .querySelector('select[aria-label="Model"]')
          ?.value.startsWith('local/') ?? false,
      null,
      { timeout: 10000 },
    );
    ok('Try an example opens a review sheet with the Classify starter pre-filled');

    await ep.click('button:has-text("Create & generate")');
    await ep.waitForSelector('text=AI column "sentiment": 8 cells generated', {
      timeout: 60000,
    });
    await ep.waitForFunction(() => !location.search.includes('starter='), null, {
      timeout: 10000,
    });
    const [download] = await Promise.all([
      ep.waitForEvent('download', { timeout: 60000 }),
      clickExport(ep, 'csv'),
    ]);
    const csv = fs.readFileSync(await download.path(), 'utf8');
    const csvLines = csv.trim().split(/\r?\n/);
    const header = csvLines[0];
    if (
      csvLines.length !== 9 ||
      !header.includes('review') ||
      !header.includes('product') ||
      !header.includes('sentiment')
    ) {
      throw new Error(`unexpected example CSV (${csvLines.length} lines): ${csv}`);
    }
    if ((csv.match(/local:review/g) ?? []).length !== 8) {
      throw new Error(`expected 8 filled sentiment cells in CSV:\n${csv}`);
    }
    ok('example dialog generated all 8 real-path cells in one click and exported them');
  } finally {
    await exampleCtx.close();
  }
} catch (e) {
  fail('first-run example flow', e.message);
}

// 15b. No WebGPU + no key: the example dialog explains why on-device models
// can't run and connects OpenRouter in place, returning to the same pre-filled
// dialog and generating the column with the free cloud model.
try {
  const noGpuCtx = await browser.newContext();
  await noGpuCtx.addInitScript(skipGuide);
  const np = await noGpuCtx.newPage();
  try {
    await noGpuCtx.route('https://openrouter.ai/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/auth') {
        const cb = new URL(url.searchParams.get('callback_url'));
        cb.searchParams.set('code', 'mock-auth-code');
        return route.fulfill({ status: 302, headers: { location: cb.toString() } });
      }
      if (url.pathname === '/api/v1/auth/keys') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ key: 'sk-or-v1-mocked-key' }),
        });
      }
      if (url.pathname === '/api/v1/models') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            data: [{ id: 'mock/mock-model:free', name: 'Mock Free' }],
          }),
        });
      }
      if (url.pathname === '/api/v1/chat/completions') {
        const req = route.request().postDataJSON();
        const userMsg =
          [...(req.messages ?? [])].reverse().find((m) => m.role === 'user')?.content ??
          '';
        const rowsMatch = userMsg.match(/# Rows\n(\[.*\])\s*$/s);
        const content = rowsMatch
          ? JSON.stringify(
              JSON.parse(rowsMatch[1]).map((row) =>
                row.review ? `echo:${row.review}` : 'echo:?',
              ),
            )
          : 'Brain Cells is connected.';
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            model: 'mock/mock-model:free',
            choices: [{ message: { content } }],
          }),
        });
      }
      return route.fulfill({ status: 404, body: 'unmocked' });
    });
    await np.addInitScript(() => {
      globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO = `${location.origin}/extensions`;
      Object.defineProperty(navigator, 'gpu', {
        configurable: true,
        value: undefined,
      });
    });
    await np.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await np.waitForSelector('button:has-text("Try an example")', {
      timeout: 60000,
    });
    await np.click('button:has-text("Try an example")');
    await np.waitForSelector('canvas', { timeout: 30000 });
    await np.waitForSelector("text=can't run WebGPU", { timeout: 15000 });
    if (
      !(await np
        .locator('[role="dialog"] button:has-text("Use a free Gemini or Groq key")')
        .isVisible())
    ) {
      throw new Error('no-WebGPU dialog should offer the free Gemini/Groq key shortcut');
    }
    await np.click('button:has-text("Connect OpenRouter")');
    await np.waitForSelector('text=Welcome back', { timeout: 30000 });
    await np.waitForTimeout(1200);
    if ((await np.locator('[role="dialog"]').count()) !== 1) {
      throw new Error('kept-prompt dialog disappeared after returning from OpenRouter');
    }
    const kept = await np.locator('textarea').inputValue();
    if (!kept.includes('{{review}}')) {
      throw new Error(`prompt not kept across connect: "${kept}"`);
    }
    await np.waitForFunction(
      () =>
        document.querySelector('select[aria-label="Model"]')?.value ===
        'mock/mock-model:free',
      null,
      { timeout: 15000 },
    );
    await np.click('button:has-text("Create & generate")');
    await np.waitForSelector('text=AI column "sentiment": 8 cells generated', {
      timeout: 60000,
    });
    ok(
      'no-WebGPU browser connects OpenRouter from the dialog, returns to the kept prompt, and generates',
    );
  } finally {
    await noGpuCtx.close();
  }
} catch (e) {
  fail('in-dialog OpenRouter connect flow', e.message);
}

// 15c. First-run guided walkthrough: explains both generation modes and the
// model step before the pre-filled starter dialog, marks itself seen, and can
// be replayed from the overflow menu.
try {
  const guideCtx = await browser.newContext();
  await guideCtx.addInitScript(answerConsent);
  const gp = await guideCtx.newPage();
  try {
    await gp.addInitScript(() => {
      globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO = `${location.origin}/extensions`;
      globalThis.BRAINCELLS_LOCAL_ENGINE_FACTORY = async (_modelId, onProgress) => {
        onProgress('preparing on-device model — 100%');
        return {
          complete: async ({ prompt }) => {
            const rowsMatch = prompt.match(/# Rows\n(\[.*\])\s*$/s);
            if (rowsMatch) {
              return JSON.stringify(
                JSON.parse(rowsMatch[1]).map((row) =>
                  row.review ? 'guide:review' : 'guide:?',
                ),
              );
            }
            return 'guide:single';
          },
        };
      };
    });
    await gp.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await gp.waitForSelector('button:has-text("Try an example")', {
      timeout: 60000,
    });
    await gp.click('button:has-text("Try an example")');
    await gp.waitForSelector('canvas', { timeout: 30000 });
    await gp.waitForSelector('text=Quick guide · 1 of 4', { timeout: 15000 });
    const guideText = async () =>
      (await gp.locator('[role="dialog"]').innerText()).replace(/\s+/g, ' ');
    let guide = await guideText();
    if (
      !guide.includes('AI columns fill one cell per row') ||
      !guide.includes('positive')
    ) {
      throw new Error(`guide step 1 wrong: ${guide.slice(0, 240)}`);
    }
    await gp.click('button:has-text("Next")');
    await gp.waitForSelector('text=Point at cells', { timeout: 5000 });
    guide = await guideText();
    if (!guide.includes('{{review}}')) {
      throw new Error(
        `guide step 2 missing reference explanation: ${guide.slice(0, 240)}`,
      );
    }
    await gp.click('button:has-text("Next")');
    await gp.waitForSelector('text=Or generate with no reference at all', {
      timeout: 5000,
    });
    guide = await guideText();
    if (
      !guide.includes('Name one large world city.') ||
      !guide.includes('No {{column}} reference')
    ) {
      throw new Error(`guide step 3 missing standalone mode: ${guide.slice(0, 240)}`);
    }
    await gp.click('button:has-text("Next")');
    await gp.waitForSelector('text=Step 1: choose where AI runs', {
      timeout: 5000,
    });
    guide = await guideText();
    for (const expected of [
      'temporary',
      'On this device',
      'OpenRouter',
      'Ollama',
      'Gemini',
      'Groq',
    ]) {
      if (!guide.includes(expected)) {
        throw new Error(`guide model step missing "${expected}": ${guide.slice(0, 300)}`);
      }
    }
    if ((await gp.locator('[role="dialog"]').count()) !== 1) {
      throw new Error('guide and starter dialog stacked on first visit');
    }
    await gp.click('button:has-text("Got it — show my sheet")');
    await gp.waitForSelector('text=Ready to try', { timeout: 15000 });
    if ((await gp.locator('[role="dialog"]').count()) !== 1) {
      throw new Error('starter dialog missing after closing guide');
    }
    const guideSeen = await gp.evaluate(() =>
      localStorage.getItem('braincells.guide.v1'),
    );
    if (guideSeen === null) throw new Error('guide not marked as seen');
    const guidePrompt = await gp.locator('[role="dialog"] textarea').inputValue();
    if (!guidePrompt.includes('{{review}}')) {
      throw new Error(`starter prompt lost after guide: "${guidePrompt}"`);
    }
    ok(
      'first-run guide explains both generation modes and the model step, then opens the starter dialog',
    );

    await gp.reload({ waitUntil: 'networkidle' });
    await gp.waitForSelector('canvas', { timeout: 30000 });
    await gp.waitForTimeout(800);
    if ((await gp.locator('[role="dialog"]').count()) !== 0) {
      throw new Error('a dialog reopened after reload once the guide was seen');
    }
    await gp.click('button[aria-label="More actions"]');
    await gp.click('[role="menuitem"]:has-text("How this works")');
    await gp.waitForSelector('text=Quick guide · 1 of 4', { timeout: 10000 });
    await gp.click('button:has-text("Skip guide")');
    await gp.waitForSelector('text=Quick guide · 1 of 4', {
      state: 'detached',
      timeout: 5000,
    });
    ok('guide stays dismissed across reload and replays from the More menu');
  } finally {
    await guideCtx.close();
  }
} catch (e) {
  fail('guided walkthrough', e.message);
}

// 15d. Cleaner sheet header and quick-generate dialog on a phone-width blank
// sheet: one primary "+ AI column" action, secondary actions in More, an
// explicit Step 1 model choice (temporary on-device download explained), and
// both "from this row" starters and no-reference ideas.
try {
  const quickCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  await quickCtx.addInitScript(skipGuide);
  const qp = await quickCtx.newPage();
  try {
    await qp.addInitScript(() => {
      globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO = `${location.origin}/extensions`;
      globalThis.BRAINCELLS_LOCAL_ENGINE_FACTORY = async (_modelId, onProgress) => {
        onProgress('preparing on-device model — 100%');
        return { complete: async () => 'city' };
      };
    });
    await qp.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await qp.waitForSelector('text=No sheets yet', { timeout: 60000 });
    await qp.click('button:has-text("New blank sheet")');
    await qp.waitForSelector('canvas', { timeout: 30000 });
    await qp.waitForTimeout(800);

    const headerText = (await qp.locator('header').innerText()).replace(/\s+/g, ' ');
    if (!headerText.includes('AI column')) {
      throw new Error(`primary AI action missing from header: ${headerText}`);
    }
    for (const clutter of ['100 rows', 'CSV', 'XLSX', 'PARQUET', '+ Column']) {
      if (headerText.includes(clutter)) {
        throw new Error(`header still cluttered with "${clutter}": ${headerText}`);
      }
    }
    await qp.click('button[aria-label="More actions"]');
    const menuItems = await qp.locator('[role="menuitem"]').allInnerTexts();
    for (const expected of [
      'Add column',
      'Add 100 rows',
      'Export CSV',
      'Export XLSX',
      'Export Parquet',
      'How this works',
    ]) {
      if (!menuItems.some((t) => t.includes(expected))) {
        throw new Error(`More menu missing "${expected}": ${menuItems.join(', ')}`);
      }
    }
    await qp.keyboard.press('Escape');
    await qp.waitForSelector('[role="menu"]', { state: 'detached', timeout: 5000 });
    ok('phone-width sheet header has one primary AI action and a tidy More menu');

    await qp.click('header button:has-text("AI column")');
    await qp.waitForSelector('text=Step 1 · Choose where AI runs', { timeout: 10000 });
    const dialogText = (await qp.locator('[role="dialog"]').innerText()).replace(
      /\s+/g,
      ' ',
    );
    const lowerDialog = dialogText.toLowerCase();
    for (const expected of [
      'step 2 · describe the new column',
      'from cells in each row',
      'no reference — standalone',
      'this sheet has no data yet',
      'temporary cache',
      'first use',
    ]) {
      if (!lowerDialog.includes(expected)) {
        throw new Error(
          `quick dialog missing "${expected}": ${dialogText.slice(0, 500)}`,
        );
      }
    }
    for (const source of ['On this device', 'OpenRouter', 'Your endpoint']) {
      if (!(await qp.locator('[role="dialog"] button', { hasText: source }).count())) {
        throw new Error(`model source option "${source}" missing`);
      }
    }
    if (
      (await qp
        .locator('[role="dialog"] button:has-text("On this device")')
        .getAttribute('aria-pressed')) !== 'true'
    ) {
      throw new Error('on-device source should be selected by default here');
    }
    if (
      !(await qp.locator('[role="dialog"] optgroup[label*="On this device"]').count())
    ) {
      throw new Error('on-device model options missing');
    }

    // No-reference ideas prefill a standalone prompt and matching column name.
    await qp.click('[role="dialog"] button:has-text("Dog breeds")');
    const ideaPrompt = await qp.locator('[role="dialog"] textarea').inputValue();
    const ideaName = await qp
      .locator('[role="dialog"] input[placeholder="sentiment"]')
      .inputValue();
    if (ideaPrompt !== 'Name one dog breed.' || ideaName !== 'dog_breed') {
      throw new Error(`no-reference idea prefill wrong: "${ideaName}" / "${ideaPrompt}"`);
    }
    if (
      !(await qp.locator('[role="dialog"]').innerText()).includes('No column reference')
    ) {
      throw new Error('standalone prompt hint not shown');
    }
    ok(
      'quick dialog explains the model step and prefills a standalone column without a reference',
    );

    // Row-based starters reference the source column; switching source rewrites it.
    await qp.click('[role="dialog"] button:has-text("Summarize")');
    const starterPrompt = await qp.locator('[role="dialog"] textarea').inputValue();
    if (!starterPrompt.includes('{{A}}')) {
      throw new Error(`starter did not reference source column A: "${starterPrompt}"`);
    }
    await qp.selectOption('[role="dialog"] select[aria-label="Source column"]', 'B');
    const switchedPrompt = await qp.locator('[role="dialog"] textarea').inputValue();
    if (!switchedPrompt.includes('{{B}}') || switchedPrompt.includes('{{A}}')) {
      throw new Error(`source switch did not rewrite reference: "${switchedPrompt}"`);
    }
    ok(
      'row-based starters read the chosen source column and rewrite references on change',
    );
  } finally {
    await quickCtx.close();
  }
} catch (e) {
  fail('sheet header and quick generate', e.message);
}

// 15e. Bring-your-own free cloud endpoints (Google Gemini and Groq): stored
// locally, CORS/CSP-accessible from the static export, model lists filtered,
// and generation fills cells without any on-device model or OpenRouter key.
try {
  const cloudCtx = await browser.newContext({ acceptDownloads: true });
  await cloudCtx.addInitScript(skipGuide);
  const cp = await cloudCtx.newPage();
  try {
    let geminiAuth = null;
    let geminiModel = null;
    let geminiChats = 0;
    let groqAuth = null;
    let groqModel = null;
    let groqChats = 0;
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    };
    const rowsContent = (userMsg, prefix) => {
      const rowsMatch = userMsg.match(/# Rows\n(\[.*\])\s*$/s);
      if (!rowsMatch) return `${prefix}:single`;
      return JSON.stringify(
        JSON.parse(rowsMatch[1]).map((row) =>
          row.review ? `${prefix}:${row.review}` : `${prefix}:?`,
        ),
      );
    };
    await cloudCtx.route(
      'https://generativelanguage.googleapis.com/**',
      async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (req.method() === 'OPTIONS') {
          return route.fulfill({ status: 204, headers: corsHeaders });
        }
        if (url.pathname.endsWith('/models')) {
          if (req.headers().authorization !== 'Bearer e2e-gemini-key') {
            return route.fulfill({
              status: 400,
              headers: corsHeaders,
              contentType: 'application/json',
              body: JSON.stringify({ error: { message: 'Please pass a valid API key' } }),
            });
          }
          return route.fulfill({
            status: 200,
            headers: corsHeaders,
            contentType: 'application/json',
            body: JSON.stringify({
              data: [
                { id: 'models/text-embedding-004' },
                { id: 'models/gemini-2.5-pro' },
                { id: 'models/gemini-2.5-flash' },
              ],
            }),
          });
        }
        if (url.pathname.endsWith('/chat/completions')) {
          geminiChats++;
          geminiAuth = req.headers().authorization ?? null;
          const body = req.postDataJSON();
          geminiModel = body.model;
          const userMsg =
            [...(body.messages ?? [])].reverse().find((m) => m.role === 'user')
              ?.content ?? '';
          return route.fulfill({
            status: 200,
            headers: corsHeaders,
            contentType: 'application/json',
            body: JSON.stringify({
              choices: [{ message: { content: rowsContent(userMsg, 'gem') } }],
            }),
          });
        }
        return route.fulfill({ status: 404, headers: corsHeaders, body: 'unmocked' });
      },
    );
    await cloudCtx.route('https://api.groq.com/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.method() === 'OPTIONS') {
        return route.fulfill({ status: 204, headers: corsHeaders });
      }
      if (url.pathname.endsWith('/models')) {
        if (req.headers().authorization !== 'Bearer e2e-groq-key') {
          return route.fulfill({
            status: 401,
            headers: corsHeaders,
            contentType: 'application/json',
            body: JSON.stringify({ error: { message: 'Invalid API Key' } }),
          });
        }
        return route.fulfill({
          status: 200,
          headers: corsHeaders,
          contentType: 'application/json',
          body: JSON.stringify({
            data: [
              { id: 'whisper-large-v3' },
              { id: 'llama-3.1-8b-instant' },
              { id: 'llama-3.3-70b-versatile' },
            ],
          }),
        });
      }
      if (url.pathname.endsWith('/chat/completions')) {
        groqChats++;
        groqAuth = req.headers().authorization ?? null;
        const body = req.postDataJSON();
        groqModel = body.model;
        const userMsg =
          [...(body.messages ?? [])].reverse().find((m) => m.role === 'user')?.content ??
          '';
        return route.fulfill({
          status: 200,
          headers: corsHeaders,
          contentType: 'application/json',
          body: JSON.stringify({
            choices: [{ message: { content: rowsContent(userMsg, 'groq') } }],
          }),
        });
      }
      return route.fulfill({ status: 404, headers: corsHeaders, body: 'unmocked' });
    });
    await cp.addInitScript(() => {
      globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO = `${location.origin}/extensions`;
    });
    await cp.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await cp.waitForSelector('button:has-text("Try an example")', {
      timeout: 60000,
    });
    await cp.click('button:has-text("Try an example")');
    await cp.waitForSelector('canvas', { timeout: 30000 });
    await cp.waitForSelector('text=Ready to try', { timeout: 15000 });

    // Google Gemini — free API key.
    await cp.click('[role="dialog"] button:has-text("Your endpoint")');
    await cp.selectOption(
      '[role="dialog"] select[aria-label="Endpoint provider"]',
      'gemini',
    );
    const keyLink = await cp
      .locator('[role="dialog"] a:has-text("Google AI Studio")')
      .getAttribute('href');
    if (keyLink !== 'https://aistudio.google.com/apikey') {
      throw new Error(`Gemini key link wrong: ${keyLink}`);
    }
    await cp.fill(
      '[role="dialog"] input[aria-label="Google Gemini API key"]',
      'e2e-gemini-key',
    );
    await cp.click('[role="dialog"] button:has-text("Save key & load models")');
    await cp.waitForSelector('text=Connected — found 2 models', { timeout: 10000 });
    const gemModel = await cp
      .locator('[role="dialog"] select[aria-label="Model"]')
      .inputValue();
    if (gemModel !== 'gemini/gemini-2.5-flash') {
      throw new Error(`Gemini default model wrong: ${gemModel}`);
    }
    const storedGemKey = await cp.evaluate(() =>
      localStorage.getItem('braincells.ai.cloud.gemini.key'),
    );
    if (storedGemKey !== 'e2e-gemini-key') {
      throw new Error('Gemini key was not stored in this browser only');
    }
    await cp.click('[role="dialog"] button:has-text("Create & generate")');
    await cp.waitForSelector('text=AI column "sentiment": 8 cells generated', {
      timeout: 60000,
    });
    if (geminiAuth !== 'Bearer e2e-gemini-key' || geminiChats < 1) {
      throw new Error(
        `Gemini completion auth/request wrong (${geminiAuth}, ${geminiChats})`,
      );
    }
    if (geminiModel !== 'gemini-2.5-flash') {
      throw new Error(`Gemini request model wrong: ${geminiModel}`);
    }
    const [gemDl] = await Promise.all([
      cp.waitForEvent('download', { timeout: 30000 }),
      clickExport(cp, 'csv'),
    ]);
    const gemCsv = fs.readFileSync(await gemDl.path(), 'utf8');
    if ((gemCsv.match(/gem:/g) ?? []).length !== 8) {
      throw new Error(`Gemini CSV missing generated cells:\n${gemCsv.slice(0, 300)}`);
    }
    ok(
      'free Gemini endpoint: key stored locally, non-chat models filtered, 8 cells generated',
    );

    // Groq — free API key.
    await cp.click('header button:has-text("AI column")');
    await cp.waitForSelector('text=Step 1 · Choose where AI runs', { timeout: 10000 });
    await cp.click('[role="dialog"] button:has-text("Your endpoint")');
    await cp.selectOption(
      '[role="dialog"] select[aria-label="Endpoint provider"]',
      'groq',
    );
    await cp.fill('[role="dialog"] input[aria-label="Groq API key"]', 'e2e-groq-key');
    await cp.click('[role="dialog"] button:has-text("Save key & load models")');
    await cp.waitForSelector('text=Connected — found 2 models', { timeout: 10000 });
    const groqSelected = await cp
      .locator('[role="dialog"] select[aria-label="Model"]')
      .inputValue();
    if (groqSelected !== 'groq/llama-3.3-70b-versatile') {
      throw new Error(`Groq default model wrong: ${groqSelected}`);
    }
    await cp.fill('[role="dialog"] input[placeholder="sentiment"]', 'groq_col');
    await cp.fill('[role="dialog"] textarea', 'Echo {{review}} with Groq.');
    await cp.click('[role="dialog"] button:has-text("Create & generate")');
    await cp.waitForSelector('text=AI column "groq_col": 8 cells generated', {
      timeout: 60000,
    });
    if (groqAuth !== 'Bearer e2e-groq-key' || groqChats < 1) {
      throw new Error(`Groq completion auth/request wrong (${groqAuth}, ${groqChats})`);
    }
    if (groqModel !== 'llama-3.3-70b-versatile') {
      throw new Error(`Groq request model wrong: ${groqModel}`);
    }
    ok(
      'free Groq endpoint: key stored locally, bearer auth and generation work end to end',
    );
  } finally {
    await cloudCtx.close();
  }
} catch (e) {
  fail('bring-your-own cloud endpoints', e.message);
}

// 15f. Weak on-device model drift: the combined reply shortens one echo,
// fabricates a row from a dropped sentence, swaps two rows, and skips one.
// Outputs must still land on the right rows; only the truly unmatched row is
// requested individually, and the result banner explains that in plain words.
try {
  const driftCtx = await browser.newContext({ acceptDownloads: true });
  await driftCtx.addInitScript(skipGuide);
  const dp = await driftCtx.newPage();
  try {
    await dp.addInitScript(() => {
      globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO = `${location.origin}/extensions`;
      globalThis.BRAINCELLS_LOCAL_ENGINE_FACTORY = async (_modelId, onProgress) => {
        onProgress('preparing on-device model — 100%');
        return {
          complete: async ({ prompt }) => {
            const rowsMatch = prompt.match(/# Rows\n(\[.*\])\s*$/s);
            if (!rowsMatch) {
              // The single-row retry only reaches the skipped fifth review.
              return prompt.includes('The app keeps crashing')
                ? 'single:4'
                : 'single:unexpected';
            }
            const rows = JSON.parse(rowsMatch[1]);
            const items = rows.map((row, i) =>
              i === 3
                ? {
                    // Shortened echo: drops the second sentence.
                    review: 'Setup took five minutes and it just works.',
                    output: 'batch:3',
                  }
                : { review: row.review, output: `batch:${i}` },
            );
            // The model replaces row index 4 with a fabricated row built from
            // the dropped sentence, and swaps the last two rows' order.
            items.splice(4, 1, {
              review: 'Highly recommend.',
              output: 'HALLUCINATED',
            });
            const tail = items[items.length - 1];
            items[items.length - 1] = items[items.length - 2];
            items[items.length - 2] = tail;
            return JSON.stringify({ values: items });
          },
        };
      };
    });
    await dp.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await dp.waitForSelector('button:has-text("Try an example")', { timeout: 60000 });
    await dp.click('button:has-text("Try an example")');
    await dp.waitForSelector('canvas', { timeout: 30000 });
    await dp.waitForSelector('text=Ready to try', { timeout: 15000 });
    await dp.click('[role="dialog"] button:has-text("Summarize")');
    await dp.fill('[role="dialog"] input[placeholder="sentiment"]', 'summary');
    await dp.click('[role="dialog"] button:has-text("Create & generate")');
    await dp.waitForSelector('text=AI column "summary": 8 cells generated', {
      timeout: 60000,
    });
    const bannerText = (
      await dp.locator('[role="status"]', { hasText: 'AI column "summary":' }).innerText()
    )
      .replace(/\s+/g, ' ')
      .trim();
    for (const expected of [
      '8 cells generated',
      '1 of 8 rows were requested one at a time',
      "the model's combined reply didn't clearly match them",
    ]) {
      if (!bannerText.includes(expected)) {
        throw new Error(`drift banner missing "${expected}": ${bannerText}`);
      }
    }
    if (/fell back to single rows|couldn't be matched/i.test(bannerText)) {
      throw new Error(`drift banner still uses technical jargon: ${bannerText}`);
    }
    ok('a drifted combined reply uses plain-language progress copy');

    const [driftDl] = await Promise.all([
      dp.waitForEvent('download', { timeout: 30000 }),
      clickExport(dp, 'csv'),
    ]);
    const driftCsv = fs.readFileSync(await driftDl.path(), 'utf8');
    if (driftCsv.includes('HALLUCINATED')) {
      throw new Error(`fabricated row was written into the column:\n${driftCsv}`);
    }
    const driftValues = driftCsv
      .trim()
      .split(/\r?\n/)
      .slice(1)
      .map((line) => line.match(/,(batch:\d+|single:\d+)$/)?.[1] ?? '');
    const expectedOrder = [
      'batch:0',
      'batch:1',
      'batch:2',
      'batch:3',
      'single:4',
      'batch:5',
      'batch:6',
      'batch:7',
    ];
    if (JSON.stringify(driftValues) !== JSON.stringify(expectedOrder)) {
      throw new Error(
        `drifted batch misaligned outputs: expected ${JSON.stringify(
          expectedOrder,
        )}, got ${JSON.stringify(driftValues)}`,
      );
    }
    ok(
      'drifted echoes matched to the right rows (shortened echo + swapped order), unmatched row filled alone',
    );
  } finally {
    await driftCtx.close();
  }
} catch (e) {
  fail('drifted on-device batch reply', e.message);
}

// 15g. Landing showcase: actual app screenshots load, prompt ideas copy, and
// a showcase tile opens its sheet with the matching starter pre-filled and
// fills all 8 rows in one click.
try {
  const showcaseCtx = await browser.newContext({ acceptDownloads: true });
  await showcaseCtx.grantPermissions(['clipboard-read', 'clipboard-write']);
  await showcaseCtx.addInitScript(skipGuide);
  const sp = await showcaseCtx.newPage();
  try {
    await sp.addInitScript(() => {
      globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO = `${location.origin}/extensions`;
      globalThis.BRAINCELLS_LOCAL_ENGINE_FACTORY = async (_modelId, onProgress) => {
        onProgress('preparing on-device model — 100%');
        return {
          complete: async ({ prompt }) => {
            const rowsMatch = prompt.match(/# Rows\n(\[.*\])\s*$/s);
            if (rowsMatch) {
              return JSON.stringify({
                values: JSON.parse(rowsMatch[1]).map((row) => ({
                  notes: row.notes,
                  output: row.notes.includes('Launch moved')
                    ? 'fact:Storefront'
                    : 'fact:note',
                })),
              });
            }
            return 'fact:single';
          },
        };
      };
    });
    await sp.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await sp.waitForSelector('text=Four tables, four one-click columns.', {
      timeout: 30000,
    });
    if ((await sp.locator('[data-example-section]').count()) !== 4) {
      throw new Error('expected four runnable example sections on the home page');
    }
    for (const id of ['reviews', 'tickets', 'catalog', 'notes']) {
      const section = sp.locator(`[data-example-section="${id}"]`);
      await section.scrollIntoViewIfNeeded();
      const figure = section.locator('img');
      await figure.waitFor({ state: 'visible', timeout: 10000 });
      const loaded = await figure.evaluate(async (img) => {
        await img.decode().catch(() => {});
        return img.complete && img.naturalWidth > 0;
      });
      if (!loaded) throw new Error(`showcase screenshot for ${id} did not load`);
    }
    const heroLoaded = await sp
      .locator('img[src*="/showcase/hero"]')
      .evaluate(async (img) => {
        await img.decode().catch(() => {});
        return img.complete && img.naturalWidth > 0;
      });
    if (!heroLoaded) throw new Error('hero screenshot did not load');
    ok('landing page shows actual app screenshots for the hero and all four examples');

    const firstCopy = sp.locator('button[aria-label^="Copy prompt:"]').first();
    await firstCopy.scrollIntoViewIfNeeded();
    await firstCopy.click();
    await sp.waitForSelector('button:has-text("Copied")', { timeout: 5000 });
    const clip = await sp.evaluate(() => navigator.clipboard.readText());
    if (!clip.includes('{{details}}')) {
      throw new Error(`copied prompt wrong: ${clip}`);
    }
    ok('Steal these prompts copies a prompt template to the clipboard');

    await sp.locator('button[data-example="notes"]').scrollIntoViewIfNeeded();
    await sp.click('button[data-example="notes"]');
    await sp.waitForSelector('canvas', { timeout: 30000 });
    await sp.waitForSelector('text=Ready to try', { timeout: 15000 });
    await sp.waitForTimeout(1200);
    if ((await sp.locator('[role="dialog"]').count()) !== 1) {
      throw new Error('notes example dialog disappeared after opening');
    }
    const noteName = await sp
      .locator('[role="dialog"] input[placeholder="sentiment"]')
      .inputValue();
    const noteTemplate = await sp.locator('[role="dialog"] textarea').inputValue();
    if (
      noteName !== 'key_info' ||
      noteTemplate !== 'Extract the key facts from {{notes}} as a short list.'
    ) {
      throw new Error(
        `notes preset wrong: name="${noteName}" template="${noteTemplate}"`,
      );
    }
    const extractPressed = await sp
      .locator('[role="dialog"] button:has-text("Extract")')
      .getAttribute('aria-pressed');
    if (extractPressed !== 'true') {
      throw new Error('Extract starter chip should be highlighted by the notes preset');
    }
    if ((await sp.evaluate(() => location.search)).includes('example=')) {
      throw new Error('one-shot example param was not stripped from the URL');
    }
    await sp.click('[role="dialog"] button:has-text("Create & generate")');
    await sp.waitForSelector('text=AI column "key_info": 8 cells generated', {
      timeout: 60000,
    });
    const [notesDl] = await Promise.all([
      sp.waitForEvent('download', { timeout: 30000 }),
      clickExport(sp, 'csv'),
    ]);
    const notesCsv = fs.readFileSync(await notesDl.path(), 'utf8');
    const notesLines = notesCsv.trim().split(/\r?\n/);
    if (
      notesLines.length !== 9 ||
      !notesLines[0].includes('notes') ||
      !notesLines[0].includes('project') ||
      !notesLines[0].includes('key_info') ||
      (notesCsv.match(/fact:/g) ?? []).length !== 8 ||
      !notesCsv.includes('fact:Storefront')
    ) {
      throw new Error(`unexpected notes example CSV:\n${notesCsv}`);
    }
    ok(
      'a showcase example tile opens its sheet with the matching starter pre-filled and generates 8 cells',
    );
  } finally {
    await showcaseCtx.close();
  }
} catch (e) {
  fail('landing showcase examples', e.message);
}

// 15h. Plug-and-play local server: a running Ollama/LM Studio/llama.cpp server
// on a common port is detected and selected automatically, with no endpoint
// tab clicks, and generates the column.
try {
  const autoCtx = await browser.newContext();
  await autoCtx.addInitScript(skipGuide);
  const ap = await autoCtx.newPage();
  try {
    let autoChats = 0;
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    };
    await autoCtx.route('http://localhost:8080/**', (route) =>
      route.abort('connectionrefused'),
    );
    await autoCtx.route('http://localhost:1234/**', (route) =>
      route.abort('connectionrefused'),
    );
    await autoCtx.route('http://localhost:11434/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.method() === 'OPTIONS') {
        return route.fulfill({ status: 204, headers: cors });
      }
      if (url.pathname.endsWith('/models')) {
        return route.fulfill({
          status: 200,
          headers: { ...cors, 'Content-Type': 'application/json' },
          body: JSON.stringify({ data: [{ id: 'mock-local' }] }),
        });
      }
      if (url.pathname.endsWith('/chat/completions')) {
        autoChats++;
        const body = req.postDataJSON();
        const userMsg =
          [...(body.messages ?? [])].reverse().find((m) => m.role === 'user')?.content ??
          '';
        const rowsMatch = userMsg.match(/# Rows\n(\[.*\])\s*$/s);
        const content = rowsMatch
          ? JSON.stringify(
              JSON.parse(rowsMatch[1]).map((row) => ({
                review: row.review,
                output: 'plug:sentiment',
              })),
            )
          : 'plug:single';
        return route.fulfill({
          status: 200,
          headers: { ...cors, 'Content-Type': 'application/json' },
          body: JSON.stringify({ choices: [{ message: { content } }] }),
        });
      }
      return route.fulfill({ status: 404, headers: cors, body: 'unmocked' });
    });
    await ap.addInitScript(() => {
      globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO = `${location.origin}/extensions`;
      Object.defineProperty(navigator, 'gpu', {
        configurable: true,
        value: undefined,
      });
    });
    await ap.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await ap.waitForSelector('button:has-text("Try an example")', {
      timeout: 60000,
    });
    await ap.click('button:has-text("Try an example")');
    await ap.waitForSelector('canvas', { timeout: 30000 });
    await ap.waitForFunction(
      () =>
        document.querySelector('[role="dialog"] select[aria-label="Model"]')?.value ===
        'endpoint/mock-local',
      null,
      { timeout: 15000 },
    );
    const endpointPressed = await ap
      .locator('[role="dialog"] button:has-text("Your endpoint")')
      .getAttribute('aria-pressed');
    if (endpointPressed !== 'true') {
      throw new Error('auto-detected local server did not switch to Your endpoint');
    }
    await ap.waitForSelector('text=Found a local server at http://localhost:11434/v1', {
      timeout: 5000,
    });
    ok('a running local server on a common port is detected and selected automatically');

    await ap.click('[role="dialog"] button:has-text("Create & generate")');
    await ap.waitForSelector('text=AI column "sentiment": 8 cells generated', {
      timeout: 60000,
    });
    if (autoChats < 1) throw new Error('auto-detected local server was never called');
    const [autoDl] = await Promise.all([
      ap.waitForEvent('download', { timeout: 30000 }),
      clickExport(ap, 'csv'),
    ]);
    const autoCsv = fs.readFileSync(await autoDl.path(), 'utf8');
    if ((autoCsv.match(/plug:sentiment/g) ?? []).length !== 8) {
      throw new Error(`auto-detected endpoint CSV wrong:\n${autoCsv}`);
    }
    ok('auto-detected local server generates and exports all 8 rows');
  } finally {
    await autoCtx.close();
  }
} catch (e) {
  fail('auto-detected local server', e.message);
}

// 15i. Returning no-WebGPU device with a saved free Groq key: the dialog picks
// that provider and model automatically instead of asking for setup again.
try {
  const cloudAutoCtx = await browser.newContext();
  await cloudAutoCtx.addInitScript(skipGuide);
  const gp = await cloudAutoCtx.newPage();
  try {
    let groqChats = 0;
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    };
    await cloudAutoCtx.route('http://localhost:8080/**', (route) =>
      route.abort('connectionrefused'),
    );
    await cloudAutoCtx.route('http://localhost:11434/**', (route) =>
      route.abort('connectionrefused'),
    );
    await cloudAutoCtx.route('http://localhost:1234/**', (route) =>
      route.abort('connectionrefused'),
    );
    await cloudAutoCtx.route('https://api.groq.com/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.method() === 'OPTIONS') {
        return route.fulfill({ status: 204, headers: cors });
      }
      if (url.pathname.endsWith('/models')) {
        return route.fulfill({
          status: 200,
          headers: { ...cors, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            data: [{ id: 'llama-3.1-8b-instant' }, { id: 'llama-3.3-70b-versatile' }],
          }),
        });
      }
      if (url.pathname.endsWith('/chat/completions')) {
        groqChats++;
        const body = req.postDataJSON();
        const userMsg =
          [...(body.messages ?? [])].reverse().find((m) => m.role === 'user')?.content ??
          '';
        const rowsMatch = userMsg.match(/# Rows\n(\[.*\])\s*$/s);
        const content = rowsMatch
          ? JSON.stringify(
              JSON.parse(rowsMatch[1]).map((row) => ({
                review: row.review,
                output: 'saved-key',
              })),
            )
          : 'saved-key';
        return route.fulfill({
          status: 200,
          headers: { ...cors, 'Content-Type': 'application/json' },
          body: JSON.stringify({ choices: [{ message: { content } }] }),
        });
      }
      return route.fulfill({ status: 404, headers: cors, body: 'unmocked' });
    });
    await gp.addInitScript(() => {
      globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO = `${location.origin}/extensions`;
      Object.defineProperty(navigator, 'gpu', {
        configurable: true,
        value: undefined,
      });
      try {
        localStorage.setItem('braincells.ai.cloud.groq.key', 'saved-groq-key');
      } catch {}
    });
    await gp.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await gp.waitForSelector('button:has-text("Try an example")', {
      timeout: 60000,
    });
    await gp.click('button:has-text("Try an example")');
    await gp.waitForSelector('canvas', { timeout: 30000 });
    await gp.waitForFunction(
      () =>
        document.querySelector('[role="dialog"] select[aria-label="Model"]')?.value ===
        'groq/llama-3.3-70b-versatile',
      null,
      { timeout: 15000 },
    );
    const savedTab = await gp
      .locator('[role="dialog"] button:has-text("Your endpoint")')
      .getAttribute('aria-pressed');
    if (savedTab !== 'true') {
      throw new Error('saved cloud key did not switch to Your endpoint');
    }
    await gp.waitForSelector('text=Connected — found 2 models', { timeout: 5000 });
    await gp.click('[role="dialog"] button:has-text("Create & generate")');
    await gp.waitForSelector('text=AI column "sentiment": 8 cells generated', {
      timeout: 60000,
    });
    if (groqChats < 1) throw new Error('saved Groq key was never used');
    const [savedDl] = await Promise.all([
      gp.waitForEvent('download', { timeout: 30000 }),
      clickExport(gp, 'csv'),
    ]);
    const savedCsv = fs.readFileSync(await savedDl.path(), 'utf8');
    if ((savedCsv.match(/saved-key/g) ?? []).length !== 8) {
      throw new Error(`saved-key CSV wrong:\n${savedCsv}`);
    }
    ok('a saved free Groq key is picked up automatically on a no-WebGPU device');
  } finally {
    await cloudAutoCtx.close();
  }
} catch (e) {
  fail('saved cloud key auto-select', e.message);
}

// 15j. Live-surfaced Gemini failure shapes: an array-wrapped 503 high-demand
// reply backs off once and then fills every row; an array-wrapped 400
// invalid-key reply stops on the first request (no schema retry, no per-row
// retry) and surfaces the clean provider message instead of raw JSON.
try {
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  };
  const rowsContent = (userMsg) => {
    const rowsMatch = userMsg.match(/# Rows\n(\[.*\])\s*$/s);
    if (!rowsMatch) return 'gem-retry:single';
    return JSON.stringify(
      JSON.parse(rowsMatch[1]).map((row) => ({
        review: row.review,
        output: `gem-retry:${row.review}`,
      })),
    );
  };
  const gctx = await browser.newContext({ acceptDownloads: true });
  await gctx.addInitScript(skipGuide);
  const gp = await gctx.newPage();
  try {
    let chats = 0;
    await gctx.route('https://generativelanguage.googleapis.com/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.method() === 'OPTIONS') {
        return route.fulfill({ status: 204, headers: corsHeaders });
      }
      if (url.pathname.endsWith('/models')) {
        return route.fulfill({
          status: 200,
          headers: corsHeaders,
          contentType: 'application/json',
          body: JSON.stringify({ data: [{ id: 'models/gemini-flash-latest' }] }),
        });
      }
      if (url.pathname.endsWith('/chat/completions')) {
        chats++;
        if (chats === 1) {
          return route.fulfill({
            status: 503,
            headers: corsHeaders,
            contentType: 'application/json; charset=UTF-8',
            body: JSON.stringify([
              {
                error: {
                  code: 503,
                  message:
                    'This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.',
                  status: 'UNAVAILABLE',
                },
              },
            ]),
          });
        }
        const body = req.postDataJSON();
        const userMsg =
          [...(body.messages ?? [])].reverse().find((m) => m.role === 'user')?.content ??
          '';
        return route.fulfill({
          status: 200,
          headers: corsHeaders,
          contentType: 'application/json',
          body: JSON.stringify({
            choices: [{ message: { content: rowsContent(userMsg) } }],
          }),
        });
      }
      return route.fulfill({ status: 404, headers: corsHeaders, body: 'unmocked' });
    });
    await gp.addInitScript(() => {
      globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO = `${location.origin}/extensions`;
    });
    await gp.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await gp.waitForSelector('button:has-text("Try an example")', { timeout: 60000 });
    await gp.click('button:has-text("Try an example")');
    await gp.waitForSelector('canvas', { timeout: 30000 });
    await gp.waitForSelector('text=Ready to try', { timeout: 15000 });
    await gp.click('[role="dialog"] button:has-text("Your endpoint")');
    await gp.selectOption(
      '[role="dialog"] select[aria-label="Endpoint provider"]',
      'gemini',
    );
    await gp.fill(
      '[role="dialog"] input[aria-label="Google Gemini API key"]',
      'gem-503-key',
    );
    await gp.click('[role="dialog"] button:has-text("Save key & load models")');
    await gp.waitForSelector('text=Connected — found 1 model', { timeout: 10000 });
    const selected = await gp
      .locator('[role="dialog"] select[aria-label="Model"]')
      .inputValue();
    if (selected !== 'gemini/gemini-flash-latest') {
      throw new Error(`Gemini model selection wrong: ${selected}`);
    }
    await gp.click('[role="dialog"] button:has-text("Create & generate")');
    await gp.waitForSelector('text=request failed (503) — retrying in 5s', {
      timeout: 15000,
    });
    await gp.waitForSelector('text=AI column "sentiment": 8 cells generated', {
      timeout: 60000,
    });
    if (chats !== 2) {
      throw new Error(
        `Gemini 503 should be retried once before succeeding (chats=${chats})`,
      );
    }
    const [retryDl] = await Promise.all([
      gp.waitForEvent('download', { timeout: 30000 }),
      clickExport(gp, 'csv'),
    ]);
    const retryCsv = fs.readFileSync(await retryDl.path(), 'utf8');
    if ((retryCsv.match(/gem-retry:/g) ?? []).length !== 8) {
      throw new Error(
        `Gemini retried CSV missing generated cells:\n${retryCsv.slice(0, 300)}`,
      );
    }
    ok('Gemini 503 high-demand reply backs off once and then fills every row');
  } finally {
    await gctx.close();
  }

  const gerrCtx = await browser.newContext({ acceptDownloads: true });
  await gerrCtx.addInitScript(skipGuide);
  const ep = await gerrCtx.newPage();
  try {
    let chats = 0;
    await gerrCtx.route('https://generativelanguage.googleapis.com/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.method() === 'OPTIONS') {
        return route.fulfill({ status: 204, headers: corsHeaders });
      }
      if (url.pathname.endsWith('/models')) {
        return route.fulfill({
          status: 200,
          headers: corsHeaders,
          contentType: 'application/json',
          body: JSON.stringify({ data: [{ id: 'models/gemini-flash-latest' }] }),
        });
      }
      if (url.pathname.endsWith('/chat/completions')) {
        chats++;
        return route.fulfill({
          status: 400,
          headers: corsHeaders,
          contentType: 'application/json; charset=UTF-8',
          body: JSON.stringify([
            {
              error: {
                code: 400,
                message: 'Please pass a valid API key',
                status: 'INVALID_ARGUMENT',
              },
            },
          ]),
        });
      }
      return route.fulfill({ status: 404, headers: corsHeaders, body: 'unmocked' });
    });
    await ep.addInitScript(() => {
      globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO = `${location.origin}/extensions`;
    });
    await ep.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await ep.waitForSelector('button:has-text("Try an example")', { timeout: 60000 });
    await ep.click('button:has-text("Try an example")');
    await ep.waitForSelector('canvas', { timeout: 30000 });
    await ep.waitForSelector('text=Ready to try', { timeout: 15000 });
    await ep.click('[role="dialog"] button:has-text("Your endpoint")');
    await ep.selectOption(
      '[role="dialog"] select[aria-label="Endpoint provider"]',
      'gemini',
    );
    await ep.fill(
      '[role="dialog"] input[aria-label="Google Gemini API key"]',
      'gem-bad-key',
    );
    await ep.click('[role="dialog"] button:has-text("Save key & load models")');
    await ep.waitForSelector('text=Connected — found 1 model', { timeout: 10000 });
    await ep.click('[role="dialog"] button:has-text("Create & generate")');
    await ep.waitForSelector('[role="alert"]:has-text("Please pass a valid API key")', {
      timeout: 15000,
    });
    const banner = await ep
      .locator('[role="alert"]:has-text("Please pass a valid API key")')
      .innerText();
    if (
      !banner.includes('Please pass a valid API key') ||
      !banner.includes('Check that your Google Gemini API key is valid') ||
      banner.includes('[{') ||
      banner.includes('"code"') ||
      banner.includes('requested one at a time')
    ) {
      throw new Error(`Gemini invalid-key banner not clean: ${banner}`);
    }
    if (chats !== 1) {
      throw new Error(
        `Gemini invalid-key 400 must not be retried as schema/row fallback (chats=${chats})`,
      );
    }
    ok(
      'Gemini invalid-key 400 shows the clean provider message with no duplicate request',
    );
  } finally {
    await gerrCtx.close();
  }
} catch (e) {
  fail('Gemini failure shapes', e.message);
}

// 16. Compatibility storage (browsers without OPFS): simulate OPFS failure
// in Chromium and prove sheets, generated cells, and AI column metadata are
// restored from the IndexedDB snapshot across reload — no "Sheet not found".
try {
  const fallbackCtx = await browser.newContext({ acceptDownloads: true });
  await fallbackCtx.addInitScript(skipGuide);
  const fp = await fallbackCtx.newPage();
  try {
    await fp.addInitScript(() => {
      globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO = `${location.origin}/extensions`;
      globalThis.BRAINCELLS_FORCE_MEMORY_STORAGE = true;
      globalThis.BRAINCELLS_LOCAL_ENGINE_FACTORY = async (_modelId, onProgress) => {
        onProgress('preparing on-device model — 100%');
        return {
          complete: async ({ prompt }) => {
            const rowsMatch = prompt.match(/# Rows\n(\[.*\])\s*$/s);
            if (rowsMatch) {
              return JSON.stringify(
                JSON.parse(rowsMatch[1]).map((row) =>
                  row.review ? `fallback:${row.review}` : 'fallback:?',
                ),
              );
            }
            return 'fallback:single';
          },
        };
      };
    });
    await fp.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await fp.waitForSelector('button:has-text("Try an example")', {
      timeout: 60000,
    });
    await fp.waitForFunction(
      () => !document.body.innerText.includes("doesn't support persistent local storage"),
      null,
      { timeout: 15000 },
    );
    await fp.click('button:has-text("Try an example")');
    await fp.waitForSelector('text=Ready to try', { timeout: 30000 });
    await fp.selectOption(
      'select[aria-label="Model"]',
      'local/Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
    );
    await fp.click('button:has-text("Create & generate")');
    await fp.waitForSelector('text=AI column "sentiment": 8 cells generated', {
      timeout: 60000,
    });
    ok('compatibility storage: home shows no OPFS error and generation runs');

    // Immediate reload: the generated cells and column metadata must be
    // restored from IndexedDB rather than showing "Sheet not found".
    await fp.reload({ waitUntil: 'networkidle' });
    await fp.waitForSelector('canvas', { timeout: 30000 });
    if ((await fp.locator('body').innerText()).includes('Sheet not found')) {
      throw new Error('sheet disappeared after reload in compatibility storage');
    }
    const [dl] = await Promise.all([
      fp.waitForEvent('download', { timeout: 30000 }),
      clickExport(fp, 'csv'),
    ]);
    const csv = fs.readFileSync(await dl.path(), 'utf8');
    const lines = csv.trim().split(/\r?\n/);
    if (lines.length !== 9 || !lines[0].includes('sentiment')) {
      throw new Error(`restored CSV missing sentiment:\n${csv}`);
    }
    if ((csv.match(/fallback:/g) ?? []).length !== 8) {
      throw new Error(`restored CSV missing generated cells:\n${csv}`);
    }
    // Column metadata (AI config) should survive too: the dialog still
    // offers the generated column and the sheet remains editable.
    await fp.click('button:has-text("AI column")');
    await fp.waitForSelector('button[title^="Insert {{sentiment}}"]', {
      timeout: 10000,
    });
    ok('compatibility storage: generated cells and column metadata restore after reload');
  } finally {
    await fallbackCtx.close();
  }
} catch (e) {
  fail('compatibility storage fallback', e.message);
}

// 16b. Real WebKit (the iPhone Safari engine): no OPFS, no WebGPU — the
// fallback must still carry a first-run example sheet across a reload and
// export its rows after restore, with no polyfill/import errors.
let webkitBrowser = null;
try {
  webkitBrowser = await webkit.launch();
  const wctx = await webkitBrowser.newContext({ acceptDownloads: true });
  await wctx.addInitScript(skipGuide);
  const wp = await wctx.newPage();
  try {
    await wp.addInitScript(() => {
      globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO = `${location.origin}/extensions`;
    });
    await wp.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await wp.waitForSelector('button:has-text("Try an example")', {
      timeout: 60000,
    });
    await wp.waitForFunction(
      () => !document.body.innerText.includes("doesn't support persistent local storage"),
      null,
      { timeout: 15000 },
    );
    await wp.click('button:has-text("Try an example")');
    await wp.waitForSelector('canvas', { timeout: 30000 });
    await wp.waitForSelector('text=Ready to try', { timeout: 15000 });
    const preset = await wp.locator('input[placeholder="sentiment"]').inputValue();
    if (preset !== 'sentiment') {
      throw new Error(`WebKit example preset wrong: "${preset}"`);
    }
    await wp.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await wp.waitForSelector(
      'a[href^="/sheet/"]:has-text("Customer reviews (example)")',
      {
        timeout: 15000,
      },
    );
    await wp.click('a[href^="/sheet/"]:has-text("Customer reviews (example)")');
    await wp.waitForSelector('canvas', { timeout: 30000 });
    const [dl] = await Promise.all([
      wp.waitForEvent('download', { timeout: 30000 }),
      clickExport(wp, 'csv'),
    ]);
    const csv = fs.readFileSync(await dl.path(), 'utf8');
    const lines = csv.trim().split(/\r?\n/);
    if (lines.length !== 9 || !lines[0].includes('review')) {
      throw new Error(`WebKit restored sheet wrong:\n${csv.slice(0, 300)}`);
    }
    ok(
      'real WebKit saves and restores the example sheet via IndexedDB fallback (no OPFS)',
    );

    // 16c. A lingering old tab (or Safari session restore) can hold the OPFS
    // writer lock. On the IndexedDB path, a new WebKit tab must not be locked
    // out into an empty in-memory database - it should still save and restore.
    const lockCtx = await webkitBrowser.newContext();
    await lockCtx.addInitScript(skipGuide);
    try {
      const lockPage = await lockCtx.newPage();
      await lockPage.goto(`${BASE}/`, { waitUntil: 'networkidle' });
      const lockState = await lockPage.evaluate(async () => {
        if (!navigator.locks?.request) return 'unsupported';
        void navigator.locks.request('braincells-db', () => new Promise(() => {}));
        for (let i = 0; i < 50; i++) {
          const q = await navigator.locks.query();
          if (q.held?.some((l) => l.name === 'braincells-db')) return 'held';
          await new Promise((r) => setTimeout(r, 20));
        }
        return 'not-held';
      });
      if (lockState === 'unsupported') {
        console.log('  [skip] WebKit has no Web Locks API; lock scenario not exercised');
      } else if (lockState !== 'held') {
        throw new Error(`could not hold braincells-db lock (${lockState})`);
      } else {
        const lp = await lockCtx.newPage();
        await lp.goto(`${BASE}/`, { waitUntil: 'networkidle' });
        await lp.waitForSelector('button:has-text("Try an example")', {
          timeout: 60000,
        });
        await lp.waitForFunction(
          () =>
            !document.body.innerText.includes(
              "doesn't support persistent local storage",
            ) && !document.body.innerText.includes('already open in another tab'),
          null,
          { timeout: 15000 },
        );
        await lp.click('button:has-text("Try an example")');
        await lp.waitForSelector('canvas', { timeout: 30000 });
        await lp.waitForSelector('text=Ready to try', { timeout: 15000 });
        await lp.goto(`${BASE}/`, { waitUntil: 'networkidle' });
        await lp.waitForSelector(
          'a[href^="/sheet/"]:has-text("Customer reviews (example)")',
          { timeout: 15000 },
        );
        ok('WebKit new tab is not locked out by a lingering tab holding the OPFS lock');
      }
    } finally {
      await lockCtx.close();
    }
  } finally {
    await wctx.close();
  }
} catch (e) {
  fail('WebKit compatibility storage', e.message);
} finally {
  if (webkitBrowser) await webkitBrowser.close();
}

// Page counting waits for a yes, survives a reload, and can be taken back.
try {
  const consentCtx = await browser.newContext();
  const cp = await consentCtx.newPage();
  const counted = [];
  await cp.route('**/_vercel/insights/**', (route) => {
    counted.push(route.request().url());
    return route.fulfill({ contentType: 'text/javascript', body: '' });
  });
  try {
    await cp.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const banner = cp.getByRole('dialog', { name: 'Can we count your visit?' });
    await banner.waitFor({ timeout: 15000 });
    if (counted.length) throw new Error('analytics loaded before any answer');
    await banner.getByRole('button', { name: 'Accept' }).click();
    await cp.waitForFunction(() => window.siteConsent.granted(), null, { timeout: 5000 });
    await cp.waitForTimeout(300);
    if (!counted.length) throw new Error('analytics did not load after Accept');
    await cp.click('footer [data-consent-open]');
    await banner.getByRole('button', { name: 'Reject' }).click();
    counted.length = 0;
    await cp.reload({ waitUntil: 'networkidle' });
    if (counted.length) throw new Error('analytics loaded after the yes was taken back');
    if (await banner.isVisible()) throw new Error('banner asked again after an answer');
    await cp.goto(`${BASE}/privacy/`, { waitUntil: 'networkidle' });
    await cp.waitForSelector('h1:has-text("Privacy")', { timeout: 15000 });
    ok('page counting waits for consent and can be withdrawn');
  } finally {
    await consentCtx.close();
  }
} catch (e) {
  fail('page counting consent', e.message);
}

// --- teardown & summary -----------------------------------------------------
await browser.close();
served.kill();
fs.rmSync(tmp, { recursive: true, force: true });

console.log('\n===== SUMMARY =====');
for (const [status, name] of results) console.log(status, '-', name);
const failures = results.filter(([s]) => s === 'FAIL').length;
console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECKS FAILED`);
process.exit(failures === 0 ? 0 : 1);
