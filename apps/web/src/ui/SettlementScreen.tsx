import { useEffect, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useGameStore } from '../store';
import { NEXT_ROUND_DELAY_MS } from '@trading-game/shared';
import { buildDebrief } from '../lib/debrief';
import { pnlClass, pnlFmt } from '../lib/pnl';
import Debrief from './Debrief';

// The countdown mirrors the server's next-round timer exactly. It used to be a
// hard-coded 10 while the server waited 5 s, so the overlay vanished mid-count (#14).
const COUNTDOWN_SECONDS = Math.round(NEXT_ROUND_DELAY_MS / 1000);

interface Props {
  myId: string | null;
  isHost: boolean;
  /** Deal now instead of waiting for the countdown. Host only. */
  onNextRound: () => void;
  starting: boolean;
  error: string | null;
}

export default function SettlementScreen({ myId, isHost, onNextRound, starting, error }: Props) {
  const tradingPhase = useGameStore((state) => state.tradingPhase);
  const settlementTotal = useGameStore((state) => state.settlementTotal);
  const revealedCards = useGameStore((state) => state.revealedCommunityCards);
  const pnl = useGameStore((state) => state.pnl);
  const players = useGameStore((state) => state.players);
  const consensus = useGameStore((state) => state.consensus);
  const consensusHistory = useGameStore((state) => state.consensusHistory);
  const matchedTrades = useGameStore((state) => state.matchedTrades);
  const seatCount = useGameStore((state) => state.seatCount);
  const myCard = useGameStore((state) => state.myCard);
  const [countdown, setCountdown] = useState(COUNTDOWN_SECONDS);
  const [showTotal, setShowTotal] = useState(false);
  // An error left over from before the round ended (a failed Add Bot, say) is
  // not about this button, so show one only after the button was pressed.
  const [pressed, setPressed] = useState(false);

  const isVisible = tradingPhase === 'finished';

  useEffect(() => {
    if (!isVisible) {
      setCountdown(COUNTDOWN_SECONDS);
      setShowTotal(false);
      setPressed(false);
      return;
    }
    // Delay showing the total for a reveal moment
    const totalTimer = setTimeout(() => setShowTotal(true), 900);
    const interval = setInterval(() => {
      setCountdown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => {
      clearInterval(interval);
      clearTimeout(totalTimer);
    };
  }, [isVisible]);

  const debrief = useMemo(
    () =>
      isVisible && settlementTotal != null
        ? buildDebrief({
            settlementTotal, consensus, history: consensusHistory, matchedTrades,
            communityCards: revealedCards, seatCount, myId, myCard,
          })
        : null,
    [isVisible, settlementTotal, consensus, consensusHistory, matchedTrades, revealedCards, seatCount, myId, myCard],
  );

  // Sort players by PnL descending
  const sortedPlayers = [...players].sort((a, b) => {
    const pnlA = pnl?.[a.id] ?? 0;
    const pnlB = pnl?.[b.id] ?? 0;
    return pnlB - pnlA;
  });

  const winnerId = sortedPlayers.length > 0 ? sortedPlayers[0].id : null;

  return (
    <AnimatePresence>
      {isVisible && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.4 }}
          className="settlement-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 100,
            display: 'flex',
            // Taller than most phones now, so the overlay scrolls. The panel
            // centres itself with `margin: auto`: centring it from here would
            // push the top of a tall panel off screen, out of scroll's reach.
            overflowY: 'auto',
            overscrollBehavior: 'contain',
            background: 'rgba(2, 6, 23, 0.88)',
            backdropFilter: 'blur(8px)',
            padding: 'var(--overlay-pad)',
          }}
        >
          <motion.div
            className="settlement-panel"
            role="dialog"
            aria-label="Round results"
            initial={{ scale: 0.9, y: 20 }}
            animate={{ scale: 1, y: 0 }}
            exit={{ scale: 0.9, y: 20 }}
            transition={{ type: 'spring', damping: 20 }}
            style={{
              width: '100%',
              maxWidth: 560,
              margin: 'auto',
              background: 'linear-gradient(180deg, #1e293b 0%, #0f172a 100%)',
              borderRadius: 16,
              border: '1px solid rgba(148, 163, 184, 0.15)',
              boxShadow: '0 20px 60px rgba(0, 0, 0, 0.5)',
              padding: 'var(--panel-pad) var(--panel-pad) 0',
            }}
          >
            {/* Header */}
            <div style={{ textAlign: 'center', marginBottom: 20 }}>
              <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: 4 }}>
                Round Complete
              </div>
              <div style={{ fontSize: '2.4rem', fontWeight: 800, color: '#818cf8' }}>
                Settlement
              </div>
            </div>

            {/* Community cards with flip animation */}
            <div style={{ display: 'flex', justifyContent: 'center', gap: 12, marginBottom: 16 }}>
              {Array.from({ length: 3 }).map((_, idx) => {
                const value = revealedCards[idx];
                return (
                  <div
                    key={idx}
                    className="settlement-card-flip"
                    style={{
                      width: 60,
                      height: 84,
                      borderRadius: 8,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontWeight: 700,
                      fontSize: '1.4rem',
                      background: 'linear-gradient(135deg, #1e293b, #334155)',
                      border: '2px solid rgba(148, 163, 184, 0.3)',
                      color: '#f1f5f9',
                      perspective: 600,
                    }}
                  >
                    {value != null ? value : '?'}
                  </div>
                );
              })}
            </div>

            {/* Total with count-up reveal */}
            {settlementTotal != null && (
              <div
                className={showTotal ? 'settlement-total-reveal' : ''}
                style={{
                  textAlign: 'center',
                  marginBottom: 20,
                  padding: '10px 16px',
                  background: 'rgba(99, 102, 241, 0.1)',
                  borderRadius: 10,
                  border: '1px solid rgba(99, 102, 241, 0.2)',
                  opacity: showTotal ? 1 : 0,
                  transition: 'opacity 0.4s',
                }}
              >
                <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Total</span>
                <div style={{ fontSize: '2.5rem', fontWeight: 800, color: '#e0e7ff' }}>{settlementTotal}</div>
              </div>
            )}

            {/* PnL table */}
            <div style={{ marginBottom: 20 }}>
              <div style={{
                display: 'grid',
                gridTemplateColumns: '1fr auto auto',
                gap: '6px 16px',
                padding: '8px 12px',
                fontSize: '0.72rem',
                fontWeight: 700,
                color: 'var(--text-secondary)',
                textTransform: 'uppercase',
                letterSpacing: '0.05em',
                borderBottom: '1px solid rgba(148,163,184,0.15)',
              }}>
                <span>Player</span>
                <span style={{ textAlign: 'right' }}>Card</span>
                <span style={{ textAlign: 'right' }}>Net PnL</span>
              </div>
              {sortedPlayers.map((player, rank) => {
                const playerPnl = pnl?.[player.id] ?? 0;
                const isWinner = player.id === winnerId && playerPnl > 0;
                return (
                  <motion.div
                    key={player.id}
                    initial={{ opacity: 0, x: -10 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: 0.1 * rank }}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr auto auto',
                      gap: '6px 16px',
                      padding: '10px 12px',
                      borderRadius: 6,
                      background: isWinner ? 'rgba(34, 197, 94, 0.08)' : 'transparent',
                      fontSize: '0.88rem',
                    }}
                  >
                    <span style={{ fontWeight: 600 }}>
                      {isWinner && <span style={{ marginRight: 4 }}>&#128081;</span>}
                      {player.name}
                      {player.isBot && <span style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', marginLeft: 6 }}>BOT</span>}
                    </span>
                    <span style={{ textAlign: 'right', fontFamily: 'monospace', color: 'var(--text-secondary)' }}>
                      {player.cardValue != null ? player.cardValue : '--'}
                    </span>
                    <span
                      className={pnlClass(playerPnl)}
                      style={{
                        textAlign: 'right',
                        fontFamily: 'monospace',
                        fontWeight: 700,
                      }}
                    >
                      {pnlFmt(playerPnl)}
                    </span>
                  </motion.div>
                );
              })}
            </div>

            {debrief && <Debrief debrief={debrief} myId={myId} />}

            {/* Next round countdown. Sticks to the bottom of the screen so the
                time left and the button stay in view while reading. */}
            <div className="settlement-footer">
              <span>
                {players.length < 2
                  ? 'Everyone else has left. Going back to the table...'
                  : countdown > 0
                    ? `Next round in ${countdown}s`
                    : 'Starting next round...'}
              </span>
              {isHost && players.length >= 2 && (
                <button
                  type="button"
                  className="button button--primary"
                  disabled={starting}
                  onClick={() => { setPressed(true); onNextRound(); }}
                >
                  {starting ? 'Dealing...' : 'Next round now'}
                </button>
              )}
              {pressed && error && <span role="alert" className="settlement-footer__error">{error}</span>}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
