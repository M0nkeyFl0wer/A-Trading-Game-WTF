/**
 * Bot composure & unreliable tells model (issues #29, #36).
 *
 * Internal `composure` in [0, 1] shifts with mark-to-fair unrealized P&L,
 * position exposure, and active bluffing pressure. It NEVER leaves the server
 * directly — only the rendered `TellExpression` leaks out, filtered through
 * each character's `TELL_RELIABILITY`:
 *
 *   - High reliability (ROOKIE = 0.90): leaks real state ('nervous' / 'tilted')
 *     when losing or over-exposed.
 *   - Low reliability  (WHALE  = 0.20): masks pressure and fakes 'confident' or
 *     'neutral' while bluffing or over-exposed.
 */

import {
  TELL_RELIABILITY,
  estimateFairValue,
  type CharacterType,
  type MatchedTrade,
  type QuoteRequest,
  type TellExpression,
} from '@trading-game/shared';
import { PERSONALITY_CONFIGS } from './personalities';
import type { RoomRecord } from '../services/roomService';
import type { RoomGameState } from '../services/gameEngine';

export interface ComposureInput {
  /** Mark-to-fair (or realized settlement) P&L in points/dollars for the round. */
  unrealizedPnl: number;
  /** Signed net contract position (>0 long, <0 short). */
  netPosition: number;
  /** Character's comfortable max position (defaults to 4). */
  maxPosition?: number;
  /** Absolute deviation in points of recent quotes from honest fair value. */
  bluffDeviation?: number;
  /** Whether the round has settled. */
  isFinished?: boolean;
  /** Whether this player finished with the winning balance / positive settlement. */
  isWinner?: boolean;
}

