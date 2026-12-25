import type { RoomMode } from '@trading-game/shared';
import { authHeaders } from './devIdentity';

const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');

/** Four bots and you: the five seats the game is designed around (issue #40). */
export const BOTS_AT_TABLE = 4;

export interface BotTable {
  roomId: string;
  /** How many bots actually sat down; fewer than BOTS_AT_TABLE if some failed. */
  seated: number;
}

/**
 * Create a table and fill it with bots. The server picks a character nobody at
 * the table has yet, so four requests give four different traders.
 *
 * Throws only if there is no table at all. A bot that fails to sit down is
 * counted, not thrown: the table exists by then, and dropping the player back in
 * the lobby would leave it behind, empty.
 */
export async function openBotTable(opts: {
  mode: RoomMode;
  name: string;
  hostName: string;
  token: string;
  fetchFn?: typeof fetch;
}): Promise<BotTable> {
  const send = opts.fetchFn ?? fetch;
  const post = (path: string, body: Record<string, unknown> = {}) =>
    send(`${API_BASE}/api/room/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders(opts.token) },
      body: JSON.stringify(body),
    });

  const created = await post('create', {
    name: opts.name,
    mode: opts.mode,
    maxPlayers: BOTS_AT_TABLE + 1,
    displayName: opts.hostName,
  });
  const payload = await created.json().catch(() => ({}));
  if (!created.ok || !payload?.room?.id) {
    throw new Error(payload?.error || 'Unable to set up the table');
  }
  const roomId: string = payload.room.id;

  // One at a time: each pick depends on who is already seated.
  let seated = 0;
  for (let i = 0; i < BOTS_AT_TABLE; i++) {
    try {
      if ((await post(`${roomId}/add-bot`)).ok) seated++;
    } catch (err) {
      console.warn('Seating a bot failed', err);
    }
  }
  return { roomId, seated };
}

/** What to tell the player when some bots are missing; null when all sat down. */
export function shortTableNotice({ seated }: BotTable): string | null {
  if (seated >= BOTS_AT_TABLE) return null;
  return seated === 0
    ? 'None of the bots could sit down. Use Add Bot below to seat some, then start the round.'
    : `Only ${seated} of ${BOTS_AT_TABLE} bots could sit down. You can start anyway, or use Add Bot below to fill the table.`;
}
