import {
  computeApprovalDigest,
  DEFAULT_EXPRESSION,
  DEFAULT_PROMPT,
  DEFAULT_ROOM_NAME,
  DEFAULT_VOICE,
  isMotion,
  LEASE_TIMEOUT_MS,
  PERMIT_TTL_MS,
  PLAYBACK_MAX_MS,
  PROTOCOL_VERSION,
  ROOM_TTL_MS,
  validateAlias,
  validateCommand,
  validatePrompt,
  validateRoomName,
  parseInviteString,
  type ClientCommand,
  type ClientSession,
  type CommandKind,
  type CommandResult,
  type ConnectionStatus,
  type CreateRoomInput,
  type CreateRoomResult,
  type ErrorCode,
  type ExpressionId,
  type JoinRoomResult,
  type Motion,
  type PlaybackMedia,
  type PrivateMemberState,
  type PublicRoomState,
  type RoomPreviewResult,
  type ServerEvent,
  type SnapshotResponse,
  type Transport,
  type VisemeMark,
  type VoiceId,
} from '@myturn/protocol';

export interface FixtureBehaviorOptions {
  prepareDelayMs?: number;
  failNextPrepare?: 'SPEECH_UNAVAILABLE' | 'AUDIO_BLOCKED' | null;
  failNextPlay?: ErrorCode | null;
  omitVisemes?: boolean;
  simulateDisconnect?: boolean;
}

export interface FixtureControlHandle {
  transport: Transport;
  options: FixtureBehaviorOptions;
  injectServerEvent: (roomId: string, event: ServerEvent) => void;
  expireLeaseNow: (roomId: string) => void;
}

interface FixturePermit {
  permitId: string;
  memberId: string;
  turnId: string;
  text: string;
  voice: VoiceId;
  expression: ExpressionId;
  contentDigest: string;
  used: boolean;
  cancelled: boolean;
  expiresAt: number;
  media: PlaybackMedia;
}

interface FixtureMember {
  memberId: string;
  alias: string;
  credential: string;
  lastError: { code: ErrorCode; message: string; at: number } | null;
}

interface FixtureRoom {
  roomId: string;
  roomName: string;
  prompt: string;
  guestInviteSecret: string;
  hostCredential: string;
  displayCredential: string;
  status: 'OPEN' | 'CLOSED';
  locked: boolean;
  stageReady: boolean;
  stageAudioEnabled: boolean;
  revision: number;
  activeMemberId: string | null;
  activeAlias: string | null;
  turnId: string | null;
  turnActivity: PublicRoomState['turnActivity'];
  takingMoreTime: boolean;
  queue: string[];
  lightCount: number;
  treeTaps: Set<string>;
  expiresAt: number;
  activePlayback: PublicRoomState['activePlayback'];
  pendingPrepareId: string | null;
  members: Map<string, FixtureMember>;
  permits: Map<string, FixturePermit>;
  media: Map<string, PlaybackMedia>;
  requests: Map<string, { payloadKey: string; result: CommandResult }>;
}

interface Subscriber {
  roomId: string;
  session: ClientSession;
  onEvent: (event: ServerEvent) => void;
  onStatus?: ((status: ConnectionStatus) => void) | undefined;
  onMotion?: ((frame: Motion) => void) | undefined;
}

