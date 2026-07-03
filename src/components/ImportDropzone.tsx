'use client';

import { useRef, useState } from 'react';

const ACCEPT = '.csv,.tsv,.xlsx,.xls,.parquet,.pq';

export function ImportDropzone({
  onFiles,
  busy,
}: {
  onFiles: (files: File[]) => void;
  busy: boolean;
}) {
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <button
      className={`w-full rounded-xl border-2 border-dashed p-8 text-center transition-colors ${
        dragging
          ? 'border-emerald-500 bg-emerald-50'
          : 'border-stone-300 bg-white hover:border-stone-400'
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
      <p className="font-medium text-stone-700">
        {busy ? 'Importing…' : 'Drop a file here, or click to choose'}
      </p>
      <p className="mt-1 text-sm text-stone-500">
        CSV, TSV, XLSX, or Parquet — parsed entirely in your browser
      </p>
    </button>
  );
}
