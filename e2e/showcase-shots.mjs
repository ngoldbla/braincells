/**
 * Regenerate the landing-page showcase screenshots in public/showcase/ from
 * the built app. The UI is the real static export; the on-device engine is
 * stubbed with scripted outputs (the same injection point verify.mjs uses) so
 * the captures are deterministic and need no GPU or download.
 *
 * Usage:  pnpm build && node e2e/showcase-shots.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'out');
const SHOTS = path.join(ROOT, 'public', 'showcase');
const PORT = 4175;
const BASE = `http://localhost:${PORT}`;

// Scripted outputs keyed by the source column each prompt reads.
const OUTPUTS = {
  review: {
    'Fast shipping and the battery lasts all day. Love it!': 'positive',
    'Stopped charging after two days. Complete waste of money.': 'negative',
    'The screen is great, but the battery is "okay" at best.': 'mixed',
    'Setup took five minutes and it just works. Highly recommend.': 'positive',
    'The app keeps crashing and support never replied.': 'negative',
    'Good value for the price, though the camera is a little soft.': 'mixed',
    'Absolutely love it - the sound is fantastic and it fits perfectly.': 'positive',
    'Arrived scratched and the replacement was also faulty.': 'negative',
  },
  ticket: {
    'Charged twice for the same order — please refund the duplicate charge.':
      'Duplicate charge on one order; customer asks for a refund.',
    "Can't log in after resetting my password; the reset email never arrives.":
      'Locked out because the password reset email never arrives.',
    'The mobile app crashes every time I open the camera tab on Android.':
      'Android app crashes when the camera tab opens.',
    'How do I add a second teammate to my workspace?':
      'Customer wants to invite a second teammate to the workspace.',
    'Delivery says delivered but the parcel never arrived at my address.':
      'Parcel marked delivered but never arrived; needs a trace.',
    'Please cancel my subscription before the next billing date.':
      'Customer asks to cancel before the next billing date.',
    'CSV export is missing the last column for rows with non-English names.':
      'CSV export drops the last column for non-English names.',
    'Is there a student discount for the annual plan?':
      'Asking whether the annual plan has a student discount.',
  },
  description: {
    "Écouteurs sans fil avec réduction de bruit active et 30 heures d'autonomie.":
      'Wireless earbuds with active noise cancellation and 30 hours of battery life.',
    'Clavier compact rétroéclairé, interrupteurs silencieux et connexion sans fil.':
      'Compact backlit keyboard with quiet switches and wireless connection.',
    'Montre connectée étanche avec suivi du sommeil et batterie de dix jours.':
      'Waterproof smartwatch with sleep tracking and a ten-day battery.',
    "Petite enceinte Bluetooth résistante à l'eau, parfaite pour les voyages.":
      'Small waterproof Bluetooth speaker, perfect for travel.',
    'Chargeur USB-C universel avec trois ports et protection contre les surtensions.':
      'Universal USB-C charger with three ports and surge protection.',
    'Sac robuste avec compartiment pour ordinateur portable et poche antivol.':
      'Sturdy backpack with a laptop compartment and an anti-theft pocket.',
    'Lampe LED réglable en intensité avec port de chargement USB.':
      'Dimmable LED desk lamp with a USB charging port.',
    "Tapis de course compact pliable pour l'entraînement à domicile.":
      'Compact folding treadmill for home workouts.',
  },
  notes: {
    'Launch moved to March 14. Priya owns the pricing page; Sam will finish the checkout fix by Friday.':
      'Launch Mar 14 · Priya: pricing page · Sam: checkout fix by Fri',
    'Beta users asked for CSV export and dark mode. The team agreed CSV export ships first; dark mode moves to the next sprint.':
      'CSV export ships first · dark mode next sprint · beta request',
    'Support volume doubled after the price change. Add an FAQ page and two temporary agents for the next two weeks.':
      'Support volume doubled · add FAQ + 2 temp agents for 2 weeks',
    'The new onboarding tour tested well with five users. Drop step three and keep the guided starter example.':
      'Tour tested with 5 users · drop step 3 · keep guided example',
    'Warehouse inventory is synced every hour. Move to 15-minute syncs before the holiday sale; Marco will check the API limits.':
      'Inventory sync hourly → 15 min before holiday sale · Marco: API limits',
    'Interviewed three agencies for the redesign. Shortlist Bright Studio and North Line; decide after the portfolio review on Tuesday.':
      '3 agencies interviewed · shortlist Bright Studio + North Line · decide Tue',
    'Renewal reminder emails start on the first of the month. Lena is drafting the copy; legal needs to approve the wording.':
      'Renewal emails start on the 1st · Lena: draft copy · legal: approve',
    'The analytics dashboard cut our weekly reporting time from two hours to ten minutes. Next goal: add weekly email summaries.':
      'Reporting 2 hrs → 10 min · next: weekly email summaries',
  },
};

/** Target final CSS column widths for each capture (initial columns are 160). */
const SHOWCASE = [
  {
    id: 'reviews',
    column: 'sentiment',
    shot: 'reviews-sheet.png',
    viewport: { width: 920, height: 430 },
    widths: [400, 160, 180],
  },
  {
    id: 'tickets',
    column: 'summary',
    shot: 'tickets-sheet.png',
    viewport: { width: 920, height: 430 },
    widths: [360, 100, 420],
  },
  {
    id: 'catalog',
    column: 'translation',
    shot: 'catalog-sheet.png',
    viewport: { width: 920, height: 430 },
    widths: [165, 375, 340],
  },
  {
    id: 'notes',
    column: 'key_info',
    shot: 'notes-sheet.png',
    viewport: { width: 920, height: 430 },
    widths: [350, 110, 410],
  },
];

