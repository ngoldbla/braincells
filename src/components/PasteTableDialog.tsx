'use client';

import { useState } from 'react';
import { clipboardTextToFile } from '@/lib/importText';
import { Modal } from './Modal';

/**
 * Paste a table copied from a spreadsheet or web page (TSV/CSV), name the
 * sheet, and hand the resulting File to the normal import pipeline.
 */
export function PasteTableDialog({
  onSubmit,
  onCancel,
}: {
  onSubmit: (file: File) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState('Pasted data');
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);

  return (
    <Modal title="Paste a table" onClose={onCancel}>
      <form
        className="mt-4 space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          try {
            const file = clipboardTextToFile(text, name);
            setError(null);
            onSubmit(file);
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          }
        }}
      >
        <label className="block">
          <span className="mb-1 block text-sm text-muted">Sheet name</span>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full rounded-sm border border-hairline bg-canvas px-3 py-2 text-sm text-ink focus:border-info-border focus:outline-none"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-sm text-muted">
            Paste rows copied from a spreadsheet or a table (tab- or comma-delimited)
          </span>
          <textarea
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (error) setError(null);
            }}
            rows={9}
            spellCheck={false}
            placeholder={'name\tscore\nalice\t1\nbob\t2'}
            className="w-full rounded-sm border border-hairline bg-canvas px-3 py-2 font-mono text-xs text-ink focus:border-info-border focus:outline-none"
          />
        </label>
        {error && (
          <p role="alert" className="text-sm font-medium text-signature-coral">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={!text.trim()}>
            Import table
          </button>
        </div>
      </form>
    </Modal>
  );
}
