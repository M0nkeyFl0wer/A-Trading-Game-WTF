import { useState, type PointerEvent } from 'react';
import type { ConsensusPoint } from '@trading-game/shared';
import { priceText } from '../lib/debrief';

const PHASE_LABEL: Record<ConsensusPoint['phase'], string> = {
  blind: 'Blind',
  flop: 'Flop',
  turn: 'Turn',
  settlement: 'End',
  finished: 'End',
};

// The drawing's own units. 340 wide is about the space a 390 px phone leaves,
// so there the text renders at its nominal size; wider screens scale it up.
const W = 340;
const H = 190;
const LEFT = 26; // room for the price scale
const RIGHT = 62; // room for the "Table 58" / "Truth 39" labels
const TOP = 22; // room for the phase names
const BOTTOM = 8;
const LABEL_GAP = 15; // closest two end labels may sit without touching

/** Round, evenly spaced scale values covering lo..hi; three to five of them. */
function ticksFor(lo: number, hi: number): number[] {
  const step = [1, 2, 5, 10, 20, 50, 100].find((s) => (hi - lo) / s <= 4) ?? 200;
  const ticks: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) ticks.push(t);
  return ticks;
}

/** One move in words. Only ever shown after settlement, when names are public. */
export function moveText(p: ConsensusPoint, myId: string | null): string {
  const name = (id?: string, given?: string) => (id && id === myId ? 'You' : given ?? 'A player');
  // "You" opens a sentence but "you" sits inside one.
  const inline = (id?: string, given?: string) => (id && id === myId ? 'you' : given ?? 'a player');
  switch (p.cause) {
    case 'deal':
      return 'Opening guess: every card counted as average';
    case 'reveal':
      return 'A community card was turned over';
    case 'settle':
      return 'Trading ended';
    case 'quote':
      return `${name(p.actorId, p.actorName)} named a price around ${priceText(p.price ?? p.value)}`;
    case 'fill':
      return p.actorId === p.sellerId
        ? `${name(p.sellerId, p.sellerName)} sold to ${inline(p.buyerId, p.buyerName)} at ${priceText(p.price ?? p.value)}`
        : `${name(p.buyerId, p.buyerName)} bought from ${inline(p.sellerId, p.sellerName)} at ${priceText(p.price ?? p.value)}`;
  }
}

/**
 * The table's price through the round against the true total.
 *
 * It is drawn as steps, not slopes: the price sits still until somebody quotes
 * or trades and then jumps. A slope would show movement that never happened.
 */
export default function DebriefChart({ path, truth, myId }: {
  path: ConsensusPoint[];
  truth: number;
  myId: string | null;
}) {
  const [active, setActive] = useState<number | null>(null);
  if (path.length < 2) return null;

  const start = path[0].at;
  const end = path[path.length - 1].at;
  const final = path[path.length - 1].value;

  const values = [...path.map((p) => p.value), truth];
  const middle = (Math.min(...values) + Math.max(...values)) / 2;
  // Never zoom in tighter than 10 points: a half-point wobble must look small.
  const half = Math.max(5, (Math.max(...values) - Math.min(...values)) / 2) * 1.12;

  const x = (at: number) => LEFT + ((at - start) / Math.max(1, end - start)) * (W - LEFT - RIGHT);
  const y = (v: number) => TOP + ((middle + half - v) / (2 * half)) * (H - TOP - BOTTOM);

  const line = path
    .map((p, i) => (i === 0 ? `M${x(p.at)} ${y(p.value)}` : `H${x(p.at)}V${y(p.value)}`))
    .join('');

  // When the two lines end close together, spread their labels evenly, keeping
  // the higher line's label on top, and keep both inside the drawing.
  const mid = Math.min(H - BOTTOM - LABEL_GAP / 2, Math.max(TOP + LABEL_GAP / 2, (y(final) + y(truth)) / 2));
  const crowded = Math.abs(y(final) - y(truth)) < LABEL_GAP;
  const tableOnTop = final >= truth;
  const labelY = (v: number, onTop: boolean) =>
    crowded ? mid + (onTop ? -LABEL_GAP / 2 : LABEL_GAP / 2) : y(v);

  // Where each phase begins: the deal, then every card turned over.
  const phases = path.filter((p) => p.cause === 'deal' || p.cause === 'reveal');

  const pick = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const at = ((event.clientX - box.left) / box.width) * W;
    let nearest = 0;
    path.forEach((p, i) => {
      if (Math.abs(x(p.at) - at) <= Math.abs(x(path[nearest].at) - at)) nearest = i;
    });
    setActive(nearest);
  };
  const shown = active === null ? null : path[active];

  return (
    <figure className="debrief-chart">
      <figcaption>What the table believed, and what was true</figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Line chart. The table's price opened at ${priceText(path[0].value)} and ended at ${priceText(final)}. The true total was ${truth}.`}
        onPointerMove={pick}
        onPointerDown={pick}
        onPointerLeave={(e) => e.pointerType === 'mouse' && setActive(null)}
      >
        {ticksFor(middle - half, middle + half).map((t) => (
          <g key={t}>
            <line className="debrief-chart__grid" x1={LEFT} x2={W - RIGHT} y1={y(t)} y2={y(t)} />
            <text className="debrief-chart__muted" x={LEFT - 6} y={y(t)} dy="0.35em" textAnchor="end">{t}</text>
          </g>
        ))}

        {phases.map((p, i) => (
          <g key={p.at}>
            {i > 0 && <line className="debrief-chart__phase" x1={x(p.at)} x2={x(p.at)} y1={6} y2={H - BOTTOM} />}
            <text className="debrief-chart__muted" x={x(p.at) + (i > 0 ? 5 : 0)} y={13}>{PHASE_LABEL[p.phase]}</text>
          </g>
        ))}

        <line className="debrief-chart__truth" x1={LEFT} x2={W - RIGHT} y1={y(truth)} y2={y(truth)} />
        <path className="debrief-chart__line" d={line} />
        <circle className="debrief-chart__dot" cx={x(end)} cy={y(final)} r={4} />

        <text className="debrief-chart__label" x={W - RIGHT + 9} y={labelY(final, tableOnTop)} dy="0.35em">
          Table {Math.round(final) + 0}
        </text>
        <text className="debrief-chart__label" x={W - RIGHT + 9} y={labelY(truth, !tableOnTop)} dy="0.35em">
          Truth {truth}
        </text>

        {shown && (
          <g>
            <line className="debrief-chart__cursor" x1={x(shown.at)} x2={x(shown.at)} y1={TOP} y2={H - BOTTOM} />
            <circle className="debrief-chart__dot" cx={x(shown.at)} cy={y(shown.value)} r={5} />
          </g>
        )}
      </svg>
      <p className="debrief-chart__readout">
        {shown
          ? <><strong>{priceText(shown.value)}</strong> {moveText(shown, myId)}</>
          : 'Solid line: the table’s price. Dashed line: the true total. Touch the chart to see each move.'}
      </p>

      {/* The same facts as text, for screen readers and anyone who prefers a list. */}
      <details className="debrief-moves">
        <summary>See every move</summary>
        <table>
          <thead>
            <tr><th scope="col">Phase</th><th scope="col">What happened</th><th scope="col">Table’s price</th></tr>
          </thead>
          <tbody>
            {path.map((p, i) => (
              <tr key={i}>
                <td>{PHASE_LABEL[p.phase]}</td>
                <td>{moveText(p, myId)}</td>
                <td>{priceText(p.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
