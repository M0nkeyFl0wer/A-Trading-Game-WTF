/**
 * The debrief (issue #33): what the table believed, what was true, and what
 * that says about this round.
 *
 * Everything here is a pure function of the settled round, so every claim the
 * settlement screen makes can be tested. The rule for the wording is simple:
 * a sentence may only say what the numbers show. If nobody clearly did a thing,
 * no name is given.
 */
import { estimateFairValue, PHASE_SEQUENCE } from '@trading-game/shared';
import type { ConsensusPoint, MatchedTrade } from '@trading-game/shared';

// ---------------------------------------------------------------------------
// Thresholds, in points of the total. For scale: one unseen card is typically
// 6 or 7 points away from the deck's average.
// ---------------------------------------------------------------------------

/** Below this a difference rounds to zero on screen, so it is not worth a claim. */
const NOTICEABLE = 0.5;
/** The table's price is "far off" when it misses the truth by at least this much. */
export const FAR_OFF = 5;
/**
 * A trade is "near" the table's price within this distance. It must stay below
 * FAR_OFF: that guarantees a near trade is on the wrong side of the truth too,
 * and so really did lose money.
 */
export const NEAR = 4;

export interface DebriefInput {
  settlementTotal: number;
  /** The final consensus. All that is known on rooms dealt before #33. */
  consensus: number | null;
  /** Null on rooms dealt before the server recorded it. */
  history: ConsensusPoint[] | null;
  matchedTrades: MatchedTrade[];
  communityCards: number[];
  /** How many players were DEALT IN. Someone may have joined or left since. */
  seatCount: number;
  myId: string | null;
  myCard: number | null;
}

export interface Dragger {
  id: string;
  name: string;
  /** Net points of extra error this player added. Always positive. */
  points: number;
  /** Set only when every harmful move they made went the same way. */
  direction: 'up' | 'down' | null;
}

export interface Herded {
  id: string;
  name: string;
  side: 'bought' | 'sold';
  price: number;
  /** The table's price just before this trade. */
  consensus: number;
  loss: number;
}

export interface PnlSplit {
  read: number;
  luck: number;
  /** Always exactly read + luck. */
  total: number;
  tradeCount: number;
}

export interface Debrief {
  truth: number;
  finalConsensus: number | null;
  /** Empty when the round has no history. */
  path: ConsensusPoint[];
  /** Did any quote or trade happen? Null when we cannot know (no history). */
  moved: boolean | null;
  /** Usually one player; more only on an exact tie; empty if nobody did harm. */
  draggers: Dragger[];
  /** One entry per player, their costliest such trade, worst first. */
  herded: Herded[];
  /** Null when I was not dealt in. */
  mine: PnlSplit | null;
}

/** Whole cents, and never "-0". */
const cents = (n: number) => Math.round(n * 100) / 100 + 0;

/**
 * Who dragged the table's price furthest from the truth?
 *
 * Each quote or trade moves the price one step. The step's harm is how much
 * bigger the miss became: |after - truth| - |before - truth|. It is negative
 * when the step helped. A player's score is the sum over all their steps, so
 * someone who pushed the price 5 points wrong and then 5 points back scores 0.
 *
 * A quote is charged to the player who named the price; a trade to the player
 * who chose to act on it, because that choice is what moved the price again.
 */
export function findDraggers(history: ConsensusPoint[], truth: number): Dragger[] {
  const scores = new Map<string, { name: string; points: number; ups: number; downs: number }>();

  history.forEach((step, i) => {
    if (i === 0 || !step.actorId) return;
    const before = history[i - 1].value;
    const harm = Math.abs(step.value - truth) - Math.abs(before - truth);
    const score = scores.get(step.actorId)
      ?? { name: step.actorName ?? 'A player', points: 0, ups: 0, downs: 0 };
    score.points += harm;
    if (harm > 0) {
      if (step.value > before) score.ups++;
      else score.downs++;
    }
    scores.set(step.actorId, score);
  });

  const worst = Math.max(0, ...[...scores.values()].map((s) => s.points));
  if (worst < NOTICEABLE) return [];
  return [...scores.entries()]
    // The tolerance only absorbs floating-point noise; a tie must be a real tie.
    .filter(([, s]) => worst - s.points < 1e-6)
    .map(([id, s]) => ({
      id,
      name: s.name,
      points: s.points,
      direction: s.downs === 0 ? 'up' : s.ups === 0 ? 'down' : null,
    }));
}

