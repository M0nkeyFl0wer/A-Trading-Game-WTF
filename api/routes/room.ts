import { Router, Request, Response } from 'express';
import { isRoomMode, ROOM_MODES, sanitizeInput } from '@trading-game/shared';
import type { CharacterType, RoomMode } from '@trading-game/shared';
import { roomService, RoomServiceError } from '../services/roomService';
import { botService } from '../services/botService';
import { sanitizeRoomForPlayer } from '../lib/sanitize';
import { createSignedReceipt, getPublicKey } from '../lib/signing';
import { tradingLimiter } from '../middleware/rateLimiting';

const router: Router = Router();

const parseRoomName = (value: unknown): string => {
  const sanitized = sanitizeInput(String(value ?? '')).trim();
  if (sanitized.length < 3 || sanitized.length > 50) {
    throw new RoomServiceError(400, 'Room name must be between 3 and 50 characters');
  }
  return sanitized;
};

// Leaving the mode out is fine (a normal table); a mode we don't know is an
// error, so a typo can't quietly seat a beginner with bluffing bots.
const parseMode = (value: unknown): RoomMode => {
  if (value === undefined || value === null) return 'floor';
  if (!isRoomMode(value)) {
    throw new RoomServiceError(400, `Mode must be one of: ${ROOM_MODES.join(', ')}`);
  }
  return value;
};

// Five seats is the table the game is designed around (issue #40).
const parseMaxPlayers = (value: unknown): number => {
  const num = Number(value ?? 5);
  if (!Number.isInteger(num) || num < 2 || num > 8) {
    throw new RoomServiceError(400, 'Max players must be between 2 and 8');
  }
  return num;
};

const MAX_PRICE = 200;
const MIN_PRICE = -50;
const MAX_QUANTITY = 10;

const parseOrderPayload = (body: any) => {
  const price = Number(body?.price);
  const quantity = Number(body?.quantity ?? 1);
  const side = body?.side;

  if (!Number.isFinite(price) || price < MIN_PRICE || price > MAX_PRICE) {
    throw new RoomServiceError(400, `Price must be between ${MIN_PRICE} and ${MAX_PRICE}`);
  }
  if (!Number.isFinite(quantity) || quantity < 1 || quantity > MAX_QUANTITY || !Number.isInteger(quantity)) {
    throw new RoomServiceError(400, `Quantity must be an integer between 1 and ${MAX_QUANTITY}`);
  }
  if (side !== 'bid' && side !== 'ask') {
    throw new RoomServiceError(400, 'Side must be "bid" or "ask"');
  }

  return { price, quantity, side: side as 'bid' | 'ask' };
};

const parseTargetPayload = (body: any): string => {
  const targetId = typeof body?.targetId === 'string' ? sanitizeInput(body.targetId).trim() : '';
  if (!targetId) {
    throw new RoomServiceError(400, 'targetId is required');
  }
  return targetId;
};

const parseQuoteResponsePayload = (body: any): { bidPrice: number; askPrice: number } => {
  const bidPrice = Number(body?.bidPrice);
  const askPrice = Number(body?.askPrice);
  if (!Number.isFinite(bidPrice) || bidPrice < MIN_PRICE || bidPrice > MAX_PRICE) {
    throw new RoomServiceError(400, `Bid must be between ${MIN_PRICE} and ${MAX_PRICE}`);
  }
  if (!Number.isFinite(askPrice) || askPrice < MIN_PRICE || askPrice > MAX_PRICE) {
    throw new RoomServiceError(400, `Ask must be between ${MIN_PRICE} and ${MAX_PRICE}`);
  }
  if (askPrice - bidPrice !== 2) {
    throw new RoomServiceError(400, 'Ask must be exactly 2 points above bid');
  }
  return { bidPrice, askPrice };
};

const normalizeRoomId = (value: string | string[] | undefined): string => {
  const id = Array.isArray(value) ? value[0] : value;
  return sanitizeInput(id ?? '').trim();
};

/**
 * Name to seat the caller under.
 *
 * Precedence: an explicit `displayName` in the body, then the name the auth
 * layer resolved (`req.user.name` — `Dev Trader <first4>` or X-Dev-User-Name
 * under dev bypass, the Firebase profile name otherwise), then the email
 * local-part. Before issue #10 the email fallback ran for every dev caller,
 * so every friend at the table was called "dev".
 *
 * Deliberately NOT read from `body.name`: on POST /create that field is the
 * ROOM name, so honouring it here would label the host with the table name.
 */
