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
import { chromium } from 'playwright';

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
const server = spawn('npx', ['serve', OUT, '-l', String(PORT)], {
  cwd: ROOT,
  stdio: 'ignore',
});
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

const browser = await chromium.launch({
  executablePath: process.env.E2E_CHROMIUM || undefined,
});
const context = await browser.newContext();
const page = await context.newPage();
page.on('pageerror', (e) => console.log('  [pageerror]', e.message.slice(0, 200)));

// The DuckDB bundles are same-origin by default; only the Parquet extension
// repository needs redirecting to the locally staged copy (zero network).
await page.addInitScript(() => {
  globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO = `${location.origin}/extensions`;
});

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

// 2. 100k-row CSV import
try {
  await page.locator('input[type=file][accept*=".csv"]').setInputFiles(bigCsv);
  await page.waitForSelector('text=100,000 rows', { timeout: 120000 });
  ok('imported a 100k-row CSV entirely client-side');
} catch (e) {
  fail('100k CSV import', e.message);
}

// 3. Grid: open, deep scroll, edit a cell
let canvasBox = null;
try {
  await page.click('a:has-text("big")');
  await page.waitForSelector('canvas', { timeout: 30000 });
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

  const dl = async (label) => {
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 120000 }),
      page.click(`button:has-text("${label}")`),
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

// 7. Import the other formats: Parquet and XLSX round-trip, plus TSV
try {
  const sheetCount = (n) =>
    page.waitForFunction(
      (expected) =>
        (document.body.innerText.match(/100,000 rows/g) ?? []).length === expected,
      n,
      { timeout: 180000 },
    );

  await page.click('a:has-text("big")');
  await page.waitForSelector('canvas', { timeout: 30000 });
  await page.waitForTimeout(1000);
  const saved = {};
  for (const fmt of ['parquet', 'xlsx']) {
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 120000 }),
      page.click(`button:has-text("${fmt}")`),
    ]);
    saved[fmt] = path.join(tmp, `roundtrip.${fmt}`);
    await download.saveAs(saved[fmt]);
  }
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.waitForSelector('text=100,000 rows', { timeout: 60000 });

  const importInput = page.locator('input[type=file][accept*=".csv"]');
  await importInput.setInputFiles(saved.parquet);
  await sheetCount(2);
  ok('Parquet import round-trips with all 100k rows');

  await importInput.setInputFiles(saved.xlsx);
  await sheetCount(3);
  ok('XLSX import round-trips with all 100k rows');

  const tsv = path.join(tmp, 'tiny.tsv');
  fs.writeFileSync(tsv, 'col_a\tcol_b\nx\t1\ny\t2\nz\t3\n');
  await importInput.setInputFiles(tsv);
  await page.waitForSelector('text=3 rows', { timeout: 60000 });
  ok('TSV import parses tab-delimited data');
} catch (e) {
  fail('format imports', e.message);
}

// 8. OpenRouter PKCE round-trip, fully mocked
// User messages sent to the mocked completions endpoint, oldest first — the
// validate-to-teach check asserts few-shot examples appear in the prompt.
const capturedPrompts = [];
try {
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
  ok(':free model list fetched and test completion succeeded browser-direct');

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
  await page.fill('input[placeholder="sentiment"]', 'echo');
  await page.fill('textarea', 'Echo the value of {{col_a}}.');
  await page.selectOption('select[aria-label="Model"]', 'mock/mock-model:free');
  await page.click('button:has-text("Create & generate")');
  await page.waitForSelector('text=3 cells generated', { timeout: 60000 });
  ok('AI column generated all cells through one batched mocked request');

  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60000 }),
    page.click('button:has-text("csv")'),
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
    page.click('button:has-text("csv")'),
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
  // Local models default to single-row requests; use a batch to exercise
  // the batched prompt against the stubbed engine.
  await page.selectOption('label:has-text("Rows per request") select', '20');
  await page.click('button:has-text("Create & generate")');
  await page.waitForSelector('text=3 cells generated', { timeout: 60000 });
  ok('on-device model generated all cells with no key');

  if (capturedPrompts.length !== promptsBefore) {
    throw new Error('on-device generation sent requests to openrouter.ai');
  }
  ok('no network requests left the browser during on-device generation');

  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60000 }),
    page.click('button:has-text("csv")'),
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
  // Local models default to 1 row per request — one gate call per row.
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
    await page.waitForSelector('text=3 cells generated', { timeout: 60000 });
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
  const p = await phone.newPage();
  await p.addInitScript(() => {
    globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO = `${location.origin}/extensions`;
    let n = 0;
    globalThis.BRAINCELLS_LOCAL_ENGINE_FACTORY = async (_modelId, onProgress) => {
      onProgress('preparing on-device model — 100%');
      return { complete: async () => `City ${++n}` };
    };
  });
  // Fresh context, fresh OPFS: a blank sheet (columns A/B/C, 20 rows).
  await p.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await p.waitForSelector('text=No sheets yet', { timeout: 60000 });
  await p.click('button:has-text("New blank sheet")');
  await p.click('a:has-text("Untitled sheet")');
  await p.waitForSelector('canvas', { timeout: 30000 });
  await p.waitForTimeout(1000);

  await p.click('button:has-text("AI column")');
  await p.fill('input[placeholder="sentiment"]', 'Cities');
  await p.fill('textarea', 'Name one large world city.');
  await p.selectOption(
    'select[aria-label="Model"]',
    'local/Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
  );
  // The submit button can sit below the fold on a phone viewport; click via
  // the DOM to sidestep Playwright's viewport actionability check.
  await p.$eval('button.btn-primary', (el) => el.click());
  await p.waitForSelector('text=AI column "Cities": 20 cells generated', {
    timeout: 60000,
  });
  await p.waitForTimeout(500);

  // The pristine sheet's empty column A was renamed, not supplemented: the
  // dialog's column list must read Cities, B, C — no fourth column.
  await p.click('button:has-text("AI column")');
  await p.waitForSelector('text=Available: Cities, B, C', { timeout: 10000 });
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
  await p.$eval('button.btn-primary', (el) => el.click());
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

// --- teardown & summary -----------------------------------------------------
await browser.close();
server.kill();
fs.rmSync(tmp, { recursive: true, force: true });

console.log('\n===== SUMMARY =====');
for (const [status, name] of results) console.log(status, '-', name);
const failures = results.filter(([s]) => s === 'FAIL').length;
console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECKS FAILED`);
process.exit(failures === 0 ? 0 : 1);
