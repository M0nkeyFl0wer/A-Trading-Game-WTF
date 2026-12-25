/**
 * Learning mode (issue #31): the honest market is configuration of the one
 * engine. These tests pin what a beginner is told:
 *
 *   - no bot bluffs, on EITHER path that prices a quote (botService answering a
 *     human, the coordinator's tick answering another bot), while a normal
 *     table keeps bluffing;
 *   - the mode is validated, stored, and sent to the client;
 *   - round 1 is slower, and only in a learning room.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import type { Server } from 'http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { estimateFairValue, type RoomMode } from '@trading-game/shared';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trading-game-learning-'));
process.env.DB_PATH = path.join(tmpDir, 'game.db');
process.env.PORT = '0';
process.env.AUTH_DEV_BYPASS = 'true';
process.env.ELEVENLABS_API_KEY = 'test-key';

vi.mock('@trading-game/bot', () => ({
  SecureBotSandbox: class {
    getStats() { return {}; }
    killWorker() { return true; }
  },
}));

type RoomRecord = import('../services/roomService').RoomRecord;

const CHARACTERS = ['BULL', 'BEAR', 'WHALE', 'ROOKIE'];

let app: Express;
let server: Server;
let roomService: typeof import('../services/roomService')['roomService'];
let botService: typeof import('../services/botService')['botService'];
let FloorCoordinator: typeof import('../agents/floorCoordinator')['FloorCoordinator'];
let commentatorService: typeof import('../services/commentatorService')['commentatorService'];
let db: ReturnType<typeof import('../services/database')['getDatabase']>;

beforeAll(async () => {
  ({ app, server } = await import('../server'));
  ({ roomService } = await import('../services/roomService'));
  ({ botService } = await import('../services/botService'));
  ({ FloorCoordinator } = await import('../agents/floorCoordinator'));
  ({ commentatorService } = await import('../services/commentatorService'));
  db = (await import('../services/database')).getDatabase();
});

afterAll(() => {
  botService.shutdown();
  server?.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** A human host plus the four character bots, dealt and in the blind phase. */
async function dealtRoom(mode?: RoomMode): Promise<RoomRecord> {
  const room = await roomService.createRoom('Learning test', 5, 'human', 'Human', mode);
  for (const character of CHARACTERS) await roomService.addBot(room.id, 'human', character);
  return roomService.startRoom(room.id, 'human');
}

const botCalled = (room: RoomRecord, character: string) =>
  room.players.find((p) => p.isBot && p.character === character)!;

const honestMid = (room: RoomRecord, playerId: string) => {
  const gs = room.gameState!;
  const card = gs.playerCards.find((c) => c.id === playerId)!.value;
  return Math.round(estimateFairValue(card, gs.revealedCommunityCards, gs.playerCards.length));
};

/** Age every quote past its deadline without waiting 20 s. */
function expireQuotes(roomId: string) {
  const row = db.prepare('SELECT game_state FROM rooms WHERE id = ?').get(roomId) as { game_state: string };
  const gs = JSON.parse(row.game_state);
  for (const q of gs.quotes) q.expiresAt = Date.now() - 1;
  db.prepare('UPDATE rooms SET game_state = ? WHERE id = ?').run(JSON.stringify(gs), roomId);
}

/** Ask one bot for a price through the human-to-bot path; returns its distance from honest. */
async function humanAsks(room: RoomRecord, character: string): Promise<number> {
  const bot = botCalled(room, character);
  const asked = await roomService.requestQuote(room.id, 'human', bot.id);
  const quoteId = asked.gameState!.quotes!.at(-1)!.id;
  // Private on purpose (callers go through a delay timer); the test skips the wait.
  await (botService as any).respondToQuoteAsBot(room.id, quoteId, bot.id);
  const after = await roomService.getRoom(room.id);
  const quote = after.gameState!.quotes!.find((q) => q.id === quoteId)!;
  expect(quote.status).toBe('quoted');
  expect(quote.askPrice! - quote.bidPrice!).toBe(2);
  expireQuotes(room.id); // pass on it, so the next bot can be asked
  return (quote.bidPrice! + quote.askPrice!) / 2 - honestMid(room, bot.id);
}