/**
 * Who got herded: bought while the table's price was far too high, or sold
 * while it was far too low, at a price close to the table's.
 *
 * Being led by the crowd means being led by OTHER people. So a player's own
 * pushes are taken off the miss first, and if the rest of the table was not far
 * off without them, they were following themselves and are not listed.
 *
 * "The table's price" is the one showing just BEFORE the trade, since that is
 * what the player could see. This describes what happened, not what anyone was
 * thinking: a player may have had their own reasons for the same trade.
 */
export function findHerded(history: ConsensusPoint[], truth: number): Herded[] {
  const worst = new Map<string, Herded>();
  /** How far each player has moved the price so far: up is positive. */
  const pushed = new Map<string, number>();

  history.forEach((step, i) => {
    if (i === 0) return;
    const consensus = history[i - 1].value;
    const pushedBefore = new Map(pushed);
    if (step.actorId) {
      pushed.set(step.actorId, (pushed.get(step.actorId) ?? 0) + step.value - consensus);
    }
    if (step.cause !== 'fill' || step.price === undefined) return;
    // Both sides of the same player: no one was led anywhere.
    if (step.buyerId === step.sellerId) return;
    const miss = consensus - truth;
    if (Math.abs(miss) < FAR_OFF || Math.abs(step.price - consensus) > NEAR) return;

    // Price too high: the buyer lost. Price too low: the seller did.
    const tooHigh = miss > 0;
    const id = tooHigh ? step.buyerId : step.sellerId;
    const name = tooHigh ? step.buyerName : step.sellerName;
    if (!id) return;
    const ownPart = (pushedBefore.get(id) ?? 0) * Math.sign(miss);
    if (Math.abs(miss) - ownPart < FAR_OFF) return;
    const loss = Math.abs(step.price - truth) * (step.quantity ?? 1);
    const known = worst.get(id);
    if (known && known.loss >= loss) return;
    worst.set(id, {
      id,
      name: name ?? 'A player',
      side: tooHigh ? 'bought' : 'sold',
      price: step.price,
      consensus,
      loss,
    });
  });

  return [...worst.values()].sort((a, b) => b.loss - a.loss);
}

/**
 * Split my P&L into "good read" and "luck".
 *
 *   read = the edge I had when I traded: my fair value at that moment against
 *          the price (fair - price if I bought, price - fair if I sold).
 *          My fair value uses my own card and the community cards that were
 *          face up IN THAT PHASE -- not the ones turned over later.
 *   luck = everything else: how the cards I could not see turned out.
 *
 * The two add up to my P&L exactly, because luck is computed as the remainder.
 * One honest limit: anything I worked out from how other people quoted also
 * lands in "luck", as the game cannot see inside my head.
 */
export function splitMyPnl(
  trades: MatchedTrade[],
  myId: string,
  myCard: number,
  communityCards: number[],
  seatCount: number,
  truth: number,
): PnlSplit {
  let read = 0;
  let total = 0;
  let tradeCount = 0;

  for (const trade of trades) {
    const revealed =
      PHASE_SEQUENCE.find((p) => p.phase === trade.phase)?.communityCardsRevealed ?? 0;
    const fair = estimateFairValue(myCard, communityCards.slice(0, revealed), seatCount);
    // +1 when I bought, -1 when I sold. Checking both sides separately makes a
    // trade with myself cancel out, exactly as settlement does.
    const direction = (trade.buyerId === myId ? 1 : 0) - (trade.sellerId === myId ? 1 : 0);
    if (trade.buyerId === myId || trade.sellerId === myId) tradeCount++;
    read += direction * (fair - trade.price) * trade.quantity;
    total += direction * (truth - trade.price) * trade.quantity;
  }

  // Round read and total first, then take the difference, so the three numbers
  // on screen still add up to the cent.
  read = cents(read);
  total = cents(total);
  return { read, luck: cents(total - read), total, tradeCount };
}

