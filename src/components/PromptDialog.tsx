'use client';

import { useEffect, useState } from 'react';
import { buildPromptPreview, type PromptPreview } from '@/lib/ai/promptPreview';
import { Modal } from './Modal';

/**
 * Read-only view of what the model receives for one AI column cell:
 * the system message, the user prompt with that row's values substituted,
 * and any validated few-shot examples.
 */
export function PromptDialog({
  sheetId,
  column,
  rowId,
  onClose,
}: {
  sheetId: string;
  column: string;
  rowId: number;
  onClose: () => void;
}) {
  const [preview, setPreview] = useState<PromptPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let stale = false;
    buildPromptPreview({ sheetId, column, rowId })
      .then((result) => {
        if (!stale) setPreview(result);
      })
      .catch((err) => {
        if (!stale) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      stale = true;
    };
  }, [sheetId, column, rowId]);

  const copy = async () => {
    if (!preview) return;
    try {
      await navigator.clipboard.writeText(preview.prompt);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard can be blocked by permissions; the prompt is already visible.
    }
  };

  return (
    <Modal title={`Prompt for "${column}" — row ${rowId + 1}`} onClose={onClose} wide>
      {error ? (
        <p role="alert" className="mt-3 text-sm font-medium text-signature-coral">
          {error}
        </p>
      ) : !preview ? (
        <p className="mt-3 text-sm text-muted">Loading prompt…</p>
      ) : (
        <div className="mt-3 space-y-3">
          <p className="text-xs text-muted">
            {preview.kind === 'list'
              ? 'List-style column: the model is asked for one fresh value per row, avoiding values already in the column.'
              : `What the model receives for row ${rowId + 1}${
                  preview.exampleCount
                    ? `, including ${preview.exampleCount} validated example${
                        preview.exampleCount === 1 ? '' : 's'
                      }`
                    : ''
                }.`}
          </p>
          <div>
            <p className="mb-1 text-xs font-medium uppercase tracking-wider text-muted">
              System
            </p>
            <pre className="whitespace-pre-wrap break-words rounded-sm border border-hairline bg-surface-soft p-3 font-mono text-xs text-ink">
              {preview.system}
            </pre>
          </div>
          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <p className="text-xs font-medium uppercase tracking-wider text-muted">
                User prompt
              </p>
              <button type="button" className="btn-inline text-xs" onClick={copy}>
                {copied ? 'Copied' : 'Copy prompt'}
              </button>
            </div>
            <pre className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded-sm border border-hairline bg-surface-soft p-3 font-mono text-xs text-ink">
              {preview.prompt}
            </pre>
          </div>
          <div className="flex justify-end">
            <button type="button" className="btn-secondary" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
