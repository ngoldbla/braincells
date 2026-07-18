'use client';

import { forwardRef, useImperativeHandle, useRef, useState } from 'react';

const ACCEPT = '.csv,.tsv,.xlsx,.xls,.parquet,.pq';

/** Imperative handle: lets the hero's "Import a file" CTA open the same picker. */
export interface ImportDropzoneHandle {
  open: () => void;
}

export const ImportDropzone = forwardRef<
  ImportDropzoneHandle,
  { onFiles: (files: File[]) => void; busy: boolean }
>(function ImportDropzone({ onFiles, busy }, ref) {
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useImperativeHandle(ref, () => ({ open: () => inputRef.current?.click() }), []);

  return (
    <button
      className={`group w-full border-2 border-dashed p-10 text-left transition-colors ${
        dragging
          ? 'border-ink bg-accent-lime'
          : 'border-accent-cobalt bg-signature-cream hover:bg-signature-peach'
      } ${busy ? 'pointer-events-none opacity-60' : ''}`}
      onClick={() => inputRef.current?.click()}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        const files = Array.from(e.dataTransfer.files);
        if (files.length) onFiles(files);
      }}
    >
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT}
        multiple
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (files.length) onFiles(files);
        }}
      />
      <p className="text-[11px] font-medium uppercase tracking-[0.18em] text-ink/60">
        Import
      </p>
      <p className="mt-2 text-2xl font-normal tracking-[-0.01em] text-ink">
        {busy ? 'Importing…' : 'Drop a file, or click to choose'}
      </p>
      <p className="mt-1 text-sm tracking-[0.16px] text-ink/70">
        CSV, TSV, XLSX, or Parquet — parsed entirely in your browser.
      </p>
    </button>
  );
});
