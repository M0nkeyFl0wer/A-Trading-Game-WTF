import { useEffect, useRef, useState } from 'react';
import type { QuoteRequest } from '@trading-game/shared';
import { useGameStore } from '../store';

/**
 * My quotes that can still be used, oldest first: the ones I asked for
 * ('requesterId') or the ones asked of me ('targetId').
 *
 * The server leaves a timed-out quote marked 'pending' or 'quoted' until the
 * phase turns, so the browser has to drop it when its time is up. That is
 * measured from when this browser first SAW the quote, not by comparing the
 * server's deadline with the local clock: a laptop whose clock runs 30 s fast
 * would otherwise never see a single price.
 */
export function useLiveQuotes(role: 'requesterId' | 'targetId', myId: string | undefined): QuoteRequest[] {
  const quotes = useGameStore((state) => state.quotes);
  const firstSeen = useRef(new Map<string, number>());
  const [, rerender] = useState(0);

  const now = performance.now();
  const live: QuoteRequest[] = [];
  let nextLapse = Infinity;
  for (const q of quotes) {
    if (!myId || q[role] !== myId) continue;
    if (q.status !== 'pending' && q.status !== 'quoted') continue;
    if (!firstSeen.current.has(q.id)) firstSeen.current.set(q.id, now);
    const left = firstSeen.current.get(q.id)! + (q.expiresAt - q.createdAt) - now;
    if (left <= 0) continue;
    live.push(q);
    nextLapse = Math.min(nextLapse, left);
  }

  // Nothing else re-renders the panel at the moment a price runs out.
  const liveIds = live.map((q) => q.id).join();
  useEffect(() => {
    if (!liveIds) return;
    const timer = setTimeout(() => rerender((n) => n + 1), nextLapse + 50);
    return () => clearTimeout(timer);
    // nextLapse changes on every render; the set of live quotes is what matters.
  }, [liveIds]);

  return live;
}
