import type { RoomRecord } from '../services/roomService';
import type { RoomGameState } from '../services/gameEngine';

/**
 * Strip hidden information from room state for a specific player.
 * - Only show the player's own card value (others get value: null)
 * - Only show revealedCommunityCards (strip raw communityCards)
 * - Anonymize other players' orders (strip playerId/playerName)
 * - Anonymize matched trades (only reveal the requesting player's identity)
 * - Strip consensusHistory (it names who quoted and traded) until settlement
 * - Strip allNonces and shuffleSeed during active play (commit-reveal)
 */
export function sanitizeRoomForPlayer(room: RoomRecord, playerId: string | undefined): any {
  if (!room.gameState) return room;

  const gs = room.gameState;
  const isFinished = gs.phase === 'finished';

  // Build a safe gameState from scratch -- never spread the raw gs directly.
  // This allowlist approach prevents new fields from leaking automatically.
  const safeGameState: Record<string, unknown> = {
    roundNumber: gs.roundNumber,
    phase: gs.phase,
    // NEVER send raw community cards to clients -- only revealed ones
    revealedCommunityCards: gs.revealedCommunityCards,
    // Consensus is aggregate market belief (issue #23): a running average of
    // quote mids and fills. It carries no per-player card info, so it is safe
    // to send to every client -- that visibility is the whole point.
    consensus: gs.consensus,
    phaseEndsAt: gs.phaseEndsAt,
    updatedAt: gs.updatedAt,
    // Only show own card value, others get null
    playerCards: gs.playerCards?.map(pc => ({
      id: pc.id,
      value: pc.id === playerId ? pc.value : (pc.revealed ? pc.value : null),
      revealed: pc.revealed,
    })),
    // Anonymize other players' orders (keep own orders with full info)
    orders: gs.orders?.map(order => ({
      id: order.id,
      side: order.side,
      price: order.price,
      quantity: order.quantity,
      filledQuantity: order.filledQuantity,
      timestamp: order.timestamp,
      phase: order.phase,
      status: order.status,
      playerId: order.playerId === playerId ? order.playerId : undefined,
      playerName: order.playerId === playerId ? order.playerName : undefined,
      isMine: order.playerId === playerId,
    })),
    // Anonymize matched trades: only reveal identity for the requesting player
    matchedTrades: gs.matchedTrades?.map(trade => ({
      id: trade.id,
      price: trade.price,
      quantity: trade.quantity,
      buyOrderId: trade.buyOrderId,
      sellOrderId: trade.sellOrderId,
      phase: trade.phase,
      timestamp: trade.timestamp,
      buyerId: trade.buyerId === playerId ? trade.buyerId : undefined,
      buyerName: trade.buyerId === playerId ? trade.buyerName : 'Another trader',
      sellerId: trade.sellerId === playerId ? trade.sellerId : undefined,
      sellerName: trade.sellerId === playerId ? trade.sellerName : 'Another trader',
    })),
    // Commitments are always safe to send (they are the hashes)
    commitments: gs.commitments,
    // Revealed nonces are published progressively (safe)
    revealedNonces: gs.revealedNonces,
    // Quotes are private two-way prices -- only the requester/target see the
    // priced numbers; everyone else sees just enough to know a quote exists.
    quotes: gs.quotes?.map((quote) => {
      const isParty = quote.requesterId === playerId || quote.targetId === playerId;
      return {
        id: quote.id,
        requesterId: quote.requesterId,
        requesterName: quote.requesterName,
        targetId: quote.targetId,
        targetName: quote.targetName,
        status: quote.status,
        createdAt: quote.createdAt,
        expiresAt: quote.expiresAt,
        bidPrice: isParty ? quote.bidPrice : undefined,
        askPrice: isParty ? quote.askPrice : undefined,
        resolution: isParty ? quote.resolution : undefined,
      };
    }),
  };

  // Only reveal secrets after settlement
  if (isFinished) {
    safeGameState.allNonces = gs.allNonces;
    safeGameState.shuffleSeed = gs.shuffleSeed;
    safeGameState.settlementTotal = gs.settlementTotal;
    safeGameState.pnl = gs.pnl;
    safeGameState.settlementReceipt = gs.settlementReceipt;
    // The debrief (#33) names who moved the price. That would expose private
    // quotes and anonymised fills during play, so it is sent only now, when
    // every card is face up anyway. Undefined on rooms dealt before #33.
    safeGameState.consensusHistory = gs.consensusHistory;
  }

  return {
    id: room.id,
    name: room.name,
    hostId: room.hostId,
    hostName: room.hostName,
    maxPlayers: room.maxPlayers,
    // Table configuration, public by design: the client shows the guide and an
    // honest-bots label from it.
    mode: room.mode ?? 'floor',
    status: room.status,
    players: room.players?.map(p => ({
      id: p.id,
      name: p.name,
      balance: p.balance,
      character: p.character,
      isBot: p.isBot,
      isWinner: p.isWinner,
    })),
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
    roundNumber: room.roundNumber,
    gameState: safeGameState,
  };
}
