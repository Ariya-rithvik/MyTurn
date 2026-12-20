import {
  computeApprovalDigest,
  DEFAULT_PROMPT,
  DEFAULT_ROOM_NAME,
  LEASE_TIMEOUT_MS,
  MAX_MEMBERS_PER_ROOM,
  PERMIT_TTL_MS,
  PLAYBACK_MAX_MS,
  PROTOCOL_VERSION,
  ROOM_TTL_MS,
  validateAlias,
  validateCommand,
  validatePrompt,
  validateRoomName,
  type ActivePermitSummary,
  type ClientCommand,
  type CommandResult,
  type CreateRoomInput,
  type CreateRoomResult,
  type ErrorCode,
  type JoinRoomResult,
  type PlaybackMedia,
  type PrivateMemberState,
  type PublicRoomState,
  type RoomPreviewResult,
  type ServerEvent,
  type SnapshotResponse,
  type StopReason,
} from '@myturn/protocol';
import {
  constantTimeHexEqual,
  hashCredential,
  randomId,
  randomOpaqueToken,
} from './crypto.js';
import type { SpeechSynthesizer } from './polly.js';
import type {
  MemberRecord,
  PermitRecord,
  RoomRecord,
  RoomStore,
} from './store.js';

export type EmittedEvent =
  | {
      audience: 'all';
      event: ServerEvent;
    }
  | {
      audience: 'member';
      memberId: string;
      event: ServerEvent;
    };

export interface AuthActor {
  role: 'host' | 'stage' | 'guest';
  actorKey: string;
  member?: MemberRecord;
}

export interface EngineLogEntry {
  ts: number;
  action: string;
  roomId: string;
  role: string;
  requestId?: string;
  durationMs: number;
  outcome: 'ok' | 'error';
  code?: ErrorCode;
}

export interface MyTurnEngineOptions {
  store: RoomStore;
  synthesizer: SpeechSynthesizer;
  now?: () => number;
  onEmit?: (roomId: string, emitted: EmittedEvent) => void | Promise<void>;
  onLog?: (entry: EngineLogEntry) => void;
}

class RevisionConflict extends Error {}

export class EngineError extends Error {
  readonly code: ErrorCode;
  readonly status: number;

