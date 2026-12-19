/**
 * The runnable examples behind the home-page gallery. Each one is a real
 * sheet of realistic tabular data plus a ready prompt that matches one of the
 * four starter chips, so "Open this example" lands on a sheet whose AI column
 * dialog is pre-filled and can fill a whole column in one click.
 *
 * Sheet data is untrusted in general; these are static strings rendered only
 * as canvas/grid cells and text inputs, never as HTML.
 */
import type { StarterId } from './ai/starters';
import { csvField, EXAMPLE_REVIEWS, EXAMPLE_SHEET_NAME } from './example';

export type ExampleId = 'reviews' | 'tickets' | 'catalog' | 'notes';

export type ExampleAccent = 'cobalt' | 'tangerine' | 'lime' | 'magenta';

export interface ExampleTemplate {
  id: ExampleId;
  /** Sheet name created by import; repeats get a numeric suffix. */
  sheetName: string;
  /** Short use-case label for the gallery. */
  label: string;
  /** Headline for the gallery tile. */
  headline: string;
  /** One-sentence explanation of the use case. */
  description: string;
  /** Column whose cells each row's prompt reads. */
  source: string;
  /** Starter chip the ready prompt matches. */
  starterId: StarterId;
  /** Suggested AI column name and prompt. */
  column: string;
  template: string;
  /** CSV content: header row plus sample records, source column first. */
  csv: string;
  /** Captured screenshot of this sheet in the actual app (public/ path). */
  screenshot: string;
  screenshotAlt: string;
  /** Spot-color accent for the gallery trim. */
  accent: ExampleAccent;
}

function buildCsv(header: string[], rows: string[][]): string {
  const lines = [header.map(csvField).join(',')];
  for (const row of rows) lines.push(row.map(csvField).join(','));
  return `${lines.join('\n')}\n`;
}

const REVIEW_CSV = buildCsv(
  ['review', 'product'],
  EXAMPLE_REVIEWS.map((row) => [row.review, row.product]),
);

const TICKET_ROWS: [string, string][] = [
  ['Charged twice for the same order — please refund the duplicate charge.', 'Billing'],
  ["Can't log in after resetting my password; the reset email never arrives.", 'Account'],
  ['The mobile app crashes every time I open the camera tab on Android.', 'Bug'],
  ['How do I add a second teammate to my workspace?', 'How-to'],
  ['Delivery says delivered but the parcel never arrived at my address.', 'Shipping'],
  ['Please cancel my subscription before the next billing date.', 'Billing'],
  ['CSV export is missing the last column for rows with non-English names.', 'Bug'],
  ['Is there a student discount for the annual plan?', 'Sales'],
];

const CATALOG_ROWS: [string, string][] = [
  [
    'Casque AeroBuds Pro',
    "Écouteurs sans fil avec réduction de bruit active et 30 heures d'autonomie.",
  ],
  [
    'Clavier Mécanique K3',
    'Clavier compact rétroéclairé, interrupteurs silencieux et connexion sans fil.',
  ],
  [
    'Montre Slate Fit',
    'Montre connectée étanche avec suivi du sommeil et batterie de dix jours.',
  ],
  [
    'Enceinte Nomade Mini',
    "Petite enceinte Bluetooth résistante à l'eau, parfaite pour les voyages.",
  ],
  [
    'Chargeur Rapide 65W',
    'Chargeur USB-C universel avec trois ports et protection contre les surtensions.',
  ],
  [
    'Sac à Dos Urbain 20L',
    'Sac robuste avec compartiment pour ordinateur portable et poche antivol.',
  ],
  [
    'Lampe de Bureau Pliante',
    'Lampe LED réglable en intensité avec port de chargement USB.',
  ],
  [
    'Tapis de Course Pliant',
    "Tapis de course compact pliable pour l'entraînement à domicile.",
  ],
];

const NOTES_ROWS: [string, string][] = [
  [
    'Launch moved to March 14. Priya owns the pricing page; Sam will finish the checkout fix by Friday.',
    'Storefront',
  ],
  [
    'Beta users asked for CSV export and dark mode. The team agreed CSV export ships first; dark mode moves to the next sprint.',
    'Mobile app',
  ],
  [
    'Support volume doubled after the price change. Add an FAQ page and two temporary agents for the next two weeks.',
    'Billing',
  ],
  [
    'The new onboarding tour tested well with five users. Drop step three and keep the guided starter example.',
    'Onboarding',
  ],
  [
    'Warehouse inventory is synced every hour. Move to 15-minute syncs before the holiday sale; Marco will check the API limits.',
    'Operations',
  ],
  [
    'Interviewed three agencies for the redesign. Shortlist Bright Studio and North Line; decide after the portfolio review on Tuesday.',
    'Website',
  ],
  [
    'Renewal reminder emails start on the first of the month. Lena is drafting the copy; legal needs to approve the wording.',
    'Accounts',
  ],
  [
    'The analytics dashboard cut our weekly reporting time from two hours to ten minutes. Next goal: add weekly email summaries.',
    'Analytics',
  ],
];

