import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Brain Cells',
  description:
    'Free, open-source, local-first AI spreadsheet. Your data never leaves your browser.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">
        {children}
        {/* Overlay editor mount point required by Glide Data Grid */}
        <div id="portal" className="fixed top-0 left-0 z-[9999]" />
      </body>
    </html>
  );
}