  constructor(code: ErrorCode, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export class MyTurnEngine {
  private readonly store: RoomStore;
  private readonly synthesizer: SpeechSynthesizer;
  private readonly now: () => number;
  private readonly onEmit?: (roomId: string, emitted: EmittedEvent) => void | Promise<void>;
  private readonly onLog?: (entry: EngineLogEntry) => void;
  private readonly inFlight = new Map<string, { hash: string; result: Promise<CommandResult> }>();
  private readonly roomLocks = new Map<string, Promise<unknown>>();
  private readonly rateBuckets = new Map<string, { count: number; windowStart: number }>();

  constructor(options: MyTurnEngineOptions) {
    this.store = options.store;
    this.synthesizer = options.synthesizer;
    this.now = options.now ?? (() => Date.now());
    if (options.onEmit) this.onEmit = options.onEmit;
    if (options.onLog) this.onLog = options.onLog;
  }

  private async emit(roomId: string, emitted: EmittedEvent): Promise<void> {
    if (this.onEmit) {
      await this.onEmit(roomId, emitted);
    }
  }

  private log(entry: EngineLogEntry): void {
    if (this.onLog) {
      this.onLog(entry);
    }
  }

  private withRoomLock<T>(roomId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.roomLocks.get(roomId) ?? Promise.resolve();
    const run = async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await fn();
        } catch (err) {
          if (!(err instanceof RevisionConflict)) throw err;
          if (attempt >= 3) throw new EngineError('STALE', 'The room changed. Try again.', 409);
        }
      }
    };
    const next = prev.then(run, run);
    const tracked = next.then(
      () => {
        if (this.roomLocks.get(roomId) === tracked) {
          this.roomLocks.delete(roomId);
        }
      },
      () => {
        if (this.roomLocks.get(roomId) === tracked) {
          this.roomLocks.delete(roomId);
        }
      },
    );
    this.roomLocks.set(roomId, tracked);
    return next;
  }

  private checkRateLimit(key: string, maxRequests = 40, windowMs = 10_000): boolean {
    const now = this.now();
    const bucket = this.rateBuckets.get(key);
    if (!bucket || now - bucket.windowStart >= windowMs) {
      this.rateBuckets.set(key, { count: 1, windowStart: now });
      return true;
    }
    if (bucket.count >= maxRequests) {
      return false;
    }
    bucket.count += 1;
    return true;
  }

  public static toPublicState(room: RoomRecord): PublicRoomState {
    return {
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
      treeLights: room.treeTaps.length,
      expiresAt: room.expiresAt,
      activePlayback: room.activePlayback,
    };
  }

  public async buildPrivateMemberState(
    room: RoomRecord,
    member: MemberRecord,
  ): Promise<PrivateMemberState> {
    const isCurrentTurn = room.activeMemberId === member.memberId;
    const idx = room.queue.indexOf(member.memberId);
    const queuePosition = isCurrentTurn ? 0 : idx >= 0 ? idx + 1 : null;
    const hasTappedTree = room.treeTaps.includes(member.memberId);

    let activePermit: ActivePermitSummary | null = null;
    if (isCurrentTurn && room.activePermitId) {
      const permit = await this.store.getPermit(room.roomId, room.activePermitId);
      if (
        permit &&
        permit.memberId === member.memberId &&
        permit.turnId === room.turnId &&
        !permit.used &&
        !permit.cancelled &&
        this.now() <= permit.expiresAt
      ) {
        activePermit = {
          permitId: permit.permitId,
          contentDigest: permit.contentDigest,
          turnId: permit.turnId,
          voice: permit.voice,
          expression: permit.expression,
          expiresAt: permit.expiresAt,
        };
      }
    }

    return {
      memberId: member.memberId,
      alias: member.alias,
      isCurrentTurn,
      queuePosition,
      hasTappedTree,
      activePermit,
      lastError: member.lastError,
    };
  }

  async createRoom(input?: CreateRoomInput): Promise<CreateRoomResult> {
    const startedAt = this.now();
    const roomNameRaw = input?.roomName ?? DEFAULT_ROOM_NAME;
    const promptRaw = input?.prompt ?? DEFAULT_PROMPT;

    const nameRes = validateRoomName(roomNameRaw);
    if (!nameRes.ok) throw new EngineError(nameRes.code, nameRes.message, 400);
    const promptRes = validatePrompt(promptRaw);
    if (!promptRes.ok) throw new EngineError(promptRes.code, promptRes.message, 400);

    const roomId = randomId('rm');
    const guestInviteSecret = randomOpaqueToken(18);
    const hostCredential = randomOpaqueToken(24);
    const displayCredential = randomOpaqueToken(24);
    const now = this.now();
    const expiresAt = now + ROOM_TTL_MS;

    const room: RoomRecord = {
      roomId,
      roomName: nameRes.value,
      prompt: promptRes.value,
      status: 'OPEN',
      locked: false,
      stageReady: false,
      stageAudioEnabled: false,
      revision: 1,
      hostTokenHash: hashCredential(hostCredential),
      displayTokenHash: hashCredential(displayCredential),
      inviteSecretHash: hashCredential(guestInviteSecret),
      activeMemberId: null,
      activeAlias: null,
      turnId: null,
      turnActivity: 'IDLE',
      takingMoreTime: false,
      queue: [],
      lightCount: 0,
      treeTaps: [],
      activePermitId: null,
      pendingPrepareId: null,
      activePlayback: null,
      createdAt: now,
      expiresAt,
    };

    await this.store.createRoom(room);
    this.log({
      ts: now,
      action: 'CREATE_ROOM',
      roomId,
      role: 'host',
      durationMs: this.now() - startedAt,
      outcome: 'ok',
    });

    return {
      roomId,
      roomName: room.roomName,
      prompt: room.prompt,
      guestInviteSecret,
      hostCredential,
      displayCredential,
      expiresAt,
      state: MyTurnEngine.toPublicState(room),
    };
  }

  async previewRoom(roomId: string, inviteSecret: string): Promise<RoomPreviewResult> {
    if (!roomId || !inviteSecret) {
      throw new EngineError('INVALID', 'Invalid room invite link.', 400);
    }
    const room = await this.store.getRoom(roomId);
    if (!room) {
      throw new EngineError('WRONG_ROOM', 'This room could not be found.', 404);
    }
    if (this.now() > room.expiresAt || room.status === 'CLOSED') {
      throw new EngineError('EXPIRED', 'This toast session has ended.', 410);
    }
    if (!constantTimeHexEqual(hashCredential(inviteSecret), room.inviteSecretHash)) {
      throw new EngineError('INVALID', 'Invite code is invalid or expired.', 403);
    }
    return {
      roomId: room.roomId,
      roomName: room.roomName,
      prompt: room.prompt,
      status: room.status,
      locked: room.locked,
    };
  }

  async joinRoom(
    roomId: string,
    inviteSecret: string,
    aliasRaw: string,
  ): Promise<JoinRoomResult> {
    const startedAt = this.now();
    if (!roomId || !inviteSecret) {
      throw new EngineError('INVALID', 'Invalid room invite link.', 400);
    }
    const aliasRes = validateAlias(aliasRaw);
    if (!aliasRes.ok) {
      throw new EngineError(aliasRes.code, aliasRes.message, 400);
    }

    return this.withRoomLock(roomId, async () => {
      const room = await this.store.getRoom(roomId);
      if (!room) {
        throw new EngineError('WRONG_ROOM', 'This room could not be found.', 404);
      }
      const now = this.now();
      if (now > room.expiresAt || room.status === 'CLOSED') {
        throw new EngineError('EXPIRED', 'This toast session has ended.', 410);
      }
      if (!constantTimeHexEqual(hashCredential(inviteSecret), room.inviteSecretHash)) {
        throw new EngineError('INVALID', 'Invite code is invalid or expired.', 403);
      }
      if (room.locked) {
        throw new EngineError('BUSY', 'The host has locked new joins for this toast.', 403);
      }

      const existingMembers = await this.store.listMembers(roomId);
      if (existingMembers.length >= MAX_MEMBERS_PER_ROOM) {
        throw new EngineError('RATE_LIMIT', 'This room is currently full.', 429);
      }

      const memberId = randomId('mem');
      const memberCredential = randomOpaqueToken(24);
      const member: MemberRecord = {
        roomId,
        memberId,
        alias: aliasRes.value,
        tokenHash: hashCredential(memberCredential),
        lastError: null,
        joinedAt: now,
        expiresAt: room.expiresAt,
      };

      await this.store.putMember(member);
      const self = await this.buildPrivateMemberState(room, member);

      this.log({
        ts: now,
        action: 'JOIN_ROOM',
        roomId,
        role: 'guest',
        durationMs: this.now() - startedAt,
        outcome: 'ok',
      });

      return {
        roomId: room.roomId,
        roomName: room.roomName,
        prompt: room.prompt,
        memberId,
        alias: member.alias,
        memberCredential,
        expiresAt: room.expiresAt,
        state: MyTurnEngine.toPublicState(room),
        self,
      };
    });
  }

  async authenticate(roomId: string, credential: string): Promise<AuthActor> {
    if (!roomId || !credential) {
      throw new EngineError('INVALID', 'Missing authentication credentials.', 401);
    }
    const room = await this.store.getRoom(roomId);
    if (!room) {
      throw new EngineError('WRONG_ROOM', 'Room does not exist.', 404);
    }
    if (this.now() > room.expiresAt) {
      throw new EngineError('EXPIRED', 'This toast session has expired.', 410);
    }
    const tokenHash = hashCredential(credential);
    if (constantTimeHexEqual(tokenHash, room.hostTokenHash)) {
      return { role: 'host', actorKey: 'host' };
    }
    if (constantTimeHexEqual(tokenHash, room.displayTokenHash)) {
      return { role: 'stage', actorKey: 'stage' };
    }
    const member = await this.store.findMemberByTokenHash(roomId, tokenHash);
    if (member) {
      return { role: 'guest', actorKey: `member:${member.memberId}`, member };
    }
    throw new EngineError('INVALID', 'Invalid room credentials.', 401);
  }

  async getSnapshot(roomId: string, credential: string): Promise<SnapshotResponse> {
    const actor = await this.authenticate(roomId, credential);
    await this.expireRoomLeaseIfNeeded(roomId);
    const room = await this.store.getRoom(roomId);
    if (!room) {
      throw new EngineError('WRONG_ROOM', 'Room does not exist.', 404);
    }
    if (this.now() > room.expiresAt) {
      throw new EngineError('EXPIRED', 'This toast session has expired.', 410);
    }
    const state = MyTurnEngine.toPublicState(room);
    if (actor.role === 'guest' && actor.member) {
      const freshMember = (await this.store.getMember(roomId, actor.member.memberId)) ?? actor.member;
      return {
        state,
        self: await this.buildPrivateMemberState(room, freshMember),
      };
    }
    return { state };
  }

  async getMedia(
    roomId: string,
    credential: string,
    playbackId: string,
  ): Promise<PlaybackMedia> {
    const actor = await this.authenticate(roomId, credential);
    if (actor.role !== 'stage') {
      throw new EngineError('INVALID', 'Only the shared stage can fetch playback audio.', 403);
    }
    await this.expireRoomLeaseIfNeeded(roomId);
    const room = await this.store.getRoom(roomId);
    if (!room || room.status === 'CLOSED' || this.now() > room.expiresAt) {
      throw new EngineError('EXPIRED', 'This toast session has ended.', 410);
    }
    if (!room.activePlayback || room.activePlayback.playbackId !== playbackId) {
      throw new EngineError('CANCELLED', 'Playback is no longer active.', 404);
    }
    const media = await this.store.getMedia(roomId, playbackId);
    if (!media || this.now() > media.expiresAt) {
      throw new EngineError('EXPIRED', 'Playback audio has expired.', 410);
    }
    const { expiresAt: _discard, ...publicMedia } = media;
    return publicMedia;
  }

  async executeCommand(
    credential: string,
    rawCommand: unknown,
  ): Promise<CommandResult> {
    const startedAt = this.now();
    const parsed = validateCommand(rawCommand);
    if (!parsed.ok) {
      throw new EngineError(parsed.code, parsed.message, 400);
    }
    const cmd = parsed.value;
    const actor = await this.authenticate(cmd.roomId, credential);

    if (cmd.kind !== 'STOP' && cmd.kind !== 'RENEW_LEASE' && !this.checkRateLimit(`${cmd.roomId}:${actor.actorKey}`)) {
      throw new EngineError('RATE_LIMIT', 'Too many actions too quickly. Pause a moment.', 429);
    }

    const payloadHash = hashCredential(
      JSON.stringify({ kind: cmd.kind, turnId: cmd.turnId ?? null, payload: cmd.payload }),
    );

    // Serialize retries of the same request without blocking STOP during synthesis.
    const key = JSON.stringify([cmd.roomId, actor.actorKey, cmd.requestId]);
    const pending = this.inFlight.get(key);
    if (pending) {
      if (pending.hash !== payloadHash) {
        throw new EngineError('INVALID', 'Request ID already in use for another command.', 409);
      }
      return { ...await pending.result, deduplicated: true };
    }
    const result = this.executeOnce(actor, cmd, payloadHash, startedAt);
    this.inFlight.set(key, { hash: payloadHash, result });
    try {
      return await result;
    } finally {
      this.inFlight.delete(key);
    }
  }

  private async executeOnce(
    actor: AuthActor, cmd: ClientCommand, payloadHash: string, startedAt: number,
  ): Promise<CommandResult> {
    const existingReq = await this.store.getRequest(cmd.roomId, actor.actorKey, cmd.requestId);
    if (existingReq) {
      if (existingReq.payloadHash !== payloadHash) {
        throw new EngineError(
          'INVALID',
          'Duplicate requestId reused with a different command.',
          409,
        );
      }
      this.log({
        ts: this.now(),
        action: cmd.kind,
        roomId: cmd.roomId,
        role: actor.role,
        requestId: cmd.requestId,
        durationMs: this.now() - startedAt,
        outcome: 'ok',
      });
      return { ...existingReq.result, deduplicated: true };
    }

    if (cmd.kind === 'PREPARE') {
      return this.handlePrepare(actor, cmd as ClientCommand<'PREPARE'>, payloadHash, startedAt);
    }

    const result = await this.withRoomLock(cmd.roomId, () =>
      this.applySyncCommand(actor, cmd),
    );

    await this.store.putRequest({
      roomId: cmd.roomId,
      actorKey: actor.actorKey,
      requestId: cmd.requestId,
      payloadHash,
      result,
      expiresAt: this.now() + ROOM_TTL_MS,
    });

    this.log({
      ts: this.now(),
      action: cmd.kind,
      roomId: cmd.roomId,
      role: actor.role,
      requestId: cmd.requestId,
      durationMs: this.now() - startedAt,
      outcome: result.ok ? 'ok' : 'error',
      ...(result.error ? { code: result.error.code } : {}),
    });

    return result;
  }

  private async failCommand(
    room: RoomRecord,
    actor: AuthActor,
    code: ErrorCode,
    message: string,
  ): Promise<CommandResult> {
    const state = MyTurnEngine.toPublicState(room);
    if (actor.role === 'guest' && actor.member) {
      const fresh = (await this.store.getMember(room.roomId, actor.member.memberId)) ?? actor.member;
      const updatedMember: MemberRecord = {
        ...fresh,
        lastError: { code, message, at: this.now() },
      };
      await this.store.putMember(updatedMember);
      const self = await this.buildPrivateMemberState(room, updatedMember);
      return { ok: false, revision: room.revision, state, self, error: { code, message } };
    }
    return { ok: false, revision: room.revision, state, error: { code, message } };
  }

  private async successCommand(
    room: RoomRecord,
    actor: AuthActor,
  ): Promise<CommandResult> {
    const state = MyTurnEngine.toPublicState(room);
    if (actor.role === 'guest' && actor.member) {
      const fresh = (await this.store.getMember(room.roomId, actor.member.memberId)) ?? actor.member;
      const clearedMember: MemberRecord = fresh.lastError ? { ...fresh, lastError: null } : fresh;
      if (fresh.lastError) {
        await this.store.putMember(clearedMember);
      }
      const self = await this.buildPrivateMemberState(room, clearedMember);
      return { ok: true, revision: room.revision, state, self };
    }
    return { ok: true, revision: room.revision, state };
  }

  private async promoteNextFromQueue(room: RoomRecord): Promise<RoomRecord> {
    if (room.queue.length === 0) {
      return {
        ...room,
        activeMemberId: null,
        activeAlias: null,
        turnId: null,
        turnActivity: 'IDLE',
        takingMoreTime: false,
        activePermitId: null,
        pendingPrepareId: null,
        activePlayback: null,
      };
    }

    const [nextMemberId, ...rest] = room.queue;
    if (!nextMemberId) {
      return {
        ...room,
        queue: [],
        activeMemberId: null,
        activeAlias: null,
        turnId: null,
        turnActivity: 'IDLE',
        takingMoreTime: false,
        activePermitId: null,
        pendingPrepareId: null,
        activePlayback: null,
      };
    }

    const member = await this.store.getMember(room.roomId, nextMemberId);
    if (!member) {
      return this.promoteNextFromQueue({ ...room, queue: rest });
    }

    return {
      ...room,
      queue: rest,
      activeMemberId: member.memberId,
      activeAlias: member.alias,
      turnId: randomId('trn'),
      turnActivity: 'COMPOSING',
      takingMoreTime: false,
      activePermitId: null,
      pendingPrepareId: null,
      activePlayback: null,
    };
  }

  // The room revision selects the winner. Only the winner may retire old media
  // or consume the previous permit. Never cancel a newer permit for this turn.
  private async commitRoom(room: RoomRecord, next: RoomRecord): Promise<void> {
    if (!await this.store.updateRoomConditional(room.revision, next)) {
      throw new RevisionConflict();
    }
    const oldPlayback = room.activePlayback?.playbackId;
    if (oldPlayback && oldPlayback !== next.activePlayback?.playbackId) {
      await this.store.deleteMedia(room.roomId, oldPlayback);
    }
    const id = room.activePermitId;
    if (id && next.activePermitId !== id) {
      const permit = await this.store.getPermit(room.roomId, id);
      if (permit) {
        const used = next.activePlayback?.mode === 'AVATAR';
        await this.store.updatePermit({ ...permit, used, cancelled: !used });
      }
      await this.store.deleteMedia(room.roomId, `prep_${id}`);
    }
    if (next.status === 'CLOSED') await this.store.deleteRoomMedia(room.roomId);
  }

  private async applySyncCommand(
    actor: AuthActor,
    cmd: ClientCommand,
  ): Promise<CommandResult> {
    const initialRoom = await this.store.getRoom(cmd.roomId);
    if (!initialRoom) {
      throw new EngineError('WRONG_ROOM', 'Room does not exist.', 404);
    }
    const room = await this.expireLeaseUnlocked(initialRoom);
    const now = this.now();
    if (now > room.expiresAt || room.status === 'CLOSED') {
      return this.failCommand(room, actor, 'EXPIRED', 'This toast session has ended.');
    }

    const assertGuest = (): MemberRecord | null => {
      if (actor.role !== 'guest' || !actor.member) return null;
      return actor.member;
    };

    const assertActiveOwner = (): MemberRecord | null => {
      const m = assertGuest();
      if (!m) return null;
      if (room.activeMemberId !== m.memberId) return null;
      if (!cmd.turnId || room.turnId !== cmd.turnId) return null;
      return m;
    };

    switch (cmd.kind) {
      case 'STAGE_READY': {
        if (actor.role !== 'stage') {
          return this.failCommand(room, actor, 'INVALID', 'Only the stage screen can mark readiness.');
        }
        const payload = cmd.payload as ClientCommand<'STAGE_READY'>['payload'];
        const nextRoom: RoomRecord = {
          ...room,
          revision: room.revision + 1,
          stageReady: true,
          stageAudioEnabled: payload.audioEnabled,
        };
        await this.commitRoom(room, nextRoom);
        await this.emit(room.roomId, {
          audience: 'all',
          event: {
            v: PROTOCOL_VERSION,
            type: 'STATE',
            revision: nextRoom.revision,
            roomId: room.roomId,
            state: MyTurnEngine.toPublicState(nextRoom),
          },
        });
        return this.successCommand(nextRoom, actor);
      }

      case 'LOCK': {
        if (actor.role !== 'host') {
          return this.failCommand(room, actor, 'INVALID', 'Only the host can lock or unlock joins.');
        }
        const payload = cmd.payload as ClientCommand<'LOCK'>['payload'];
        const nextRoom: RoomRecord = {
          ...room,
          revision: room.revision + 1,
          locked: payload.locked,
        };
        await this.commitRoom(room, nextRoom);
        await this.emit(room.roomId, {
          audience: 'all',
          event: {
            v: PROTOCOL_VERSION,
            type: 'STATE',
            revision: nextRoom.revision,
            roomId: room.roomId,
            state: MyTurnEngine.toPublicState(nextRoom),
          },
        });
        return this.successCommand(nextRoom, actor);
      }

      case 'CLOSE': {
        if (actor.role !== 'host') {
          return this.failCommand(room, actor, 'INVALID', 'Only the host can close the toast.');
        }
        const nextRoom: RoomRecord = {
          ...room,
          revision: room.revision + 1,
          status: 'CLOSED',
          locked: true,
          activeMemberId: null,
          activeAlias: null,
          turnId: null,
          turnActivity: 'IDLE',
          queue: [],
          activePermitId: null,
          pendingPrepareId: null,
          activePlayback: null,
        };
        await this.commitRoom(room, nextRoom);
        await this.emit(room.roomId, {
          audience: 'all',
          event: {
            v: PROTOCOL_VERSION,
            type: 'CLOSED',
            revision: nextRoom.revision,
            roomId: room.roomId,
          },
        });
        await this.emit(room.roomId, {
          audience: 'all',
          event: {
            v: PROTOCOL_VERSION,
            type: 'STATE',
            revision: nextRoom.revision,
            roomId: room.roomId,
            state: MyTurnEngine.toPublicState(nextRoom),
          },
        });
        return this.successCommand(nextRoom, actor);
      }

      case 'QUEUE': {
        const member = assertGuest();
        if (!member) {
          return this.failCommand(room, actor, 'INVALID', 'Only joined guests can reserve a turn.');
        }
        if (room.activeMemberId === member.memberId || room.queue.includes(member.memberId)) {
          return this.successCommand(room, actor);
        }

        let nextRoom: RoomRecord;
        if (room.activeMemberId === null) {
          nextRoom = {
            ...room,
            revision: room.revision + 1,
            activeMemberId: member.memberId,
            activeAlias: member.alias,
            turnId: randomId('trn'),
            turnActivity: 'COMPOSING',
            activePermitId: null,
            pendingPrepareId: null,
            activePlayback: null,
          };
        } else {
          nextRoom = {
            ...room,
            revision: room.revision + 1,
            queue: [...room.queue, member.memberId],
          };
        }

        await this.commitRoom(room, nextRoom);
        await this.emit(room.roomId, {
          audience: 'all',
          event: {
            v: PROTOCOL_VERSION,
            type: 'STATE',
            revision: nextRoom.revision,
            roomId: room.roomId,
            state: MyTurnEngine.toPublicState(nextRoom),
          },
        });
        return this.successCommand(nextRoom, actor);
      }

      case 'WITHDRAW': {
        const member = assertGuest();
        if (!member) {
          return this.failCommand(room, actor, 'INVALID', 'Only guests can leave the queue.');
        }
        if (!room.queue.includes(member.memberId)) {
          return this.successCommand(room, actor);
        }
        const nextRoom: RoomRecord = {
          ...room,
          revision: room.revision + 1,
          queue: room.queue.filter((id) => id !== member.memberId),
        };
        await this.commitRoom(room, nextRoom);
        await this.emit(room.roomId, {
          audience: 'all',
          event: {
            v: PROTOCOL_VERSION,
            type: 'STATE',
            revision: nextRoom.revision,
            roomId: room.roomId,
            state: MyTurnEngine.toPublicState(nextRoom),
          },
        });
        return this.successCommand(nextRoom, actor);
      }

      case 'MORE_TIME': {
        const member = assertActiveOwner();
        if (!member) {
          return this.failCommand(room, actor, 'WRONG_TURN', 'It is not your turn right now.');
        }
        const nextRoom: RoomRecord = {
          ...room,
          revision: room.revision + 1,
          takingMoreTime: true,
        };
        await this.commitRoom(room, nextRoom);
        await this.emit(room.roomId, {
          audience: 'all',
          event: {
            v: PROTOCOL_VERSION,
            type: 'STATE',
            revision: nextRoom.revision,
            roomId: room.roomId,
            state: MyTurnEngine.toPublicState(nextRoom),
          },
        });
        return this.successCommand(nextRoom, actor);
      }

      case 'TAP_TREE': {
        const member = assertGuest();
        if (!member) {
          return this.failCommand(room, actor, 'INVALID', 'Only joined guests can light the tree.');
        }
        if (room.treeTaps.includes(member.memberId)) {
          return this.successCommand(room, actor);
        }
        const nextRoom: RoomRecord = {
          ...room,
          revision: room.revision + 1,
          treeTaps: [...room.treeTaps, member.memberId],
        };
        await this.commitRoom(room, nextRoom);
        await this.emit(room.roomId, {
          audience: 'all',
          event: {
            v: PROTOCOL_VERSION,
            type: 'STATE',
            revision: nextRoom.revision,
            roomId: room.roomId,
            state: MyTurnEngine.toPublicState(nextRoom),
          },
        });
        return this.successCommand(nextRoom, actor);
      }

      case 'SAY_SELF': {
        const member = assertActiveOwner();
        if (!member) {
          return this.failCommand(room, actor, 'WRONG_TURN', 'It is not your turn right now.');
        }
        if (room.turnActivity === 'PLAYING' || room.turnActivity === 'PREPARING') {
          return this.failCommand(
            room,
            actor,
            'BUSY',
            'Stop character playback before switching to your own voice.',
          );
        }
        const nextRoom: RoomRecord = {
          ...room,
          activePermitId: null,
          revision: room.revision + 1,
          turnActivity: 'SPEAKING_SELF',
          takingMoreTime: false,
          activePlayback: null,
        };
        await this.commitRoom(room, nextRoom);
        await this.emit(room.roomId, {
          audience: 'all',
          event: {
            v: PROTOCOL_VERSION,
            type: 'STATE',
            revision: nextRoom.revision,
            roomId: room.roomId,
            state: MyTurnEngine.toPublicState(nextRoom),
          },
        });
        return this.successCommand(nextRoom, actor);
      }

      case 'SHOW_TEXT': {
        const member = assertActiveOwner();
        if (!member) {
          return this.failCommand(room, actor, 'WRONG_TURN', 'It is not your turn right now.');
        }
        if (room.turnActivity === 'PREPARING' || room.turnActivity === 'PLAYING') {
          return this.failCommand(
            room,
            actor,
            'BUSY',
            'Stop current speech before sharing a new caption.',
          );
        }
        const payload = cmd.payload as ClientCommand<'SHOW_TEXT'>['payload'];
        const expiry = now + PLAYBACK_MAX_MS;
        const turnId = room.turnId!;
        const nextRoom: RoomRecord = {
          ...room,
          activePermitId: null,
          revision: room.revision + 1,
          turnActivity: 'SHOWING_TEXT',
          takingMoreTime: false,
          activePlayback: {
            playbackId: null,
            mode: 'CAPTION',
            turnId,
            caption: payload.text,
            expression: payload.expression,
            expiry,
            leaseExpiresAt: expiry,
          },
        };
        await this.commitRoom(room, nextRoom);
        await this.emit(room.roomId, {
          audience: 'all',
          event: {
            v: PROTOCOL_VERSION,
            type: 'PLAYBACK',
            revision: nextRoom.revision,
            roomId: room.roomId,
            turnId,
            playbackId: null,
            mode: 'CAPTION',
            caption: payload.text,
            expression: payload.expression,
            expiry,
            leaseExpiresAt: expiry,
          },
        });
        await this.emit(room.roomId, {
          audience: 'all',
          event: {
            v: PROTOCOL_VERSION,
            type: 'STATE',
            revision: nextRoom.revision,
            roomId: room.roomId,
            state: MyTurnEngine.toPublicState(nextRoom),
          },
        });
        return this.successCommand(nextRoom, actor);
      }

      case 'PLAY': {
        const member = assertActiveOwner();
        if (!member) {
          return this.failCommand(room, actor, 'WRONG_TURN', 'It is not your turn right now.');
        }
        if (!room.stageReady) {
          return this.failCommand(room, actor, 'BUSY', 'The shared screen is not ready yet.');
        }
        if (!room.stageAudioEnabled) {
          return this.failCommand(
            room,
            actor,
            'AUDIO_BLOCKED',
            'Sound is not enabled on the shared screen. You can share as text instead.',
          );
        }
        if (room.turnActivity === 'PLAYING') {
          return this.failCommand(room, actor, 'BUSY', 'Another line is currently playing.');
        }

        const payload = cmd.payload as ClientCommand<'PLAY'>['payload'];
        const permit = await this.store.getPermit(room.roomId, payload.permitId);
        if (!permit) {
          return this.failCommand(room, actor, 'INVALID', 'Approval permit was not found.');
        }
        if (permit.memberId !== member.memberId || permit.turnId !== room.turnId) {
          return this.failCommand(room, actor, 'WRONG_TURN', 'Approval belongs to a different turn.');
        }
        if (permit.cancelled) {
          return this.failCommand(room, actor, 'CANCELLED', 'That line was cancelled. Approve again to speak.');
        }
        if (permit.used) {
          return this.failCommand(room, actor, 'USED', 'Each approval plays once. Approve again to share.');
        }
        if (now > permit.expiresAt) {
          return this.failCommand(room, actor, 'EXPIRED', 'Approval expired. Tap Speak once again.');
        }
        if (permit.contentDigest !== payload.contentDigest) {
          return this.failCommand(
            room,
            actor,
            'STALE',
            'The line changed after approval. Re-approve the updated line.',
          );
        }

        if (room.pendingPrepareId || room.activePermitId !== permit.permitId) {
          return this.failCommand(room, actor, 'CANCELLED', 'Approve this line again.');
        }
        const preparedMedia = await this.store.getMedia(room.roomId, `prep_${permit.permitId}`);
        if (!preparedMedia) {
          return this.failCommand(
            room,
            actor,
            'SPEECH_UNAVAILABLE',
            'Prepared audio is missing. Try again or share as text.',
          );
        }

        const playbackId = randomId('ply');
        await this.store.putMedia({
          ...preparedMedia,
          playbackId,
          expiresAt: now + PLAYBACK_MAX_MS,
        });

        const expiry = now + Math.min(PLAYBACK_MAX_MS, preparedMedia.durationMs + 10_000);
        const leaseExpiresAt = now + LEASE_TIMEOUT_MS;

        const nextRoom: RoomRecord = {
          ...room,
          revision: room.revision + 1,
          turnActivity: 'PLAYING',
          takingMoreTime: false,
          activePermitId: null,
          pendingPrepareId: null,
          activePlayback: {
            playbackId,
            mode: 'AVATAR',
            turnId: permit.turnId,
            caption: permit.text,
            expression: permit.expression,
            expiry,
            leaseExpiresAt,
          },
        };

        try {
          await this.commitRoom(room, nextRoom);
        } catch (err) {
          if (err instanceof RevisionConflict) await this.store.deleteMedia(room.roomId, playbackId);
          throw err;
        }
        await this.emit(room.roomId, {
          audience: 'all',
          event: {
            v: PROTOCOL_VERSION,
            type: 'PLAYBACK',
            revision: nextRoom.revision,
            roomId: room.roomId,
            turnId: permit.turnId,
            playbackId,
            mode: 'AVATAR',
            caption: permit.text,
            expression: permit.expression,
            expiry,
            leaseExpiresAt,
          },
        });
        await this.emit(room.roomId, {
          audience: 'all',
          event: {
            v: PROTOCOL_VERSION,
            type: 'STATE',
            revision: nextRoom.revision,
            roomId: room.roomId,
            state: MyTurnEngine.toPublicState(nextRoom),
          },
        });

        return this.successCommand(nextRoom, actor);
      }

      case 'RENEW_LEASE': {
        const member = assertActiveOwner();
        if (!member) {
          return this.failCommand(room, actor, 'WRONG_TURN', 'No active turn to renew.');
        }
        const payload = cmd.payload as ClientCommand<'RENEW_LEASE'>['payload'];
        if (
          !room.activePlayback ||
          room.activePlayback.mode !== 'AVATAR' ||
          room.activePlayback.playbackId !== payload.playbackId
        ) {
          return this.successCommand(room, actor);
        }
        const nextLease = Math.min(room.activePlayback.expiry, now + LEASE_TIMEOUT_MS);
        const nextRoom: RoomRecord = {
          ...room,
          revision: room.revision + 1,
          activePlayback: {
            ...room.activePlayback,
            leaseExpiresAt: nextLease,
          },
        };
        await this.commitRoom(room, nextRoom);
        await this.emit(room.roomId, {
          audience: 'all',
          event: {
            v: PROTOCOL_VERSION,
            type: 'STATE',
            revision: nextRoom.revision,
            roomId: room.roomId,
            state: MyTurnEngine.toPublicState(nextRoom),
          },
        });
        return this.successCommand(nextRoom, actor);
      }

      case 'STOP': {
        const isHost = actor.role === 'host';
        const isActiveGuest =
          actor.role === 'guest' && actor.member && room.activeMemberId === actor.member.memberId;
        if (!isHost && !isActiveGuest) {
          return this.failCommand(room, actor, 'WRONG_TURN', 'Only the speaker or host can stop playback.');
        }
        if (!cmd.turnId || cmd.turnId !== room.turnId) {
          return this.failCommand(room, actor, 'WRONG_TURN', 'This turn has already changed.');
        }
        const prevPlaybackId = room.activePlayback?.playbackId ?? null;
        const prevTurnId = room.turnId;

        const nextRoom: RoomRecord = {
          ...room,
          revision: room.revision + 1,
          turnActivity: room.activeMemberId ? 'COMPOSING' : 'IDLE',
          activePermitId: null,
          pendingPrepareId: null,
          activePlayback: null,
        };
        await this.commitRoom(room, nextRoom);

        const payload = cmd.payload as ClientCommand<'STOP'>['payload'];
        const reason: StopReason = isHost ? 'HOST_CLEAR' : payload.reason ?? 'USER_STOP';

        await this.emit(room.roomId, {
          audience: 'all',
          event: {
            v: PROTOCOL_VERSION,
            type: 'STOPPED',
            revision: nextRoom.revision,
            roomId: room.roomId,
            turnId: prevTurnId,
            playbackId: prevPlaybackId,
            reason,
          },
        });
        await this.emit(room.roomId, {
          audience: 'all',
          event: {
            v: PROTOCOL_VERSION,
            type: 'STATE',
            revision: nextRoom.revision,
            roomId: room.roomId,
            state: MyTurnEngine.toPublicState(nextRoom),
          },
        });
        return this.successCommand(nextRoom, actor);
      }

      case 'STARTED': {
        if (actor.role !== 'stage') {
          return this.failCommand(room, actor, 'INVALID', 'Only the stage can report STARTED.');
        }
        return this.successCommand(room, actor);
      }

      case 'ENDED': {
        if (actor.role !== 'stage') {
          return this.failCommand(room, actor, 'INVALID', 'Only the stage can report ENDED.');
        }
        const payload = cmd.payload as ClientCommand<'ENDED'>['payload'];
        if (!room.activePlayback || room.activePlayback.playbackId !== payload.playbackId) {
          return this.successCommand(room, actor);
        }
        const nextRoom: RoomRecord = {
          ...room,
          revision: room.revision + 1,
          turnActivity: room.activeMemberId ? 'COMPOSING' : 'IDLE',
          activePlayback: null,
        };
        await this.commitRoom(room, nextRoom);
        await this.emit(room.roomId, {
          audience: 'all',
          event: {
            v: PROTOCOL_VERSION,
            type: 'STATE',
            revision: nextRoom.revision,
            roomId: room.roomId,
            state: MyTurnEngine.toPublicState(nextRoom),
          },
        });
        return this.successCommand(nextRoom, actor);
      }

      case 'FAILED': {
        if (actor.role !== 'stage') {
          return this.failCommand(room, actor, 'INVALID', 'Only the stage can report FAILED.');
        }
        const payload = cmd.payload as ClientCommand<'FAILED'>['payload'];
        if (!room.activePlayback || room.activePlayback.playbackId !== payload.playbackId) {
          return this.successCommand(room, actor);
        }
        const activeMemberId = room.activeMemberId;
        const prevTurnId = room.turnId;
        const nextRoom: RoomRecord = {
          ...room,
          revision: room.revision + 1,
          stageAudioEnabled: payload.code === 'AUDIO_BLOCKED' ? false : room.stageAudioEnabled,
          turnActivity: room.activeMemberId ? 'COMPOSING' : 'IDLE',
          activePlayback: null,
        };
        await this.commitRoom(room, nextRoom);

        const friendlyMsg =
          payload.code === 'AUDIO_BLOCKED'
            ? 'Audio was blocked on the shared screen. You can share this line as text.'
            : payload.message ?? 'Audio could not play on the shared screen. Share as text instead.';

        if (activeMemberId) {
          const member = await this.store.getMember(room.roomId, activeMemberId);
          if (member) {
            await this.store.putMember({
              ...member,
              lastError: { code: payload.code, message: friendlyMsg, at: now },
            });
          }
          await this.emit(room.roomId, {
            audience: 'member',
            memberId: activeMemberId,
            event: {
              v: PROTOCOL_VERSION,
              type: 'ERROR',
              revision: nextRoom.revision,
              roomId: room.roomId,
              code: payload.code,
              message: friendlyMsg,
            },
          });
        }
        await this.emit(room.roomId, {
          audience: 'all',
          event: {
            v: PROTOCOL_VERSION,
            type: 'STOPPED',
            revision: nextRoom.revision,
            roomId: room.roomId,
            turnId: prevTurnId,
            playbackId: payload.playbackId,
            reason: 'FAILED',
          },
        });
        await this.emit(room.roomId, {
          audience: 'all',
          event: {
            v: PROTOCOL_VERSION,
            type: 'STATE',
            revision: nextRoom.revision,
            roomId: room.roomId,
            state: MyTurnEngine.toPublicState(nextRoom),
          },
        });
        return this.successCommand(nextRoom, actor);
      }

      case 'FINISH':
      case 'PASS': {
        const isHostPass = cmd.kind === 'PASS' && actor.role === 'host';
        const isActiveGuest =
          actor.role === 'guest' && actor.member && room.activeMemberId === actor.member.memberId;

        if (!isHostPass && !isActiveGuest) {
          return this.failCommand(room, actor, 'WRONG_TURN', 'It is not your turn right now.');
        }
        if (!cmd.turnId || room.turnId !== cmd.turnId) {
          return this.failCommand(room, actor, 'WRONG_TURN', 'Turn already ended.');
        }

        const prevPlaybackId = room.activePlayback?.playbackId ?? null;
        const prevTurnId = room.turnId;

        const promoted = await this.promoteNextFromQueue({
          ...room,
          lightCount: cmd.kind === 'FINISH' ? room.lightCount + 1 : room.lightCount,
        });

        const nextRoom: RoomRecord = {
          ...promoted,
          revision: room.revision + 1,
        };
        await this.commitRoom(room, nextRoom);

        await this.emit(room.roomId, {
          audience: 'all',
          event: {
            v: PROTOCOL_VERSION,
            type: 'STOPPED',
            revision: nextRoom.revision,
            roomId: room.roomId,
            turnId: prevTurnId,
            playbackId: prevPlaybackId,
            reason: 'TURN_CHANGED',
          },
        });
        await this.emit(room.roomId, {
          audience: 'all',
          event: {
            v: PROTOCOL_VERSION,
            type: 'STATE',
            revision: nextRoom.revision,
            roomId: room.roomId,
            state: MyTurnEngine.toPublicState(nextRoom),
          },
        });
        return this.successCommand(nextRoom, actor);
      }

      case 'PREPARE': {
        return this.failCommand(room, actor, 'INVALID', 'PREPARE runs asynchronously.');
      }
    }
  }

  private async handlePrepare(
    actor: AuthActor,
    cmd: ClientCommand<'PREPARE'>,
    payloadHash: string,
    startedAt: number,
  ): Promise<CommandResult> {
    if (actor.role !== 'guest' || !actor.member) {
      throw new EngineError('INVALID', 'Only the active guest can prepare avatar speech.', 403);
    }
    const member = actor.member;

    const setupResult = await this.withRoomLock(cmd.roomId, async () => {
      const room = await this.store.getRoom(cmd.roomId);
      if (!room) {
        throw new EngineError('WRONG_ROOM', 'Room does not exist.', 404);
      }
      const now = this.now();
      if (now > room.expiresAt || room.status === 'CLOSED') {
        return { kind: 'fail' as const, result: await this.failCommand(room, actor, 'EXPIRED', 'This toast session has ended.') };
      }
      if (room.activeMemberId !== member.memberId || (!cmd.turnId || room.turnId !== cmd.turnId)) {
        return { kind: 'fail' as const, result: await this.failCommand(room, actor, 'WRONG_TURN', 'It is not your turn right now.') };
      }
      if (!room.stageReady) {
        return { kind: 'fail' as const, result: await this.failCommand(room, actor, 'BUSY', 'The shared screen is not ready yet.') };
      }
      if (!room.stageAudioEnabled) {
        return {
          kind: 'fail' as const,
          result: await this.failCommand(
            room,
            actor,
            'AUDIO_BLOCKED',
            'Sound is disabled or blocked on the shared screen. Share as text instead.',
          ),
        };
      }
      if (room.turnActivity === 'PREPARING' || room.turnActivity === 'PLAYING') {
        return {
          kind: 'fail' as const,
          result: await this.failCommand(room, actor, 'BUSY', 'A line is already preparing or playing.'),
        };
      }

      const turnId = room.turnId!;
      const permitId = randomId('prm');
      const contentDigest = await computeApprovalDigest({
        actorId: member.memberId,
        roomId: room.roomId,
        turnId,
        text: cmd.payload.text,
        mode: 'AVATAR',
        expression: cmd.payload.expression,
        voice: cmd.payload.voice,
      });

      const permit: PermitRecord = {
        roomId: room.roomId,
        permitId,
        memberId: member.memberId,
        turnId,
        text: cmd.payload.text,
        voice: cmd.payload.voice,
        expression: cmd.payload.expression,
        contentDigest,
        used: false,
        cancelled: false,
        createdAt: now,
        expiresAt: now + PERMIT_TTL_MS,
      };
      await this.store.putPermit(permit);

      const nextRoom: RoomRecord = {
        ...room,
        revision: room.revision + 1,
        turnActivity: 'PREPARING',
        activePermitId: permitId,
        pendingPrepareId: permitId,
      };
      await this.commitRoom(room, nextRoom);
      await this.emit(room.roomId, {
        audience: 'all',
        event: {
          v: PROTOCOL_VERSION,
          type: 'STATE',
          revision: nextRoom.revision,
          roomId: room.roomId,
          state: MyTurnEngine.toPublicState(nextRoom),
        },
      });

      return { kind: 'proceed' as const, permit, turnId };
    });

    if (setupResult.kind === 'fail') {
      await this.store.putRequest({
        roomId: cmd.roomId,
        actorKey: actor.actorKey,
        requestId: cmd.requestId,
        payloadHash,
        result: setupResult.result,
        expiresAt: this.now() + ROOM_TTL_MS,
      });
      return setupResult.result;
    }

    const { permit, turnId } = setupResult;
    let synthOutput;
    try {
      synthOutput = await this.synthesizer.synthesize({
        text: permit.text,
        voice: permit.voice,
      });
    } catch {
      const failResult = await this.withRoomLock(cmd.roomId, async () => {
        const room = await this.store.getRoom(cmd.roomId);
        if (!room) throw new EngineError('WRONG_ROOM', 'Room does not exist.', 404);
        if (room.pendingPrepareId === permit.permitId && room.turnId === turnId) {
          const nextRoom: RoomRecord = {
            ...room,
            revision: room.revision + 1,
            turnActivity: 'COMPOSING',
            activePermitId: null,
            pendingPrepareId: null,
          };
          await this.commitRoom(room, nextRoom);
          await this.emit(room.roomId, {
            audience: 'all',
            event: {
              v: PROTOCOL_VERSION,
              type: 'STATE',
              revision: nextRoom.revision,
              roomId: room.roomId,
              state: MyTurnEngine.toPublicState(nextRoom),
            },
          });
          return this.failCommand(
            nextRoom,
            actor,
            'SPEECH_UNAVAILABLE',
            'Voice synthesis is unavailable right now. You can share this line as text instead.',
          );
        }
        return this.failCommand(room, actor, 'CANCELLED', 'Preparation was cancelled.');
      });

      await this.store.putRequest({
        roomId: cmd.roomId,
        actorKey: actor.actorKey,
        requestId: cmd.requestId,
        payloadHash,
        result: failResult,
        expiresAt: this.now() + ROOM_TTL_MS,
      });
      return failResult;
    }

    const finalResult = await this.withRoomLock(cmd.roomId, async () => {
      const room = await this.store.getRoom(cmd.roomId);
      const latestPermit = await this.store.getPermit(cmd.roomId, permit.permitId);
      const now = this.now();

      if (
        !room ||
        room.status !== 'OPEN' ||
        now > room.expiresAt ||
        room.turnId !== turnId ||
        room.pendingPrepareId !== permit.permitId ||
        !latestPermit ||
        latestPermit.cancelled ||
        now > latestPermit.expiresAt
      ) {
        if (room) {
          return this.failCommand(
            room,
            actor,
            'CANCELLED',
            'Speech was cancelled before preparation completed.',
          );
        }
        throw new EngineError('CANCELLED', 'Speech was cancelled.', 409);
      }

      await this.store.putMedia({
        playbackId: `prep_${permit.permitId}`,
        roomId: room.roomId,
        turnId,
        mimeType: synthOutput.mimeType,
        audioBase64: synthOutput.audioBase64,
        visemes: synthOutput.visemes,
        durationMs: synthOutput.durationMs,
        source: synthOutput.source,
        voice: permit.voice,
        expiresAt: latestPermit.expiresAt,
      });

      const nextRoom: RoomRecord = {
        ...room,
        revision: room.revision + 1,
        pendingPrepareId: null,
        activePermitId: permit.permitId,
        turnActivity: 'COMPOSING',
      };
      await this.commitRoom(room, nextRoom);

      await this.emit(room.roomId, {
        audience: 'member',
        memberId: member.memberId,
        event: {
          v: PROTOCOL_VERSION,
          type: 'PREPARED',
          revision: nextRoom.revision,
          roomId: room.roomId,
          turnId,
          permitId: permit.permitId,
          contentDigest: permit.contentDigest,
          voice: permit.voice,
          expression: permit.expression,
          expiresAt: latestPermit.expiresAt,
        },
      });
      await this.emit(room.roomId, {
        audience: 'all',
        event: {
          v: PROTOCOL_VERSION,
          type: 'STATE',
          revision: nextRoom.revision,
          roomId: room.roomId,
          state: MyTurnEngine.toPublicState(nextRoom),
        },
      });

      return this.successCommand(nextRoom, actor);
    });

    await this.store.putRequest({
      roomId: cmd.roomId,
      actorKey: actor.actorKey,
      requestId: cmd.requestId,
      payloadHash,
      result: finalResult,
      expiresAt: this.now() + ROOM_TTL_MS,
    });

    this.log({
      ts: this.now(),
      action: 'PREPARE',
      roomId: cmd.roomId,
      role: actor.role,
      requestId: cmd.requestId,
      durationMs: this.now() - startedAt,
      outcome: finalResult.ok ? 'ok' : 'error',
      ...(finalResult.error ? { code: finalResult.error.code } : {}),
    });

    return finalResult;
  }

  private async expireLeaseUnlocked(room: RoomRecord): Promise<RoomRecord> {
    if (
      room.status !== 'OPEN' ||
      !room.activePlayback ||
      room.activePlayback.mode !== 'AVATAR' ||
      this.now() <= room.activePlayback.leaseExpiresAt
    ) {
      return room;
    }
    const expiredPlaybackId = room.activePlayback.playbackId;
    const prevTurnId = room.turnId;
    const nextRoom: RoomRecord = {
      ...room,
      revision: room.revision + 1,
      turnActivity: room.activeMemberId ? 'COMPOSING' : 'IDLE',
      activePlayback: null,
    };
    await this.commitRoom(room, nextRoom);
    await this.emit(room.roomId, {
      audience: 'all',
      event: {
        v: PROTOCOL_VERSION,
        type: 'STOPPED',
        revision: nextRoom.revision,
        roomId: room.roomId,
        turnId: prevTurnId,
        playbackId: expiredPlaybackId,
        reason: 'LEASE_EXPIRED',
      },
    });
    await this.emit(room.roomId, {
      audience: 'all',
      event: {
        v: PROTOCOL_VERSION,
        type: 'STATE',
        revision: nextRoom.revision,
        roomId: room.roomId,
        state: MyTurnEngine.toPublicState(nextRoom),
      },
    });
    return nextRoom;
  }

  async expireRoomLeaseIfNeeded(roomId: string): Promise<void> {
    const current = await this.store.getRoom(roomId);
    if (
      !current ||
      current.status !== 'OPEN' ||
      !current.activePlayback ||
      current.activePlayback.mode !== 'AVATAR' ||
      this.now() <= current.activePlayback.leaseExpiresAt
    ) {
      return;
    }
    await this.withRoomLock(roomId, async () => {
      const fresh = await this.store.getRoom(roomId);
      if (fresh) {
        await this.expireLeaseUnlocked(fresh);
      }
    });
  }

  async expireStaleLeases(): Promise<void> {
    const rooms = await this.store.listRooms();
    for (const r of rooms) {
      await this.expireRoomLeaseIfNeeded(r.roomId);
    }
  }
}