export function buildDebrief(input: DebriefInput): Debrief {
  const { settlementTotal: truth, history, myId, myCard } = input;
  const path = history ?? [];
  const draggers = findDraggers(path, truth);
  return {
    truth,
    finalConsensus: path.at(-1)?.value ?? input.consensus,
    path,
    moved: history ? path.some((p) => p.cause === 'quote' || p.cause === 'fill') : null,
    draggers,
    // Whoever led the price astray is not also described as following it.
    herded: findHerded(path, truth).filter((h) => !draggers.some((d) => d.id === h.id)),
    mine:
      myId !== null && myCard !== null
        ? splitMyPnl(input.matchedTrades, myId, myCard, input.communityCards, input.seatCount, truth)
        : null,
  };
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

/** A price as a person would say it: 57, or 57.5 -- never 57.4999. */
export const priceText = (n: number) => String(Math.round(n * 10) / 10 + 0);
const points = (n: number) => `${Math.round(n)} ${Math.round(n) === 1 ? 'point' : 'points'}`;

const list = (names: string[]) =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/**
 * Two to three plain sentences for someone who has never traded. My own P&L is
 * told separately, next to its numbers (see splitSentence).
 */
export function debriefSentences(d: Debrief, myId: string | null): string[] {
  const out: string[] = [];
  const nameOf = (p: { id: string; name: string }) => (p.id === myId ? 'You' : p.name);

  // 1. Belief against truth.
  if (d.finalConsensus !== null) {
    // The gap is taken from the ROUNDED price, so a reader who subtracts the two
    // numbers in the sentence gets the number in the sentence.
    const shown = Math.round(d.finalConsensus) + 0;
    const gap = shown - d.truth;
    const verdict =
      gap === 0 ? 'almost exactly right' : `${points(Math.abs(gap))} too ${gap > 0 ? 'high' : 'low'}`;
    out.push(
      d.moved === false
        ? `Nobody named a price or traded, so the table stayed on its opening guess of ${shown}. The truth was ${d.truth}.`
        : `The table settled on ${shown}. The truth was ${d.truth}, so the table was ${verdict}.`,
    );
  }

  // 2. Who moved it the wrong way.
  if (d.draggers.length === 1) {
    const [who] = d.draggers;
    const push = who.direction ? `pushed the price ${who.direction}, away from the truth,` : 'pulled the price away from the truth';
    out.push(`${nameOf(who)} ${push} more than anyone else: ${points(who.points)} overall.`);
  } else if (d.draggers.length > 1) {
    out.push(
      `${list(d.draggers.map(nameOf))} pulled the price away from the truth equally: ${points(d.draggers[0].points)} each.`,
    );
  } else if (d.moved) {
    out.push('No single player pulled the price noticeably further from the truth overall.');
  }

  // 3. Who went along with it. My own trade first: it is the one I can learn from.
  const lead = d.herded.find((h) => h.id === myId) ?? d.herded[0];
  if (lead) {
    const others = d.herded.filter((h) => h !== lead).map(nameOf);
    const also = others.length ? ` ${list(others)} lost the same way.` : '';
    out.push(
      // States what they did, not why: we can see the trade, not the reasoning.
      `${nameOf(lead)} traded in line with the table and lost by it: ${lead.side} at ${priceText(lead.price)} ` +
        `when the table's price was ${priceText(lead.consensus)}.${also}`,
    );
  }

  return out;
}

/** What my read/luck split means, in one or two sentences. */
export function splitSentence(split: PnlSplit): string {
  if (split.tradeCount === 0) {
    return "You didn't trade this round, so there is nothing to split.";
  }
  const read =
    Math.abs(split.read) < NOTICEABLE
      ? 'You traded at about the price your cards suggested.'
      : split.read > 0
        ? 'You traded at better prices than your cards suggested.'
        : 'You traded at worse prices than your cards suggested.';
  const luck =
    Math.abs(split.luck) < NOTICEABLE
      ? 'The cards you couldn’t see made almost no difference.'
      : split.luck > 0
        ? 'The cards you couldn’t see then fell your way.'
        : 'The cards you couldn’t see then went against you.';
  return `${read} ${luck}`;
}
