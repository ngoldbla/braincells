/**
 * Minimal, dependency-free static file server for the desktop shell.
 *
 * The Next.js app is a pure static export (`output: 'export'`, `out/`). We serve
 * it over http://127.0.0.1:<ephemeral-port> — NOT file:// — because the app
 * relies on a real HTTP origin:
 *   - OpenRouter OAuth redirects back to `window.location.origin` and the PKCE
 *     verifier round-trips through sessionStorage (needs a stable http origin);
 *   - the export references assets by absolute paths (`/_next/...`);
 *   - the page CSP maps `'self'` to the serving origin.
 *
 * This mirrors how the e2e suite already exercises the product (it serves `out/`
 * over http://localhost and drives the full app), so no COOP/COEP headers are
 * set here: the app does not require cross-origin isolation, and adding those
 * headers would risk breaking worker/asset loads.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  // Required so DuckDB-WASM / WebLLM can streaming-compile the module.
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.arrow': 'application/octet-stream',
};

function contentType(filePath) {
  return MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

/**
 * Resolve a request pathname to a real file under `root`, honoring the
 * trailingSlash export layout (`/sheet/` -> `sheet/index.html`) and keeping the
 * resolved path inside `root` (path-traversal guard). Query/hash are ignored
 * for path resolution; the browser still keeps the full URL, so the OAuth
 * callback's `?code=` is preserved for the page's own parsing.
 */
function resolveFile(root, requestUrl) {
  let rel = requestUrl.split('?')[0].split('#')[0];
  try {
    rel = decodeURIComponent(rel);
  } catch {
    return null;
  }
  if (rel.endsWith('/')) rel += 'index.html';

  const abs = path.join(root, rel);
  const normalizedRoot = path.resolve(root);
  const resolved = path.resolve(abs);
  if (resolved !== normalizedRoot && !resolved.startsWith(normalizedRoot + path.sep)) {
    return null; // escaped the served root
  }

  if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
    const indexed = path.join(resolved, 'index.html');
    return fs.existsSync(indexed) ? indexed : null;
  }
  if (!fs.existsSync(resolved) && !path.extname(resolved)) {
    // Extensionless deep link (e.g. /connect/openrouter/callback) -> dir index.
    const indexed = path.join(resolved, 'index.html');
    if (fs.existsSync(indexed)) return indexed;
  }
  return fs.existsSync(resolved) && fs.statSync(resolved).isFile() ? resolved : null;
}

/**
 * Start the server on 127.0.0.1 with an OS-assigned free port.
 * Resolves to { server, port, origin }.
 */
function startStaticServer(root) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      // The website's page counting and its consent banner. Neither belongs in the
      // desktop app: nothing is counted here, so there is nothing to ask.
      const isWebsiteOnly = (req.url || '').split('?')[0] === '/consent.js';
      const file = isWebsiteOnly ? null : resolveFile(root, req.url || '/');
      if (!file) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': contentType(file),
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(file)
        .on('error', () => res.destroy())
        .pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, port, origin: `http://127.0.0.1:${port}` });
    });
  });
}

module.exports = { startStaticServer };
