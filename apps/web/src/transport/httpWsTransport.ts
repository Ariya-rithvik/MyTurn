import {
  parseInviteString, isMotion, type Motion,
  type ApiErrorBody,
  type ClientCommand,
  type ClientSession,
  type CommandKind,
  type CommandResult,
  type ConnectionStatus,
  type CreateRoomInput,
  type CreateRoomResult,
  type JoinRoomResult,
  type PlaybackMedia,
  type RoomPreviewResult,
  type ServerEvent,
  type SnapshotResponse,
  type Transport,
  type TransportMode,
} from '@myturn/protocol';

export interface HttpWsTransportOptions {
  mode: Exclude<TransportMode, 'fixture'>;
  apiBaseUrl?: string;
  wsUrl?: string;
}

function resolveApiBase(configured?: string): string {
  if (configured && configured.trim().length > 0) {
    return configured.replace(/\/+$/, '');
  }
  return '/api';
}

function resolveWsUrl(configured?: string): string {
  if (configured && configured.trim().length > 0) {
    return configured;
  }
  if (typeof window !== 'undefined' && window.location) {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws`;
  }
  return 'ws://127.0.0.1:8787/ws';
}

async function parseError(res: Response): Promise<Error> {
  try {
    const body = (await res.json()) as Partial<ApiErrorBody>;
    if (body && typeof body.message === 'string') {
      const err = new Error(body.message);
      if (body.code !== undefined) {
        (err as Error & { code?: string }).code = body.code;
      }
      return err;
    }
  } catch {
    // Fallback below
  }
  return new Error(`Request failed (${res.status}).`);
}

export function createHttpWsTransport(options: HttpWsTransportOptions): Transport {
  const apiBase = resolveApiBase(options.apiBaseUrl);
  const wsUrl = resolveWsUrl(options.wsUrl);
  const streams = new Map<string, WebSocket>();
  const activeSockets = new Set<WebSocket>();
  const activeTimers = new Set<ReturnType<typeof setInterval>>();

  return {
    mode: options.mode,
    sendMotion(session, frame) {
      const socket = streams.get(session.credential);
      if (!socket || socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 8192) return false;
      socket.send(JSON.stringify(frame));
      return true;
    },

    async createRoom(input?: CreateRoomInput): Promise<CreateRoomResult> {
      const res = await fetch(`${apiBase}/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input ?? {}),
      });
      if (!res.ok) throw await parseError(res);
      return (await res.json()) as CreateRoomResult;
    },

    async previewInvite(invite: string): Promise<RoomPreviewResult> {
      const parsed = parseInviteString(invite);
      if (!parsed) {
        throw new Error('Enter a valid invite link or room code.');
      }
      const res = await fetch(`${apiBase}/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          roomId: parsed.roomId,
          inviteSecret: parsed.inviteSecret,
        }),
      });
      if (!res.ok) throw await parseError(res);
      return (await res.json()) as RoomPreviewResult;
    },

    async join(invite: string, alias: string): Promise<JoinRoomResult> {
      const parsed = parseInviteString(invite);
      if (!parsed) {
        throw new Error('Enter a valid invite link or room code.');
      }
      const res = await fetch(`${apiBase}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          roomId: parsed.roomId,
          inviteSecret: parsed.inviteSecret,
          alias,
        }),
      });
      if (!res.ok) throw await parseError(res);
      return (await res.json()) as JoinRoomResult;
    },

    async send<K extends CommandKind>(
      session: ClientSession,
      command: ClientCommand<K>,
    ): Promise<CommandResult> {
      const res = await fetch(`${apiBase}/commands`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.credential}`,
        },
        body: JSON.stringify(command),
      });
      const body = (await res.json()) as CommandResult | ApiErrorBody;
      if (!res.ok && !('revision' in body)) {
        throw new Error((body as ApiErrorBody).message ?? `Command failed (${res.status}).`);
      }
      return body as CommandResult;
    },

    async snapshot(session: ClientSession): Promise<SnapshotResponse> {
      const res = await fetch(`${apiBase}/snapshot`, {
        method: 'GET',
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${session.credential}`,
          'X-Room-Id': session.roomId,
        },
      });
      if (!res.ok) throw await parseError(res);
      return (await res.json()) as SnapshotResponse;
    },

    async fetchMedia(
      session: ClientSession,
      playbackId: string,
      signal?: AbortSignal,
    ): Promise<PlaybackMedia> {
      const res = await fetch(`${apiBase}/media/${encodeURIComponent(playbackId)}`, {
        method: 'GET',
        cache: 'no-store',
        ...(signal ? { signal } : {}),
        headers: {
          Authorization: `Bearer ${session.credential}`,
          'X-Room-Id': session.roomId,
        },
      });
      if (!res.ok) throw await parseError(res);
      return (await res.json()) as PlaybackMedia;
    },

    connect(
      session: ClientSession,
      onEvent: (event: ServerEvent) => void,
      onStatus?: (status: ConnectionStatus) => void,
      onMotion?: (frame: Motion) => void,
    ): () => void {
      let disposed = false;
      let highestRevision = 0;
      let isPlaying = false;
      let ws: WebSocket | null = null;
      let pollTimer: ReturnType<typeof setInterval> | null = null;
      let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
      let snapshotInFlight = false;
      let gotInitialState = false;
      let initialSnapshotTimer: ReturnType<typeof setTimeout> | null = null;
      let expiryTimer: ReturnType<typeof setTimeout> | undefined;
      let ended = false;

      const emitIfFresh = (event: ServerEvent) => {
        if (disposed || ended || event.roomId !== session.roomId) return;
        if (event.type !== 'CLOSED' && event.revision < highestRevision) {
          return;
        }
        if (event.type !== 'ERROR' && event.revision > highestRevision + 1 && highestRevision > 0) {
          void pullSnapshot();
        }
        if (event.revision > highestRevision) {
          highestRevision = event.revision;
        }
        if (event.type === 'STATE') {
          gotInitialState = true;
          if (initialSnapshotTimer) {
            clearTimeout(initialSnapshotTimer);
            initialSnapshotTimer = null;
          }
          isPlaying = event.state.turnActivity === 'PLAYING';
          if (expiryTimer === undefined) {
            expiryTimer = setTimeout(() => {
              emitIfFresh({ v: 1, type: 'CLOSED', revision: highestRevision, roomId: session.roomId });
            }, Math.max(0, event.state.expiresAt - Date.now()));
          }
        } else if (event.type === 'PLAYBACK') {
          isPlaying = event.mode === 'AVATAR';
        } else if (event.type === 'STOPPED' || event.type === 'CLOSED') {
          isPlaying = false;
        }
        onEvent(event);
        if (event.type === 'CLOSED' || (event.type === 'STATE' && event.state.status === 'CLOSED')) {
          ended = true;
          if (pollTimer) {
            clearInterval(pollTimer);
            activeTimers.delete(pollTimer);
          }
          clearTimeout(expiryTimer);
          if (reconnectTimer) clearTimeout(reconnectTimer);
          ws?.close();
          onStatus?.('closed');
        } else if (pollTimer) startPolling();
      };

      const pullSnapshot = async () => {
        if (disposed || snapshotInFlight) return;
        snapshotInFlight = true;
        try {
          const snap = await this.snapshot(session);
          if (disposed || ended) return;
          if (snap.state.status === 'CLOSED') {
            emitIfFresh({
              v: 1,
              type: 'CLOSED',
              revision: snap.state.revision,
              roomId: session.roomId,
            });
            onStatus?.('closed');
            return;
          }
          emitIfFresh({
            v: 1,
            type: 'STATE',
            revision: snap.state.revision,
            roomId: session.roomId,
            state: snap.state,
            ...(snap.self ? { self: snap.self } : {}),
          });
          onStatus?.('connected');
        } catch {
          if (!disposed) {
            onStatus?.('disconnected');
          }
        } finally {
          snapshotInFlight = false;
        }
      };

      const startPolling = () => {
        if (pollTimer) {
          clearInterval(pollTimer);
          activeTimers.delete(pollTimer);
        }
        const interval = isPlaying ? 200 : 1000;
        pollTimer = setInterval(() => {
          void pullSnapshot();
        }, interval);
        activeTimers.add(pollTimer);
      };

      const openSocket = () => {
        if (disposed || typeof WebSocket === 'undefined') {
          startPolling();
          return;
        }
        onStatus?.('connecting');
        try {
          ws = new WebSocket(wsUrl);
        } catch {
          onStatus?.('reconnecting');
          startPolling();
          return;
        }
        activeSockets.add(ws);

        ws.onopen = () => {
          if (disposed || !ws) return;
          ws.send(
            JSON.stringify({
              type: 'AUTH',
              roomId: session.roomId,
              credential: session.credential,
              ...(session.role === 'stage' && onMotion ? { subscribeMotion: true } : {}),
            }),
          );
          onStatus?.('connected');
          if (pollTimer) {
            clearInterval(pollTimer);
            activeTimers.delete(pollTimer);
            pollTimer = null;
          }
        };

        ws.onmessage = (msg) => {
          if (disposed) return;
          try {
            const parsed = JSON.parse(String(msg.data)) as ServerEvent | { type: string };
            if (isMotion(parsed)) {
              if (session.role === 'stage' && !ended) onMotion?.(parsed);
              return;
            }
            if ('v' in parsed && parsed.v === 1) {
              if (ws && parsed.type === 'STATE' && parsed.roomId === session.roomId) {
                streams.set(session.credential, ws);
              }
              emitIfFresh(parsed);
            }
          } catch {
            // Ignore malformed socket frames
          }
        };

        ws.onerror = () => {
          if (!disposed) {
            onStatus?.('reconnecting');
          }
        };

        ws.onclose = () => {
          if (ws) activeSockets.delete(ws);
          if (streams.get(session.credential) === ws) streams.delete(session.credential);
          if (disposed || ended) return;
          onStatus?.('reconnecting');
          startPolling();
          reconnectTimer = setTimeout(() => {
            if (!disposed) openSocket();
          }, 2000);
        };
      };

      openSocket();
      initialSnapshotTimer = setTimeout(() => {
        if (!disposed && !gotInitialState) void pullSnapshot();
      }, 250);

      return () => {
        disposed = true;
        if (initialSnapshotTimer) clearTimeout(initialSnapshotTimer);
        if (streams.get(session.credential) === ws) streams.delete(session.credential);
        clearTimeout(expiryTimer);
        if (pollTimer) {
          clearInterval(pollTimer);
          activeTimers.delete(pollTimer);
        }
        if (reconnectTimer) clearTimeout(reconnectTimer);
        if (ws) {
          activeSockets.delete(ws);
          ws.close();
        }
      };
    },

    close() {
      for (const timer of activeTimers) clearInterval(timer);
      activeTimers.clear();
      for (const sock of activeSockets) sock.close();
      activeSockets.clear();
      streams.clear();
    },
  };
}