export const FIXTURE_EXAMPLE_EVENTS: Record<ServerEvent['type'], ServerEvent> = {
  STATE: {
    v: PROTOCOL_VERSION,
    type: 'STATE',
    revision: 2,
    roomId: 'rm_fixture_demo',
    state: {
      v: PROTOCOL_VERSION,
      revision: 2,
      roomId: 'rm_fixture_demo',
      roomName: DEFAULT_ROOM_NAME,
      prompt: DEFAULT_PROMPT,
      status: 'OPEN',
      locked: false,
      stageReady: true,
      stageAudioEnabled: true,
      activeAlias: 'Asha',
      turnId: 'trn_fixture_1',
      turnActivity: 'COMPOSING',
      takingMoreTime: false,
      queueCount: 1,
      lightCount: 1,
      treeLights: 0,
      expiresAt: Date.now() + ROOM_TTL_MS,
      activePlayback: null,
    },
    self: {
      memberId: 'mem_asha',
      alias: 'Asha',
      isCurrentTurn: true,
      queuePosition: 0,
      hasTappedTree: false,
      activePermit: null,
      lastError: null,
    },
  },
  PREPARED: {
    v: PROTOCOL_VERSION,
    type: 'PREPARED',
    revision: 3,
    roomId: 'rm_fixture_demo',
    turnId: 'trn_fixture_1',
    permitId: 'prm_fixture_1',
    contentDigest: 'digest_fixture_1',
    voice: DEFAULT_VOICE,
    expression: DEFAULT_EXPRESSION,
    expiresAt: Date.now() + PERMIT_TTL_MS,
  },
  PLAYBACK: {
    v: PROTOCOL_VERSION,
    type: 'PLAYBACK',
    revision: 4,
    roomId: 'rm_fixture_demo',
    turnId: 'trn_fixture_1',
    playbackId: 'ply_fixture_1',
    mode: 'AVATAR',
    caption: 'My friends kept a seat and saved me the last slice of cake.',
    expression: 'smiling',
    expiry: Date.now() + PLAYBACK_MAX_MS,
    leaseExpiresAt: Date.now() + LEASE_TIMEOUT_MS,
  },
  STOPPED: {
    v: PROTOCOL_VERSION,
    type: 'STOPPED',
    revision: 5,
    roomId: 'rm_fixture_demo',
    turnId: 'trn_fixture_1',
    playbackId: 'ply_fixture_1',
    reason: 'USER_STOP',
  },
  CLOSED: {
    v: PROTOCOL_VERSION,
    type: 'CLOSED',
    revision: 6,
    roomId: 'rm_fixture_demo',
  },
  ERROR: {
    v: PROTOCOL_VERSION,
    type: 'ERROR',
    revision: 5,
    roomId: 'rm_fixture_demo',
    code: 'AUDIO_BLOCKED',
    message: 'Sound was blocked on the shared screen. Share as text instead.',
  },
};

function makeFixtureWavBase64(durationMs: number): string {
  const sampleRate = 8000;
  const count = Math.floor((sampleRate * durationMs) / 1000);
  const dataSize = count * 2;
  const buf = new Uint8Array(44 + dataSize);
  const view = new DataView(buf.buffer);
  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) buf[offset + i] = str.charCodeAt(i);
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  for (let i = 0; i < count; i += 1) {
    const t = i / sampleRate;
    const sample = Math.round(Math.sin(2 * Math.PI * 330 * t) * 3200);
    view.setInt16(44 + i * 2, sample, true);
  }
  let bin = '';
  for (let i = 0; i < buf.length; i += 1) {
    bin += String.fromCharCode(buf[i]!);
  }
  return btoa(bin);
}

function makeFixtureVisemes(text: string, durationMs: number): VisemeMark[] {
  const poses = ['p', 'a', 'o', 'e', 'f'];
  const words = Math.max(1, text.trim().split(/\s+/).length);
  const marks: VisemeMark[] = [];
  const step = Math.max(90, Math.floor((durationMs - 100) / (words * 2)));
  let t = 20;
  let idx = 0;
  while (t < durationMs - 80) {
    marks.push({ time: t, type: 'viseme', value: poses[idx % poses.length]! });
    t += step;
    idx += 1;
  }
  marks.push({ time: durationMs - 50, type: 'viseme', value: 'sil' });
  return marks;
}

