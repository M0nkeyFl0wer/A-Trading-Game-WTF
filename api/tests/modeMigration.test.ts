/**
 * Opening a database written before rooms had a mode (issue #31).
 *
 * The file is created here with the OLD table definitions and a live row, then
 * opened by the real code. Its players must still be seated, the round in
 * progress must survive, and the room must play as the normal table it was.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, expect, it } from 'vitest';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trading-game-migrate-'));
const file = path.join(tmpDir, 'old.db');
process.env.DB_PATH = file; // before the services load: database.ts reads it at import

afterAll(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

it('adds the column, keeps every row, and defaults them to floor', async () => {
  const old = new Database(file);
  // Verbatim from the schema at commit e3a1dba, before the mode column.
  old.exec(`
    CREATE TABLE rooms (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, host_id TEXT NOT NULL, host_name TEXT NOT NULL,
      max_players INTEGER NOT NULL DEFAULT 5, status TEXT NOT NULL DEFAULT 'waiting',
      round_number INTEGER NOT NULL DEFAULT 0, round_ends_at INTEGER, game_state TEXT,
      pending_trades TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE players (
      id TEXT NOT NULL, room_id TEXT NOT NULL, display_name TEXT NOT NULL,
      character TEXT NOT NULL DEFAULT 'DEALER', balance REAL NOT NULL DEFAULT 1000,
      is_host INTEGER NOT NULL DEFAULT 0, is_bot INTEGER NOT NULL DEFAULT 0,
      is_winner INTEGER NOT NULL DEFAULT 0, joined_at INTEGER NOT NULL,
      PRIMARY KEY (id, room_id), FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
    );
  `);
  const now = Date.now();
  const gameState = {
    roundNumber: 3, phase: 'flop', communityCards: [5, 6, 7], revealedCommunityCards: [5],
    orders: [], matchedTrades: [], quotes: [], playerCards: [{ id: 'ana', value: 12, revealed: false }],
    phaseEndsAt: now + 600_000, updatedAt: now,
  };
  const addRoom = old.prepare('INSERT INTO rooms VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
  addRoom.run('room_LIVE', 'Friday game', 'ana', 'Ana', 6, 'flop', 3, now, JSON.stringify(gameState), null, now, now);
  addRoom.run('room_WAIT', 'Waiting', 'bo', 'Bo', 4, 'waiting', 0, null, null, null, now, now);
  old.prepare('INSERT INTO players VALUES (?,?,?,?,?,?,?,?,?)')
    .run('ana', 'room_LIVE', 'Ana', 'DEALER', 1042.5, 1, 0, 0, now);
  old.close();

  const { roomService } = await import('../services/roomService');
  const { getDatabase, closeDatabase } = await import('../services/database');

  const live = await roomService.getRoom('room_LIVE');
  expect(live).toMatchObject({ name: 'Friday game', maxPlayers: 6, status: 'flop', roundNumber: 3, mode: 'floor' });
  expect(live.players).toEqual([expect.objectContaining({ id: 'ana', balance: 1042.5 })]);
  expect(live.gameState).toEqual(gameState);
  expect((await roomService.getRoom('room_WAIT')).mode).toBe('floor');

  // The old file can hold a learning room from now on...
  const lesson = await roomService.createRoom('Lesson', 5, 'cy', 'Cy', 'learning');
  // ...and opening it a second time changes nothing (the migration runs once).
  closeDatabase();
  const rows = getDatabase().prepare('SELECT id, mode FROM rooms ORDER BY id').all();
  expect(rows).toHaveLength(3);
  expect(rows).toContainEqual({ id: lesson.id, mode: 'learning' });
  expect(rows).toContainEqual({ id: 'room_LIVE', mode: 'floor' });
  const timers = (roomService as any).timers as Map<string, { phaseTransition?: NodeJS.Timeout }>;
  for (const t of timers.values()) clearTimeout(t.phaseTransition);
});
