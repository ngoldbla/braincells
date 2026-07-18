# Deploying Brain Cells (static web)

Brain Cells is a **pure static export** (`next.config.ts` sets `output: 'export'`).
`pnpm build` emits a self-contained `out/` directory — no server, no functions,
no environment variables. It runs on any static host, and once it has an HTTPS
URL you can open it in **Safari on an iPhone** (see the mobile note below).

## What the host must do

1. **Install with pnpm** (a `pnpm-lock.yaml` is committed — both hosts autodetect it).
2. **Run `pnpm build`, not `next build`.** The `prebuild` lifecycle hook stages
   ~72 MB of DuckDB-WASM runtime into `public/duckdb-dist/`
   (`scripts/stage-duckdb.mjs`). A bare `next build` skips it and the app can't
   open a sheet. This is the single most common way a deploy breaks.
3. **Publish the `out/` directory.**
4. **Node 20+.** Pinned to 22 via `.node-version` (honored by both hosts).

No special HTTP headers are required: the Content-Security-Policy ships as a
`<meta>` tag in the HTML, and the app does **not** use `SharedArrayBuffer`, so
no cross-origin-isolation (COOP/COEP) headers are needed. The build fetches the
Inter font from Google Fonts **at build time** (self-hosted in the output
afterward), so the build environment needs outbound network — every managed CI
has it; a fully air-gapped builder would not.

---

## Vercel

`vercel.json` is committed and pins the two settings that matter:

```json
{ "buildCommand": "pnpm build", "outputDirectory": "out", "framework": null }
```

`framework: null` deploys `out/` as plain static files (no Next.js serverless
layer, which this app doesn't use). Steps:

1. https://vercel.com/new → **Import** `ngoldbla/braincells`.
2. Leave everything at the defaults — `vercel.json` already supplies the build
   command and output directory. Do **not** override the Build Command in the UI.
3. **Deploy.** You get `https://<project>.vercel.app`; every push to a branch
   gets its own preview URL.

CLI alternative:

```bash
npm i -g vercel
vercel        # first run links the project; follow prompts
vercel --prod # promote to the production URL
```

---

## Cloudflare Pages (alternative)

Not used today — Vercel is the chosen host — but the same static export works:

1. Cloudflare dashboard → **Workers & Pages** → **Create** → **Pages** →
   **Connect to Git** → pick `ngoldbla/braincells`.
2. Build settings: **Framework preset** None, **Build command** `pnpm build`,
   **Build output directory** `out`. Node comes from `.node-version`.
3. **Save and Deploy** → `https://<project>.pages.dev`.

If you want long-cache headers for the WASM/hashed assets on Cloudflare, set
them in the dashboard (Rules → Headers) rather than committing a `_headers`
file — a committed `_headers` would also get bundled into the desktop app's
`out/` (harmless, but pointless cruft in the installer).

---

## This does not touch the desktop (Electron) build

The web deploy and the desktop installers share only the `out/` static export;
the hosting configs stay out of the packaged app:

- **`electron-builder.yml`** bundles only `electron/**` + `package.json` into
  the app, and ships `out/` via `extraResources`. `vercel.json` and
  `.node-version` are at the repo root and are **never** packaged.
- **`.github/workflows/release.yml`** (the desktop installer pipeline) hardcodes
  `node-version: 22` in `setup-node` and does not read `.node-version`, so that
  file cannot shift the release Node version. It happens to match anyway.
- Nothing here changes `pnpm build`, `electron/`, entitlements, signing, or the
  MAS/TestFlight path. Adding a Vercel deployment and cutting a desktop release
  are fully independent.

---

## Opening it on an iPhone

Once you have the HTTPS URL, open it in Safari on the phone. What works there:

- **Import / edit / export** (CSV, TSV, XLSX, Parquet) and local persistence —
  all client-side, fully functional.
- **AI columns via OpenRouter free models** — this is the realistic phone path;
  it's just HTTPS calls to `openrouter.ai` with your key.

What does **not** work on a phone, by design:

- **On-device WebLLM models** need WebGPU (Safari on iOS 26; experimental on
  iOS 18) *and* a 0.5–1.8 GB weight download plus a lot of RAM — impractical.
- **Local server models** (llama.cpp / LM Studio / Ollama) are reached at
  `http://localhost:8080`, which on a phone points at the phone itself, not your
  computer. The CSP only allows `localhost`/`127.0.0.1` for this, so it's a
  desktop-only path.

Tip: in Safari, **Share → Add to Home Screen** installs it as a standalone
web app with its own icon.
