import { debriefSentences, splitSentence, type Debrief as DebriefData } from '../lib/debrief';
import { pnlClass, pnlFmt } from '../lib/pnl';
import DebriefChart from './DebriefChart';

/**
 * The lesson of the round (issue #33). Presentational only: every number and
 * claim is worked out, and tested, in lib/debrief.ts.
 *
 * It takes the data as a prop instead of reading the store so that the overlay
 * keeps showing THIS round while it fades out, after the next one is dealt.
 */
export default function Debrief({ debrief, myId }: { debrief: DebriefData; myId: string | null }) {
  const { mine } = debrief;
  return (
    <section className="debrief" aria-label="What happened this round">
      <h3>What happened</h3>
      {debriefSentences(debrief, myId).map((sentence) => <p key={sentence}>{sentence}</p>)}
      <DebriefChart path={debrief.path} truth={debrief.truth} myId={myId} />

      {mine && (
        <>
          <h3>Your result: good read or luck?</h3>
          {mine.tradeCount > 0 && (
            <dl className="debrief-split">
              <div>
                <dt>Your read</dt>
                <dd className={pnlClass(mine.read)}>{pnlFmt(mine.read)}</dd>
              </div>
              <span aria-hidden="true">+</span>
              <div>
                <dt>Luck</dt>
                <dd className={pnlClass(mine.luck)}>{pnlFmt(mine.luck)}</dd>
              </div>
              <span aria-hidden="true">=</span>
              <div>
                <dt>Your P&amp;L</dt>
                <dd className={pnlClass(mine.total)}>{pnlFmt(mine.total)}</dd>
              </div>
            </dl>
          )}
          <p>{splitSentence(mine)}</p>
          {mine.tradeCount > 0 && (
            <p className="debrief__note">
              Your read compares each price with what your own card and the face-up cards said was
              fair at that moment. Luck is everything they couldn’t tell you.
            </p>
          )}
        </>
      )}
    </section>
  );
}
