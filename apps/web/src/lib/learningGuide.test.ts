import { describe, expect, test } from 'vitest';
import { DEFAULT_DECK, estimateFairValue } from '@trading-game/shared';
import type { MatchedTrade, QuoteRequest } from '@trading-game/shared';
import { advise, buildRecap, guideStep, type GuideState } from './learningGuide';

const base: GuideState = {
  phase: 'blind',
  roundNumber: 1,
  playerCount: 5,
  myId: 'me',
  myCard: 12, // estimate 12 + 7 x 7.647 = 65.5
  revealed: [],
  trades: [],
  cardStepDone: false,
  recap: null,
};

const quote = (over: Partial<QuoteRequest> = {}): QuoteRequest => ({
  id: 'q1', requesterId: 'me', requesterName: 'Me', targetId: 'bull', targetName: 'Bull Runner',
  status: 'quoted', bidPrice: 55, askPrice: 57, createdAt: 0, expiresAt: 20_000, ...over,
});

const trade = (over: Partial<MatchedTrade> = {}): MatchedTrade => ({
  id: 't1', buyerId: 'me', buyerName: 'Me', sellerId: undefined as unknown as string,
  sellerName: 'Another trader', price: 57, quantity: 1, buyOrderId: '', sellOrderId: '',
  phase: 'blind', timestamp: 0, ...over,
});

const step = (over: Partial<GuideState> = {}) => guideStep({ ...base, ...over });
const text = (over: Partial<GuideState> = {}) => {
  const s = step(over)!;
  return [s.title, ...s.body, s.advice ?? ''].join(' ');
};

describe('the first round, step by step', () => {
  test('before the deal: ready, or asks for a trader when alone', () => {
    expect(step({ phase: 'waiting', roundNumber: 0, myCard: null })?.id).toBe('ready');
    expect(text({ phase: 'waiting', playerCount: 1 })).toMatch(/Add Bot/);
  });

  test('card: shows the real card, card count and estimate', () => {
    expect(step()?.id).toBe('card');
    expect(text()).toMatch(/Your card is 12\b/);
    expect(text()).toMatch(/deals 8 cards.*other 7 average about 7\.6.*about 65\.5/);
    expect(text({ playerCount: 3 })).toMatch(/deals 6 cards.*other 5/);
  });

  test('ask, then waiting, then decide', () => {
    expect(step({ cardStepDone: true })?.id).toBe('ask');
    expect(step({ myQuote: quote({ status: 'pending' }) })?.id).toBe('waiting');
    expect(step({ myQuote: quote() })?.id).toBe('decide');
  });

  test('decide: advice follows the numbers on screen', () => {
    expect(text({ myQuote: quote() })).toMatch(/65\.5, well above 57\. Buying/);
    expect(text({ myQuote: quote({ bidPrice: 72, askPrice: 74 }) })).toMatch(/65\.5, well below 72\. Selling/);
    expect(text({ myQuote: quote({ bidPrice: 65, askPrice: 67 }) })).toMatch(/close to both prices/);
    // A shared card changes the estimate, so the same price reads differently.
    expect(text({ phase: 'flop', revealed: [-10], myQuote: quote({ bidPrice: 54, askPrice: 56 }) }))
      .toMatch(/47\.9, well below 54\. Selling/);
  });

  test('after a trade: which way to hope, for either side', () => {
    expect(text({ trades: [trade()] })).toMatch(/You bought at 57.*end above 57/);
    expect(text({ trades: [trade({ buyerId: 'x', sellerId: 'me' })] })).toMatch(/You sold at 57.*end below 57/);
  });

  test('other players\' trades are not mine', () => {
    expect(step({ cardStepDone: true, trades: [trade({ buyerId: undefined as unknown as string })] })?.id).toBe('ask');
  });

  test('reveal: the estimate moves, and an open trade is marked against it', () => {
    // 65.5 with a 3 turned over: 12 + 3 + 6 x 7.647 = 60.9
    const flop = text({ phase: 'flop', revealed: [3], trades: [trade()] });
    expect(flop).toMatch(/first shared card is 3/);
    expect(flop).toMatch(/low one moves your estimate down from 65\.5 to 60\.9/);
    expect(flop).toMatch(/your 1 trade would make 3\.9/);
    const turn = text({ phase: 'turn', revealed: [3, 20] });
    expect(turn).toMatch(/second shared card is 20.*up from 60\.9 to 73\.2.*last chance/);
  });

  test('being asked for a price adds a line, and never replaces the lesson', () => {
    const incoming = quote({ requesterId: 'bear', requesterName: 'Bear Necessities', targetId: 'me', status: 'pending' });
    expect(text({ incoming })).not.toMatch(/Bear/); // not during the very first step
    expect(step({ incoming, cardStepDone: true })?.id).toBe('ask');
    expect(text({ incoming, cardStepDone: true })).toMatch(/Bear Necessities is also asking you.*65 \/ 67/);
    expect(step({ incoming, phase: 'flop', revealed: [3] })?.id).toBe('reveal');
    expect(text({ incoming, trades: [trade()] })).toMatch(/You bought at 57.*Bear Necessities/);
  });
});

