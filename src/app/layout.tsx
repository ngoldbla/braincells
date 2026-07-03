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
 * our origin and network access to the two endpoints the app actually uses.
 * Delivered as a meta tag because the static export must work on any host;
 * 'unsafe-inline' script-src is required by Next's inline RSC payload,
 * 'wasm-unsafe-eval' by DuckDB-WASM, and blob: workers by its worker boot.
 * Deployments that load DuckDB from a CDN instead (BRAINCELLS_DUCKDB_BUNDLES)
 * must extend this policy and serve it as a header.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "worker-src 'self' blob:",
  "connect-src 'self' https://openrouter.ai https://extensions.duckdb.org",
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
      </head>
      <body className="min-h-screen antialiased">
        {children}
        {/* Overlay editor mount point required by Glide Data Grid */}
        <div id="portal" className="fixed top-0 left-0 z-[9999]" />
      </body>
    </html>
  );
}
