/**
 * First-run guided walkthrough shown once on the sheet screen. The copy
 * explains the two ways AI columns work (reading referenced cells vs. a
 * standalone column with no reference) and that choosing a model is step one.
 */
export const GUIDE_STORAGE_KEY = 'braincells.guide.v1';

export interface GuideStep {
  id: 'reads-rows' | 'references' | 'no-source' | 'model';
  title: string;
  body: string;
}

export const GUIDE_STEPS: GuideStep[] = [
  {
    id: 'reads-rows',
    title: 'AI columns fill one cell per row',
    body: 'Each row is a record. Your normal columns hold the data; an AI column reads the values you point at and writes an answer for every row — like labeling each customer review positive, negative, or mixed.',
  },
  {
    id: 'references',
    title: 'Point at cells with {{column}}',
    body: 'A prompt such as “Classify the sentiment of {{review}}” sends that row’s review text to the model. That is how answers stay grounded in the meaning of your cells instead of being guesses.',
  },
  {
    id: 'no-source',
    title: 'Or generate with no reference at all',
    body: 'For a small standalone column, leave out {{column}} references and just describe each cell — “Name one large world city.” The model uses its own knowledge and fills one distinct value per row: handy for test data, names, or starter lists.',
  },
  {
    id: 'model',
    title: 'Step 1: choose where AI runs',
    body: 'On-device models are picked for you by default and download once into this browser (about 0.3 GB, cached temporarily — no key, nothing leaves your device). If WebGPU is unavailable or slow on your device, bring your own endpoint instead: connect OpenRouter’s free cloud models, run a local Ollama or LM Studio server (detected automatically), or paste a free Google Gemini or Groq API key.',
  },
];

export function hasSeenGuide(): boolean {
  try {
    return localStorage.getItem(GUIDE_STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

export function markGuideSeen(): void {
  try {
    localStorage.setItem(GUIDE_STORAGE_KEY, 'seen');
  } catch {
    // Storage-restricted tab: the guide simply reappears next time.
  }
}
