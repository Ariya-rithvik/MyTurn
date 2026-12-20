import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import {
  PROTOCOL_VERSION, isMotion,
  type ErrorCode,
  type ServerEvent,
} from '@myturn/protocol';
import { EngineError, MyTurnEngine, type AuthActor, type EmittedEvent } from './engine.js';
import { MemoryRoomStore } from './memoryStore.js';
import { localTavusRequest, TavusError, TavusRooms } from './tavus.js';
import { createLocalMockSynthesizer, createPollySynthesizer, type SpeechSynthesizer } from './polly.js';

interface SocketSubscription {
  ws: WebSocket;
  roomId: string;
  actor: AuthActor;
  agentId?: string | undefined;
}

function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders?: Record<string, string>): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage, maxBytes = 64 * 1024): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.from(chunk as Uint8Array);
    total += buf.length;
    if (total > maxBytes) {
      throw new EngineError('INVALID', 'Request body too large.', 413);
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new EngineError('INVALID', 'Invalid JSON body.', 400);
  }
}

function extractBearer(req: IncomingMessage): string {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return '';
  return auth.slice('Bearer '.length).trim();
}

export interface LocalServerOptions {
  port?: number;
  host?: string;
  allowedOrigin?: string;
  synthesizer?: SpeechSynthesizer;
  now?: () => number;
  quietLogs?: boolean;
}

// The stage still has to redeem the one-use permit. Only its browser
// synthesizes the approved caption using an installed offline voice.
const browserSpeech: SpeechSynthesizer = {
  async synthesize() {
    return { source: 'browser-speech', mimeType: 'text/plain', audioBase64: '', visemes: [], durationMs: 35000 };
  },
};

