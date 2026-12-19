'use client';

import Image from 'next/image';
import { useState } from 'react';
import {
  EXAMPLE_TEMPLATES,
  type ExampleAccent,
  type ExampleTemplate,
} from '@/lib/exampleTemplates';

const ACCENT_BG: Record<ExampleAccent, string> = {
  cobalt: 'bg-accent-cobalt',
  tangerine: 'bg-accent-tangerine',
  lime: 'bg-accent-lime',
  magenta: 'bg-accent-magenta',
};

const STARTER_LABEL: Record<ExampleTemplate['starterId'], string> = {
  classify: 'Classify',
  summarize: 'Summarize',
  extract: 'Extract',
  translate: 'Translate',
};

/** Extra prompt recipes for the "Steal these prompts" list. */
const PROMPT_IDEAS: { goal: string; prompt: string }[] = [
  {
    goal: 'Classify',
    prompt: 'Classify the urgency of {{details}} as low, medium, or high.',
  },
  {
    goal: 'Summarize',
    prompt: 'Summarize {{ticket}} in one short sentence.',
  },
  {
    goal: 'Extract',
    prompt: 'Extract the action items from {{notes}} as a short list.',
  },
  {
    goal: 'Write',
    prompt: 'Write a one-sentence sales opener for {{company}} using {{notes}}.',
  },
  {
    goal: 'Translate',
    prompt: 'Translate {{description}} into French.',
  },
  {
    goal: 'Brainstorm',
    prompt: 'Suggest three product names for a product described by {{description}}.',
  },
  {
    goal: 'Rewrite',
    prompt: 'Rewrite {{feedback}} as one clear, polite sentence.',
  },
  {
    goal: 'Reason',
    prompt: 'Explain in one sentence why {{customer}} might churn based on {{notes}}.',
  },
];

/**
 * Home-page showcase: four real sheets in the actual app (captured
 * screenshots) that open in one click with a ready-to-run prompt, plus a
 * copyable list of prompt ideas so new users can imagine uses for their own
 * tables.
 */
