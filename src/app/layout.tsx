import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import './globals.css';

// Inter stands in for Airtable's licensed Haas Grotesk; weights stay at
// 400/500 — display type is never bolder than 500 in this system.
const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });

export const metadata: Metadata = {
  title: 'Brain Cells',
  description:
    'Free, open-source, local-first AI spreadsheet. Your data never leaves your browser.',
};

/**
 * Content Security Policy (see SECURITY.md). The OpenRouter key lives in
 * localStorage, so XSS here means key theft — the CSP confines scripts to
 * our origin and network access to the endpoints the app actually uses:
 * OpenRouter (completions), Google Gemini / Groq (optional bring-your-own
 * endpoints), extensions.duckdb.org (Parquet extension), and the hosts
 * on-device model assets download from once — Hugging Face's CDN for weights,
 * mlc-ai's GitHub raw for the WebLLM runtime libraries. The optional local
 * inference server (llama.cpp / Ollama / LM Studio) is limited to localhost.
 * Delivered as a meta tag because the static export must work on any host;
 * 'unsafe-inline' script-src is required by Next's inline RSC payload,
 * 'wasm-unsafe-eval' by DuckDB-WASM and WebLLM, and blob: workers by
 * DuckDB's worker boot. Deployments that load DuckDB from a CDN instead
 * (BRAINCELLS_DUCKDB_BUNDLES) must extend this policy and serve it as a
 * header.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "worker-src 'self' blob:",
  "connect-src 'self' https://openrouter.ai https://extensions.duckdb.org" +
    ' https://huggingface.co https://*.huggingface.co https://*.hf.co' +
    ' https://raw.githubusercontent.com' +
    // Optional bring-your-own free cloud endpoints (OpenAI-compatible).
    ' https://generativelanguage.googleapis.com https://api.groq.com' +
    // localhost/127.0.0.1: optional local inference server (llama.cpp,
    // LM Studio, Ollama) for models the browser can't run on-device.
    ' http://localhost:* http://127.0.0.1:*',
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <head>
        <meta httpEquiv="Content-Security-Policy" content={CSP} />
        {/* Native form controls and scrollbars follow the page's dark mode. */}
        <meta name="color-scheme" content="light dark" />
      </head>
      <body className="min-h-dvh antialiased">
        {children}
        {/* Overlay editor mount point required by Glide Data Grid */}
        <div id="portal" className="fixed top-0 left-0 z-[9999]" />
        {/* Vercel Web Analytics: cookieless page view counts */}
        <script dangerouslySetInnerHTML={{ __html: String.raw`window.va=window.va||function(){(window.vaq=window.vaq||[]).push(arguments)};window.va('beforeSend',function(e){var u=new URL(e.url);u.search='';u.hash='';return{type:e.type,url:u.toString()}});` }} />
        <script defer src="/_vercel/insights/script.js" />
      </body>
    </html>
  );
}
