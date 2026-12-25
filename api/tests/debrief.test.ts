/**
 * The server half of the debrief (issue #33):
 *   1. the engine records every step the consensus takes, and who caused it;
 *   2. those names never leave the server while the round is live;
 *   3. a host can deal early, but never on top of a live round, and an early
 *      deal is not overwritten by the automatic one it replaced.
 *
 * DB_PATH comes from tests/setup.ts (a throwaway file per process).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { NEXT_ROUND_DELAY_MS, type ConsensusPoint } from '@trading-game/shared';
import { gameEngine, neutralConsensus } from '../services/gameEngine';
import { sanitizeRoomForPlayer } from '../lib/sanitize';
import type { RoomRecord } from '../services/roomService';

const player = (id: string) => ({
  id,
  name: id.toUpperCase(),
  joinedAt: 0,
  balance: 1_000,
  character: 'DEALER',
});

function dealtRoom(): RoomRecord {
  const room: RoomRecord = {
    id: 'room_DEBRIEF',
    name: 'Debrief',
    hostId: 'alice',
    hostName: 'ALICE',
    maxPlayers: 5,
    status: 'blind',
    players: ['alice', 'bob', 'cara'].map(player),
    createdAt: 0,
    updatedAt: 0,
    roundNumber: 1,
  };
  room.gameState = gameEngine.dealRound(room);
  return room;
}

/** alice asks bob, bob makes `bid` / `bid + 2`, and alice optionally trades. */
function quote(room: RoomRecord, bid: number, side?: 'hit' | 'lift') {
  room.gameState = gameEngine.requestQuote(room, 'alice', 'ALICE', 'bob', 'BOB');
  const id = room.gameState.quotes!.at(-1)!.id;
  room.gameState = gameEngine.respondToQuote(room, id, bid, bid + 2);
  if (side) room.gameState = gameEngine.recordQuoteTrade(room, id, side).gameState;
}

describe('consensus history (#33)', () => {
  it('starts with the opening value and records quotes and fills with their authors', () => {
    const room = dealtRoom();
    quote(room, 60, 'lift');

    const [deal, quoted, fill] = room.gameState!.consensusHistory!;
    expect(deal).toMatchObject({ cause: 'deal', phase: 'blind', value: neutralConsensus(3) });
    expect(deal.actorId).toBeUndefined();
    // Bob named the price; alice chose to trade on it.
    expect(quoted).toMatchObject({ cause: 'quote', actorId: 'bob', actorName: 'BOB', price: 61 });
    expect(fill).toMatchObject({
      cause: 'fill', actorId: 'alice', actorName: 'ALICE', price: 62,
      buyerId: 'alice', sellerId: 'bob', quantity: 1,
    });
    // The last step is always the live number.
    expect(fill.value).toBe(room.gameState!.consensus);
  });

  it('marks phases and settlement without moving the value', () => {
    const room = dealtRoom();
    quote(room, 60);
    const value = room.gameState!.consensus;
    room.gameState = gameEngine.advancePhase(room)!;
    room.gameState = gameEngine.advancePhase(room)!;
    const settled = gameEngine.settleRound(room).gameState;

    const tail = settled.consensusHistory!.slice(-3);
    expect(tail.map((p) => [p.cause, p.phase])).toEqual([
      ['reveal', 'flop'], ['reveal', 'turn'], ['settle', 'finished'],
    ]);
    expect(tail.every((p) => p.value === value)).toBe(true);
  });

  it('records order-book fills against the player whose order crossed', () => {
    const room = dealtRoom();
    room.gameState = gameEngine.submitOrder(room, 'bob', 'BOB', { side: 'ask', price: 50, quantity: 1 }).gameState;
    // A resting order is not a trade, so it is not a step.
    expect(room.gameState.consensusHistory).toHaveLength(1);
    room.gameState = gameEngine.submitOrder(room, 'cara', 'CARA', { side: 'bid', price: 50, quantity: 1 }).gameState;
    expect(room.gameState.consensusHistory!.at(-1)).toMatchObject({
      cause: 'fill', actorId: 'cara', actorName: 'CARA', sellerId: 'bob', price: 50,
    });
  });

  it('starts over on the next deal', () => {
    const room = dealtRoom();
    quote(room, 60, 'hit');
    expect(gameEngine.dealRound(room).consensusHistory).toHaveLength(1);
  });

  it('plays on without a history for a round dealt before the field existed', () => {
    const room = dealtRoom();
    delete room.gameState!.consensusHistory;
    quote(room, 60, 'lift');
    room.gameState = gameEngine.advancePhase(room)!;
    const settled = gameEngine.settleRound(room).gameState;
    // Absent, not partial: half a history would blame the wrong people.
    expect(settled.consensusHistory).toBeUndefined();
    expect(settled.settlementTotal).toBeTypeOf('number');
  });
});

