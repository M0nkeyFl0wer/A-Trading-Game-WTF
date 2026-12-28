import { describe, expect, it } from 'vitest';
import {
  buildCharacterMedia,
  registerCharacter,
  unregisterCharacter,
} from '@trading-game/shared';
import {
  computeComposure,
  computePositionSnapshot,
  deriveTellExpression,
  evaluateRoomExpressions,
  getTellReliability,
  selectTellBanter,
} from '../agents/composure';
import { bluffedQuoteMid, createPersonalityAgent } from '../agents/personalities';
import { gameEngine } from '../services/gameEngine';
import { sanitizeRoomForPlayer } from '../lib/sanitize';
import type { RoomRecord } from '../services/roomService';

function seededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function makeRoom(): RoomRecord {
  const now = Date.now();
  return {
    id: 'room_composure_test',
    name: 'Composure Test',
    hostId: 'human-1',
    hostName: 'Alice',
    maxPlayers: 5,
    status: 'blind',
    createdAt: now,
    updatedAt: now,
    roundNumber: 1,
    players: [
      { id: 'human-1', name: 'Alice', joinedAt: now, balance: 1000, character: 'DEALER' },
      { id: 'bot-rookie', name: 'Rookie', joinedAt: now, balance: 1000, character: 'ROOKIE', isBot: true },
      { id: 'bot-whale', name: 'Whale', joinedAt: now, balance: 1000, character: 'WHALE', isBot: true },
      { id: 'bot-bull', name: 'Bull', joinedAt: now, balance: 1000, character: 'BULL', isBot: true },
    ],
  };
}