function mockEngine(scriptedOutputs) {
  globalThis.BRAINCELLS_DUCKDB_EXTENSION_REPO = `${location.origin}/extensions`;
  try {
    localStorage.setItem('braincells.guide.v1', 'seen');
  } catch {}
  globalThis.BRAINCELLS_LOCAL_ENGINE_FACTORY = async (_modelId, onProgress) => {
    onProgress('preparing on-device model — 100%');
    return {
      complete: async ({ prompt }) => {
        const rowsMatch = prompt.match(/# Rows\n(\[.*\])\s*$/s);
        if (rowsMatch) {
          const rows = JSON.parse(rowsMatch[1]);
          return JSON.stringify({
            values: rows.map((row) => {
              const out = {};
              for (const [col, map] of Object.entries(scriptedOutputs)) {
                if (Object.hasOwn(row, col)) {
                  out[col] = row[col];
                  out.output = map[row[col]] ?? 'n/a';
                }
              }
              return out;
            }),
          });
        }
        for (const map of Object.values(scriptedOutputs)) {
          for (const [input, output] of Object.entries(map)) {
            if (prompt.includes(input)) return output;
          }
        }
        return 'n/a';
      },
    };
  };
}

/**
 * Drag each Glide column's right edge to its target width so the captured
 * cells read in full. Small sheets have a 32px row-marker gutter, columns are
 * 160px wide initially, and resizing opens the column menu on mouse-up (the
 * full-screen "Close column menu" overlay dismisses it).
 */
async function resizeColumns(page, widths) {
  const box = await page.locator('canvas').first().boundingBox();
  if (!box) return;
  let left = 32;
  for (const target of widths) {
    const boundary = box.x + left + 160;
    const y = box.y + 16;
    const delta = target - 160;
    if (Math.abs(delta) > 1) {
      await page.mouse.move(boundary, y);
      await page.waitForTimeout(80);
      await page.mouse.down();
      await page.waitForTimeout(60);
      await page.mouse.move(boundary + delta * 0.5, y, { steps: 5 });
      await page.mouse.move(boundary + delta, y, { steps: 5 });
      await page.waitForTimeout(60);
      await page.mouse.up();
      await page.waitForTimeout(200);
      await page.evaluate(() => {
        document.querySelector('button[aria-label="Close column menu"]')?.click();
      });
      await page.waitForTimeout(120);
    }
    left += target;
  }
}

const server = spawn(
  process.execPath,
  ['node_modules/serve/build/main.js', OUT, '-l', String(PORT)],
  { cwd: ROOT, stdio: 'ignore' },
);
await new Promise((resolve, reject) => {
  const started = Date.now();
  const poll = async () => {
    try {
      if ((await fetch(BASE)).ok) return resolve(undefined);
    } catch {}
    if (Date.now() - started > 30000) return reject(new Error('serve did not start'));
    setTimeout(poll, 250);
  };
  poll();
});

fs.mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.E2E_CHROMIUM || undefined,
});

async function openExample(context, id) {
  const page = await context.newPage();
  await page.addInitScript(mockEngine, OUTPUTS);
  // Keep the page-count question out of the screenshots.
  await page.addInitScript(() => {
    localStorage.setItem(
      'site-consent',
      JSON.stringify({ v: 1, analytics: false, at: Date.now() }),
    );
  });
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.waitForSelector(`button[data-example="${id}"]`, { timeout: 60000 });
  await page.click(`button[data-example="${id}"]`);
  await page.waitForSelector('canvas', { timeout: 30000 });
  await page.waitForSelector('text=Ready to try', { timeout: 20000 });
  await page.waitForTimeout(400);
  return page;
}

try {
  for (const item of SHOWCASE) {
    const context = await browser.newContext({
      viewport: item.viewport,
      deviceScaleFactor: 2,
      locale: 'en-US',
    });
    try {
      const page = await openExample(context, item.id);
      await page.click('button:has-text("Create & generate")');
      await page.waitForSelector(`text=AI column "${item.column}": 8 cells generated`, {
        timeout: 60000,
      });
      await page.waitForTimeout(700);
      await resizeColumns(page, item.widths);
      await page.mouse.move(4, 4);
      await page.waitForTimeout(200);
      await page.screenshot({ path: path.join(SHOTS, item.shot) });
      console.log(item.shot);
    } finally {
      await context.close();
    }
  }

  // Hero: the reviews example at desktop width, after the run finishes.
  {
    const context = await browser.newContext({
      viewport: { width: 1200, height: 600 },
      deviceScaleFactor: 2,
      locale: 'en-US',
    });
    try {
      const page = await openExample(context, 'reviews');
      await page.click('button:has-text("Create & generate")');
      await page.waitForSelector('text=AI column "sentiment": 8 cells generated', {
        timeout: 60000,
      });
      await page.waitForTimeout(700);
      await resizeColumns(page, [560, 190, 170]);
      await page.mouse.move(4, 4);
      await page.waitForTimeout(200);
      await page.screenshot({ path: path.join(SHOTS, 'hero.png') });
      console.log('hero.png');
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
  server.kill();
}
