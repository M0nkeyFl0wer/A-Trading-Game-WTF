// Drive one complete round in a real browser, as a new player would, and keep
// the evidence: a screenshot per beat plus a .webm of the whole thing.
//
//   BASE_URL=http://127.0.0.1:3000 OUT=/tmp/round node tests/play-one-round.mjs
//
// Optional: CHROME=/path/to/chrome, VIEWPORT=390x844 (phone).
// Exits non-zero if any beat of the round does not happen. The money check is
// done against the page itself: my P&L must equal the sum of my own fills
// marked at the settlement total.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:3000';
const OUT = process.env.OUT ?? '/tmp/trading-round';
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
  const price = Number(await button.locator('b').innerText());
  await button.click();
  return { side, price };
};

try {
  await page.goto(BASE);
  await page.getByRole('heading', { name: 'Trading Game Lobby' }).waitFor();
  await shot('lobby');
  await page.getByRole('button', { name: /create|launch|new table/i }).first().click();
  await shot('create-table');
  await page.getByRole('dialog').locator('input').first().fill('Evidence table');
  await page.getByRole('dialog').locator('button[type=submit]').click();
  await page.waitForURL(/\/table\//);
  const skip = page.getByRole('button', { name: 'Skip' });
  await skip.waitFor(); await shot('walkthrough'); await skip.click();
  for (let i = 0; i < 2; i++) { await page.getByRole('button', { name: 'Add Bot' }).click(); await page.waitForTimeout(900); }
  await page.getByRole('button', { name: 'Start Round' }).click();
  await phase('Blind', 8000);
  await page.waitForTimeout(4000);
  await shot('blind');
  const names = await page.locator('.chip-row .chip').allInnerTexts();
  console.log(names);
  const fills = [await trade(names[0], 'buy')];
  await phase('Flop', 40_000); await shot('flop');
  fills.push(await trade(names[1], 'sell'));
  await phase('Turn', 40_000); await shot('turn');
  await phase('Round complete', 40_000);
  await page.waitForTimeout(2500);
  await shot('settlement');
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
} catch (e) {
  await shot('FAILED'); console.error(e); process.exitCode = 1;
} finally {
  console.log('browser errors:', errors);
  if (errors.length) process.exitCode = 1;
  await context.close(); await browser.close();
}
