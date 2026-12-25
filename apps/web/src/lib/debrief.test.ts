import { describe, expect, test } from 'vitest';
import { DECK_MEAN, type ConsensusPoint, type MatchedTrade } from '@trading-game/shared';
import {
  buildDebrief, debriefSentences, findDraggers, findHerded, splitMyPnl, splitSentence,
  type DebriefInput,
} from './debrief';

// Short builders so each test reads as the story of a round.
let clock = 0;
const deal = (value: number): ConsensusPoint => ({ at: clock++, value, phase: 'blind', cause: 'deal' });
const quote = (who: string, value: number): ConsensusPoint => ({
  at: clock++, value, phase: 'blind', cause: 'quote', actorId: who, actorName: who, price: value,
});
const fill = (buyer: string, seller: string, price: number, value: number, actor = buyer): ConsensusPoint => ({
  at: clock++, value, phase: 'blind', cause: 'fill', actorId: actor, actorName: actor, price,
  buyerId: buyer, buyerName: buyer, sellerId: seller, sellerName: seller, quantity: 1,
});
const trade = (buyerId: string | undefined, sellerId: string | undefined, price: number, extra: Partial<MatchedTrade> = {}) => ({
  id: 't', buyerId, sellerId, buyerName: '', sellerName: '', price, quantity: 1,
  buyOrderId: '', sellOrderId: '', phase: 'blind', timestamp: 0, ...extra,
}) as MatchedTrade;
const input = (over: Partial<DebriefInput> = {}): DebriefInput => ({
  settlementTotal: 39, consensus: 46, history: [deal(46)], matchedTrades: [],
  communityCards: [5, 6, 7], seatCount: 3, myId: 'me', myCard: 10, ...over,
});

describe('findDraggers', () => {
  test('blames the net effect, not the loudest single move', () => {
    // Ann goes 6 wrong and then undoes it; Bull goes 4 wrong and leaves it there.
    const d = findDraggers([deal(46), quote('Ann', 52), quote('Ann', 46), quote('Bull', 50)], 39);
    expect(d).toEqual([{ id: 'Bull', name: 'Bull', points: 4, direction: 'up' }]);
  });

  test('counts only the part of a step that overshoots the truth', () => {
    // 46 -> 30 crosses 39: the miss goes from 7 to 9, so the harm is 2.
    expect(findDraggers([deal(46), quote('Bear', 30)], 39)).toMatchObject([{ points: 2, direction: 'down' }]);
  });

  test('gives no direction when the harm went both ways', () => {
    const d = findDraggers([deal(39), quote('Ann', 45), quote('Bob', 39), quote('Ann', 34)], 39);
    expect(d).toMatchObject([{ id: 'Ann', points: 11, direction: null }]);
  });

  test('names everyone in an exact tie', () => {
    const d = findDraggers([deal(40), quote('Ann', 45), quote('Bob', 50)], 39);
    expect(d.map((x) => x.id)).toEqual(['Ann', 'Bob']);
  });

  test('names nobody when all moves helped, or were too small to see', () => {
    expect(findDraggers([deal(46), quote('Ann', 41)], 39)).toEqual([]);
    expect(findDraggers([deal(46), quote('Ann', 46.4)], 39)).toEqual([]);
    expect(findDraggers([deal(46)], 39)).toEqual([]);
    expect(findDraggers([], 39)).toEqual([]);
  });
});

describe('findHerded', () => {
  test('is the buyer when the table was far too high, the seller when far too low', () => {
    expect(findHerded([deal(58), fill('Ann', 'Bob', 57, 57.7)], 39))
      .toMatchObject([{ id: 'Ann', side: 'bought', price: 57, consensus: 58, loss: 18 }]);
    expect(findHerded([deal(30), fill('Ann', 'Bob', 31, 30.3)], 45))
      .toMatchObject([{ id: 'Bob', side: 'sold', loss: 14 }]);
  });

  test('ignores a table price that was close to right, and trades far from it', () => {
    expect(findHerded([deal(43), fill('Ann', 'Bob', 43, 43)], 39)).toEqual([]);
    expect(findHerded([deal(58), fill('Ann', 'Bob', 50, 55)], 39)).toEqual([]);
  });

  test('does not say a player followed a price they had pushed there themselves', () => {
    // The Whale takes the price from 42 to 52, then buys at it.
    expect(findHerded([deal(42), quote('Whale', 52), fill('Whale', 'Bob', 53, 52.3)], 39)).toEqual([]);
    // Ann buying at the same price WAS following someone else.
    expect(findHerded([deal(42), quote('Whale', 52), fill('Ann', 'Bob', 53, 52.3)], 39))
      .toMatchObject([{ id: 'Ann' }]);
  });

  test('never names the round’s biggest dragger as a follower too', () => {
    const history = [deal(52), quote('Whale', 58), fill('Whale', 'Bob', 58, 58)];
    expect(findHerded(history, 39)).toHaveLength(1);
    expect(buildDebrief(input({ history })).herded).toEqual([]);
  });

  test('keeps one entry per player, their costliest, worst player first', () => {
    const h = findHerded([
      deal(58), fill('Ann', 'Bob', 55, 57), fill('Cy', 'Bob', 58, 57.3), fill('Ann', 'Bob', 57, 57.2),
    ], 39);
    expect(h.map((x) => [x.id, x.price])).toEqual([['Cy', 58], ['Ann', 57]]);
  });
});

