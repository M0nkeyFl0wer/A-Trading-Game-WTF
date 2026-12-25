import { useCallback, useEffect, useState } from 'react';
import type { MouseEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { voiceService } from '../lib/elevenlabs';
import { useGameStore } from '../store';
import CreateTableModal from '../ui/CreateTableModal';
import { type CreateTableConfig } from '../ui/CreateTableModal';
import ConnectWalletButton from '../ui/ConnectWalletButton';
import { WALLET_ENABLED, CREDITS_ENABLED, TRADING_FLOOR_ENABLED } from '../lib/featureFlags';
import { openBotTable, shortTableNotice } from '../lib/botTable';
import VoiceControlsMini from '../ui/VoiceControlsMini';
import CharacterStrip from '../ui/CharacterStrip';
import { useLobbyTables } from '../hooks/useLobbyTables';
import { type LobbyTableSummary } from '../hooks/useLobbyTables';
import type { RoomMode } from '@trading-game/shared';
import { useAuth } from '../contexts/AuthContext';
import { authHeaders } from '../lib/devIdentity';

export default function LobbyPage() {
  const setGamePhase = useGameStore(state => state.setGamePhase);
  const selectedCharacter = useGameStore(state => state.character);
  const setSelectedCharacter = useGameStore(state => state.setCharacter);
  const voiceEnabled = useGameStore(state => state.isVoiceEnabled);
  const { tables, status, error, stats, refresh } = useLobbyTables();
  const { currentUser } = useAuth();
  const isAuthenticated = Boolean(currentUser);
  const [actionError, setActionError] = useState<string | null>(null);
  // Which one-click table is being set up, so its button can say so.
  const [opening, setOpening] = useState<RoomMode | null>(null);
  const combinedError = actionError || error;
  const navigate = useNavigate();

  const requireAuthToken = useCallback(async (reason: string) => {
    if (!currentUser) {
      throw new Error(`Sign in to ${reason}.`);
    }
    return currentUser.getIdToken();
  }, [currentUser]);

  useEffect(() => {
    if (!voiceEnabled) return;

    voiceService.announceGameEvent('game.start').catch(console.error);
  }, [voiceEnabled]);

  const handleCreateTable = useCallback(async (config: CreateTableConfig) => {
    setGamePhase('starting');
    try {
      const token = await requireAuthToken('create a table');
      const response = await fetch('/api/room/create', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(token),
        },
        body: JSON.stringify({
          name: config.name,
          maxPlayers: config.seats,
          displayName: currentUser?.displayName || 'Trader',
        }),
      });

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload?.error || 'Unable to create table');
      }

      await refresh();
      setGamePhase('waiting');

      if (voiceEnabled) {
        voiceService.playSpeech(`Launching ${config.name}. Shuffle up!`).catch(console.error);
      }

      const newRoomId = payload?.room?.id;
      if (newRoomId) {
        navigate(`/table/${newRoomId}`);
      }
    } catch (err) {
      setGamePhase('idle');
      throw err;
    }
  }, [currentUser?.displayName, navigate, refresh, requireAuthToken, setGamePhase, voiceEnabled]);

  // One click from the lobby to a full table against bots: 'learning' is the
  // Dealer's guided game with honest bots, 'floor' is practice against bluffers.
  const handleOpenBotTable = useCallback(async (mode: RoomMode) => {
    setOpening(mode);
    setActionError(null);
    try {
      const token = await requireAuthToken(mode === 'learning' ? 'start learning' : 'practise');
      const table = await openBotTable({
        mode,
        name: mode === 'learning' ? 'Learning table' : 'Practice table',
        hostName: currentUser?.displayName || 'Trader',
        token,
      });
      setGamePhase('waiting');
      // A table that came up short is still playable, so go there and say what
      // is missing: the fix (Add Bot) is on that page, not here.
      navigate(`/table/${table.roomId}`, { state: { notice: shortTableNotice(table) } });
    } catch (err) {
      console.error('Opening a bot table failed', err);
      setActionError(err instanceof Error ? err.message : 'Unable to set up the table');
      setOpening(null);
    }
  }, [currentUser?.displayName, navigate, requireAuthToken, setGamePhase]);

  const handleTableJoin = useCallback(async (table: LobbyTableSummary, event?: MouseEvent<HTMLButtonElement>) => {
    event?.preventDefault();
    try {
      setActionError(null);
      setGamePhase('starting');
      const token = await requireAuthToken('join a table');
      const response = await fetch(`/api/room/join/${table.id}`, {
        method: 'POST',
        headers: authHeaders(token),
      });

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload?.error || 'Unable to join table');
      }

      await refresh();
      setGamePhase('waiting');

      if (voiceEnabled) {
        voiceService.playSpeech(`Joining ${table.name}. Good luck, trader!`).catch(console.error);
      }
      navigate(`/table/${table.id}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to join table';
      setActionError(message);
      console.error('Join table failed', err);
      setGamePhase('idle');
    }
  }, [navigate, refresh, requireAuthToken, setGamePhase, voiceEnabled]);

  const isLoading = status === 'loading';

  return (
    <main className="page" aria-labelledby="lobby-title">
      <header className="page__header">
        <div>
          <h1 id="lobby-title" className="page__title">
            Trading Game Lobby
          </h1>
          <p className="page__subtitle">
            Join an active table, or launch a new room and invite the market to your floor.
          </p>
          {stats && (
            <div className="page__actions" aria-live="polite">
              <span className="pill">Waiting tables: {stats.waiting}</span>
              <span className="pill">In play: {stats.playing}</span>
            </div>
          )}
        </div>
        <div className="page__actions">
          {CREDITS_ENABLED && (
            <Link to="/payments" className="button button--neutral">
              Buy credits
            </Link>
          )}
          <button type="button" className="button button--ghost" onClick={refresh} disabled={isLoading}>
            Refresh
          </button>
          {WALLET_ENABLED && <ConnectWalletButton />}
        </div>
      </header>

      {/* Game explanation -- helps first-time players immediately understand */}
      <div className="game-explainer">
        <strong>How it works:</strong> Everyone gets one hidden card, and three shared cards
        are turned over one at a time. You trade the total of all the cards. Your profit is the
        gap between the price you traded at and the real total: buy below it, or sell above it.
      </div>

      {/* The Dealer's guide and the ask-for-a-price panel only exist in the floor
          layout, so without it there is no lesson to offer. */}
      {TRADING_FLOOR_ENABLED && (
        <section className="card start-here" aria-labelledby="start-here-title">
          <div>
            <h2 id="start-here-title" className="card__title">New here?</h2>
            <p className="card__subtitle">
              The Dealer walks you through one slow round against four traders who quote honest
              prices. No experience needed, no real money.
            </p>
          </div>
          <div className="page__actions">
            <button
              type="button"
              className="button button--primary"
              onClick={() => handleOpenBotTable('learning')}
              disabled={!isAuthenticated || opening !== null}
            >
              {opening === 'learning' ? 'Setting up your table...' : 'Learn to play'}
            </button>
            <button
              type="button"
              className="button button--neutral"
              onClick={() => handleOpenBotTable('floor')}
              disabled={!isAuthenticated || opening !== null}
            >
              {opening === 'floor' ? 'Setting up your table...' : 'Practice against bots that bluff'}
            </button>
          </div>
        </section>
      )}

      {/* Character selection -- compact horizontal strip */}
      <section aria-label="Character selection">
        <CharacterStrip
          selectedCharacter={selectedCharacter}
          onCharacterSelect={setSelectedCharacter}
        />
      </section>

      {!isAuthenticated && (
        <div className="inline-notice inline-notice--info" role="alert" style={{ marginBottom: 0 }}>
          Sign in to create or join live tables. Preview data shown.
        </div>
      )}

      {combinedError && (
        <div className="inline-notice inline-notice--error" role="alert">
          {combinedError}
        </div>
      )}

      <div className="grid grid--sidebar">
        <section className="card" aria-labelledby="open-tables-heading">
          <div className="section-heading">
            <h2 id="open-tables-heading">Available tables</h2>
            <span>
              {isLoading ? 'Loading tables...' : `${tables.length} ${tables.length === 1 ? 'table' : 'tables'}`}
            </span>
          </div>

          {isLoading && (
            <div className="grid" aria-hidden="true">
              {Array.from({ length: 3 }).map((_, index) => (
                <div key={index} className="skeleton-block" style={{ height: 128 }} />
              ))}
            </div>
          )}

          {!isLoading && tables.length === 0 && (
            <div className="card card--gradient" role="status" aria-live="polite">
              <h3 className="card__title">No active tables yet</h3>
              <p className="card__subtitle">
                Create a table to play with friends: they join it from this page.
              </p>
              <CreateTableModal
                onCreate={handleCreateTable}
                disabled={!isAuthenticated}
                disabledMessage="Sign in to create a table"
              />
            </div>
          )}

          {!isLoading && tables.length > 0 && (
            <ul className="list-reset" aria-live="polite">
              {tables.map((table) => (
                <li key={table.id} className="card card--interactive table-card">
                  <div className="table-card__meta">
                    <div>
                      <h3 className="card__title" style={{ marginBottom: 2 }}>
                        {table.name}
                      </h3>
                    </div>
                    <span className="tag">
                      Host: {table.host}
                    </span>
                  </div>

                  <div className="table-card__tags">
                    <span className={table.phase === 'playing' ? 'tag tag--accent' : 'tag tag--success'}>
                      {table.phase === 'playing' ? 'In progress' : 'Waiting for players'}
                    </span>
                    <span className="tag">
                      {table.players}/{table.capacity} seats
                    </span>
                    {table.isLearning && <span className="tag">Learning: honest bots</span>}
                    {table.tags.map(tag => (
                      <span key={tag} className="tag">
                        {tag}
                      </span>
                    ))}
                  </div>

                  <div className="table-card__footer">
                    <div>
                      <div className="progress-track" aria-hidden="true" style={{ width: 140 }}>
                        <div
                          className="progress-track__bar"
                          style={{ width: `${Math.min(100, (table.players / table.capacity) * 100)}%` }}
                        />
                      </div>
                      <small style={{ color: 'var(--text-secondary)' }}>
                        Created {new Date(table.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </small>
                    </div>

                    <button
                      type="button"
                      className="button button--primary"
                      onClick={(event) => handleTableJoin(table, event)}
                      aria-label={`Join ${table.name}`}
                      disabled={!isAuthenticated}
                      aria-disabled={!isAuthenticated}
                      title={!isAuthenticated ? 'Sign in to join tables' : undefined}
                    >
                      Join table
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <aside className="grid" aria-label="Control panel">
          <CreateTableModal
            onCreate={handleCreateTable}
            disabled={!isAuthenticated}
            disabledMessage="Sign in to create a table"
          />
          <VoiceControlsMini />
        </aside>
      </div>
    </main>
  );
}