describe('consensus history stays private until settlement (#33)', () => {
  it('is withheld from everyone during play and sent once finished', () => {
    const room = dealtRoom();
    quote(room, 60, 'lift');
    for (const viewer of ['alice', 'bob', 'cara', undefined]) {
      expect(sanitizeRoomForPlayer(room, viewer).gameState).not.toHaveProperty('consensusHistory');
    }

    room.gameState = gameEngine.settleRound(room).gameState;
    room.status = 'finished';
    const seen: ConsensusPoint[] = sanitizeRoomForPlayer(room, 'cara').gameState.consensusHistory;
    expect(seen.map((p) => p.actorName)).toEqual([undefined, 'BOB', 'ALICE', undefined]);
  });
});

describe('next round now (#33)', () => {
  let service: any;
  beforeAll(async () => {
    service = (await import('../services/roomService')).roomService;
  });
  // Clears every armed timer too, so nothing fires into a closed database.
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  /** A two-human table that has just settled round 1, with the auto-deal armed. */
  async function settledTable() {
    vi.useFakeTimers();
    const room = await service.createRoom('Early', 4, 'alice', 'Alice');
    await service.joinRoom(room.id, { id: 'bob', name: 'Bob' });
    await service.startRoom(room.id, 'alice');
    clearTimeout(service.timers.get(room.id).phaseTransition);
    await service.settleRound(room.id);
    return room.id as string;
  }

  it('refuses to deal over a live round', async () => {
    vi.useFakeTimers();
    const room = await service.createRoom('Live', 4, 'alice', 'Alice');
    await service.joinRoom(room.id, { id: 'bob', name: 'Bob' });
    const started = await service.startRoom(room.id, 'alice');
    await expect(service.startRoom(room.id, 'alice')).rejects.toMatchObject({ status: 409 });
    const after = await service.getRoom(room.id);
    expect(after.roundNumber).toBe(1);
    expect(after.gameState.playerCards).toEqual(started.gameState.playerCards);
  });

  it('only the host can deal early', async () => {
    const id = await settledTable();
    await expect(service.startRoom(id, 'bob')).rejects.toMatchObject({ status: 403 });
  });

  it('an early start cancels the pending automatic deal', async () => {
    const id = await settledTable();
    // Start with 5 s of the pause left, so the old timer would land in round 2's
    // first phase (which lasts 30 s).
    vi.advanceTimersByTime(NEXT_ROUND_DELAY_MS - 5_000);
    const early = await service.startRoom(id, 'alice');
    expect(early.roundNumber).toBe(2);
    // Checked directly as well: beginAutomatedRound has its own guard, which
    // would hide a timer that was left armed.
    expect(service.timers.get(id).nextRound).toBeUndefined();

    vi.advanceTimersByTime(10_000);
    const after = await service.getRoom(id);
    expect(after.roundNumber).toBe(2);
    expect(after.status).toBe('blind');
    expect(after.gameState.playerCards).toEqual(early.gameState.playerCards);
  });

  it('still deals by itself when nobody presses the button', async () => {
    const id = await settledTable();
    vi.advanceTimersByTime(NEXT_ROUND_DELAY_MS);
    expect(await service.getRoom(id)).toMatchObject({ roundNumber: 2, status: 'blind' });
  });

  it('goes back to waiting, without paying out twice, if only one player stays', async () => {
    const id = await settledTable();
    await service.leaveRoom(id, 'bob');
    const { players } = await service.getRoom(id);
    await vi.advanceTimersByTimeAsync(NEXT_ROUND_DELAY_MS + 120_000);
    const after = await service.getRoom(id);
    expect(after).toMatchObject({ status: 'waiting', roundNumber: 1 });
    expect(after.players[0].balance).toBe(players[0].balance);
  });

  it('a restart during the debrief re-arms the deal for the time left', async () => {
    const id = await settledTable();
    vi.advanceTimersByTime(20_000);
    service.clearTimers(id); // the old process is gone
    service.recovered = false;
    service.restoreActiveRounds();

    vi.advanceTimersByTime(NEXT_ROUND_DELAY_MS - 21_000);
    expect((await service.getRoom(id)).status).toBe('finished');
    vi.advanceTimersByTime(2_000);
    expect(await service.getRoom(id)).toMatchObject({ roundNumber: 2, status: 'blind' });
  });
});