export function HomeShowcase({
  busy,
  onTry,
}: {
  busy: string | null;
  onTry: (template: ExampleTemplate) => void;
}) {
  return (
    <>
      <section
        aria-labelledby="examples-heading"
        className="border-t-2 border-ink bg-surface-soft/40"
      >
        <div className="mx-auto max-w-6xl px-6 py-20">
          <div className="max-w-3xl">
            <h2
              id="examples-heading"
              className="text-[clamp(34px,5vw,60px)] leading-[1.04] font-light tracking-[-0.02em] text-ink"
            >
              Four tables, four one-click columns.
            </h2>
            <p className="mt-5 max-w-2xl text-lg leading-relaxed tracking-[0.16px] text-body">
              Every picture below is the real app running one of these example sheets.
              Open one, click{' '}
              <span className="font-medium text-ink">Create &amp; generate</span>, and a
              whole column fills in. Then swap in your own rows and change the prompt.
            </p>
          </div>

          <div className="mt-14 space-y-20">
            {EXAMPLE_TEMPLATES.map((tpl, index) => {
              const figureFirst = index % 2 === 0;
              return (
                <article
                  key={tpl.id}
                  data-example-section={tpl.id}
                  className="grid items-center gap-8 md:grid-cols-12 md:gap-10"
                >
                  <figure
                    className={`border-2 border-ink bg-canvas md:col-span-7 ${
                      figureFirst ? '' : 'md:order-2'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3 border-b-2 border-ink bg-canvas px-3 py-2">
                      <span className="flex min-w-0 items-center gap-2 text-[11px] font-medium tracking-[0.14em] text-ink uppercase">
                        <span
                          aria-hidden
                          className={`inline-block h-2.5 w-2.5 shrink-0 ${ACCENT_BG[tpl.accent]}`}
                        />
                        <span className="truncate">{tpl.sheetName}</span>
                      </span>
                      <span className="hidden shrink-0 text-[11px] font-medium tracking-[0.14em] text-muted uppercase sm:inline">
                        8 rows · actual app
                      </span>
                    </div>
                    <Image
                      src={tpl.screenshot}
                      alt={tpl.screenshotAlt}
                      width={1840}
                      height={860}
                      sizes="(max-width: 768px) 100vw, 640px"
                      loading="lazy"
                      className="block h-auto w-full"
                    />
                  </figure>

                  <div className={`md:col-span-5 ${figureFirst ? '' : 'md:order-1'}`}>
                    <p className="flex items-center gap-2 text-[11px] font-medium tracking-[0.24em] text-muted uppercase">
                      <span
                        aria-hidden
                        className={`inline-block h-2 w-2 ${ACCENT_BG[tpl.accent]}`}
                      />
                      {tpl.label}
                    </p>
                    <h3 className="mt-3 text-[clamp(26px,3.2vw,40px)] leading-[1.1] font-light tracking-[-0.015em] text-ink">
                      {tpl.headline}
                    </h3>
                    <p className="mt-3 text-base leading-relaxed tracking-[0.16px] text-body">
                      {tpl.description}
                    </p>

                    <div className="mt-5 border border-hairline bg-canvas p-3">
                      <p className="text-[11px] font-medium tracking-[0.16em] text-muted uppercase">
                        New column &ldquo;{tpl.column}&rdquo; ·{' '}
                        {STARTER_LABEL[tpl.starterId]} starter
                      </p>
                      <p className="mt-1.5 font-mono text-xs leading-relaxed text-ink sm:text-[13px]">
                        {tpl.template}
                      </p>
                    </div>

                    <button
                      type="button"
                      data-example={tpl.id}
                      className="btn-secondary mt-5"
                      disabled={busy !== null}
                      onClick={() => onTry(tpl)}
                    >
                      {busy === `example-${tpl.id}`
                        ? 'Opening example…'
                        : 'Open this example'}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      </section>

      <section
        aria-labelledby="prompt-ideas-heading"
        className="border-t-2 border-ink bg-canvas"
      >
        <div className="mx-auto grid max-w-6xl gap-10 px-6 py-20 md:grid-cols-12">
          <div className="md:col-span-4">
            <h2
              id="prompt-ideas-heading"
              className="text-[clamp(32px,4vw,48px)] leading-[1.05] font-light tracking-[-0.02em] text-ink"
            >
              Steal these prompts.
            </h2>
            <p className="mt-4 text-base leading-relaxed tracking-[0.16px] text-body">
              Swap the column names in double braces for columns in your own sheet. Click
              to copy, then paste into the AI column dialog.
            </p>
            <p className="mt-4 text-sm leading-relaxed tracking-[0.16px] text-muted">
              Works on any sheet: import a CSV or Excel file, or paste a table straight
              from a spreadsheet or web page.
            </p>
          </div>

          <ul className="divide-y divide-hairline border-t border-ink md:col-span-8">
            {PROMPT_IDEAS.map((idea) => (
              <li
                key={idea.prompt}
                className="flex items-start justify-between gap-4 py-4"
              >
                <div className="min-w-0">
                  <p className="text-[11px] font-medium tracking-[0.18em] text-muted uppercase">
                    {idea.goal}
                  </p>
                  <p className="mt-1 font-mono text-xs leading-relaxed text-ink sm:text-[13px]">
                    {idea.prompt}
                  </p>
                </div>
                <CopyPromptButton prompt={idea.prompt} />
              </li>
            ))}
          </ul>
        </div>
      </section>
    </>
  );
}

function CopyPromptButton({ prompt }: { prompt: string }) {
  // A tiny per-row state so "Copied" replaces the label without a global toast.
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn-inline shrink-0"
      aria-label={`Copy prompt: ${prompt}`}
      onClick={() => {
        const clip = navigator.clipboard;
        if (!clip) return;
        clip.writeText(prompt).then(
          () => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1800);
          },
          () => {
            // Clipboard can be blocked (permissions / insecure context); the
            // prompt stays selectable text on the page.
          },
        );
      }}
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}
