import { useLocation, useParams, useNavigate } from 'react-router-dom';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { estimateFairValue } from '@trading-game/shared';
import OrderForm from '../ui/OrderForm';
import OrderBookDisplay from '../ui/OrderBookDisplay';
import PhaseIndicator from '../ui/PhaseIndicator';
import CommunityCards from '../ui/CommunityCards';
import TradeTape from '../ui/TradeTape';
import SeatAvatars from '../ui/SeatAvatars';
import SettlementScreen from '../ui/SettlementScreen';
import ConnectWalletButton from '../ui/ConnectWalletButton';
import { WALLET_ENABLED, TRADING_FLOOR_ENABLED } from '../lib/featureFlags';
import VoiceControlsMini from '../ui/VoiceControlsMini';
import PrintsTicker from '../ui/PrintsTicker';
import TradingFloor from '../ui/TradingFloor';
import QuoteRequestPanel from '../ui/QuoteRequestPanel';
import Walkthrough from '../ui/Walkthrough';
import DealerGuide from '../ui/DealerGuide';
import QuoteRespondPrompt from '../ui/QuoteRespondPrompt';
import TradeBlotter from '../ui/TradeBlotter';
import { useGameVoice } from '../hooks/useGameVoice';
import { useGameStore } from '../store';
import type { Commentary } from '../store';
import { useRoomState } from '../hooks/useRoomState';
import { useAuth } from '../contexts/AuthContext';
import { voiceService, CHARACTER_PERSONALITIES } from '../lib/elevenlabs';
import { authHeaders } from '../lib/devIdentity';

const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');

