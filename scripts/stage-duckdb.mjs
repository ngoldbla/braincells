/**
 * Stage the DuckDB-WASM runtime into public/ so the app serves it same-origin
 * instead of depending on jsDelivr at runtime (availability + supply-chain).
 * Runs automatically before `next dev` and `next build` (see package.json);
 * public/duckdb-dist/ is gitignored — node_modules is the source of truth.
 *
 * Both the eh (modern browsers) and mvp (fallback) bundles are staged to keep
 * duckdb.selectBundle()'s feature detection behavior; a visitor only ever
 * downloads one of them.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'node_modules', '@duckdb', 'duckdb-wasm', 'dist');
const DEST = path.join(ROOT, 'public', 'duckdb-dist');

const FILES = [
  'duckdb-mvp.wasm',
  'duckdb-eh.wasm',
  'duckdb-browser-mvp.worker.js',
  'duckdb-browser-eh.worker.js',
];

fs.mkdirSync(DEST, { recursive: true });
for (const f of FILES) {
  const src = path.join(SRC, f);
  const dest = path.join(DEST, f);
  // Skip unchanged files so repeated dev runs don't rewrite 70+ MB.
  const srcStat = fs.statSync(src);
  const destStat = fs.existsSync(dest) ? fs.statSync(dest) : null;
  if (destStat && destStat.size === srcStat.size && destStat.mtimeMs >= srcStat.mtimeMs) {
    continue;
  }
  fs.copyFileSync(src, dest);
}
console.log(`staged DuckDB-WASM runtime into ${path.relative(ROOT, DEST)}/`);