export async function createLocalMyTurnServer(options?: LocalServerOptions) {
  const store = new MemoryRoomStore();
  const synthesizer =
    options?.synthesizer ??
    (process.env.AWS_POLLY_ENABLED === 'true'
      ? createPollySynthesizer()
      : process.env.LOCAL_SPEECH === 'browser'
        ? browserSpeech
        : createLocalMockSynthesizer());

  const sockets = new Set<SocketSubscription>();
  const roomSockets = new Map<string, Set<SocketSubscription>>();

  const addSocketSub = (sub: SocketSubscription) => {
    sockets.add(sub);
    let set = roomSockets.get(sub.roomId);
    if (!set) {
      set = new Set();
      roomSockets.set(sub.roomId, set);
    }
    set.add(sub);
  };

  const removeSocketSub = (sub: SocketSubscription) => {
    sockets.delete(sub);
    const set = roomSockets.get(sub.roomId);
    if (set) {
      set.delete(sub);
      if (set.size === 0) roomSockets.delete(sub.roomId);
    }
  };

  const engine = new MyTurnEngine({
    store,
    synthesizer,
    ...(options?.now ? { now: options.now } : {}),
    onLog: (entry) => {
      if (!options?.quietLogs) {
        console.log(JSON.stringify(entry));
      }
    },
    onEmit: async (roomId: string, emitted: EmittedEvent) => {
      const room = await store.getRoom(roomId);
      const targets = roomSockets.get(roomId);
      if (!targets || targets.size === 0) return;
      const baseEncoded =
        emitted.event.type === 'STATE' ? null : JSON.stringify(emitted.event);
      for (const sub of targets) {
        if (sub.ws.readyState !== WebSocket.OPEN) continue;

        if (emitted.event.type === 'PLAYBACK' && sub.actor.role !== 'stage') continue;
        if (emitted.audience === 'member') {
          if (sub.actor.role === 'guest' && sub.actor.member?.memberId === emitted.memberId) {
            sub.ws.send(baseEncoded ?? JSON.stringify(emitted.event));
          }
          continue;
        }

        if (emitted.event.type === 'STATE' && sub.actor.role === 'guest' && sub.actor.member && room) {
          const freshMember =
            (await store.getMember(roomId, sub.actor.member.memberId)) ?? sub.actor.member;
          const self = await engine.buildPrivateMemberState(room, freshMember);
          const personalized: ServerEvent = {
            ...emitted.event,
            self,
          };
          sub.ws.send(JSON.stringify(personalized));
          continue;
        }

        sub.ws.send(baseEncoded ?? JSON.stringify(emitted.event));
      }
    },
  });

  const allowedOrigin = options?.allowedOrigin ?? process.env.ALLOWED_ORIGIN ?? '*';
  const tavus = new TavusRooms(process.env.TAVUS_API_KEY?.trim() ?? '');

  const httpServer = createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Room-Id');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      if (url.pathname.startsWith('/tavus/')) {
        res.removeHeader('Access-Control-Allow-Origin');
        if (!localTavusRequest(req, process.env.WEB_PORT ?? '5173')) {
          sendJson(res, 403, { message: 'Use the local MyTurn Studio.' });
          return;
        }
        const result = await tavus.handle(url.pathname.slice('/tavus/'.length), await readJsonBody(req, 1024));
        sendJson(res, 200, result);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, { ok: true, mode: 'local', v: PROTOCOL_VERSION });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/rooms') {
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        const result = await engine.createRoom({
          roomName: typeof body.roomName === 'string' ? body.roomName : undefined,
          prompt: typeof body.prompt === 'string' ? body.prompt : undefined,
        });
        sendJson(res, 201, result);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/preview') {
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        const result = await engine.previewRoom(
          typeof body.roomId === 'string' ? body.roomId : '',
          typeof body.inviteSecret === 'string' ? body.inviteSecret : '',
        );
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/join') {
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        const result = await engine.joinRoom(
          typeof body.roomId === 'string' ? body.roomId : '',
          typeof body.inviteSecret === 'string' ? body.inviteSecret : '',
          typeof body.alias === 'string' ? body.alias : '',
        );
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/commands') {
        const credential = extractBearer(req);
        const body = await readJsonBody(req);
        const result = await engine.executeCommand(credential, body);
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/snapshot') {
        const credential = extractBearer(req);
        const roomId =
          (typeof req.headers['x-room-id'] === 'string' ? req.headers['x-room-id'] : '') ||
          url.searchParams.get('roomId') ||
          '';
        const snapshot = await engine.getSnapshot(roomId, credential);
        sendJson(res, 200, snapshot);
        return;
      }

      if (req.method === 'GET' && url.pathname.startsWith('/media/')) {
        const credential = extractBearer(req);
        const playbackId = decodeURIComponent(url.pathname.slice('/media/'.length));
        const roomId =
          (typeof req.headers['x-room-id'] === 'string' ? req.headers['x-room-id'] : '') ||
          url.searchParams.get('roomId') ||
          '';
        const media = await engine.getMedia(roomId, credential, playbackId);
        sendJson(res, 200, media, { 'Cache-Control': 'no-store' });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/agents') {
        const credential = extractBearer(req);
        const roomId =
          (typeof req.headers['x-room-id'] === 'string' ? req.headers['x-room-id'] : '') ||
          url.searchParams.get('roomId') ||
          '';
        await engine.authenticate(roomId, credential);
        const targets = roomSockets.get(roomId);
        let stageCount = 0;
        let guestCount = 0;
        if (targets) {
          for (const sub of targets) {
            if (sub.ws.readyState !== WebSocket.OPEN) continue;
            if (sub.actor.role === 'stage') stageCount += 1;
            if (sub.actor.role === 'guest') guestCount += 1;
          }
        }
        sendJson(res, 200, {
          roomId,
          connectedSockets: targets?.size ?? 0,
          stageCount,
          agentSubscribers: stageCount,
          guestCount,
        });
        return;
      }

      sendJson(res, 404, { code: 'INVALID' satisfies ErrorCode, message: 'Route not found.' });
    } catch (err) {
      if (err instanceof TavusError) {
        sendJson(res, err.status, { message: err.message });
        return;
      }
      if (err instanceof EngineError) {
        sendJson(res, err.status, { code: err.code, message: err.message });
        return;
      }
      sendJson(res, 500, { code: 'INVALID' satisfies ErrorCode, message: 'Unexpected server error.' });
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 16384 });

  httpServer.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  wss.on('connection', (ws) => {
    let subscription: SocketSubscription | null = null;
    let lastFrame = 0;
    ws.on('error', () => {
      // Ignore abrupt client socket resets on tab close
    });
    const authTimeout = setTimeout(() => {
      if (!subscription && ws.readyState === WebSocket.OPEN) {
        ws.close(4001, 'Authentication timeout');
      }
    }, 5000);

    ws.on('message', async (rawData) => {
      try {
        const msg = JSON.parse(rawData.toString()) as Record<string, unknown>;
        if (!subscription && msg.type === 'AUTH') {
          const roomId = typeof msg.roomId === 'string' ? msg.roomId : '';
          const credential = typeof msg.credential === 'string' ? msg.credential : '';
          const actor = await engine.authenticate(roomId, credential);
          clearTimeout(authTimeout);
          const agentId = typeof msg.agentId === 'string' ? msg.agentId.slice(0, 64) : undefined;
          subscription = { ws, roomId, actor, agentId };
          addSocketSub(subscription);

          const snap = await engine.getSnapshot(roomId, credential);
          ws.send(
            JSON.stringify({
              v: PROTOCOL_VERSION,
              type: 'STATE',
              revision: snap.state.revision,
              roomId,
              state: snap.state,
              ...(snap.self ? { self: snap.self } : {}),
            } satisfies ServerEvent),
          );
          return;
        }
        if (subscription && isMotion(msg)) {
          const { actor, roomId } = subscription;
          const now = options?.now?.() ?? Date.now();
          const hasUtterance = Boolean(msg.live?.utteranceId);
          const isStop = msg.pose === null && !msg.live;
          if (actor.role !== 'guest' || !actor.member || (!isStop && !hasUtterance && now - lastFrame < 35)) {
            return;
          }
          lastFrame = now;
          const room = await store.getRoom(roomId);
          if (room?.status !== 'OPEN' || room.expiresAt <= now ||
            room.activeMemberId !== actor.member.memberId || room.turnId !== msg.turnId) return;
          const targets = roomSockets.get(roomId);
          if (!targets || targets.size === 0) return;
          const encoded = JSON.stringify(msg);
          for (const sub of targets) {
            if (sub.ws !== ws && sub.actor.role === 'stage' &&
              sub.ws.readyState === WebSocket.OPEN && sub.ws.bufferedAmount < 65536) {
              sub.ws.send(encoded);
            }
          }
          return;
        }
        if (subscription && msg.type === 'PING') {
          ws.send(JSON.stringify({ type: 'PONG' }));
        }
      } catch {
        ws.close(4003, 'Unauthorized');
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimeout);
      if (subscription) {
        removeSocketSub(subscription);
        subscription = null;
      }
    });
  });

  const cleanupTimer = setInterval(() => store.sweep(options?.now?.() ?? Date.now()), 30000);
  const leaseTimer = setInterval(() => {
    void engine.expireStaleLeases();
  }, 500);

  const port = options?.port ?? Number(process.env.PORT ?? 8787);
  const host = options?.host ?? process.env.HOST ?? '127.0.0.1';

  await new Promise<void>((resolve) => {
    httpServer.listen(port, host, () => resolve());
  });

  const address = httpServer.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;

  return {
    engine,
    store,
    port: actualPort,
    baseUrl: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${actualPort}`,
    wsUrl: `ws://${host === '0.0.0.0' ? '127.0.0.1' : host}:${actualPort}/ws`,
    async close(): Promise<void> {
      await tavus.close().catch(() => {});
      clearInterval(leaseTimer);
      clearInterval(cleanupTimer);
      for (const sub of sockets) {
        sub.ws.close();
      }
      sockets.clear();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}

const isEntrypoint =
  typeof process !== 'undefined' &&
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  createLocalMyTurnServer()
    .then((srv) => {
      console.log(`MyTurn local API listening on ${srv.baseUrl}`);
    })
    .catch((err) => {
      console.error('Failed to start MyTurn local API', err);
      process.exit(1);
    });
}