describe('splitMyPnl', () => {
  const split = (trades: MatchedTrade[], truth = 39) => splitMyPnl(trades, 'me', 10, [5, 6, 7], 3, truth);

  test('read is my edge at the time, luck the remainder, and they sum exactly', () => {
    // Blind, holding 10 at a 3-seat table: fair = 10 + 5 unknown cards.
    const fair = 10 + 5 * DECK_MEAN;
    const s = split([trade('me', undefined, 45)]);
    expect(s.total).toBe(-6);
    expect(s.read).toBeCloseTo(fair - 45, 2);
    expect(s.read + s.luck).toBeCloseTo(s.total, 10);
    // Selling the same price is the exact mirror image.
    expect(split([trade(undefined, 'me', 45)])).toMatchObject({ read: -s.read, luck: -s.luck, total: 6 });
  });

  test('uses only the community cards face up in the phase of the trade', () => {
    const read = (phase: MatchedTrade['phase']) => split([trade('me', undefined, 40, { phase })]).read;
    expect(read('flop')).toBeCloseTo(10 + 5 + 4 * DECK_MEAN - 40, 2);
    expect(read('turn')).toBeCloseTo(10 + 5 + 6 + 3 * DECK_MEAN - 40, 2);
  });

  test('scales with quantity and ignores other people’s (anonymised) trades', () => {
    const one = split([trade('me', undefined, 45)]);
    const three = split([trade('me', undefined, 45, { quantity: 3 }), trade(undefined, undefined, 99)]);
    expect(three).toMatchObject({ total: -18, tradeCount: 1 });
    expect(three.read).toBeCloseTo(3 * one.read, 1);
  });

  test('is all zeroes if I did not trade, or only traded with myself', () => {
    expect(split([])).toEqual({ read: 0, luck: 0, total: 0, tradeCount: 0 });
    expect(split([trade('me', 'me', 45)])).toMatchObject({ read: 0, luck: 0, total: 0 });
  });

  test('sums to the cent across many awkward prices', () => {
    for (let i = 0; i < 200; i++) {
      const s = split([trade('me', undefined, 30 + i / 10), trade(undefined, 'me', 41.3)], 39);
      expect(Math.round((s.read + s.luck) * 100)).toBe(Math.round(s.total * 100));
    }
  });
});

describe('debriefSentences', () => {
  const say = (over: Partial<DebriefInput>, me: string | null = 'me') =>
    debriefSentences(buildDebrief(input(over)), me);

  test('tells the story of a round that ran away', () => {
    const history = [deal(46), quote('Bull Runner', 58), fill('Fresh Trader', 'Bull Runner', 59, 58.3)];
    expect(say({ history })).toEqual([
      'The table settled on 58. The truth was 39, so the table was 19 points too high.',
      'Bull Runner pushed the price up, away from the truth, more than anyone else: 12 points overall.',
      "Fresh Trader traded in line with the table and lost by it: bought at 59 when the table's price was 58.",
    ]);
  });

  test('talks to me as "You" and leads with my own trade', () => {
    const history = [deal(58), fill('Ann', 'Bob', 58, 58), fill('me', 'Bob', 57, 57.7)];
    expect(say({ history }).at(-1)).toBe(
      "You traded in line with the table and lost by it: bought at 57 when the table's price was 58. Ann lost the same way.",
    );
  });

  test('says so when nothing happened', () => {
    expect(say({ history: [deal(46)] })).toEqual([
      'Nobody named a price or traded, so the table stayed on its opening guess of 46. The truth was 39.',
    ]);
  });

  test('does not blame anyone when the table got closer', () => {
    expect(say({ history: [deal(46), quote('Ann', 39.2)] })).toEqual([
      'The table settled on 39. The truth was 39, so the table was almost exactly right.',
      'No single player pulled the price noticeably further from the truth overall.',
    ]);
  });

  test('without a history, claims only the final number', () => {
    expect(say({ history: null, consensus: 40.2 })).toEqual([
      'The table settled on 40. The truth was 39, so the table was 1 point too high.',
    ]);
    expect(say({ history: null, consensus: null })).toEqual([]);
  });
});

describe('splitSentence', () => {
  const s = (read: number, luck: number, tradeCount = 1) =>
    splitSentence({ read, luck, total: read + luck, tradeCount });

  test('matches the signs of the two numbers', () => {
    expect(s(4, -9)).toMatch(/better prices.*went against you/);
    expect(s(-4, 9)).toMatch(/worse prices.*fell your way/);
    expect(s(0.1, 0.1)).toMatch(/about the price.*almost no difference/);
  });

  test('handles not having traded', () => {
    expect(s(0, 0, 0)).toMatch(/didn't trade/);
  });
});

test('a player who was not dealt in gets no split', () => {
  expect(buildDebrief(input({ myCard: null })).mine).toBeNull();
  expect(buildDebrief(input({ myId: null })).mine).toBeNull();
});