describe('learning bots do not bluff', () => {
  it('a human asking any character gets that bot\'s true fair value', async () => {
    const room = await dealtRoom('learning');
    for (const character of CHARACTERS) {
      expect(await humanAsks(room, character), character).toBe(0);
    }
  });

  it('the same question at a normal table still gets a bluff', async () => {
    const room = await dealtRoom();
    // Whale is asked first: its bluff is relative to the crowd, which starts level.
    expect(Math.abs(await humanAsks(room, 'WHALE'))).toBeGreaterThan(0);
    // The Bull adds 6 and leans at most 0.3 x the crowd gap on top.
    expect(await humanAsks(room, 'BULL')).not.toBe(0);
  });

  it('bot-to-bot quotes from the coordinator tick are honest too, even with the floor flag off', async () => {
    const room = await dealtRoom('learning');
    const submitOrder = vi.spyOn(roomService, 'submitOrder');
    // floorMode false = the env flag unset. A learning room must ignore that,
    // because the order-book agents price by personality.
    const coordinator = new FloorCoordinator({ floorMode: false });
    for (let i = 0; i < 25; i++) {
      await coordinator.tickOnce(room.id);
      expireQuotes(room.id); // honest bots pass a lot; let them ask again at once
    }
    coordinator.shutdown();

    const after = await roomService.getRoom(room.id);
    const priced = after.gameState!.quotes!.filter((q) => q.bidPrice !== undefined);
    expect(priced.length).toBeGreaterThan(3);
    for (const q of priced) {
      expect((q.bidPrice! + q.askPrice!) / 2, q.targetName).toBe(honestMid(room, q.targetId));
    }
    expect(submitOrder).not.toHaveBeenCalled();
    submitOrder.mockRestore();
  });

  it('coordinator quotes at a normal table still bluff', async () => {
    const room = await dealtRoom('floor');
    const coordinator = new FloorCoordinator({ floorMode: true });
    for (let i = 0; i < 25; i++) await coordinator.tickOnce(room.id);
    coordinator.shutdown();
    const after = await roomService.getRoom(room.id);
    const offBy = after.gameState!.quotes!
      .filter((q) => q.bidPrice !== undefined)
      .map((q) => Math.abs((q.bidPrice! + q.askPrice!) / 2 - honestMid(room, q.targetId)));
    expect(Math.max(...offBy)).toBeGreaterThan(3);
  });

  it('bots keep their names and characters', async () => {
    const room = await dealtRoom('learning');
    expect(room.players.filter((p) => p.isBot).map((p) => p.name))
      .toEqual(['Bull Runner', 'Bear Necessities', 'The Whale', 'Fresh Trader']);
  });

  it('the Dealer narrates plainly instead of adding colour', async () => {
    const room = await dealtRoom('learning');
    commentatorService.removeRoom(room.id);
    commentatorService.pushAgentCommentary(room.id, 'BULL', 'To the moon!');
    const lines = commentatorService.generateCommentary(room);
    expect(lines).toHaveLength(1);
    expect(lines[0].character).toBe('DEALER');
    expect(lines[0].text).toMatch(/total of all of them/);
  });
});

describe('a price nobody took', () => {
  it('stops blocking the asker once it has timed out', async () => {
    const room = await dealtRoom('learning');
    const [bull, bear] = [botCalled(room, 'BULL'), botCalled(room, 'BEAR')];
    await roomService.requestQuote(room.id, 'human', bull.id);
    await expect(roomService.requestQuote(room.id, 'human', bear.id)).rejects.toThrow(/active quote/);
    expireQuotes(room.id);
    const asked = await roomService.requestQuote(room.id, 'human', bear.id);
    expect(asked.gameState!.quotes!.at(-1)).toMatchObject({ targetId: bear.id, status: 'pending' });
  });
});

describe('room mode over HTTP', () => {
  const create = (body: Record<string, unknown>) =>
    request(app).post('/api/room/create').set('X-Dev-User-Id', 'mode-host').send(body);

  it('defaults to a normal table with five seats', async () => {
    const res = await create({ name: 'Plain table' });
    expect(res.status).toBe(201);
    expect(res.body.room).toMatchObject({ mode: 'floor', maxPlayers: 5 });
  });

  it('accepts learning and reports it everywhere the client looks', async () => {
    const res = await create({ name: 'Lesson', mode: 'learning' });
    const id = res.body.room.id;
    expect(res.body.room.mode).toBe('learning');

    const listed = await request(app).get('/api/rooms');
    expect(listed.body.rooms.find((r: { id: string }) => r.id === id).mode).toBe('learning');

    // Once dealt, the payload is built field by field in sanitize.ts.
    await roomService.joinRoom(id, { id: 'friend', name: 'Friend' });
    await roomService.startRoom(id, 'mode-host');
    const detail = await request(app).get(`/api/room/${id}`).set('X-Dev-User-Id', 'mode-host');
    expect(detail.body.gameState.phase).toBe('blind');
    expect(detail.body.mode).toBe('learning');
  });

  it.each(['Learning', 'easy', '', 1, ['learning']])('rejects %j', async (mode) => {
    const res = await create({ name: 'Bad mode', mode });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/floor, learning/);
  });
});

describe('phase length', () => {
  const secondsLeft = (room: RoomRecord) =>
    Math.round((room.gameState!.phaseEndsAt - Date.now()) / 1000);
  const endPhase = async (id: string, index: number) => {
    await (roomService as any).handlePhaseEnd(id, index);
    return roomService.getRoom(id);
  };

  it('a learning room runs round 1 slower', async () => {
    const room = await dealtRoom('learning');
    expect(secondsLeft(room)).toBe(60);
    expect(secondsLeft(await endPhase(room.id, 0))).toBe(35);
    expect(secondsLeft(await endPhase(room.id, 1))).toBe(35);
  });

  it('and round 2 at normal speed', async () => {
    const room = await dealtRoom('learning');
    for (const i of [0, 1, 2]) await endPhase(room.id, i);
    await (roomService as any).beginAutomatedRound(room.id);
    const second = await roomService.getRoom(room.id);
    expect(second.roundNumber).toBe(2);
    expect(secondsLeft(second)).toBe(30);
    expect(secondsLeft(await endPhase(room.id, 0))).toBe(20);
  });

  it('a normal table is untouched', async () => {
    const room = await dealtRoom();
    expect(secondsLeft(room)).toBe(30);
    expect(secondsLeft(await endPhase(room.id, 0))).toBe(20);
  });
});