export default function TablePage() {
  const { id } = useParams<{ id: string }>();
  const { room, status: roomStatus, error: roomError } = useRoomState(id);
  const voiceEnabled = useGameStore((state) => state.isVoiceEnabled);
  const selectedCharacter = useGameStore((state) => state.character);
  const roundNumber = useGameStore((state) => state.roundNumber);
  const gamePhase = useGameStore((state) => state.gamePhase);
  const tradingPhase = useGameStore((state) => state.tradingPhase);
  const myCard = useGameStore((state) => state.myCard);
  const matchedTrades = useGameStore((state) => state.matchedTrades);
  // Needed by the corrected fair value (issue #24): it conditions on the real
  // table size and the community cards revealed so far, not a fixed constant.
  const players = useGameStore((state) => state.players);
  const revealedCommunityCards = useGameStore((state) => state.revealedCommunityCards);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [startingRound, setStartingRound] = useState(false);
  const [addingBot, setAddingBot] = useState(false);
  const { currentUser } = useAuth();
  const navigate = useNavigate();
  // Set by the lobby when it could not seat every bot it promised.
  const lobbyNotice = (useLocation().state as { notice?: string | null } | null)?.notice;
  const isHost = Boolean(currentUser && room?.hostId && currentUser.uid === room.hostId);

  const { queueVoice, announceEvent, playCharacterReaction } = useGameVoice({
    enabled: voiceEnabled,
    autoPlay: true,
    character: selectedCharacter,
  });

  useEffect(() => {
    if (!voiceEnabled || !id) return;
    announceEvent('round.start', id);
  }, [announceEvent, id, voiceEnabled]);

  useEffect(() => {
    if (!matchedTrades?.length) return;
    const latestTrade = matchedTrades[matchedTrades.length - 1];
    if (latestTrade.price * latestTrade.quantity > 100) {
      playCharacterReaction('big_win');
    }
  }, [matchedTrades, playCharacterReaction]);

  // Speak the highest-priority commentary line, in the voice of whoever said it.
  // The Dealer's event narration is high/medium priority and so still leads;
  // bot banter is low priority and only surfaces when the Dealer has nothing.
  const commentary = useGameStore((state) => state.commentary);
  const lastSpokenRef = useRef('');
  useEffect(() => {
    if (!voiceEnabled || !commentary?.length) return;
    const priorityOrder: Record<string, number> = { high: 3, medium: 2, low: 1 };
    const sorted = [...commentary].sort(
      (a, b) => (priorityOrder[b.priority] ?? 0) - (priorityOrder[a.priority] ?? 0),
    );
    const best = sorted[0];
    if (!best || best.text === lastSpokenRef.current) return;
    lastSpokenRef.current = best.text;
    // Fall back to the Dealer if a line ever arrives with an unknown character,
    // so a bad payload goes quiet-but-correct rather than throwing.
    const speaker =
      CHARACTER_PERSONALITIES[best.character] ?? CHARACTER_PERSONALITIES.DEALER;
    voiceService.playSpeech(best.text, speaker.voice, speaker.voiceStyle).catch((err) => {
      console.error('Commentary voice error:', err);
    });
  }, [commentary, voiceEnabled]);

  const isTradingActive = useMemo(
    () => ['blind', 'flop', 'turn'].includes(room?.status ?? ''),
    [room?.status],
  );

  const roundPhaseLabel = useMemo(() => {
    if (tradingPhase === 'blind') return 'Blind trading';
    if (tradingPhase === 'flop') return 'Flop trading';
    if (tradingPhase === 'turn') return 'Turn trading';
    if (tradingPhase === 'finished') return 'Round complete';
    if (tradingPhase === 'waiting') return 'Waiting for players';
    switch (gamePhase) {
      case 'waiting': return 'Waiting for players';
      case 'starting': return 'Shuffling deck';
      case 'playing': return 'Trading in progress';
      case 'finished': return 'Round complete';
      default: return 'Idle';
    }
  }, [tradingPhase, gamePhase]);

  // The player's fair value -- identical to what the bots price against (#24).
  const ev =
    myCard != null
      ? estimateFairValue(myCard, revealedCommunityCards, players.length)
      : null;

  if (!id) {
    return (
      <main className="page">
        <div className="inline-notice inline-notice--error" role="alert">
          Missing table identifier.
        </div>
      </main>
    );
  }

  const noticeMessage = roomError || (roomStatus === 'loading' && !room ? 'Connecting to table...' : null);
  // Stale as soon as the table fills up or the game starts.
  const showLobbyNotice = Boolean(
    lobbyNotice && room?.status === 'waiting' && room.players.length < room.maxPlayers,
  );
  const isLoadingRoom = roomStatus === 'loading' && !room;

  /**
   * Leave the table properly. The old "← Back" was a plain <Link>: it only
   * dropped the socket, so the seat stayed occupied and the room kept dealing
   * rounds to nobody (found by the two-browser test, 2026-08-29). Tell the API
   * first; if that fails we still navigate — a stuck seat is the server's
   * problem to time out, not a reason to trap the player on the page.
   */
  const handleLeaveTable = async () => {
    if (id && currentUser) {
      try {
        const token = await currentUser.getIdToken();
        await fetch(`${API_BASE}/api/room/leave/${id}`, { method: 'POST', headers: authHeaders(token) });
      } catch (err) {
        console.warn('Leave request failed; navigating anyway', err);
      }
    }
    navigate('/');
  };

  const handleStartRound = async () => {
    if (!id || !currentUser) return;
    setStartingRound(true);
    setActionError(null);
    setActionMessage(null);
    try {
      const token = await currentUser.getIdToken();
      const response = await fetch(`${API_BASE}/api/room/${id}/start`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(token),
        },
      });
      // 409 = a round is already running. The automatic deal won a race with
      // this click, so the host has what they asked for: not an error.
      if (!response.ok && response.status !== 409) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload?.error || 'Unable to start round');
      }
      setActionMessage('Dealing the cards...');
      setTimeout(() => setActionMessage(null), 2000);
    } catch (err) {
      console.error('Failed to start round', err);
      setActionError(err instanceof Error ? err.message : 'Unable to start round');
    } finally {
      setStartingRound(false);
    }
  };

  const handleAddBot = async () => {
    if (!id || !currentUser) return;
    setAddingBot(true);
    setActionError(null);
    try {
      const token = await currentUser.getIdToken();
      const response = await fetch(`${API_BASE}/api/room/${id}/add-bot`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(token),
        },
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload?.error || 'Unable to add bot');
      }
      setActionMessage('Bot added to the table!');
      setTimeout(() => setActionMessage(null), 2000);
    } catch (err) {
      console.error('Failed to add bot', err);
      setActionError(err instanceof Error ? err.message : 'Unable to add bot');
    } finally {
      setAddingBot(false);
    }
  };

  const hostControls: ReactNode = isHost ? (
    <section className="card" aria-label="Host controls">
      <div className="section-heading" style={{ marginBottom: 12 }}>
        <h3>Host Controls</h3>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {!isTradingActive && tradingPhase !== 'finished' && (
          <button
            type="button"
            className="button button--primary"
            onClick={handleStartRound}
            disabled={startingRound}
            style={{ flex: 1 }}
          >
            {startingRound ? 'Launching...' : 'Start Round'}
          </button>
        )}
        <button
          type="button"
          className="button button--neutral"
          onClick={handleAddBot}
          disabled={addingBot}
          style={{ flex: 1 }}
        >
          {addingBot ? 'Adding...' : 'Add Bot'}
        </button>
      </div>
    </section>
  ) : null;

  return (
    <main
      className={TRADING_FLOOR_ENABLED ? 'page trading-floor-theme' : 'page'}
      aria-labelledby="table-title"
    >
      {/* Settlement overlay */}
      <SettlementScreen
        myId={currentUser?.uid ?? null}
        isHost={isHost}
        onNextRound={handleStartRound}
        starting={startingRound}
        error={actionError}
      />

      <header className="page__header">
        <div>
          <h1 id="table-title" className="page__title">
            {room?.name ?? `Table ${id}`}
          </h1>
          <p className="page__subtitle">Round {roundNumber || 1} &middot; {roundPhaseLabel}</p>
        </div>
        <div className="page__actions">
          <button type="button" className="button button--ghost" onClick={handleLeaveTable}>
            &larr; Leave table
          </button>
          {WALLET_ENABLED && <ConnectWalletButton />}
        </div>
      </header>

      {(noticeMessage || actionMessage || actionError || showLobbyNotice) && (
        <div className="stack">
          {showLobbyNotice && (
            <div className="inline-notice inline-notice--error" role="alert">
              {lobbyNotice}
            </div>
          )}
          {noticeMessage && (
            <div className={`inline-notice ${roomError ? 'inline-notice--error' : 'inline-notice--info'}`} role="status">
              {noticeMessage}
            </div>
          )}
          {actionMessage && (
            <div className="inline-notice inline-notice--success" role="status">
              {actionMessage}
            </div>
          )}
          {actionError && (
            <div className="inline-notice inline-notice--error" role="alert">
              {actionError}
            </div>
          )}
        </div>
      )}

      {/* Loading skeleton */}
      {isLoadingRoom ? (
        <div className="grid" style={{ gap: 16 }}>
          <div className="skeleton-block" style={{ height: 80 }} />
          <div className="skeleton-block" style={{ height: 120 }} />
          <div className="grid grid--sidebar" style={{ alignItems: 'start' }}>
            <div className="grid" style={{ gap: 16 }}>
              <div className="skeleton-block" style={{ height: 300 }} />
              <div className="skeleton-block" style={{ height: 200 }} />
            </div>
            <div className="grid" style={{ gap: 16 }}>
              <div className="skeleton-block" style={{ height: 200 }} />
              <div className="skeleton-block" style={{ height: 180 }} />
            </div>
          </div>
        </div>
      ) : TRADING_FLOOR_ENABLED ? (
        // A plain block wrapper -- .floor relies on aspect-ratio sizing, which
        // collapses if it's a direct child of .page's flex column layout.
        <div>
          {/* One teacher at a time: a learning room has the Dealer's guide (#31),
              every other room the first-run overlay (#30). Neither shows until the
              room has loaded, so the overlay can't flash up over a lesson. */}
          {room?.mode === 'learning' && (
            <DealerGuide onDeal={isHost ? handleStartRound : undefined} dealing={startingRound} />
          )}
          {room?.mode === 'floor' && <Walkthrough />}
          <PrintsTicker />
          <TradingFloor />

          <div className="grid grid--sidebar" style={{ alignItems: 'start', marginTop: 16 }}>
            <div className="grid" style={{ gap: 16 }}>
              {/* The guide scrolls to this id. */}
              <div id="ask-for-a-price">
                <QuoteRequestPanel roomId={id} disabled={!isTradingActive} />
              </div>
              <QuoteRespondPrompt roomId={id} />
              {hostControls}
            </div>
            <aside className="grid" style={{ gap: 16 }} aria-label="Table info">
              <TradeBlotter />
              <VoiceControlsMini />
            </aside>
          </div>
        </div>
      ) : (
        <>
          {/* YOUR CARD -- the biggest, most prominent element during trading */}
          {myCard != null && (
            <div className="my-card-hero">
              <span className="my-card-hero__label">Your Hidden Card</span>
              <span className="my-card-hero__value">{myCard}</span>
              {ev != null && (
                <span className="my-card-hero__ev">
                  Expected total ~ {ev.toFixed(1)}
                </span>
              )}
            </div>
          )}

          {/* Phase indicator */}
          <PhaseIndicator />

          {/* Community cards */}
          <CommunityCards />

          {/* Main content grid */}
          <div
            className="grid grid--sidebar"
            style={{ alignItems: 'start' }}
          >
            {/* Left column: order book + order form */}
            <div className="grid" style={{ gap: 16 }}>
              <OrderBookDisplay roomId={id} />
              <OrderForm
                roomId={id}
                disabled={!isTradingActive}
                myCardValue={myCard}
              />

              {/* Host controls */}
              {hostControls}
            </div>

            {/* Right column: seats, trade tape, voice */}
            <aside className="grid" style={{ gap: 16 }} aria-label="Table info">
              <SeatAvatars />
              <TradeTape />
              <VoiceControlsMini />
            </aside>
          </div>
        </>
      )}
    </main>
  );
}