const getDisplayName = (req: Request): string => {
  const provided = typeof req.body?.displayName === 'string' ? req.body.displayName : undefined;
  if (provided) {
    return sanitizeInput(provided).slice(0, 32) || 'Trader';
  }
  if (req.user?.name) {
    return sanitizeInput(req.user.name).slice(0, 32) || 'Trader';
  }
  return req.user?.email?.split('@')[0] || 'Trader';
};

const handleRoomError = (error: unknown, res: Response) => {
  if (error instanceof RoomServiceError) {
    return res.status(error.status).json({
      error: error.message,
    });
  }
  console.error('Room route error:', error);
  return res.status(500).json({
    error: 'Room operation failed',
  });
};

// Public list of rooms (sanitized -- no game state secrets)
router.get('/', async (req: Request, res: Response) => {
  try {
    const rooms = await roomService.listRooms();
    // Strip full game state from listing -- only show metadata
    const safeLobbyRooms = rooms.map(room => ({
      id: room.id,
      name: room.name,
      status: room.status,
      hostName: room.hostName,
      maxPlayers: room.maxPlayers,
      mode: room.mode ?? 'floor',
      players: room.players?.map(p => ({
        id: p.id,
        name: p.name,
        character: p.character,
        isBot: p.isBot,
      })),
      createdAt: room.createdAt,
      updatedAt: room.updatedAt,
      roundNumber: room.roundNumber,
    }));
    return res.status(200).json({ rooms: safeLobbyRooms });
  } catch (error) {
    return handleRoomError(error, res);
  }
});

// Get available characters (static) — must be above /:roomId to avoid
// "characters" being captured as a room ID parameter.
router.get('/characters', async (_req: Request, res: Response) => {
  return res.status(200).json({
    characters: [
      { id: 'DEALER', name: 'The Dealer', description: 'Professional and neutral', voiceId: 'EXAVITQu4vr4xnSDxMaL' },
      { id: 'BULL', name: 'Bull Runner', description: 'Optimistic trader', voiceId: '21m00Tcm4TlvDq8ikWAM' },
      { id: 'BEAR', name: 'Bear Necessities', description: 'Pessimistic analyst', voiceId: 'AZnzlk1XvdvUeBnXmlld' },
      { id: 'WHALE', name: 'The Whale', description: 'Big player', voiceId: 'pNInz6obpgDQGcFmaJgB' },
      { id: 'ROOKIE', name: 'Fresh Trader', description: 'Enthusiastic beginner', voiceId: 'yoZ06aMxZJJ28mfd3POQ' },
    ]
  });
});

// Create a new room (auth required via middleware)
router.post('/create', async (req: Request, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  try {
    const name = parseRoomName(req.body?.name);
    const maxPlayers = parseMaxPlayers(req.body?.maxPlayers);
    const mode = parseMode(req.body?.mode);
    const hostName = getDisplayName(req);
    const room = await roomService.createRoom(name, maxPlayers, req.user.id, hostName, mode);
    return res.status(201).json({ success: true, room: sanitizeRoomForPlayer(room, req.user.id) });
  } catch (error) {
    return handleRoomError(error, res);
  }
});

// Join a room — handler extracted so both URL shapes resolve identically.
const handleJoinRoom = async (req: Request, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const roomId = normalizeRoomId(req.params.roomId);
  if (!roomId) {
    return res.status(400).json({ error: 'Room ID is required' });
  }
  try {
    const room = await roomService.joinRoom(roomId, {
      id: req.user.id,
      name: getDisplayName(req),
    });
    return res.status(200).json({ success: true, room: sanitizeRoomForPlayer(room, req.user.id) });
  } catch (error) {
    return handleRoomError(error, res);
  }
};

router.post('/join/:roomId', handleJoinRoom);   // frontend pattern
router.post('/:roomId/join', handleJoinRoom);    // RESTful alias

// Leave a room — same dual-pattern approach.
const handleLeaveRoom = async (req: Request, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const roomId = normalizeRoomId(req.params.roomId);
  if (!roomId) {
    return res.status(400).json({ error: 'Room ID is required' });
  }
  try {
    const room = await roomService.leaveRoom(roomId, req.user.id);
    return res.status(200).json({ success: true, room: sanitizeRoomForPlayer(room, req.user.id) });
  } catch (error) {
    return handleRoomError(error, res);
  }
};

router.post('/leave/:roomId', handleLeaveRoom);  // frontend pattern
router.post('/:roomId/leave', handleLeaveRoom);  // RESTful alias