export const EXAMPLE_TEMPLATES: ExampleTemplate[] = [
  {
    id: 'reviews',
    sheetName: EXAMPLE_SHEET_NAME,
    label: 'Customer reviews',
    headline: 'Read the room, row by row.',
    description:
      'Turn raw feedback into labels you can filter and chart — one sentiment per review instead of a stack of manual tagging.',
    source: 'review',
    starterId: 'classify',
    column: 'sentiment',
    template: 'Classify the sentiment of {{review}} as positive, negative, or mixed.',
    csv: REVIEW_CSV,
    screenshot: '/showcase/reviews-sheet.png',
    screenshotAlt:
      'Brain Cells open on the 8-row customer reviews example sheet, with an AI-filled sentiment column labeling each review positive, negative, or mixed.',
    accent: 'cobalt',
  },
  {
    id: 'tickets',
    sheetName: 'Support tickets (example)',
    label: 'Support tickets',
    headline: 'Triage the queue in a sentence.',
    description:
      'Summarize each ticket in one line so the next person can scan the queue, route it, and spot repeats before opening a single thread.',
    source: 'ticket',
    starterId: 'summarize',
    column: 'summary',
    template: 'Summarize {{ticket}} in one short sentence.',
    csv: buildCsv(['ticket', 'channel'], TICKET_ROWS),
    screenshot: '/showcase/tickets-sheet.png',
    screenshotAlt:
      'Brain Cells support tickets example sheet: 8 ticket rows with channel and an AI-filled one-line summary for each ticket.',
    accent: 'tangerine',
  },
  {
    id: 'catalog',
    sheetName: 'Product catalog (example)',
    label: 'Product catalog',
    headline: 'Sell in more than one language.',
    description:
      'Keep one source-of-truth catalog and let an AI column translate every listing into English, ready for the storefront.',
    source: 'description',
    starterId: 'translate',
    column: 'translation',
    template: 'Translate {{description}} into English.',
    csv: buildCsv(['product', 'description'], CATALOG_ROWS),
    screenshot: '/showcase/catalog-sheet.png',
    screenshotAlt:
      'Brain Cells product catalog example sheet: 8 French product descriptions with an AI-filled English translation column.',
    accent: 'lime',
  },
  {
    id: 'notes',
    sheetName: 'Meeting notes (example)',
    label: 'Meeting notes',
    headline: 'Turn notes into facts you can use.',
    description:
      'Extract decisions, owners, and dates from each row of notes so follow-ups stop slipping through the cracks.',
    source: 'notes',
    starterId: 'extract',
    column: 'key_info',
    template: 'Extract the key facts from {{notes}} as a short list.',
    csv: buildCsv(['notes', 'project'], NOTES_ROWS),
    screenshot: '/showcase/notes-sheet.png',
    screenshotAlt:
      'Brain Cells meeting notes example sheet: 8 rows of meeting notes with project names and an AI-filled key facts column.',
    accent: 'magenta',
  },
];

export function findExampleTemplate(
  id: string | null | undefined,
): ExampleTemplate | null {
  if (!id) return null;
  return EXAMPLE_TEMPLATES.find((tpl) => tpl.id === id) ?? null;
}

/** The primary first-run example (customer reviews). */
export const DEFAULT_EXAMPLE: ExampleTemplate = EXAMPLE_TEMPLATES[0] as ExampleTemplate;

/**
 * A ready-to-submit AI column dialog preset for an example template, or null
 * for an unknown id. Every template prompt matches its starter template, so
 * the matching starter chip highlights.
 */
export function exampleTemplatePreset(id: string | null | undefined): {
  name: string;
  template: string;
  note: string;
  starterId: StarterId;
} | null {
  const tpl = findExampleTemplate(id);
  if (!tpl) return null;
  return {
    name: tpl.column,
    template: tpl.template,
    starterId: tpl.starterId,
    note: `Ready to try: the ${tpl.label} prompt is pre-filled. Click Create & generate to fill the ${tpl.column} column, or edit the prompt first.`,
  };
}

/** A CSV File the normal import pipeline can ingest under the given name. */
export function exampleTemplateFile(
  template: ExampleTemplate,
  name: string = template.sheetName,
): File {
  return new File([template.csv], `${name}.csv`, { type: 'text/csv' });
}
