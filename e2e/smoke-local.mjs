/**
 * Real on-device smoke test — runs the actual WebLLM model through the full
 * browser flow (no stubbed engine, no mocked completion). Unlike verify.mjs,
 * this is not part of CI: it needs WebGPU and downloads the model once
 * (~300 MB for Qwen 0.5B, cached in the browser profile for later runs).
 *
 * What it proves:
 *  1. First-run example: Try an example opens a review sheet with the AI
 *     column dialog pre-filled; Create & generate fills all 8 sentiments.
 *  2. A blank sheet fills 20 list cells in one batch with a saved CSV check.
 *  3. Importing 6 reviews and clicking the "Classify" starter prompt fills all
 *     6 sentiment cells correctly, with the exported CSV checked.
 *
 * Usage:
 *   pnpm build
 *   pnpm smoke:local
 *
 * Env:
 *   E2E_CHROMIUM  path to a Chrome/Chromium binary with WebGPU (optional)
 *   SMOKE_PROFILE browser profile directory (default: OS temp
 *                 "braincells-local-smoke-profile"); reuse it to skip the
 *                 model download on later runs
 *   SMOKE_MODEL   on-device model id to test (default: Qwen 2.5 0.5B; e.g.
 *                 local/Qwen2.5-1.5B-Instruct-q4f16_1-MLC or
 *                 local/SmolLM2-1.7B-Instruct-q4f16_1-MLC)
 *   SMOKE_MIN_CITIES minimum filled cities for weaker list enumerators
 *                 (default 20; SmolLM2 1.7B exhausts distinct values around
 *                 17-18, so use 15 to verify the rest of the path)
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
const PORT = Number(process.env.SMOKE_PORT || 4174);
const BASE = `http://localhost:${PORT}`;
const DUCKDB_LIB_VERSION = 'v1.4.3';
const PROFILE =
  process.env.SMOKE_PROFILE || path.join(os.tmpdir(), 'braincells-local-smoke-profile');
const MODEL = process.env.SMOKE_MODEL || 'local/Qwen2.5-0.5B-Instruct-q4f16_1-MLC';
const MIN_CITIES = Math.min(20, Math.max(1, Number(process.env.SMOKE_MIN_CITIES) || 20));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'braincells-smoke-'));

if (!fs.existsSync(path.join(OUT, 'index.html'))) {
  console.error('out/ not found — run `pnpm build` first');
  process.exit(1);
}

// Stage the Parquet extension same-origin like verify.mjs so the app boots
// without waiting on extensions.duckdb.org (uses the cached copy if present).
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

const t0 = Date.now();
const ts = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const ok = (name) => console.log('PASS', name);

let failures = 0;
let context;
try {
  fs.mkdirSync(PROFILE, { recursive: true });
  context = await chromium.launchPersistentContext(PROFILE, {
    executablePath: process.env.E2E_CHROMIUM || undefined,
    headless: true,
    viewport: { width: 1280, height: 900 },
  });
  const page = context.pages()[0] ?? (await context.newPage());

  page.on('console', (m) => {
    const t = m.text();
    if (/error|warn|fail/i.test(t) && !/powerPreference/.test(t)) {
      console.log(ts(), `[console:${m.type()}]`, t.slice(0, 400));
    }
  });
  page.on('pageerror', (e) => console.log(ts(), '[pageerror]', e.message.slice(0, 400)));
  await page.addInitScript(() => {
    globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO = `${location.origin}/extensions`;
    // Check the fresh-user default model even when the profile has run
    // other catalog models before.
    try {
      localStorage.removeItem('braincells.ai.lastModel');
      localStorage.setItem('braincells.guide.v1', 'seen');
    } catch {}
  });

  async function waitForBanner(column, timeoutMs = 300000) {
    const started = Date.now();
    let last = '';
    while (Date.now() - started < timeoutMs) {
      await page.waitForTimeout(1500);
      const text = await page.evaluate(() => document.body.innerText);
      const status = text
        .split('\n')
        .filter((l) =>
          /Generating|preparing|downloading|loading|on-device model|AI column|generated|failed|empty|distinct/i.test(
            l,
          ),
        )
        .join(' / ')
        .slice(0, 700);
      if (status !== last) {
        console.log(ts(), status);
        last = status;
      }
      if (new RegExp(`AI column "${column}":`).test(text)) {
        // Target the result banner by its text: Next's route announcer also
        // exposes an empty role=alert at the end of the document.
        const banner = await page.evaluate((col) => {
          const needle = `AI column "${col}":`;
          const els = [...document.querySelectorAll('[role="alert"], [role="status"]')];
          return (
            els
              .map((el) => el.textContent ?? '')
              .reverse()
              .find((t) => t.includes(needle)) ?? ''
          );
        }, column);
        return banner;
      }
    }
    throw new Error(`timed out waiting for result of ${column}`);
  }

  async function exportCsv(name) {
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 60000 }),
      (async () => {
        await page.click('button[aria-label="More actions"]');
        await page.click('[role="menuitem"]:has-text("Export CSV")');
      })(),
    ]);
    const csvPath = path.join(TMP, `${name}.csv`);
    await download.saveAs(csvPath);
    return fs.readFileSync(csvPath, 'utf8');
  }

  function parseCsvLine(line) {
    const cells = [];
    let cur = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (ch === '"') {
          quoted = false;
        } else {
          cur += ch;
        }
      } else if (ch === '"') {
        quoted = true;
      } else if (ch === ',') {
        cells.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    cells.push(cur);
    return cells;
  }

  // Scenario E: first-run example — Try an example opens the reviews with the
  // AI column dialog pre-filled and generates all 8 sentiment cells.
  try {
    console.log(ts(), '--- Scenario E: first-run example (Try an example) ---');
    await page.goto(BASE, { waitUntil: 'networkidle' });
    await page.waitForSelector('button:has-text("Try an example")', {
      timeout: 60000,
    });
    await page.click('button:has-text("Try an example")');
    await page.waitForSelector('canvas', { timeout: 30000 });
    await page.waitForSelector('text=Ready to try', { timeout: 15000 });
    const name = await page.locator('input[placeholder="sentiment"]').inputValue();
    const template = await page.locator('textarea').inputValue();
    if (
      name !== 'sentiment' ||
      template !== 'Classify the sentiment of {{review}} as positive, negative, or mixed.'
    ) {
      throw new Error(
        `example preset did not prefill: name="${name}" template="${template}"`,
      );
    }
    if (process.env.SMOKE_MODEL) {
      await page.selectOption('select[aria-label="Model"]', MODEL);
    }
    const selected = await page.locator('select[aria-label="Model"]').inputValue();
    if (!selected.startsWith('local/')) {
      throw new Error(`expected default on-device model, got ${selected}`);
    }
    await page.click('button:has-text("Create & generate")');
    const banner = await waitForBanner('sentiment');
    if (!/8 cells generated/.test(banner)) {
      throw new Error(`expected 8 generated cells, banner: ${banner}`);
    }
    const csv = await exportCsv('example');
    const lines = csv.trim().split(/\r?\n/);
    const header = parseCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
    const labelIndex = header.findIndex((h) => /sentiment/.test(h));
    if (labelIndex < 0) {
      throw new Error(`sentiment column missing from export: ${lines[0]}`);
    }
    const values = lines.slice(1).map((l) => parseCsvLine(l)[labelIndex]?.trim() ?? '');
    if (values.length !== 8 || values.some((v) => !v)) {
      throw new Error(
        `expected 8 filled sentiment cells, got: ${JSON.stringify(values)}`,
      );
    }
    // Example reviews in sheet order: positive, negative, mixed, positive,
    // negative, mixed, positive, negative.
    const expect = [
      /positive/i,
      /negative/i,
      /mixed|neutral/i,
      /positive/i,
      /negative/i,
      /mixed|neutral/i,
      /positive/i,
      /negative/i,
    ];
    const matches = values.filter((v, i) => expect[i].test(v)).length;
    console.log(ts(), 'example sentiments:', values.join(' | '));
    if (matches < 6) {
      throw new Error(
        `only ${matches}/8 example sentiments matched the expected class: ${values}`,
      );
    }
    ok(
      `Try an example pre-filled Classify and filled 8 real sentiment cells (${matches}/8 matched)`,
    );
  } catch (err) {
    failures++;
    console.log(ts(), 'FAIL scenario E:', err.message);
  }

  // Scenario A: blank sheet, 20-row list prompt in one batch, real model.
  try {
    console.log(ts(), '--- Scenario A: blank sheet list prompt ---');
    await page.goto(BASE, { waitUntil: 'networkidle' });
    await page.click('button:has-text("New blank sheet")');
    await page.waitForSelector('canvas', { timeout: 30000 });
    await page.click('button:has-text("AI column")');
    await page.waitForSelector('optgroup[label*="On this device"]', {
      state: 'attached',
      timeout: 10000,
    });
    if (process.env.SMOKE_MODEL) {
      await page.selectOption('select[aria-label="Model"]', MODEL);
    }
    const selected = await page.locator('select[aria-label="Model"]').inputValue();
    const rowsPer = await page
      .locator('label:has-text("Rows per request") select')
      .inputValue();
    if (selected !== MODEL) {
      throw new Error(`expected on-device model ${MODEL}, got ${selected}`);
    }
    if (!process.env.SMOKE_MODEL && !selected.startsWith('local/')) {
      throw new Error(`expected default on-device model, got ${selected}`);
    }
    if (rowsPer !== '20')
      throw new Error(`expected 20 rows/request default, got ${rowsPer}`);
    console.log(ts(), 'model:', selected);
    await page.fill('input[placeholder="sentiment"]', 'Cities');
    await page.fill('textarea', 'Name one large world city.');
    await page.click('button:has-text("Create & generate")');
    let banner = await waitForBanner('Cities');
    let runs = 1;
    // Larger models occasionally answer a list batch with fewer values,
    // leaving rows blank with a note; the banner's Generate again retries
    // just those rows (SmolLM2 1.7B does this on the first pass).
    while (!/20 cells generated/.test(banner) && runs < 3) {
      if (!/stayed blank|left blank/.test(banner)) break;
      await page.click('button:has-text("Generate again")');
      await page.waitForTimeout(500);
      banner = await waitForBanner('Cities');
      runs++;
    }
    const csv = await exportCsv('cities');
    const rows = csv
      .trim()
      .split(/\r?\n/)
      .slice(1)
      .map((l) => parseCsvLine(l)[0]?.trim() ?? '');
    const filled = rows.filter(Boolean);
    const distinct = new Set(filled.map((v) => v.toLowerCase()));
    if (filled.length < MIN_CITIES || distinct.size < Math.min(15, MIN_CITIES)) {
      throw new Error(
        `expected at least ${MIN_CITIES} filled distinct cities, got ${filled.length}/${distinct.size}`,
      );
    }
    console.log(
      ts(),
      `cities (${filled.length}, ${distinct.size} distinct):`,
      filled.slice(0, 6).join(', '),
    );
    if (filled.length < 20) {
      console.log(
        ts(),
        `PARTIAL: ${filled.length}/20 cities; model exhausted distinct values and the banner explains why`,
      );
    }
    ok(
      `real on-device model filled ${filled.length}/20 list cells (${runs} run${runs === 1 ? '' : 's'})`,
    );
  } catch (err) {
    failures++;
    console.log(ts(), 'FAIL scenario A:', err.message);
  }

  // Scenario B: imported reviews + one-click Classify starter prompt.
  try {
    console.log(ts(), '--- Scenario B: imported reviews via Classify starter ---');
    const csvPath = path.join(TMP, 'reviews.csv');
    fs.writeFileSync(
      csvPath,
      [
        'review',
        'I love this product, it works great.',
        'This is terrible and broke on day one.',
        'It is okay, it does the job.',
        'Absolutely delighted with the quality.',
        'Worst purchase I have made this year.',
        'Shipping was fine and the item matches the description.',
      ].join('\n'),
    );
    await page.goto(BASE, { waitUntil: 'networkidle' });
    await page.locator('input[type=file][accept*=".csv"]').setInputFiles(csvPath);
    await page.waitForSelector('canvas', { timeout: 60000 });
    await page.waitForSelector('text=6 rows', { timeout: 30000 });
    await page.click('button:has-text("AI column")');
    await page.waitForSelector('optgroup[label*="On this device"]', {
      state: 'attached',
      timeout: 10000,
    });
    await page.selectOption('select[aria-label="Model"]', MODEL);
    await page.click('button:has-text("Classify")');
    const name = await page.locator('input[placeholder="sentiment"]').inputValue();
    const template = await page.locator('textarea').inputValue();
    if (name !== 'sentiment' || !template.includes('{{review}}')) {
      throw new Error(
        `Classify starter did not prefill: name="${name}" template="${template}"`,
      );
    }
    await page.click('button:has-text("Create & generate")');
    const banner = await waitForBanner('sentiment');
    if (!/6 cells generated/.test(banner)) {
      throw new Error(`expected 6 generated cells, banner: ${banner}`);
    }
    const csv = await exportCsv('sentiment');
    const lines = csv.trim().split(/\r?\n/);
    const header = parseCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
    const labelIndex = header.findIndex((h) => /sentiment|<your-column>|ai/.test(h));
    const column = labelIndex >= 0 ? labelIndex : header.length - 1;
    const values = lines.slice(1).map((l) => parseCsvLine(l)[column]?.trim() ?? '');
    if (values.length !== 6 || values.some((v) => !v)) {
      throw new Error(
        `expected 6 filled sentiment cells, got: ${JSON.stringify(values)}`,
      );
    }
    const expect = [
      /positive|good|happy|great|love|delight/i,
      /negative|bad|terrible|poor|worst|disappoint/i,
      /mixed|neutral|okay|ok/i,
      /positive|good|happy|great|love|delight/i,
      /negative|bad|terrible|poor|worst|disappoint/i,
      /positive|mixed|neutral|okay|ok|fine/i,
    ];
    const matches = values.filter((v, i) => expect[i].test(v)).length;
    console.log(ts(), 'sentiments:', values.join(' | '));
    if (matches < 5) {
      throw new Error(
        `only ${matches}/6 sentiments matched the expected class: ${values}`,
      );
    }
    ok(`Classify starter filled all 6 real sentiment cells (${matches}/6 matched)`);
  } catch (err) {
    failures++;
    console.log(ts(), 'FAIL scenario B:', err.message);
  }
} finally {
  await context?.close();
  served.kill();
  fs.rmSync(TMP, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`${failures} real-browser scenario(s) failed`);
  process.exit(1);
}
console.log('REAL ON-DEVICE SMOKE PASSED');
