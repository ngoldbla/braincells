'use client';

import { useState } from 'react';
import { GUIDE_STEPS, markGuideSeen } from '@/lib/guide';
import { Modal } from './Modal';

function StepVisual({ id }: { id: (typeof GUIDE_STEPS)[number]['id'] }) {
  if (id === 'reads-rows') {
    return (
      <div
        aria-hidden
        className="overflow-hidden border border-hairline bg-surface-soft/50"
      >
        <div className="grid grid-cols-[1.6fr_1fr] border-b border-hairline bg-surface-soft text-[11px] font-medium uppercase tracking-[0.14em] text-muted">
          <span className="px-3 py-1.5">review</span>
          <span className="border-l border-hairline px-3 py-1.5">✨ sentiment</span>
        </div>
        <div className="grid grid-cols-[1.6fr_1fr] border-b border-hairline text-sm text-ink">
          <span className="truncate px-3 py-2">Fast shipping, love it!</span>
          <span className="border-l border-hairline px-3 py-2 font-medium text-signature-forest">
            positive
          </span>
        </div>
        <div className="grid grid-cols-[1.6fr_1fr] text-sm text-ink">
          <span className="truncate px-3 py-2">Stopped charging after two days</span>
          <span className="border-l border-hairline px-3 py-2 font-medium text-signature-coral">
            negative
          </span>
        </div>
      </div>
    );
  }
  if (id === 'references') {
    return (
      <div aria-hidden className="space-y-2">
        <div className="border border-hairline bg-surface-soft/50 px-3 py-2 font-mono text-xs leading-relaxed text-ink">
          {'Classify the sentiment of '}
          <span className="bg-accent-sunshine/60 px-1 font-medium text-ink">
            {'{{review}}'}
          </span>
          {' as positive, negative, or mixed.'}
        </div>
        <p className="text-xs text-muted">
          {
            'Each row substitutes its own value: {{review}} becomes that customer’s review.'
          }
        </p>
      </div>
    );
  }
  if (id === 'no-source') {
    return (
      <div aria-hidden className="space-y-2">
        <div className="border border-hairline bg-surface-soft/50 px-3 py-2 font-mono text-xs text-ink">
          Name one large world city.
        </div>
        <div className="grid grid-cols-3 gap-px border border-hairline bg-hairline text-center text-sm font-medium text-ink">
          <span className="bg-canvas px-2 py-1.5">Tokyo</span>
          <span className="bg-canvas px-2 py-1.5">Lima</span>
          <span className="bg-canvas px-2 py-1.5">Cairo</span>
        </div>
        <p className="text-xs text-muted">
          {
            'No {{column}} reference — one distinct value per row from the model’s knowledge.'
          }
        </p>
      </div>
    );
  }
  return (
    <div
      aria-hidden
      className="grid gap-px border border-hairline bg-hairline text-xs sm:grid-cols-3"
    >
      <div className="bg-canvas p-3">
        <p className="font-medium text-ink">On this device</p>
        <p className="mt-1 text-muted">
          Downloads once into this browser (~0.3 GB, temporary cache). No key.
        </p>
      </div>
      <div className="bg-canvas p-3">
        <p className="font-medium text-ink">OpenRouter</p>
        <p className="mt-1 text-muted">
          Free cloud models with a connected account. No download.
        </p>
      </div>
      <div className="bg-canvas p-3">
        <p className="font-medium text-ink">Your endpoint</p>
        <p className="mt-1 text-muted">
          Ollama / LM Studio (auto-detected), or a free Gemini or Groq API key.
        </p>
      </div>
    </div>
  );
}

export function GuidedTour({ onClose }: { onClose: () => void }) {
  const [index, setIndex] = useState(0);
  const total = GUIDE_STEPS.length;
  const step = GUIDE_STEPS[index] ?? GUIDE_STEPS[0];
  if (!step) return null;

  const finish = () => {
    markGuideSeen();
    onClose();
  };

  return (
    <Modal title="How Brain Cells works" onClose={finish} wide>
      <div className="mt-4">
        <p className="text-[11px] font-medium uppercase tracking-[0.22em] text-muted">
          Quick guide · {index + 1} of {total}
        </p>
        <div className="mt-3">
          <StepVisual id={step.id} />
        </div>
        <h3 className="mt-4 text-lg font-medium tracking-[-0.01em] text-ink">
          {step.title}
        </h3>
        <p className="mt-2 text-sm leading-relaxed text-body">{step.body}</p>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {index > 0 && (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setIndex((i) => Math.max(0, i - 1))}
              >
                Back
              </button>
            )}
            {index < total - 1 ? (
              <button
                type="button"
                className="btn-primary px-4 py-2 text-sm"
                onClick={() => setIndex((i) => Math.min(total - 1, i + 1))}
              >
                Next
              </button>
            ) : (
              <button
                type="button"
                className="btn-primary px-4 py-2 text-sm"
                onClick={finish}
              >
                Got it — show my sheet
              </button>
            )}
          </div>
          <button
            type="button"
            className="text-sm text-muted underline active:text-ink"
            onClick={finish}
          >
            Skip guide
          </button>
        </div>

        <div className="mt-4 flex gap-1.5" aria-hidden>
          {GUIDE_STEPS.map((s, i) => (
            <span
              key={s.id}
              className={`h-1.5 w-7 ${i === index ? 'bg-accent-cobalt' : 'bg-hairline'}`}
            />
          ))}
        </div>
      </div>
    </Modal>
  );
}
