// Drive one complete round in a real browser, as a new player would, and keep
// the evidence: a screenshot per beat plus a .webm of the whole thing.
//
//   BASE_URL=http://127.0.0.1:3000 OUT=/tmp/round node tests/play-one-round.mjs
//
// Optional: CHROME=/path/to/chrome, VIEWPORT=390x844 (phone),
// MODE=learning (one click from the lobby to the Dealer's guided round, checking
// that every guide step appears; the default plays a normal table).
// Exits non-zero if any beat of the round does not happen. The money check is
// done against the page itself: my P&L must equal the sum of my own fills
// marked at the settlement total.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:3000';
const OUT = process.env.OUT ?? '/tmp/trading-round';
const LEARNING = process.env.MODE === 'learning';
const [width, height] = (process.env.VIEWPORT ?? '1280x860').split('x').map(Number);
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.CHROME });
const context = await browser.newContext({
  viewport: { width, height },
  recordVideo: { dir: OUT, size: { width, height } },
});
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
// Voice is optional (no ElevenLabs key in a local copy), so its errors are expected.
page.on('console', (m) => m.type() === 'error' && !/speech|voice|Failed to load resource/i.test(m.text())
  && errors.push(`console: ${m.text()}`));

let n = 0;
const shot = async (name) => {
  await page.screenshot({ path: `${OUT}/${String(++n).padStart(2, '0')}-${name}.png` });
  console.log('ok', name);
};
const phase = (label, timeout) => page.getByText(new RegExp(`· ${label}`)).waitFor({ timeout });

/** Ask a player for a price and take one side; returns {side, price}. */
const trade = async (who, side) => {
  await page.getByRole('button', { name: who, exact: true }).click();
  const button = page.getByRole('button', { name: side === 'buy' ? /^Lift the offer/ : /^Hit the bid/ });
  await button.waitFor({ timeout: 10_000 });
  await shot(`quote-from-${who.toLowerCase().replace(/\W+/g, '-')}`);
  if (LEARNING) await guide('decide');
  const price = Number(await button.locator('b').innerText());
  await button.click();
  return { side, price };
};

/** Wait until the Dealer's guide shows one of these steps; returns its text. */
const guide = async (step, timeout = 10_000) => {
  const panel = page.locator(`.dealer-guide[data-step="${step}"]`);
  await panel.waitFor({ timeout });
  await shot(`guide-${step}`);
  const text = await panel.innerText();
  console.log(`  guide[${step}]: ${text.replace(/\s*\n+\s*/g, ' | ')}`);
  return text;
};

