import { useEffect, useState } from 'react';
import { useGameStore } from '../store';
import { useAuth } from '../contexts/AuthContext';
import { useLiveQuotes } from '../hooks/useLiveQuotes';
import { buildRecap, guideStep, type Recap } from '../lib/learningGuide';

interface DealerGuideProps {
  /** Deals round 1. Only the host can, so it is absent for anyone else. */
  onDeal?: () => void;
  dealing?: boolean;
}

// Long enough to read the first step twice, short enough to leave most of the
// 60 s opening phase for actually trading.
const CARD_STEP_MS = 20_000;

function scrollToAskPanel() {
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  document
    .getElementById('ask-for-a-price')
    ?.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
}

/**
 * The Dealer's guide for a learning room (issue #31).
 *
 * All the teaching lives in lib/learningGuide.ts; this component feeds it the
 * table's real state and keeps the three things that are not table state: whether
 * the first step has been read, what round 1 paid, and whether the player closed
 * the guide. It is a strip in the page, not a modal: it stays in view while the
 * player scrolls, and never covers the settlement screen (which sits above it).
 */
export default function DealerGuide({ onDeal, dealing }: DealerGuideProps) {
  const phase = useGameStore((state) => state.tradingPhase);
  const roundNumber = useGameStore((state) => state.roundNumber);
  const players = useGameStore((state) => state.players);
  const myCard = useGameStore((state) => state.myCard);
  const revealed = useGameStore((state) => state.revealedCommunityCards);
  const trades = useGameStore((state) => state.matchedTrades);
  const settlementTotal = useGameStore((state) => state.settlementTotal);
  const myId = useAuth().currentUser?.uid;

  const [myQuote] = useLiveQuotes('requesterId', myId);
  const incoming = useLiveQuotes('targetId', myId).find((q) => q.status === 'pending');

  const [cardStepDone, setCardStepDone] = useState(false);
  const [recap, setRecap] = useState<Recap | null>(null);
  const [hidden, setHidden] = useState(false);

  // Move on from the first step by itself, or as soon as the player asks someone
  // for a price: they have clearly got the idea.
  useEffect(() => {
    if (phase !== 'blind' || cardStepDone) return;
    const timer = setTimeout(() => setCardStepDone(true), CARD_STEP_MS);
    return () => clearTimeout(timer);
  }, [phase, cardStepDone]);
  useEffect(() => {
    if (myQuote) setCardStepDone(true);
  }, [myQuote]);

  // Round 2's deal clears the trades and the total, so work out what round 1 paid
  // while they are still here.
  useEffect(() => {
    if (phase === 'finished' && roundNumber === 1 && settlementTotal !== null) {
      setRecap(buildRecap(trades, myId, settlementTotal));
    }
  }, [phase, roundNumber, settlementTotal, trades, myId]);

  const step = guideStep({
    phase, roundNumber, playerCount: players.length, myId, myCard, revealed,
    myQuote, incoming, trades, cardStepDone, recap,
  });
  if (!step) return null;

  if (hidden) {
    return (
      <button type="button" className="walkthrough-replay" onClick={() => setHidden(false)}>
        Show the Dealer&rsquo;s guide
      </button>
    );
  }

  return (
    <section
      className={`dealer-guide${step.id === 'reminder' ? ' dealer-guide--quiet' : ''}`}
      aria-label="The Dealer's guide"
      data-step={step.id}
    >
      <button
        type="button"
        className="dealer-guide__close"
        onClick={() => setHidden(true)}
        aria-label="Hide the guide"
      >
        &times;
      </button>
      {/* Read out each new step without stealing focus from the trade buttons. */}
      <div aria-live="polite">
        <h2 className="dealer-guide__title">{step.title}</h2>
        {step.body.map((line) => <p key={line}>{line}</p>)}
        {step.advice && <p className="dealer-guide__advice">{step.advice}</p>}
      </div>

      {step.id === 'ready' && onDeal && players.length >= 2 && (
        <button type="button" className="button button--primary" onClick={onDeal} disabled={dealing}>
          {dealing ? 'Dealing...' : 'Deal the cards'}
        </button>
      )}
      {step.id === 'card' && (
        <button
          type="button"
          className="button button--primary"
          onClick={() => { setCardStepDone(true); scrollToAskPanel(); }}
        >
          Next: ask for a price
        </button>
      )}
      {step.id === 'ask' && (
        <button type="button" className="button button--neutral" onClick={scrollToAskPanel}>
          Show me the names
        </button>
      )}
      {step.id === 'result' && phase !== 'finished' && (
        <button type="button" className="button button--primary" onClick={() => setRecap(null)}>
          Got it
        </button>
      )}
    </section>
  );
}
