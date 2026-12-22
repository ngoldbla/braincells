/**
 * Regenerate the README screenshots in docs/screenshots/ from the built app.
 * Same staging approach as verify.mjs; run `pnpm build` first.
 *
 * Usage:  pnpm build && node e2e/screenshots.mjs
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'out');
const SHOTS = path.join(ROOT, 'docs', 'screenshots');
const CACHE = path.join(ROOT, 'e2e', '.cache');
const PORT = 4174;
const BASE = `http://localhost:${PORT}`;
const DUCKDB_LIB_VERSION = 'v1.4.3';

// Stage the Parquet extension same-origin (needed by the import path).
const extName = 'parquet.duckdb_extension.wasm';
const extCached = path.join(CACHE, extName);
if (!fs.existsSync(extCached)) {
  fs.mkdirSync(CACHE, { recursive: true });
  execFileSync('curl', [
    '-fsSL',
    '-o',
    extCached,
    `https://extensions.duckdb.org/${DUCKDB_LIB_VERSION}/wasm_eh/${extName}`,
  ]);
}
const extDir = path.join(OUT, 'extensions', DUCKDB_LIB_VERSION, 'wasm_eh');
fs.mkdirSync(extDir, { recursive: true });
fs.copyFileSync(extCached, path.join(extDir, extName));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'braincells-shots-'));
const csvPath = path.join(tmp, 'customer-feedback.csv');
{
  const comments = [
    'Love the new dashboard, so much faster than before',
    'Checkout kept failing on mobile until I cleared cookies',
    'Support resolved my billing issue in under an hour',
    'The export button is impossible to find',
    'Great value for the price, renewing for another year',
  ];
  const lines = ['id,comment,plan,mrr'];
  for (let i = 0; i < 100000; i++) {
    lines.push(
      `${i + 1},"${comments[i % comments.length]}",${['starter', 'pro', 'team'][i % 3]},${
        [29, 79, 249][i % 3]
      }`,
    );
  }
  fs.writeFileSync(csvPath, `${lines.join('\n')}\n`);
}

const server = spawn(
  process.execPath,
  [path.join(ROOT, 'node_modules', 'serve', 'build', 'main.js'), OUT, '-l', String(PORT)],
  { cwd: ROOT, stdio: 'ignore' },
);
await new Promise((resolve, reject) => {
  const started = Date.now();
  const poll = async () => {
    try {
      if ((await fetch(BASE)).ok) return resolve(undefined);
    } catch {}
    if (Date.now() - started > 30000) return reject(new Error('serve did not start'));
    setTimeout(poll, 300);
  };
  poll();
});

const browser = await chromium.launch({
  executablePath: process.env.E2E_CHROMIUM || undefined,
});
const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
await page.addInitScript(() => {
  globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO = `${location.origin}/extensions`;
  try {
    localStorage.setItem('braincells.guide.v1', 'seen');
    localStorage.setItem(
      'site-consent',
      JSON.stringify({ v: 1, analytics: false, at: Date.now() }),
    );
  } catch {}
});

fs.mkdirSync(SHOTS, { recursive: true });

// 1. Landing page (first visit): hero, live app screenshot, and examples.
await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
await page.waitForSelector('text=No sheets yet', { timeout: 60000 });
await page.waitForTimeout(500);
await page.screenshot({ path: path.join(SHOTS, 'home-empty.png') });
console.log('home-empty.png');

// 2. The grid with 100k rows imported (imports open the sheet directly).
await page.locator('input[type=file][accept*=".csv"]').setInputFiles(csvPath);
await page.waitForSelector('canvas', { timeout: 120000 });
await page.waitForTimeout(2000);
await page.screenshot({ path: path.join(SHOTS, 'sheet-grid.png') });
console.log('sheet-grid.png');

// 3. Workspace with the imported sheet + OpenRouter connection card.
await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
await page.waitForSelector('a[href^="/sheet/"]:has-text("customer-feedback")', {
  timeout: 60000,
});
await page.locator('#your-sheets').scrollIntoViewIfNeeded();
await page.evaluate(() => window.scrollBy(0, -90));
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(SHOTS, 'home-populated.png') });
console.log('home-populated.png');

await browser.close();
server.kill();
fs.rmSync(tmp, { recursive: true, force: true });
