import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Privacy · Brain Cells',
  description: 'What the Brain Cells website counts, saves, and sends, and your choices.',
};

const LINK = 'text-link underline underline-offset-2 active:text-link-active';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-hairline py-8">
      <h2 className="text-xl font-normal tracking-[-0.01em] text-ink">{title}</h2>
      <div className="mt-3 space-y-3 text-base leading-relaxed text-body">{children}</div>
    </section>
  );
}

export default function PrivacyPage() {
  return (
    <>
      <nav className="border-b border-hairline bg-canvas">
        <div className="mx-auto flex h-16 max-w-3xl items-center px-6">
          <Link
            href="/"
            className="text-lg font-medium tracking-[-0.01em] text-ink hover:text-link"
          >
            Brain Cells
          </Link>
        </div>
      </nav>
      <main className="mx-auto max-w-3xl px-6 pt-12 pb-20">
        <h1 className="text-[clamp(40px,7vw,72px)] font-light leading-none tracking-[-0.02em] text-ink">
          Privacy
        </h1>
        <p className="mt-4 mb-10 text-sm text-muted">Last updated December 27, 2026</p>

        <Section title="Who is responsible">
          <p>
            Page counting on this site is run by Aquilops LLC, which hosts it. Contact us
            through{' '}
            <a href="https://aquilops.org/contact" className={LINK}>
              aquilops.org/contact
            </a>
            .
          </p>
        </Section>

        <Section title="Page counting">
          <p>
            In Europe, the UK and other places where the law requires your permission
            first, we count visits only if you say yes. Elsewhere we count visits unless
            you turn it off under “Privacy choices”. We tell the two apart by your
            device’s time zone, which is not sent to us.
          </p>
          <p>
            We use Vercel Web Analytics to see which pages get visited. It records the
            time, the page address, the site you came from, your rough location (country,
            region and city), your device type, operating system and browser. It sets no
            cookies. Visitors are told apart by a code made from the request, which is
            discarded after 24 hours.
          </p>
          <p>
            Query strings and anything after a # are removed from the page address before
            it is sent, so sheet IDs are left out. Sheet names, cells, prompts and keys
            are never part of a page count.
          </p>
          <p>
            Where we ask you first, our legal basis is your consent (GDPR article
            6(1)(a)). We can view these counts for 12 months; Vercel may keep them longer.
            Vercel Inc., in the United States, processes this data for us.
          </p>
          <p>The desktop app does not count anything.</p>
        </Section>

        <Section title="Changing your mind">
          <p>
            Use{' '}
            <a href="/privacy/" data-consent-open="" className={LINK}>
              Privacy choices
            </a>{' '}
            on this site at any time. It is here, at the bottom of the home page, and in
            the ⋯ menu of every sheet. Saying no changes nothing about how the site works.
          </p>
        </Section>

        <Section title="Hosting">
          <p>
            Vercel receives your IP address and request details to deliver the pages and
            keep the site secure. Our legal basis is legitimate interest.
          </p>
        </Section>

        <Section title="Saved in your browser">
          <ul className="list-disc space-y-2 pl-5">
            <li>Your yes or no to page counting, for six months.</li>
            <li>
              Your sheets, their AI column settings and their history of AI runs. They
              stay in this browser until you delete them or clear the site&rsquo;s data.
            </li>
            <li>
              Settings: the last model you picked, your local server address,
              today&rsquo;s count of OpenRouter requests, and whether you have seen the
              guide.
            </li>
            <li>
              Any keys you add for OpenRouter, Google Gemini, Groq or a local server. We
              never receive them.
            </li>
            <li>
              While you connect OpenRouter, a short-lived sign-in check and your
              unfinished AI column, so you can pick up where you left off.
            </li>
            <li>On-device AI models you download.</li>
          </ul>
        </Section>

        <Section title="Other services this site uses">
          <p>
            These run only when you use the feature that needs them. The page counting
            choice does not control them. Each one receives your IP address, plus what is
            listed here.
          </p>
          <ul className="list-disc space-y-2 pl-5">
            <li>
              <strong className="font-medium text-ink">
                OpenRouter, Google Gemini or Groq
              </strong>
              , if you pick one of their models: your key, your prompt, and the rows the
              prompt uses. OpenRouter passes them on to the model&rsquo;s provider.
            </li>
            <li>
              <strong className="font-medium text-ink">Hugging Face and GitHub</strong>:
              the download of an on-device model and its runtime. Your sheets are not
              sent.
            </li>
            <li>
              <strong className="font-medium text-ink">DuckDB</strong>
              &nbsp;(extensions.duckdb.org): the download of the add-on that reads and
              writes Parquet files. Your sheets are not sent.
            </li>
            <li>
              <strong className="font-medium text-ink">
                A server on your own machine
              </strong>
              : when you choose a model, the site looks for Ollama, LM Studio or a similar
              server on your computer. That stays on your computer.
            </li>
          </ul>
        </Section>

        <Section title="Your rights">
          <p>
            You can ask to see, correct or delete personal data about you, object to its
            use, and complain to your local data protection authority.
          </p>
        </Section>
      </main>
    </>
  );
}
