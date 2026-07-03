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

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body className="min-h-screen antialiased">
        {children}
        {/* Overlay editor mount point required by Glide Data Grid */}
        <div id="portal" className="fixed top-0 left-0 z-[9999]" />
      </body>
    </html>
  );
}
