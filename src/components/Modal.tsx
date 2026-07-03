'use client';

import { useEffect, useId, useRef, useState } from 'react';

/**
 * Small in-app modal primitives replacing window.prompt()/confirm(): styleable,
 * testable, and usable in embedded contexts where native dialogs are blocked.
 */
export function Modal({
  title,
  children,
  onClose,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Focus the first focusable control when the dialog opens.
  useEffect(() => {
    const first = panelRef.current?.querySelector<HTMLElement>(
      'input, button, [tabindex]',
    );
    first?.focus();
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        aria-label="Close dialog"
        className="absolute inset-0 cursor-default bg-ink/30"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative w-full max-w-md rounded-lg border border-hairline bg-canvas p-6 shadow-lg"
      >
        <h2 id={titleId} className="text-base font-medium text-ink">
          {title}
        </h2>
        {children}
      </div>
    </div>
  );
}

/** A prompt()-style dialog: one text field, submit + cancel. */
export function TextPromptDialog({
  title,
  label,
  initialValue = '',
  placeholder,
  submitLabel = 'Save',
  onSubmit,
  onCancel,
}: {
  title: string;
  label?: string;
  initialValue?: string;
  placeholder?: string;
  submitLabel?: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initialValue);
  return (
    <Modal title={title} onClose={onCancel}>
      <form
        className="mt-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim()) onSubmit(value.trim());
        }}
      >
        <label className="block">
          {label && <span className="mb-1 block text-sm text-muted">{label}</span>}
          <input
            type="text"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={placeholder}
            className="w-full rounded-sm border border-hairline bg-canvas px-3 py-2 text-sm text-ink focus:border-info-border focus:outline-none"
          />
        </label>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={!value.trim()}>
            {submitLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** A confirm()-style dialog for destructive actions. */
export function ConfirmDialog({
  title,
  message,
  confirmLabel = 'Delete',
  onConfirm,
  onCancel,
}: {
  title: string;
  message: string;
  confirmLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal title={title} onClose={onCancel}>
      <p className="mt-2 text-sm text-body">{message}</p>
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className="btn-secondary" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn-primary bg-signature-coral"
          onClick={onConfirm}
        >
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