describe('composure & tells model (issues #29, #36)', () => {
  it('lowers composure when losing or over-exposed and raises it when winning', () => {
    const baseline = computeComposure({ unrealizedPnl: 0, netPosition: 0, maxPosition: 4 });
    const losingExposed = computeComposure({
      unrealizedPnl: -40,
      netPosition: 4,
      maxPosition: 4,
      bluffDeviation: 10,
    });
    const winning = computeComposure({ unrealizedPnl: 45, netPosition: 1, maxPosition: 4 });

    expect(losingExposed).toBeLessThan(0.25);
    expect(losingExposed).toBeLessThan(baseline);
    expect(winning).toBeGreaterThan(0.8);
    expect(winning).toBeGreaterThan(baseline);
  });

  it('high-reliability ROOKIE leaks nervous/tilted under pressure while low-reliability WHALE fakes confident/neutral', () => {
    const pressuredComposure = computeComposure({
      unrealizedPnl: -35,
      netPosition: 4,
      maxPosition: 4,
      bluffDeviation: 12,
    });

    const trials = 200;
    const rngRookie = seededRng(101);
    const rngWhale = seededRng(101);

    let rookieLeaks = 0;
    let whaleConfidentFakes = 0;
    let whaleMasks = 0;

    for (let i = 0; i < trials; i += 1) {
      const rookieExpr = deriveTellExpression(
        'ROOKIE',
        pressuredComposure,
        { isBluffing: true },
        rngRookie,
      );
      if (rookieExpr === 'nervous' || rookieExpr === 'tilted') rookieLeaks += 1;

      const whaleExpr = deriveTellExpression(
        'WHALE',
        pressuredComposure,
        { isBluffing: true },
        rngWhale,
      );
      if (whaleExpr === 'confident') whaleConfidentFakes += 1;
      if (whaleExpr === 'confident' || whaleExpr === 'neutral') whaleMasks += 1;
    }

    // ROOKIE (reliability 0.90) should leak the vast majority of the time
    expect(rookieLeaks / trials).toBeGreaterThan(0.75);
    // WHALE (reliability 0.20) should mask/fake most of the time, including showing 'confident'
    expect(whaleMasks / trials).toBeGreaterThan(0.65);
    expect(whaleConfidentFakes).toBeGreaterThan(50);
  });

  it('computes net position and mark-to-fair unrealized PnL accurately', () => {
    const snap = computePositionSnapshot(
      'bot-rookie',
      [
        {
          id: 't1',
          buyerId: 'bot-rookie',
          buyerName: 'Rookie',
          sellerId: 'bot-whale',
          sellerName: 'Whale',
          price: 60,
          quantity: 2,
          buyOrderId: 'b1',
          sellOrderId: 's1',
          phase: 'blind',
          timestamp: Date.now(),
        },
      ],
      45,
    );
    expect(snap.netPosition).toBe(2);
    expect(snap.unrealizedPnl).toBe(-30);
  });

  it('updates playerExpressions across deal, quote, fill, settle and exposes them safely via sanitizeRoomForPlayer', () => {
    const room = makeRoom();
    room.gameState = gameEngine.dealRound(room);

    // At deal time everyone starts neutral
    expect(room.gameState.playerExpressions).toEqual({
      'human-1': 'neutral',
      'bot-rookie': 'neutral',
      'bot-whale': 'neutral',
      'bot-bull': 'neutral',
    });

    // Simulate a heavy offside trade for Rookie (bought at 90 when fair value is ~55)
    room.gameState = gameEngine.requestQuote(room, 'bot-rookie', 'Rookie', 'bot-whale', 'Whale');
    const quoteId = room.gameState.quotes![0].id;
    room.gameState = gameEngine.respondToQuote(room, quoteId, 88, 90);
    room.gameState = gameEngine.recordQuoteTrade(room, quoteId, 'lift').gameState;

    // Deterministic evaluation confirms Rookie leaks nervous/tilted when deeply offside
    const evalExprs = evaluateRoomExpressions(room, room.gameState, () => 0.1);
    expect(['nervous', 'tilted']).toContain(evalExprs['bot-rookie']);
    expect(evalExprs['human-1']).toBe('neutral');

    // Sanitizer passes playerExpressions through without exposing hidden opponent cards
    const sanitized = sanitizeRoomForPlayer(room, 'human-1');
    expect(sanitized.gameState.playerExpressions).toBeDefined();
    expect(sanitized.gameState.playerExpressions['bot-rookie']).toBeTruthy();
    const rookieCard = sanitized.gameState.playerCards.find((c: any) => c.id === 'bot-rookie');
    expect(rookieCard.value).toBeNull();

    // Settlement reveals winner gloating
    const settled = gameEngine.settleRound(room);
    const winner = settled.players.find((p) => p.isWinner)!;
    expect(settled.gameState.playerExpressions?.[winner.id]).toBe('gloating');
  });

  it('returns composure-flavored banter lines for expressive tell states', () => {
    expect(selectTellBanter('ROOKIE', 'nervous', () => 0)).toBeTruthy();
    expect(selectTellBanter('WHALE', 'confident', () => 0)).toBeTruthy();
    expect(selectTellBanter('DEALER', 'neutral', () => 0)).toBeNull();
  });

  it('resolves a 6th custom-registered character across bluff, strategy, and tells with zero logic changes (#34)', () => {
    registerCharacter({
      id: 'SHARK',
      slug: 'shark',
      name: 'Loan Shark',
      role: 'Predatory Arb',
      traits: ['sharp'],
      voice: {
        voiceId: 'SHARK_VOICE',
        style: 'dramatic',
        personaStyle: 'sharp',
        catchphrases: ['Blood in the water.'],
        commentary: ['Fading the tape.'],
      },
      strategy: {
        aggressiveness: 0.9,
        riskTolerance: 0.8,
        spreadWidth: 2,
        maxPosition: 7,
        maxOrdersPerTick: 2,
        commentFrequency: 0.5,
      },
      bluff: { deception: -8, consensusPush: 0, noise: 0 },
      tells: { reliability: 0.12 },
      media: buildCharacterMedia('shark', '#ec4899', '\u{1F988}'),
    });

    try {
      expect(getTellReliability('SHARK')).toBe(0.12);
      expect(bluffedQuoteMid('SHARK', 50, 50, () => 0.5)).toBe(42);
      const agent = createPersonalityAgent('bot-shark', 'Shark', 'SHARK');
      expect(agent.config.maxPosition).toBe(7);
      expect(agent.config.aggressiveness).toBe(0.9);
    } finally {
      unregisterCharacter('SHARK');
    }
  });
});
