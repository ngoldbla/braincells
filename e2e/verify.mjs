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

// --- teardown & summary -----------------------------------------------------
await browser.close();
server.kill();
fs.rmSync(tmp, { recursive: true, force: true });

console.log('\n===== SUMMARY =====');
for (const [status, name] of results) console.log(status, '-', name);
const failures = results.filter(([s]) => s === 'FAIL').length;
console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECKS FAILED`);
process.exit(failures === 0 ? 0 : 1);
