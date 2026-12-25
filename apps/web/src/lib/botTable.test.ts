import { describe, expect, test, vi } from 'vitest';
import { openBotTable, shortTableNotice } from './botTable';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const open = (fetchFn: unknown) =>
  openBotTable({ mode: 'learning', name: 'Learning table', hostName: 'Ana', token: 'dev:u1', fetchFn: fetchFn as typeof fetch });

describe('openBotTable', () => {
  test('creates a five-seat learning table, then seats four bots', async () => {
    const fetchFn = vi.fn(async (url: string) =>
      url.endsWith('/create') ? json(201, { room: { id: 'room_1' } }) : json(200, {}));
    const table = await open(fetchFn);
    expect(table).toEqual({ roomId: 'room_1', seated: 4 });
    expect(shortTableNotice(table)).toBeNull();
    const calls = fetchFn.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(JSON.parse(calls[0][1].body as string)).toMatchObject({ mode: 'learning', maxPlayers: 5 });
    expect(calls.slice(1).map(([url]) => url)).toEqual(Array(4).fill('/api/room/room_1/add-bot'));
  });

  test('keeps the table when some bots fail, and says how many', async () => {
    let bots = 0;
    const table = await open(async (url: string) => {
      if (url.endsWith('/create')) return json(201, { room: { id: 'room_1' } });
      bots++;
      if (bots === 2) return json(500, {});
      if (bots === 3) throw new TypeError('network down');
      return json(200, {});
    });
    expect(table).toEqual({ roomId: 'room_1', seated: 2 });
    expect(shortTableNotice(table)).toMatch(/Only 2 of 4/);
    expect(shortTableNotice({ roomId: 'r', seated: 0 })).toMatch(/None of the bots/);
  });

  test('fails with the server\'s reason when there is no table', async () => {
    await expect(open(async () => json(400, { error: 'Mode must be one of: floor, learning' })))
      .rejects.toThrow(/Mode must be/);
  });
});