describe('moving along when the player does nothing', () => {
  test('a new phase replaces an unread step', () => {
    expect(step({ phase: 'flop', revealed: [3] })?.id).toBe('reveal');
    expect(step({ phase: 'turn', revealed: [3, 4] })?.id).toBe('reveal');
  });

  test('a trade from an earlier phase does not hide the new card', () => {
    expect(step({ phase: 'flop', revealed: [3], trades: [trade({ phase: 'blind' })] })?.id).toBe('reveal');
  });

  test('says nothing before the first load, or without a card', () => {
    expect(step({ phase: null })).toBeNull();
    expect(step({ myCard: null })).toBeNull();
  });
});

describe('what settlement did', () => {
  test('writes out the sum for each trade, matching the engine', () => {
    const recap = buildRecap([
      trade({ price: 57 }),
      trade({ price: 61, buyerId: 'x', sellerId: 'me' }),
      trade({ price: 10, buyerId: 'x' }),
    ], 'me', 52);
    expect(recap.lines).toEqual([
      'You bought at 57: 52 − 57 = −5.',
      'You sold at 61: 61 − 52 = +9.',
      'Together: +4.',
    ]);
    expect(recap.net).toBe(4);
  });

  test('says so plainly when there were no trades', () => {
    expect(buildRecap([], 'me', 52).lines).toEqual(['You made no trades, so you neither gained nor lost.']);
  });

  test('stays up at the start of round 2, then gives way to a quiet reminder', () => {
    const recap = buildRecap([trade()], 'me', 52);
    expect(step({ phase: 'finished', recap })?.id).toBe('result');
    expect(step({ roundNumber: 2, recap })?.id).toBe('result');
    expect(step({ roundNumber: 2, recap: null })?.id).toBe('reminder');
    expect(step({ roundNumber: 2, phase: 'flop', revealed: [3], recap })?.id).toBe('reminder');
    // Later rounds never coach, even with a price on the table.
    expect(step({ roundNumber: 5, myQuote: quote() })?.id).toBe('reminder');
  });
});

/**
 * Is the advice any good? An honest quote is built from the other trader's card,
 * so it tells you something about the total; and cards are dealt without
 * replacement. Run every pair of cards, price the total exactly, and check that
 * a beginner who follows the guide comes out ahead.
 */
describe('advice holds up against the real odds', () => {
  const deckSum = DEFAULT_DECK.reduce<number>((a, b) => a + b, 0);

  test.each([[[]], [[2]], [[20]], [[-10, 9]]])('shared cards %j', (revealed: number[]) => {
    const edges: number[] = [];
    const cards = DEFAULT_DECK.filter((c) => !revealed.includes(c));
    for (const mine of cards) {
      for (const theirs of cards) {
        if (mine === theirs) continue;
        const mid = Math.round(estimateFairValue(theirs, revealed, 5));
        const side = advise(estimateFairValue(mine, revealed, 5), mid - 1, mid + 1);
        if (side === 'pass') continue;
        const known = [mine, theirs, ...revealed];
        const seen = known.reduce((a, b) => a + b, 0);
        const unseenDealt = 8 - known.length;
        const total = seen + unseenDealt * ((deckSum - seen) / (DEFAULT_DECK.length - known.length));
        edges.push(side === 'buy' ? total - (mid + 1) : mid - 1 - total);
      }
    }
    const mean = edges.reduce((a, b) => a + b, 0) / edges.length;
    expect(mean).toBeGreaterThan(3);
    // Before any shared card shows, no recommendation is ever a losing one. After
    // an extreme card some are: the game's fair value prices every unseen card at
    // the full-deck average, even once a 20 or a -10 has left the deck.
    if (revealed.length === 0) expect(Math.min(...edges)).toBeGreaterThan(-1e-9);
  });
});