export function createFixtureTransportWithControls(
  initialOptions?: FixtureBehaviorOptions,
): FixtureControlHandle {
  let seq = 1;
  const nextId = (prefix: string) => `${prefix}_fix_${seq++}`;
  const options: FixtureBehaviorOptions = { ...initialOptions };
  const rooms = new Map<string, FixtureRoom>();
  const subscribers = new Set<Subscriber>();

  const toPublicState = (room: FixtureRoom): PublicRoomState => ({
    v: PROTOCOL_VERSION,
    revision: room.revision,
    roomId: room.roomId,
    roomName: room.roomName,
    prompt: room.prompt,
    status: room.status,
    locked: room.locked,
    stageReady: room.stageReady,
    stageAudioEnabled: room.stageAudioEnabled,
    activeAlias: room.activeAlias,
    turnId: room.turnId,
    turnActivity: room.turnActivity,
    takingMoreTime: room.takingMoreTime,
    queueCount: room.queue.length,
    lightCount: room.lightCount,
    treeLights: room.treeTaps.size,
    expiresAt: room.expiresAt,
    activePlayback: room.activePlayback,
  });

  const buildSelf = (room: FixtureRoom, member: FixtureMember): PrivateMemberState => {
    const isCurrentTurn = room.activeMemberId === member.memberId;
    const pos = room.queue.indexOf(member.memberId);
    const activePermitEntry = Array.from(room.permits.values()).find(
      (p) =>
        p.memberId === member.memberId &&
        p.turnId === room.turnId &&
        !p.used &&
        !p.cancelled &&
        Date.now() <= p.expiresAt,
    );
    return {
      memberId: member.memberId,
      alias: member.alias,
      isCurrentTurn,
      queuePosition: isCurrentTurn ? 0 : pos >= 0 ? pos + 1 : null,
      hasTappedTree: room.treeTaps.has(member.memberId),
      activePermit: activePermitEntry
        ? {
            permitId: activePermitEntry.permitId,
            contentDigest: activePermitEntry.contentDigest,
            turnId: activePermitEntry.turnId,
            voice: activePermitEntry.voice,
            expression: activePermitEntry.expression,
            expiresAt: activePermitEntry.expiresAt,
          }
        : null,
      lastError: member.lastError,
    };
  };

  const findMemberBySession = (room: FixtureRoom, session: ClientSession): FixtureMember | null => {
    for (const m of room.members.values()) {
      if (m.credential === session.credential) return m;
    }
    return null;
  };

  const broadcast = (room: FixtureRoom, event: ServerEvent, targetMemberId?: string) => {
    for (const sub of subscribers) {
      if (sub.roomId !== room.roomId) continue;
      if (options.simulateDisconnect) continue;
      if (targetMemberId) {
        const m = findMemberBySession(room, sub.session);
        if (!m || m.memberId !== targetMemberId) continue;
      }
      if (event.type === 'STATE' && sub.session.role === 'guest') {
        const m = findMemberBySession(room, sub.session);
        sub.onEvent({
          ...event,
          self: m ? buildSelf(room, m) : undefined,
        });
      } else {
        sub.onEvent(event);
      }
    }
  };

  const promoteNext = (room: FixtureRoom) => {
    const nextIdMember = room.queue.shift() ?? null;
    if (!nextIdMember) {
      room.activeMemberId = null;
      room.activeAlias = null;
      room.turnId = null;
      room.turnActivity = 'IDLE';
      room.activePlayback = null;
      room.pendingPrepareId = null;
      return;
    }
    const m = room.members.get(nextIdMember);
    room.activeMemberId = m ? m.memberId : null;
    room.activeAlias = m ? m.alias : null;
    room.turnId = m ? nextId('trn') : null;
    room.turnActivity = m ? 'COMPOSING' : 'IDLE';
    room.takingMoreTime = false;
    room.activePlayback = null;
    room.pendingPrepareId = null;
  };

  const transport: Transport = {
    mode: 'fixture',

    async createRoom(input?: CreateRoomInput): Promise<CreateRoomResult> {
      const nameRes = validateRoomName(input?.roomName ?? DEFAULT_ROOM_NAME);
      if (!nameRes.ok) throw new Error(nameRes.message);
      const promptRes = validatePrompt(input?.prompt ?? DEFAULT_PROMPT);
      if (!promptRes.ok) throw new Error(promptRes.message);

      const room: FixtureRoom = {
        roomId: nextId('rm'),
        roomName: nameRes.value,
        prompt: promptRes.value,
        guestInviteSecret: nextId('inv'),
        hostCredential: nextId('hst'),
        displayCredential: nextId('dsp'),
        status: 'OPEN',
        locked: false,
        stageReady: false,
        stageAudioEnabled: false,
        revision: 1,
        activeMemberId: null,
        activeAlias: null,
        turnId: null,
        turnActivity: 'IDLE',
        takingMoreTime: false,
        queue: [],
        lightCount: 0,
        treeTaps: new Set(),
        expiresAt: Date.now() + ROOM_TTL_MS,
        activePlayback: null,
        pendingPrepareId: null,
        members: new Map(),
        permits: new Map(),
        media: new Map(),
        requests: new Map(),
      };
      rooms.set(room.roomId, room);
      return {
        roomId: room.roomId,
        roomName: room.roomName,
        prompt: room.prompt,
        guestInviteSecret: room.guestInviteSecret,
        hostCredential: room.hostCredential,
        displayCredential: room.displayCredential,
        expiresAt: room.expiresAt,
        state: toPublicState(room),
      };
    },

    async previewInvite(invite: string): Promise<RoomPreviewResult> {
      const parsed = parseInviteString(invite);
      if (!parsed) throw new Error('Enter a valid invite link or room code.');
      const room = rooms.get(parsed.roomId);
      if (!room || room.guestInviteSecret !== parsed.inviteSecret) {
        throw new Error('Room not found or invite invalid.');
      }
      if (room.status === 'CLOSED' || Date.now() > room.expiresAt) {
        throw new Error('This toast session has ended.');
      }
      return {
        roomId: room.roomId,
        roomName: room.roomName,
        prompt: room.prompt,
        status: room.status,
        locked: room.locked,
      };
    },

    async join(invite: string, alias: string): Promise<JoinRoomResult> {
      const parsed = parseInviteString(invite);
      if (!parsed) throw new Error('Enter a valid invite link or room code.');
      const room = rooms.get(parsed.roomId);
      if (!room || room.guestInviteSecret !== parsed.inviteSecret) {
        throw new Error('Room not found or invite invalid.');
      }
      if (room.status === 'CLOSED' || Date.now() > room.expiresAt) {
        throw new Error('This toast session has ended.');
      }
      if (room.locked) {
        throw new Error('The host has locked new joins.');
      }
      const aliasRes = validateAlias(alias);
      if (!aliasRes.ok) throw new Error(aliasRes.message);

      const member: FixtureMember = {
        memberId: nextId('mem'),
        alias: aliasRes.value,
        credential: nextId('gst'),
        lastError: null,
      };
      room.members.set(member.memberId, member);
      return {
        roomId: room.roomId,
        roomName: room.roomName,
        prompt: room.prompt,
        memberId: member.memberId,
        alias: member.alias,
        memberCredential: member.credential,
        expiresAt: room.expiresAt,
        state: toPublicState(room),
        self: buildSelf(room, member),
      };
    },

    connect(session, onEvent, onStatus, onMotion) {
      const sub: Subscriber = { roomId: session.roomId, session, onEvent, onStatus, onMotion };
      subscribers.add(sub);
      onStatus?.(options.simulateDisconnect ? 'disconnected' : 'connected');
      const room = rooms.get(session.roomId);
      if (room && !options.simulateDisconnect) {
        const m = session.role === 'guest' ? findMemberBySession(room, session) : null;
        queueMicrotask(() => {
          onEvent({
            v: PROTOCOL_VERSION,
            type: 'STATE',
            revision: room.revision,
            roomId: room.roomId,
            state: toPublicState(room),
            ...(m ? { self: buildSelf(room, m) } : {}),
          });
        });
      }
      return () => {
        subscribers.delete(sub);
      };
    },

    sendMotion(session, frame) {
      if (options.simulateDisconnect || !isMotion(frame)) return false;
      const room = rooms.get(session.roomId);
      if (!room || room.status !== 'OPEN' || Date.now() > room.expiresAt) return false;
      const member = session.role === 'guest' ? findMemberBySession(room, session) : null;
      if (!member || room.activeMemberId !== member.memberId || room.turnId !== frame.turnId) {
        return false;
      }
      for (const sub of subscribers) {
        if (sub.roomId === room.roomId && sub.session.role === 'stage' &&
            sub.session.credential === room.displayCredential) {
          sub.onMotion?.(frame);
        }
      }
      return true;
    },

    async send<K extends CommandKind>(
      session: ClientSession,
      command: ClientCommand<K>,
    ): Promise<CommandResult> {
      const parsed = validateCommand(command);
      if (!parsed.ok) {
        throw new Error(parsed.message);
      }
      const cmd = parsed.value;
      const room = rooms.get(cmd.roomId);
      if (!room) throw new Error('Room not found.');

      const payloadKey = JSON.stringify({ kind: cmd.kind, turnId: cmd.turnId, payload: cmd.payload });
      const dedupKey = `${session.credential}:${cmd.requestId}`;
      const existing = room.requests.get(dedupKey);
      if (existing) {
        if (existing.payloadKey !== payloadKey) throw new Error('Duplicate requestId mismatch.');
        return { ...existing.result, deduplicated: true };
      }

      const member = session.role === 'guest' ? findMemberBySession(room, session) : null;
      const fail = (code: ErrorCode, message: string): CommandResult => {
        if (member) {
          member.lastError = { code, message, at: Date.now() };
        }
        return {
          ok: false,
          revision: room.revision,
          state: toPublicState(room),
          ...(member ? { self: buildSelf(room, member) } : {}),
          error: { code, message },
        };
      };

      if (room.status === 'CLOSED') {
        return fail('EXPIRED', 'This toast session has ended.');
      }

      if (cmd.kind === 'PREPARE') {
        if (!member || room.activeMemberId !== member.memberId) {
          return fail('WRONG_TURN', 'It is not your turn right now.');
        }
        if (!room.stageReady || !room.stageAudioEnabled) {
          return fail('AUDIO_BLOCKED', 'Sound is disabled or blocked on the shared screen.');
        }
        const p = cmd.payload as ClientCommand<'PREPARE'>['payload'];
        const turnId = room.turnId!;
        const permitId = nextId('prm');
        const digest = await computeApprovalDigest({
          actorId: member.memberId,
          roomId: room.roomId,
          turnId,
          text: p.text,
          mode: 'AVATAR',
          expression: p.expression,
          voice: p.voice,
        });
        room.turnActivity = 'PREPARING';
        room.pendingPrepareId = permitId;
        room.revision += 1;
        broadcast(room, {
          v: PROTOCOL_VERSION,
          type: 'STATE',
          revision: room.revision,
          roomId: room.roomId,
          state: toPublicState(room),
        });

        const delay = options.prepareDelayMs ?? 25;
        if (delay > 0) {
          await new Promise((r) => setTimeout(r, delay));
        }

        if (options.failNextPrepare) {
          const errCode = options.failNextPrepare;
          options.failNextPrepare = null;
          room.turnActivity = 'COMPOSING';
          room.pendingPrepareId = null;
          room.revision += 1;
          broadcast(room, {
            v: PROTOCOL_VERSION,
            type: 'STATE',
            revision: room.revision,
            roomId: room.roomId,
            state: toPublicState(room),
          });
          return fail(errCode, 'Synthesis failed in fixture mode. Share as text instead.');
        }

        const latestRoom = rooms.get(cmd.roomId);
        if (!latestRoom || latestRoom.pendingPrepareId !== permitId || latestRoom.turnId !== turnId || latestRoom.status === 'CLOSED') {
          return fail('CANCELLED', 'Cancelled before preparation completed.');
        }

        const durationMs = Math.max(1000, p.text.length * 45);
        const media: PlaybackMedia = {
          playbackId: nextId('ply'),
          roomId: room.roomId,
          turnId,
          mimeType: 'audio/wav',
          audioBase64: makeFixtureWavBase64(durationMs),
          visemes: options.omitVisemes ? [] : makeFixtureVisemes(p.text, durationMs),
          durationMs,
          source: 'fixture-mock',
        };
        room.permits.set(permitId, {
          permitId,
          memberId: member.memberId,
          turnId,
          text: p.text,
          voice: p.voice,
          expression: p.expression,
          contentDigest: digest,
          used: false,
          cancelled: false,
          expiresAt: Date.now() + PERMIT_TTL_MS,
          media,
        });
        room.pendingPrepareId = null;
        room.turnActivity = 'COMPOSING';
        room.revision += 1;
        broadcast(
          room,
          {
            v: PROTOCOL_VERSION,
            type: 'PREPARED',
            revision: room.revision,
            roomId: room.roomId,
            turnId,
            permitId,
            contentDigest: digest,
            voice: p.voice,
            expression: p.expression,
            expiresAt: Date.now() + PERMIT_TTL_MS,
          },
          member.memberId,
        );
        broadcast(room, {
          v: PROTOCOL_VERSION,
          type: 'STATE',
          revision: room.revision,
          roomId: room.roomId,
          state: toPublicState(room),
        });
      } else {
        switch (cmd.kind) {
          case 'STAGE_READY': {
            const p = cmd.payload as ClientCommand<'STAGE_READY'>['payload'];
            room.stageReady = true;
            room.stageAudioEnabled = p.audioEnabled;
            room.revision += 1;
            break;
          }
          case 'LOCK': {
            room.locked = (cmd.payload as ClientCommand<'LOCK'>['payload']).locked;
            room.revision += 1;
            break;
          }
          case 'CLOSE': {
            room.status = 'CLOSED';
            room.locked = true;
            room.activePlayback = null;
            room.queue = [];
            room.media.clear();
            room.revision += 1;
            broadcast(room, { v: PROTOCOL_VERSION, type: 'CLOSED', revision: room.revision, roomId: room.roomId });
            break;
          }
          case 'QUEUE': {
            if (!member) return fail('INVALID', 'Guest session required.');
            if (room.activeMemberId !== member.memberId && !room.queue.includes(member.memberId)) {
              if (room.activeMemberId === null) {
                room.activeMemberId = member.memberId;
                room.activeAlias = member.alias;
                room.turnId = nextId('trn');
                room.turnActivity = 'COMPOSING';
              } else {
                room.queue.push(member.memberId);
              }
              room.revision += 1;
            }
            break;
          }
          case 'WITHDRAW': {
            if (member) {
              room.queue = room.queue.filter((id) => id !== member.memberId);
              room.revision += 1;
            }
            break;
          }
          case 'MORE_TIME': {
            if (!member || room.activeMemberId !== member.memberId) {
              return fail('WRONG_TURN', 'It is not your turn right now.');
            }
            room.takingMoreTime = true;
            room.revision += 1;
            break;
          }
          case 'TAP_TREE': {
            if (!member) return fail('INVALID', 'Guest session required.');
            if (!room.treeTaps.has(member.memberId)) {
              room.treeTaps.add(member.memberId);
              room.revision += 1;
            }
            break;
          }
          case 'SAY_SELF': {
            if (!member || room.activeMemberId !== member.memberId) {
              return fail('WRONG_TURN', 'It is not your turn right now.');
            }
            room.turnActivity = 'SPEAKING_SELF';
            room.takingMoreTime = false;
            room.activePlayback = null;
            room.revision += 1;
            break;
          }
          case 'SHOW_TEXT': {
            if (!member || room.activeMemberId !== member.memberId) {
              return fail('WRONG_TURN', 'It is not your turn right now.');
            }
            const p = cmd.payload as ClientCommand<'SHOW_TEXT'>['payload'];
            const expiry = Date.now() + PLAYBACK_MAX_MS;
            room.turnActivity = 'SHOWING_TEXT';
            room.takingMoreTime = false;
            room.activePlayback = {
              playbackId: null,
              mode: 'CAPTION',
              turnId: room.turnId!,
              caption: p.text,
              expression: p.expression,
              expiry,
              leaseExpiresAt: expiry,
            };
            room.revision += 1;
            broadcast(room, {
              v: PROTOCOL_VERSION,
              type: 'PLAYBACK',
              revision: room.revision,
              roomId: room.roomId,
              turnId: room.turnId!,
              playbackId: null,
              mode: 'CAPTION',
              caption: p.text,
              expression: p.expression,
              expiry,
              leaseExpiresAt: expiry,
            });
            break;
          }
          case 'PLAY': {
            if (!member || room.activeMemberId !== member.memberId) {
              return fail('WRONG_TURN', 'It is not your turn right now.');
            }
            if (options.failNextPlay) {
              const code = options.failNextPlay;
              options.failNextPlay = null;
              return fail(code, `Fixture error: ${code}`);
            }
            const p = cmd.payload as ClientCommand<'PLAY'>['payload'];
            const permit = room.permits.get(p.permitId);
            if (!permit || permit.cancelled || permit.used || permit.contentDigest !== p.contentDigest) {
              return fail('STALE', 'Approval is no longer valid.');
            }
            permit.used = true;
            const playbackId = permit.media.playbackId;
            room.media.set(playbackId, permit.media);
            const expiry = Date.now() + PLAYBACK_MAX_MS;
            const leaseExpiresAt = Date.now() + LEASE_TIMEOUT_MS;
            room.turnActivity = 'PLAYING';
            room.takingMoreTime = false;
            room.activePlayback = {
              playbackId,
              mode: 'AVATAR',
              turnId: permit.turnId,
              caption: permit.text,
              expression: permit.expression,
              expiry,
              leaseExpiresAt,
            };
            room.revision += 1;
            broadcast(room, {
              v: PROTOCOL_VERSION,
              type: 'PLAYBACK',
              revision: room.revision,
              roomId: room.roomId,
              turnId: permit.turnId,
              playbackId,
              mode: 'AVATAR',
              caption: permit.text,
              expression: permit.expression,
              expiry,
              leaseExpiresAt,
            });
            break;
          }
          case 'RENEW_LEASE': {
            if (room.activePlayback && room.activePlayback.mode === 'AVATAR') {
              room.activePlayback = {
                ...room.activePlayback,
                leaseExpiresAt: Date.now() + LEASE_TIMEOUT_MS,
              };
              room.revision += 1;
            }
            break;
          }
          case 'STOP': {
            const prevPb = room.activePlayback?.playbackId ?? null;
            const prevTurn = room.turnId;
            if (prevPb) room.media.delete(prevPb);
            for (const p of room.permits.values()) {
              if (p.turnId === room.turnId && !p.used) p.cancelled = true;
            }
            room.pendingPrepareId = null;
            room.activePlayback = null;
            room.turnActivity = room.activeMemberId ? 'COMPOSING' : 'IDLE';
            room.revision += 1;
            broadcast(room, {
              v: PROTOCOL_VERSION,
              type: 'STOPPED',
              revision: room.revision,
              roomId: room.roomId,
              turnId: prevTurn,
              playbackId: prevPb,
              reason: session.role === 'host' ? 'HOST_CLEAR' : 'USER_STOP',
            });
            break;
          }
          case 'ENDED': {
            const p = cmd.payload as ClientCommand<'ENDED'>['payload'];
            if (room.activePlayback?.playbackId === p.playbackId) {
              room.media.delete(p.playbackId);
              room.activePlayback = null;
              room.turnActivity = room.activeMemberId ? 'COMPOSING' : 'IDLE';
              room.revision += 1;
            }
            break;
          }
          case 'FAILED': {
            const p = cmd.payload as ClientCommand<'FAILED'>['payload'];
            room.media.delete(p.playbackId);
            room.activePlayback = null;
            room.turnActivity = room.activeMemberId ? 'COMPOSING' : 'IDLE';
            if (p.code === 'AUDIO_BLOCKED') {
              room.stageAudioEnabled = false;
            }
            room.revision += 1;
            if (room.activeMemberId) {
              const activeM = room.members.get(room.activeMemberId);
              if (activeM) {
                activeM.lastError = {
                  code: p.code,
                  message: 'Audio could not play. Share as text instead.',
                  at: Date.now(),
                };
              }
              broadcast(
                room,
                {
                  v: PROTOCOL_VERSION,
                  type: 'ERROR',
                  revision: room.revision,
                  roomId: room.roomId,
                  code: p.code,
                  message: 'Audio could not play. Share as text instead.',
                },
                room.activeMemberId,
              );
            }
            break;
          }
          case 'FINISH':
          case 'PASS': {
            const prevPb = room.activePlayback?.playbackId ?? null;
            const prevTurn = room.turnId;
            if (prevPb) room.media.delete(prevPb);
            if (cmd.kind === 'FINISH') room.lightCount += 1;
            promoteNext(room);
            room.revision += 1;
            broadcast(room, {
              v: PROTOCOL_VERSION,
              type: 'STOPPED',
              revision: room.revision,
              roomId: room.roomId,
              turnId: prevTurn,
              playbackId: prevPb,
              reason: 'TURN_CHANGED',
            });
            break;
          }
          case 'STARTED':
            break;
        }
        broadcast(room, {
          v: PROTOCOL_VERSION,
          type: 'STATE',
          revision: room.revision,
          roomId: room.roomId,
          state: toPublicState(room),
        });
      }

      const result: CommandResult = {
        ok: true,
        revision: room.revision,
        state: toPublicState(room),
        ...(member ? { self: buildSelf(room, member) } : {}),
      };
      room.requests.set(dedupKey, { payloadKey, result });
      return result;
    },

    async snapshot(session: ClientSession): Promise<SnapshotResponse> {
      const room = rooms.get(session.roomId);
      if (!room) throw new Error('Room not found.');
      const m = session.role === 'guest' ? findMemberBySession(room, session) : null;
      return {
        state: toPublicState(room),
        ...(m ? { self: buildSelf(room, m) } : {}),
      };
    },

    async fetchMedia(
      session: ClientSession,
      playbackId: string,
      signal?: AbortSignal,
    ): Promise<PlaybackMedia> {
      if (signal?.aborted) throw new Error('CANCELLED');
      if (session.role !== 'stage') throw new Error('Only stage can fetch media.');
      const room = rooms.get(session.roomId);
      const media = room?.media.get(playbackId);
      if (!media || room?.activePlayback?.playbackId !== playbackId) {
        throw new Error('Playback media is no longer active.');
      }
      return media;
    },

    close() {
      subscribers.clear();
    },
  };

  return {
    transport,
    options,
    injectServerEvent(roomId, event) {
      const room = rooms.get(roomId);
      if (room) {
        broadcast(room, event);
      }
    },
    expireLeaseNow(roomId) {
      const room = rooms.get(roomId);
      if (!room || !room.activePlayback) return;
      const pbId = room.activePlayback.playbackId;
      const prevTurn = room.turnId;
      if (pbId) room.media.delete(pbId);
      room.activePlayback = null;
      room.turnActivity = room.activeMemberId ? 'COMPOSING' : 'IDLE';
      room.revision += 1;
      broadcast(room, {
        v: PROTOCOL_VERSION,
        type: 'STOPPED',
        revision: room.revision,
        roomId: room.roomId,
        turnId: prevTurn,
        playbackId: pbId,
        reason: 'LEASE_EXPIRED',
      });
      broadcast(room, {
        v: PROTOCOL_VERSION,
        type: 'STATE',
        revision: room.revision,
        roomId: room.roomId,
        state: toPublicState(room),
      });
    },
  };
}

export async function createFixtureSessions(transport: Transport) {
  const room = await transport.createRoom();
  const invite = `${room.roomId}.${room.guestInviteSecret}`;
  const guestA = await transport.join(invite, 'Asha');
  const guestB = await transport.join(invite, 'Rohan');
  return {
    room,
    invite,
    hostSession: {
      roomId: room.roomId,
      role: 'host',
      credential: room.hostCredential,
    } satisfies ClientSession,
    stageSession: {
      roomId: room.roomId,
      role: 'stage',
      credential: room.displayCredential,
    } satisfies ClientSession,
    guestASession: {
      roomId: room.roomId,
      role: 'guest',
      credential: guestA.memberCredential,
      memberId: guestA.memberId,
      alias: guestA.alias,
    } satisfies ClientSession,
    guestBSession: {
      roomId: room.roomId,
      role: 'guest',
      credential: guestB.memberCredential,
      memberId: guestB.memberId,
      alias: guestB.alias,
    } satisfies ClientSession,
  };
}
