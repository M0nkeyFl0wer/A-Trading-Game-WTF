import { DECK_MEAN, estimateFairValue } from '@trading-game/shared';
import type { MatchedTrade, QuoteRequest, TradingPhase } from '@trading-game/shared';

/**
 * What the Dealer says in a learning room (issue #31).
 *
 * `guideStep` is a pure function: table state in, one step out. There is no
 * "current page" to advance, so the guide cannot fall behind the game. If the
 * player ignores it, or a card turns while they are reading, the next render
 * simply describes the new situation.
 */

export interface GuideState {
  phase: TradingPhase | 'waiting' | 'finished' | null;
  roundNumber: number;
  playerCount: number;
  myId: string | undefined;
  myCard: number | null;
  revealed: number[];
  /** The price I asked for, while it can still be used. */
  myQuote?: QuoteRequest;
  /** Someone asking ME for a price, while I can still answer. */
  incoming?: QuoteRequest;
  trades: MatchedTrade[];
  /** The player pressed on from the first step, or has had time to read it. */
  cardStepDone: boolean;
  /** What round 1 paid, kept after the table is cleared for round 2. */
  recap: Recap | null;
}

export type GuideStepId =
  | 'ready' | 'card' | 'ask' | 'waiting' | 'decide'
  | 'traded' | 'reveal' | 'result' | 'reminder';

export interface GuideStep {
  id: GuideStepId;
  title: string;
  body: string[];
  /** The one line drawn from this player's own numbers; shown with emphasis. */
  advice?: string;
}

export interface Recap {
  total: number;
  /** One line per trade, sums written out. */
  lines: string[];
  net: number;
}

/** A gap smaller than this is too thin to call; see `advise`. */
export const CLEAR_GAP = 3;

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1)).replace('-', '−');
const signed = (n: number) => (n > 0 ? `+${fmt(n)}` : fmt(n));
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

interface MyTrade { side: 'buy' | 'sell'; price: number; quantity: number }

/** The server hides who else traded, so a trade is mine when my id is on it. */
function myTrades(trades: MatchedTrade[], myId: string | undefined): MyTrade[] {
  if (!myId) return [];
  return trades
    .filter((t) => t.buyerId === myId || t.sellerId === myId)
    .map((t) => ({
      side: t.buyerId === myId ? 'buy' as const : 'sell' as const,
      price: t.price,
      quantity: t.quantity,
    }));
}

/** What a trade pays if the round ends on `total`: the same sum settlement does. */
const payoff = (t: MyTrade, total: number) =>
  (t.side === 'buy' ? total - t.price : t.price - total) * t.quantity;

/**
 * Which side of a price does the player's estimate favour?
 *
 * Only a clear gap gets a recommendation. The price itself carries news: an
 * honest trader's quote is built from THEIR card, so a high quote also means the
 * total is likelier to be high. That eats most of a small gap, which is why
 * "estimate 1 above the price, so buy" would be bad advice. The unit test runs
 * every pair of cards to check that following this pays on average.
 */
export function advise(estimate: number, bid: number, ask: number): 'buy' | 'sell' | 'pass' {
  if (estimate - ask >= CLEAR_GAP) return 'buy';
  if (bid - estimate >= CLEAR_GAP) return 'sell';
  return 'pass';
}

export function buildRecap(trades: MatchedTrade[], myId: string | undefined, total: number): Recap {
  const mine = myTrades(trades, myId);
  const net = mine.reduce((sum, t) => sum + payoff(t, total), 0);
  const lines = mine.slice(0, 3).map((t) => {
    const size = t.quantity > 1 ? ` (x ${t.quantity})` : '';
    const sum = t.side === 'buy'
      ? `${fmt(total)} − ${fmt(t.price)}`
      : `${fmt(t.price)} − ${fmt(total)}`;
    return `You ${t.side === 'buy' ? 'bought' : 'sold'} at ${fmt(t.price)}: ${sum}${size} = ${signed(payoff(t, total))}.`;
  });
  if (mine.length > 3) lines.push(`And ${plural(mine.length - 3, 'more trade')}.`);
  if (mine.length > 1) lines.push(`Together: ${signed(net)}.`);
  if (mine.length === 0) lines.push('You made no trades, so you neither gained nor lost.');
  return { total, lines, net };
}

function revealStep(s: GuideState, myCard: number, estimate: number): GuideStep {
  const card = s.revealed[s.revealed.length - 1];
  const before = estimateFairValue(myCard, s.revealed.slice(0, -1), s.playerCount);
  const average = DECK_MEAN.toFixed(1);
  const direction = card > DECK_MEAN ? 'up' : 'down';
  const mine = myTrades(s.trades, s.myId);
  const paper = mine.reduce((sum, t) => sum + payoff(t, estimate), 0);

  const body = [
    `An average card is about ${average}, so this ${direction === 'up' ? 'high' : 'low'} one moves your estimate `
      + `${direction} from ${before.toFixed(1)} to ${estimate.toFixed(1)}.`,
  ];
  if (mine.length > 0) {
    body.push(
      `If the total landed there, your ${plural(mine.length, 'trade')} would `
        + `${paper >= 0 ? 'make' : 'lose'} ${Math.abs(paper).toFixed(1)}.`,
    );
  }
  body.push(
    s.phase === 'turn'
      ? 'The third shared card stays face down until the end. This is the last chance to trade.'
      : 'Old prices are cancelled when a card turns. Ask someone for a new one.',
  );
  return {
    id: 'reveal',
    title: `The ${s.phase === 'turn' ? 'second' : 'first'} shared card is ${fmt(card)}`,
    body,
  };
}