export interface TellContext {
  isBluffing?: boolean;
  isFinished?: boolean;
  isWinner?: boolean;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export function getTellReliability(character: string): number {
  const key = character.trim().toUpperCase() as CharacterType;
  return TELL_RELIABILITY[key] ?? 0.5;
}

/**
 * Compute internal composure in [0, 1] (1 = ice-cold/winning, 0 = rattled/tilted).
 */
export function computeComposure(input: ComposureInput): number {
  if (input.isFinished) {
    if (input.isWinner) return clamp(0.85 + Math.max(0, input.unrealizedPnl) / 200, 0.85, 1.0);
    if (input.unrealizedPnl <= -20) return 0.14;
    if (input.unrealizedPnl < 0) return 0.30;
    return 0.55;
  }

  const maxPos = Math.max(1, input.maxPosition ?? 4);
  const exposureRatio = Math.abs(input.netPosition) / maxPos;
  const pnlTerm = clamp(input.unrealizedPnl / 60, -0.38, 0.35);
  const exposurePenalty = clamp(exposureRatio * 0.28, 0, 0.32);
  const bluffPenalty = clamp((input.bluffDeviation ?? 0) / 100, 0, 0.15);

  return clamp(0.58 + pnlTerm - exposurePenalty - bluffPenalty, 0, 1);
}

/**
 * Map internal composure to the honest (unmasked) facial expression.
 */
export function honestExpressionForComposure(
  composure: number,
  context: Pick<TellContext, 'isFinished' | 'isWinner'> = {},
): TellExpression {
  if (context.isFinished && context.isWinner) return 'gloating';
  if (composure >= 0.80) return 'gloating';
  if (composure >= 0.60) return 'confident';
  if (composure >= 0.42) return 'neutral';
  if (composure >= 0.24) return 'nervous';
  return 'tilted';
}

/**
 * Derive the VISIBLE facial expression shown to other players.
 *
 * With probability `reliability` the character leaks its honest expression;
 * otherwise it masks/fakes composure:
 *   - Under pressure or while bluffing -> fakes 'confident' (65%) or 'neutral' (35%)
 *   - When genuinely ahead/gloating    -> hides tell behind 'neutral' poker face
 */
export function deriveTellExpression(
  character: string,
  composure: number,
  context: TellContext = {},
  rng: () => number = Math.random,
): TellExpression {
  const honest = honestExpressionForComposure(composure, context);

  // At settlement the cards are face-up — no more reason to hide the reaction.
  if (context.isFinished) {
    return honest;
  }

  const reliability = getTellReliability(character);
  const leakRoll = rng();
  if (leakRoll < reliability) {
    return honest;
  }

  // Masking / faking branch:
  const underPressure = composure < 0.45 || Boolean(context.isBluffing);
  if (underPressure) {
    return rng() < 0.65 ? 'confident' : 'neutral';
  }
  if (honest === 'gloating') {
    return 'neutral';
  }
  return 'neutral';
}

/**
 * Compute a player's net position and mark-to-fair unrealized P&L for the current round.
 */
export function computePositionSnapshot(
  playerId: string,
  trades: MatchedTrade[],
  markPrice: number,
): { netPosition: number; unrealizedPnl: number } {
  let netPosition = 0;
  let unrealizedPnl = 0;

  for (const t of trades) {
    if (t.buyerId === playerId) {
      netPosition += t.quantity;
      unrealizedPnl += (markPrice - t.price) * t.quantity;
    } else if (t.sellerId === playerId) {
      netPosition -= t.quantity;
      unrealizedPnl += (t.price - markPrice) * t.quantity;
    }
  }

  return { netPosition, unrealizedPnl };
}

function recentBluffDeviation(
  playerId: string,
  quotes: QuoteRequest[] | undefined,
  fairValue: number,
): number {
  if (!quotes || quotes.length === 0) return 0;
  for (let i = quotes.length - 1; i >= 0; i -= 1) {
    const q = quotes[i];
    if (q.targetId === playerId && q.bidPrice !== undefined && q.askPrice !== undefined) {
      const mid = (q.bidPrice + q.askPrice) / 2;
      return Math.abs(mid - fairValue);
    }
  }
  return 0;
}

/**
 * Evaluate visible tell expressions for every player in the room.
 * Human seats stay 'neutral' during live play (and react at settlement);
 * bots compute composure from their private card + trades + bluffing and
 * emit an unreliable tell expression through `deriveTellExpression`.
 */
export function evaluateRoomExpressions(
  room: Pick<RoomRecord, 'players'>,
  gs: Pick<
    RoomGameState,
    'phase' | 'playerCards' | 'revealedCommunityCards' | 'matchedTrades' | 'quotes' | 'pnl'
  >,
  rng: () => number = Math.random,
): Record<string, TellExpression> {
  const expressions: Record<string, TellExpression> = {};
  const isFinished = gs.phase === 'finished';
  const playerCount = room.players.length;

  for (const player of room.players) {
    if (isFinished) {
      const realized = gs.pnl?.[player.id] ?? 0;
      const composure = computeComposure({
        unrealizedPnl: realized,
        netPosition: 0,
        isFinished: true,
        isWinner: Boolean(player.isWinner),
      });
      expressions[player.id] = deriveTellExpression(
        player.character,
        composure,
        { isFinished: true, isWinner: Boolean(player.isWinner) },
        rng,
      );
      continue;
    }

    if (!player.isBot) {
      expressions[player.id] = 'neutral';
      continue;
    }

    const card = gs.playerCards.find((c) => c.id === player.id);
    if (!card) {
      expressions[player.id] = 'neutral';
      continue;
    }

    const fairValue = estimateFairValue(card.value, gs.revealedCommunityCards, playerCount);
    const { netPosition, unrealizedPnl } = computePositionSnapshot(
      player.id,
      gs.matchedTrades,
      fairValue,
    );
    const bluffDeviation = recentBluffDeviation(player.id, gs.quotes, fairValue);
    const maxPosition = PERSONALITY_CONFIGS[player.character]?.maxPosition ?? 4;

    const composure = computeComposure({
      unrealizedPnl,
      netPosition,
      maxPosition,
      bluffDeviation,
    });

    expressions[player.id] = deriveTellExpression(
      player.character,
      composure,
      { isBluffing: bluffDeviation >= 4 },
      rng,
    );
  }

  return expressions;
}

const TELL_BANTER: Record<TellExpression, Partial<Record<CharacterType, string[]>>> = {
  nervous: {
    ROOKIE: ['Uh... maybe I sized up too fast.', 'Wait, is the total really that high?'],
    BULL: ['Just a little turbulence... right?', 'Holding tight here.'],
    BEAR: ['Numbers are getting noisy.', 'Too much froth on this tape.'],
    WHALE: ['Checking my book.'],
    DEALER: ['Volume is heating up.'],
  },
  tilted: {
    ROOKIE: ['Oh no, I am way offside!', 'Why did I take that quote?!'],
    BULL: ['Who is dumping into my bid?!', 'This tape makes zero sense!'],
    BEAR: ['Completely irrational market!', 'This bubble has to pop!'],
    WHALE: ['Interesting fill.'],
    DEALER: ['Sharp swing on the floor.'],
  },
  confident: {
    ROOKIE: ['I think I actually get this!', 'Feeling good about this price.'],
    BULL: ['Easy bid. Bring more size!', 'Momentum is all ours!'],
    BEAR: ['Right where I wanted it.', 'Textbook mispricing.'],
    WHALE: ['Size for size. Easy.', 'I set the price here.'],
    DEALER: ['Clean two-way market.'],
  },
  gloating: {
    ROOKIE: ['No way, I crushed that hand!', 'Did you see that print?!'],
    BULL: ['To the moon! Too easy!', 'Printed right in my pocket!'],
    BEAR: ['Told you it was overpriced.', 'Gravity always wins.'],
    WHALE: ['The ocean always collects.', 'As expected.'],
    DEALER: ['Well played, traders.'],
  },
  neutral: {},
};

/**
 * Optional composure-driven banter line for a character's rendered expression.
 */
export function selectTellBanter(
  character: string,
  expression: TellExpression,
  rng: () => number = Math.random,
): string | null {
  const key = character.trim().toUpperCase() as CharacterType;
  const pool = TELL_BANTER[expression]?.[key];
  if (!pool || pool.length === 0) return null;
  return pool[Math.floor(rng() * pool.length)];
}
