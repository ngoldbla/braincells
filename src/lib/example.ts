/**
 * First-run example sheet: a handful of realistic customer reviews so a new
 * user can see an AI column fill real rows without first finding a file to
 * import. The first column is the text column starter prompts reference.
 */
export const EXAMPLE_SHEET_NAME = 'Customer reviews (example)';

export interface ExampleReview {
  review: string;
  product: string;
  /** What a careful human would label the review. Used by smoke tests. */
  sentiment: 'positive' | 'negative' | 'mixed';
}

export const EXAMPLE_REVIEWS: ExampleReview[] = [
  {
    review: 'Fast shipping and the battery lasts all day. Love it!',
    product: 'AeroBuds Pro',
    sentiment: 'positive',
  },
  {
    review: 'Stopped charging after two days. Complete waste of money.',
    product: 'AeroBuds Pro',
    sentiment: 'negative',
  },
  {
    review: 'The screen is great, but the battery is "okay" at best.',
    product: 'SlateBook Mini',
    sentiment: 'mixed',
  },
  {
    review: 'Setup took five minutes and it just works. Highly recommend.',
    product: 'SlateBook Mini',
    sentiment: 'positive',
  },
  {
    review: 'The app keeps crashing and support never replied.',
    product: 'TravelCam 4K',
    sentiment: 'negative',
  },
  {
    review: 'Good value for the price, though the camera is a little soft.',
    product: 'TravelCam 4K',
    sentiment: 'mixed',
  },
  {
    review: 'Absolutely love it - the sound is fantastic and it fits perfectly.',
    product: 'Lounge Headphones',
    sentiment: 'positive',
  },
  {
    review: 'Arrived scratched and the replacement was also faulty.',
    product: 'AeroBuds Pro',
    sentiment: 'negative',
  },
];

/** Quote a CSV field, escaping embedded quotes and wrapping when needed. */
export function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** The example reviews as CSV, review column first (what starters reference). */
export function exampleSheetCsv(): string {
  const lines = ['review,product'];
  for (const row of EXAMPLE_REVIEWS) {
    lines.push(`${csvField(row.review)},${csvField(row.product)}`);
  }
  return `${lines.join('\n')}\n`;
}

/** A CSV File the normal import pipeline can ingest under the given name. */
export function exampleSheetFile(name = EXAMPLE_SHEET_NAME): File {
  return new File([exampleSheetCsv()], `${name}.csv`, { type: 'text/csv' });
}