/**
 * A bot may ask the player for a price at any moment. That is worth a line, but
 * not worth replacing the lesson on screen, so it is added to the current step.
 */
function askedNote(s: GuideState, estimate: number): string[] {
  if (!s.incoming) return [];
  const mid = Math.round(estimate);
  return [
    `${s.incoming.requesterName} is also asking you for a price. ${fmt(mid - 1)} / ${fmt(mid + 1)} would be fair, `
      + 'or ignore it at no cost.',
  ];
}

export function guideStep(s: GuideState): GuideStep | null {
  if (s.phase === 'waiting') {
    const enough = s.playerCount >= 2;
    return {
      id: 'ready',
      title: 'I’m the Dealer. Let’s play one round together',
      body: [
        'Everyone gets one hidden card, and three shared cards go in the middle. '
          + 'You will be buying and selling one number: the total of all of them.',
        enough
          ? 'The traders at this table quote honest prices. Nobody bluffs. The first round runs slowly.'
          : 'You need someone to trade with. Use Add Bot below to seat a trader.',
      ],
    };
  }

  // Round 1's result. It shows under the settlement screen, then stays up at
  // the start of round 2, where the player can actually read it.
  const resultStillFresh = s.phase === 'finished' || (s.roundNumber === 2 && s.phase === 'blind');
  if (s.recap && resultStillFresh) {
    return {
      id: 'result',
      title: `Round 1 ended on a total of ${fmt(s.recap.total)}`,
      body: s.recap.lines,
      advice: 'One round is mostly luck of the cards. Buying below your estimate and selling above it '
        + 'pays off over many.',
    };
  }

  const trading = s.phase === 'blind' || s.phase === 'flop' || s.phase === 'turn';
  if (!trading || s.myCard === null) return null;
  const estimate = estimateFairValue(s.myCard, s.revealed, s.playerCount);
  const est = estimate.toFixed(1);

  if (s.roundNumber > 1) {
    return {
      id: 'reminder',
      title: `Your estimate: ${est}`,
      body: ['Buy well below it, sell well above it.'],
    };
  }

  const quote = s.myQuote;
  if (quote?.status === 'pending') {
    return {
      id: 'waiting',
      title: `${quote.targetName} is working out a price`,
      body: ['You will see two numbers: the price they pay to buy, and the price they charge to sell.'],
    };
  }

  if (quote?.status === 'quoted' && quote.bidPrice !== undefined && quote.askPrice !== undefined) {
    const [bid, ask] = [quote.bidPrice, quote.askPrice];
    const advice = {
      buy: `Your estimate is ${est}, well above ${fmt(ask)}. Buying looks good.`,
      sell: `Your estimate is ${est}, well below ${fmt(bid)}. Selling looks good.`,
      pass: `Your estimate is ${est}, close to both prices, so there is little to gain. `
        + 'You can let this one go; it runs out within 20 seconds.',
    }[advise(estimate, bid, ask)];
    return {
      id: 'decide',
      title: 'Buy, sell, or let it pass',
      body: [
        `BUY at ${fmt(ask)} if you think the total ends higher. You gain 1 for each point above ${fmt(ask)} and lose 1 for each point below.`,
        `SELL at ${fmt(bid)} if you think it ends lower. You gain 1 for each point below ${fmt(bid)} and lose 1 for each point above.`,
      ],
      advice,
    };
  }

  const latest = myTrades(s.trades.filter((t) => t.phase === s.phase), s.myId).pop();
  if (latest) {
    const bought = latest.side === 'buy';
    return {
      id: 'traded',
      title: `You ${bought ? 'bought' : 'sold'} at ${fmt(latest.price)}`,
      body: [
        `Now you want the total to end ${bought ? 'above' : 'below'} ${fmt(latest.price)}. `
          + 'Nothing is paid until all the cards are turned over.',
        s.phase === 'turn'
          ? 'You can ask for another price, or wait for the end of the round.'
          : 'You can ask for another price, or wait for the next shared card.',
        ...askedNote(s, estimate),
      ],
    };
  }

  if (s.phase !== 'blind' && s.revealed.length > 0) {
    const step = revealStep(s, s.myCard, estimate);
    return { ...step, body: [...step.body, ...askedNote(s, estimate)] };
  }

  if (!s.cardStepDone) {
    const others = s.playerCount + 3 - 1;
    return {
      id: 'card',
      title: `Your card is ${fmt(s.myCard)}. Only you can see it`,
      body: [
        `This round deals ${others + 1} cards. You know one of them. The other ${others} average about ${DECK_MEAN.toFixed(1)} each.`,
        `So your best estimate of the total is about ${est}. That is the “fair” number on the table.`,
      ],
    };
  }

  return {
    id: 'ask',
    title: 'Ask someone for a price',
    body: [
      'Under “Ask a player for a price”, tap a name. They must answer with two prices, 2 apart.',
      `Keep your estimate in mind: ${est}. You never have to trade.`,
      ...askedNote(s, estimate),
    ],
  };
}
