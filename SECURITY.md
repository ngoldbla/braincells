# Security

## Reporting

Please report suspected vulnerabilities privately via GitHub's
[security advisories](https://github.com/ngoldbla/aisheets/security/advisories/new)
rather than public issues.

## Threat model

Brain Cells has no backend: every sheet, setting, and credential lives in the
user's browser. That removes whole classes of risk (there is no server to
breach, no multi-tenant isolation, no stored user data on our side) and
concentrates what remains in the client:

**The OpenRouter API key is the crown jewel** — and so are any optional
bring-your-own cloud endpoint keys (Google Gemini, Groq). They are stored in
`localStorage` (`braincells.openrouter.key`, `braincells.ai.cloud.*.key`), so
any script that executes in the app's origin can read them. Cross-site
scripting is therefore equivalent to key theft, and the codebase holds two
invariants to prevent it:

1. **All untrusted content renders as plain text.** Sheet data — including
   text produced by AI models, which is untrusted input like any other — is
   drawn onto the Glide Data Grid `<canvas>` or interpolated through React
   text nodes. Nothing user- or model-authored is ever passed to
   `dangerouslySetInnerHTML`, `innerHTML`, `eval`, or a markdown-to-HTML
   renderer. If rich rendering of cell content is ever added, it must be
   sanitized and reviewed against this section.
2. **A restrictive Content Security Policy** (meta tag in
   `src/app/layout.tsx`) confines script execution to the app's own origin
   and network access to the endpoints the app uses: `openrouter.ai`
   (inference, key exchange), `generativelanguage.googleapis.com` and
   `api.groq.com` (optional bring-your-own free cloud endpoints),
   `extensions.duckdb.org` (DuckDB's Parquet extension), localhost/127.0.0.1
   (optional local inference server), and — for on-device models — Hugging
   Face's CDN (`huggingface.co` / `*.hf.co`, model weights) plus
   `raw.githubusercontent.com` (mlc-ai's prebuilt WebLLM runtime
   libraries). Even a successful injection cannot exfiltrate to an
   attacker-controlled host through `fetch`/XHR/WebSocket.

Further properties worth knowing:

- **Key custody:** the key is created by OpenRouter's OAuth PKCE flow in the
  user's browser and never transits any Brain Cells infrastructure (none
  exists). Disconnecting deletes it locally; revocation happens on
  openrouter.ai.
- **OAuth CSRF:** the flow deliberately has no `state` parameter —
  OpenRouter's PKCE flow is not documented to echo one back. Login CSRF is
  instead mitigated by the one-shot verifier: the callback consumes the
  verifier stored by *this* browser's `startConnect`, and an
  attacker-injected authorization code cannot be exchanged against it (the
  code is bound to the attacker's own challenge).
- **What leaves the machine:** only prompts sent to the model provider the
  user explicitly connected or configured — for AI columns, that is the
  prompt template plus the referenced cell values of the rows being generated
  (and of any cells the user validated as examples). That provider is
  OpenRouter, a local server on their machine, a free Google Gemini / Groq
  key they pasted (stored only in this browser), or no one at all for
  on-device models (the one-time weight download is the only network traffic,
  and no sheet data rides on it). Nothing else is transmitted anywhere.
- **SQL injection:** sheet and column names are user-controlled and reach
  DuckDB SQL. They are escaped through `ident()`/`lit()`
  (`src/lib/duckdb/sql.ts`); cell values go through prepared statements.
  DuckDB-WASM runs entirely inside the browser sandbox with no filesystem
  access beyond OPFS, so the blast radius of a bypass is the user's own
  local data.
- **Supply chain:** the DuckDB-WASM runtime is served from the app's own
  origin (staged from the pinned npm package at build time), not a
  third-party CDN. Dependencies are pinned via `pnpm-lock.yaml`.