/** Lobby -> a normal table made with the form, two bots, round started. */
const openNormalTable = async () => {
  await page.getByRole('button', { name: /create|launch|new table/i }).first().click();
  await shot('create-table');
  await page.getByRole('dialog').locator('input').first().fill('Evidence table');
  assert.equal(await page.getByLabel(/^Seats/).inputValue(), '5', 'new tables should default to 5 seats');
  await page.getByRole('dialog').locator('button[type=submit]').click();
  await page.waitForURL(/\/table\//);
  const skip = page.getByRole('button', { name: 'Skip' });
  await skip.waitFor(); await shot('walkthrough'); await skip.click();
  for (let i = 0; i < 2; i++) { await page.getByRole('button', { name: 'Add Bot' }).click(); await page.waitForTimeout(900); }
  await page.getByRole('button', { name: 'Start Round' }).click();
};

/** Lobby -> learning table in one click, dealt from the guide itself. */
const openLearningTable = async () => {
  await page.getByRole('button', { name: 'Learn to play' }).click();
  await page.waitForURL(/\/table\//);
  await guide('ready');
  assert.equal(await page.locator('.walkthrough-overlay').count(), 0, 'two teachers at once');
  const bots = await page.locator('.chip-row .chip').allInnerTexts();
  assert.equal(new Set(bots).size, 4, `expected 4 distinct bots, got ${bots}`);
  await page.getByRole('button', { name: 'Deal the cards' }).click();
};

try {
  await page.goto(BASE);
  await page.getByRole('heading', { name: 'Trading Game Lobby' }).waitFor();
  await shot('lobby');
  await (LEARNING ? openLearningTable() : openNormalTable());
  await phase('Blind', 8000);
  if (LEARNING) {
    await guide('card');
    await page.getByRole('button', { name: 'Next: ask for a price' }).click();
    await page.waitForTimeout(700); // let the scroll finish
    await guide('ask');
  } else {
    await page.waitForTimeout(4000);
  }
  await shot('blind');
  const names = await page.locator('.chip-row .chip').allInnerTexts();
  console.log(names);
  const fills = [await trade(names[0], 'buy')];
  if (LEARNING) await guide('traded');
  await phase('Flop', 70_000); await shot('flop');
  if (LEARNING) assert.match(await guide('reveal'), /first shared card/);
  fills.push(await trade(names[1], 'sell'));
  await phase('Turn', 50_000); await shot('turn');
  if (LEARNING) assert.match(await guide('reveal'), /second shared card/);
  await phase('Round complete', 50_000);
  await page.waitForTimeout(2500);
  await shot('settlement');
  if (LEARNING) {
    // Whatever is painted on top at the total must belong to the settlement screen.
    const covered = await page.locator('.settlement-total-reveal').evaluate((el) => {
      const r = el.getBoundingClientRect();
      return !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    });
    assert.equal(covered, false, 'the guide covers the settlement total');
  }
  // Settlement must agree with my own fills: buy pays (total - price), sell (price - total).
  const total = Number((await page.locator('.settlement-total-reveal div').innerText()).trim());
  const expected = fills.reduce((sum, f) => sum + (f.side === 'buy' ? total - f.price : f.price - total), 0);
  const row = await page.getByText(/^Dev Trader \w{4}$/).locator('xpath=..').innerText();
  const pnl = Number(row.split('\n').at(-1).replace(/[$+,]/g, ''));
  console.log({ fills, total, expected, pnl });
  assert.equal(pnl, expected, 'settlement P&L does not match my fills');

  // The debrief (#33): its read/luck split must add up to that same P&L, to the cent.
  const debrief = page.getByRole('region', { name: 'What happened this round' });
  const [read, luck, sum] = (await debrief.locator('dd').allInnerTexts())
    .map((t) => Math.round(Number(t.replace(/[$+,]/g, '')) * 100));
  console.log(await debrief.locator('p').allInnerTexts(), { read, luck, sum });
  assert.equal(read + luck, sum, 'read + luck does not equal the P&L');
  assert.equal(sum, pnl * 100, 'the debrief and the P&L table disagree');
  await debrief.locator('svg').scrollIntoViewIfNeeded();
  await debrief.locator('svg').hover();
  await shot('debrief-chart');
  await debrief.locator('p').last().scrollIntoViewIfNeeded();
  await shot('debrief-split');
  // Nothing may stick out sideways on a phone.
  const overflow = await page.locator('.settlement-panel').evaluate((el) => el.scrollWidth - el.clientWidth);
  assert.ok(overflow <= 0, `results panel overflows sideways by ${overflow}px`);
  // The host need not wait out the countdown.
  await page.getByRole('button', { name: 'Next round now' }).click();
  await page.getByText(/^Round 2 · Blind/).waitFor({ timeout: 5000 });
  await page.waitForTimeout(800);
  await shot('next-round');
  if (LEARNING) {
    // Round 2: the guide explains round 1's result, then goes quiet.
    const result = await guide('result');
    const net = Number(result.match(/Together: ([+−\d.]+)/)[1].replace('−', '-'));
    assert.equal(net, pnl, 'the guide reports a different result from settlement');
    await page.getByRole('button', { name: 'Got it' }).click();
    await guide('reminder');
  }
} catch (e) {
  await shot('FAILED'); console.error(e); process.exitCode = 1;
} finally {
  console.log('browser errors:', errors);
  if (errors.length) process.exitCode = 1;
  await context.close(); await browser.close();
}