// Serve the server's Ed25519 public key for client-side receipt verification
router.get('/public-key', (_req: Request, res: Response) => {
  res.type('text/plain').send(getPublicKey());
});

// Submit order to order book.
// tradingLimiter (20/min) sits at route level here rather than only on the
// `/api/trading/` prefix: this router is mounted at `/api/room` *after*
// authenticateRequest (server.ts), so req.user is populated and the limiter keys
// per user -- one spammy player can't burn the room's shared IP bucket. (T-009)
router.post('/:roomId/order', tradingLimiter, async (req: Request, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const roomId = normalizeRoomId(req.params.roomId);
  if (!roomId) {
    return res.status(400).json({ error: 'Room ID is required' });
  }
  try {
    const order = parseOrderPayload(req.body);
    const room = await roomService.submitOrder(roomId, req.user.id, order);

    // Find the most recent order placed by this player to identify its ID
    const latestOrder = room.gameState?.orders
      ?.filter((o) => o.playerId === req.user!.id)
      .sort((a, b) => b.timestamp - a.timestamp)[0];

    const receipt = createSignedReceipt({
      type: 'order_confirmation',
      roomId,
      playerId: req.user.id,
      orderId: latestOrder?.id,
      price: order.price,
      quantity: order.quantity,
      side: order.side,
    });

    return res.status(200).json({ success: true, room: sanitizeRoomForPlayer(room, req.user.id), receipt });
  } catch (error) {
    return handleRoomError(error, res);
  }
});

// Cancel an order -- same per-user trading limit as submit, so place+cancel
// churn (order spoofing) counts against the same 20/min budget. (T-009)
router.delete('/:roomId/order/:orderId', tradingLimiter, async (req: Request, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const roomId = normalizeRoomId(req.params.roomId);
  const orderId = normalizeRoomId(req.params.orderId);
  if (!roomId) {
    return res.status(400).json({ error: 'Room ID is required' });
  }
  if (!orderId) {
    return res.status(400).json({ error: 'Order ID is required' });
  }
  try {
    const room = await roomService.cancelOrder(roomId, req.user.id, orderId);

    const receipt = createSignedReceipt({
      type: 'order_cancel',
      roomId,
      playerId: req.user.id,
      orderId,
    });

    return res.status(200).json({ success: true, room: sanitizeRoomForPlayer(room, req.user.id), receipt });
  } catch (error) {
    return handleRoomError(error, res);
  }
});

// Request a two-way quote from a named player. Same per-user trading limit
// as order submission -- one active outbound request at a time is also
// enforced service-side, but the limiter caps the request rate itself.
router.post('/:roomId/quote/request', tradingLimiter, async (req: Request, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const roomId = normalizeRoomId(req.params.roomId);
  if (!roomId) {
    return res.status(400).json({ error: 'Room ID is required' });
  }
  try {
    const targetId = parseTargetPayload(req.body);
    const room = await roomService.requestQuote(roomId, req.user.id, targetId);
    return res.status(200).json({ success: true, room: sanitizeRoomForPlayer(room, req.user.id) });
  } catch (error) {
    return handleRoomError(error, res);
  }
});

// Respond to a pending quote request with a two-way price (bid/ask exactly 2 apart).
router.post('/:roomId/quote/:quoteId/respond', tradingLimiter, async (req: Request, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const roomId = normalizeRoomId(req.params.roomId);
  const quoteId = normalizeRoomId(req.params.quoteId);
  if (!roomId) {
    return res.status(400).json({ error: 'Room ID is required' });
  }
  if (!quoteId) {
    return res.status(400).json({ error: 'Quote ID is required' });
  }
  try {
    const { bidPrice, askPrice } = parseQuoteResponsePayload(req.body);
    const room = await roomService.respondToQuote(roomId, req.user.id, quoteId, bidPrice, askPrice);
    return res.status(200).json({ success: true, room: sanitizeRoomForPlayer(room, req.user.id) });
  } catch (error) {
    return handleRoomError(error, res);
  }
});

// Hit the bid on a quoted request -- the requester sells to the target.
router.post('/:roomId/quote/:quoteId/hit', tradingLimiter, async (req: Request, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const roomId = normalizeRoomId(req.params.roomId);
  const quoteId = normalizeRoomId(req.params.quoteId);
  if (!roomId) {
    return res.status(400).json({ error: 'Room ID is required' });
  }
  if (!quoteId) {
    return res.status(400).json({ error: 'Quote ID is required' });
  }
  try {
    const room = await roomService.hitQuote(roomId, req.user.id, quoteId);
    const receipt = createSignedReceipt({ type: 'quote_fill', roomId, playerId: req.user.id, quoteId, side: 'hit' });
    return res.status(200).json({ success: true, room: sanitizeRoomForPlayer(room, req.user.id), receipt });
  } catch (error) {
    return handleRoomError(error, res);
  }
});

// Lift the ask on a quoted request -- the requester buys from the target.
router.post('/:roomId/quote/:quoteId/lift', tradingLimiter, async (req: Request, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const roomId = normalizeRoomId(req.params.roomId);
  const quoteId = normalizeRoomId(req.params.quoteId);
  if (!roomId) {
    return res.status(400).json({ error: 'Room ID is required' });
  }
  if (!quoteId) {
    return res.status(400).json({ error: 'Quote ID is required' });
  }
  try {
    const room = await roomService.liftQuote(roomId, req.user.id, quoteId);
    const receipt = createSignedReceipt({ type: 'quote_fill', roomId, playerId: req.user.id, quoteId, side: 'lift' });
    return res.status(200).json({ success: true, room: sanitizeRoomForPlayer(room, req.user.id), receipt });
  } catch (error) {
    return handleRoomError(error, res);
  }
});

// Add a bot player to the room (host only)
router.post('/:roomId/add-bot', async (req: Request, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const roomId = normalizeRoomId(req.params.roomId);
  if (!roomId) {
    return res.status(400).json({ error: 'Room ID is required' });
  }
  try {
    const character = req.body?.character as CharacterType | undefined;
    const validCharacters = ['DEALER', 'BULL', 'BEAR', 'WHALE', 'ROOKIE'];
    const safeCharacter = character && validCharacters.includes(character)
      ? character
      : undefined;
    const room = await botService.addBot(roomId, req.user.id, safeCharacter);
    return res.status(200).json({ success: true, room: sanitizeRoomForPlayer(room, req.user.id) });
  } catch (error) {
    return handleRoomError(error, res);
  }
});

// Start game in room
router.post('/:roomId/start', async (req: Request, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const roomId = normalizeRoomId(req.params.roomId);
  if (!roomId) {
    return res.status(400).json({ error: 'Room ID is required' });
  }
  try {
    const room = await roomService.startRoom(roomId, req.user.id);
    return res.status(200).json({ success: true, room: sanitizeRoomForPlayer(room, req.user.id) });
  } catch (error) {
    return handleRoomError(error, res);
  }
});

// Get compliance reports for a room (written by the Python sidecar)
router.get('/:roomId/compliance', async (req: Request, res: Response) => {
  const roomId = normalizeRoomId(req.params.roomId);
  if (!roomId) {
    return res.status(400).json({ error: 'Room ID is required' });
  }
  try {
    const { getDatabase } = require('../services/database');
    const db = getDatabase();
    const reports = db.prepare(
      'SELECT * FROM compliance_reports WHERE room_id = ? ORDER BY round_number DESC'
    ).all(roomId) as Array<{
      round_number: number;
      status: string;
      betti_0: number | null;
      betti_1: number | null;
      zero_sum_valid: number | null;
      audit_chain_valid: number | null;
      info_flow_valid: number | null;
      details: string | null;
      created_at: number;
    }>;

    return res.status(200).json({
      roomId,
      reports: reports.map((r) => ({
        roundNumber: r.round_number,
        status: r.status,
        betti0: r.betti_0,
        betti1: r.betti_1,
        zeroSumValid: Boolean(r.zero_sum_valid),
        auditChainValid: Boolean(r.audit_chain_valid),
        infoFlowValid: Boolean(r.info_flow_valid),
        details: (() => { try { return r.details ? JSON.parse(r.details) : null; } catch { return null; } })(),
        createdAt: r.created_at,
      })),
    });
  } catch (error) {
    return res.status(500).json({ error: 'Compliance data unavailable' });
  }
});

// Get room details — must be last to avoid capturing action segments as IDs.
router.get('/:roomId', async (req: Request, res: Response) => {
  const roomId = normalizeRoomId(req.params.roomId);
  if (!roomId) {
    return res.status(400).json({ error: 'Room ID is required' });
  }
  try {
    const room = await roomService.getRoom(roomId);
    const sanitized = sanitizeRoomForPlayer(room, req.user?.id);
    return res.status(200).json(sanitized);
  } catch (error) {
    return handleRoomError(error, res);
  }
});

export default router;
