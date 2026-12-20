import type { Motion } from './motion.js';
import type {
  ALLOWED_EXPRESSIONS,
  ALLOWED_VOICES,
  COMMAND_KINDS,
  ERROR_CODES,
  MOUTH_POSES,
  PROTOCOL_VERSION,
} from './constants.js';

export type VoiceId = (typeof ALLOWED_VOICES)[number];
export type ExpressionId = (typeof ALLOWED_EXPRESSIONS)[number];
export type CommandKind = (typeof COMMAND_KINDS)[number];
export type ErrorCode = (typeof ERROR_CODES)[number];
export type MouthPose = (typeof MOUTH_POSES)[number];

export type ActorRole = 'host' | 'stage' | 'guest';
export type TransportMode = 'fixture' | 'local' | 'aws';
export type ConnectionStatus =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'closed';

export type RoomStatus = 'OPEN' | 'CLOSED';
export type TurnActivity =
  | 'IDLE'
  | 'COMPOSING'
  | 'SPEAKING_SELF'
  | 'PREPARING'
  | 'PLAYING'
  | 'SHOWING_TEXT';

export type StopReason =
  | 'USER_STOP'
  | 'HOST_CLEAR'
  | 'LEASE_EXPIRED'
  | 'DISCONNECTED'
  | 'TURN_CHANGED'
  | 'FAILED';

export interface VisemeMark {
  time: number;
  type: 'viseme';
  value: string;
}

export interface CommandPayloads {
  QUEUE: Record<string, never>;
  WITHDRAW: Record<string, never>;
  MORE_TIME: Record<string, never>;
  SAY_SELF: Record<string, never>;
  PREPARE: {
    text: string;
    voice: VoiceId;
    expression: ExpressionId;
  };
  PLAY: {
    permitId: string;
    contentDigest: string;
  };
  SHOW_TEXT: {
    text: string;
    expression: ExpressionId;
  };
  STOP: {
    playbackId?: string | undefined;
    reason?: 'USER_STOP' | 'HOST_CLEAR' | undefined;
  };
  FINISH: Record<string, never>;
  PASS: Record<string, never>;
  STAGE_READY: {
    audioEnabled: boolean;
  };
  STARTED: {
    playbackId: string;
  };
  ENDED: {
    playbackId: string;
  };
  FAILED: {
    playbackId: string;
    code: 'AUDIO_BLOCKED' | 'SPEECH_UNAVAILABLE' | 'INVALID';
    message?: string | undefined;
  };
  LOCK: {
    locked: boolean;
  };
  CLOSE: Record<string, never>;
  RENEW_LEASE: {
    playbackId: string;
  };
  TAP_TREE: Record<string, never>;
}

export interface ClientCommand<K extends CommandKind = CommandKind> {
  v: typeof PROTOCOL_VERSION;
  requestId: string;
  roomId: string;
  turnId?: string | undefined;
  kind: K;
  payload: CommandPayloads[K];
}

export interface PublicPlaybackSummary {
  playbackId: string | null;
  mode: 'AVATAR' | 'CAPTION';
  turnId: string;
  caption: string;
  expression: ExpressionId;
  expiry: number;
  leaseExpiresAt: number;
}

export interface PublicRoomState {
  v: typeof PROTOCOL_VERSION;
  revision: number;
  roomId: string;
  roomName: string;
  prompt: string;
  status: RoomStatus;
  locked: boolean;
  stageReady: boolean;
  stageAudioEnabled: boolean;
  activeAlias: string | null;
  turnId: string | null;
  turnActivity: TurnActivity;
  takingMoreTime: boolean;
  queueCount: number;
  lightCount: number;
  treeLights: number;
  expiresAt: number;
  activePlayback: PublicPlaybackSummary | null;
}

export interface ActivePermitSummary {
  permitId: string;
  contentDigest: string;
  turnId: string;
  voice: VoiceId;
  expression: ExpressionId;
  expiresAt: number;
}

export interface PrivateMemberState {
  memberId: string;
  alias: string;
  isCurrentTurn: boolean;
  queuePosition: number | null;
  hasTappedTree: boolean;
  activePermit: ActivePermitSummary | null;
  lastError: {
    code: ErrorCode;
    message: string;
    at: number;
  } | null;
}

export type ServerEvent =
  | {
      v: typeof PROTOCOL_VERSION;
      type: 'STATE';
      revision: number;
      roomId: string;
      state: PublicRoomState;
      self?: PrivateMemberState | undefined;
    }
  | {
      v: typeof PROTOCOL_VERSION;
      type: 'PREPARED';
      revision: number;
      roomId: string;
      turnId: string;
      permitId: string;
      contentDigest: string;
      voice: VoiceId;
      expression: ExpressionId;
      expiresAt: number;
    }
  | {
      v: typeof PROTOCOL_VERSION;
      type: 'PLAYBACK';
      revision: number;
      roomId: string;
      turnId: string;
      playbackId: string | null;
      mode: 'AVATAR' | 'CAPTION';
      caption: string;
      expression: ExpressionId;
      expiry: number;
      leaseExpiresAt: number;
    }
  | {
      v: typeof PROTOCOL_VERSION;
      type: 'STOPPED';
      revision: number;
      roomId: string;
      turnId: string | null;
      playbackId: string | null;
      reason: StopReason;
    }
  | {
      v: typeof PROTOCOL_VERSION;
      type: 'CLOSED';
      revision: number;
      roomId: string;
    }
  | {
      v: typeof PROTOCOL_VERSION;
      type: 'ERROR';
      revision: number;
      roomId: string;
      code: ErrorCode;
      message: string;
      requestId?: string | undefined;
    };

export interface PlaybackMedia {
  playbackId: string;
  roomId: string;
  turnId: string;
  mimeType: 'audio/mpeg' | 'audio/wav' | 'text/plain';
  voice?: VoiceId;
  audioBase64: string;
  visemes: VisemeMark[];
  durationMs: number;
  source: 'aws-polly' | 'browser-speech' | 'local-mock' | 'fixture-mock';
}

export interface ClientSession {
  roomId: string;
  role: ActorRole;
  credential: string;
  memberId?: string | undefined;
  alias?: string | undefined;
}

export interface CreateRoomInput {
  roomName?: string | undefined;
  prompt?: string | undefined;
}

export interface CreateRoomResult {
  roomId: string;
  roomName: string;
  prompt: string;
  guestInviteSecret: string;
  hostCredential: string;
  displayCredential: string;
  expiresAt: number;
  state: PublicRoomState;
}

export interface JoinRoomResult {
  roomId: string;
  roomName: string;
  prompt: string;
  memberId: string;
  alias: string;
  memberCredential: string;
  expiresAt: number;
  state: PublicRoomState;
  self: PrivateMemberState;
}

export interface SnapshotResponse {
  state: PublicRoomState;
  self?: PrivateMemberState | undefined;
}

export interface CommandResult {
  ok: boolean;
  deduplicated?: boolean | undefined;
  revision: number;
  state: PublicRoomState;
  self?: PrivateMemberState | undefined;
  error?: {
    code: ErrorCode;
    message: string;
  } | undefined;
}

export interface ApiErrorBody {
  code: ErrorCode;
  message: string;
}

export interface RoomPreviewResult {
  roomId: string;
  roomName: string;
  prompt: string;
  status: RoomStatus;
  locked: boolean;
}

export interface Transport {
  readonly mode: TransportMode;
  createRoom(input?: CreateRoomInput): Promise<CreateRoomResult>;
  previewInvite(invite: string): Promise<RoomPreviewResult>;
  join(invite: string, alias: string): Promise<JoinRoomResult>;
  connect(
    session: ClientSession,
    onEvent: (event: ServerEvent) => void,
    onStatus?: (status: ConnectionStatus) => void,
    onMotion?: (frame: Motion) => void,
  ): () => void;
  sendMotion?(session: ClientSession, frame: Motion): boolean;
  send<K extends CommandKind>(
    session: ClientSession,
    command: ClientCommand<K>,
  ): Promise<CommandResult>;
  snapshot(session: ClientSession): Promise<SnapshotResponse>;
  fetchMedia(
    session: ClientSession,
    playbackId: string,
    signal?: AbortSignal,
  ): Promise<PlaybackMedia>;
  close(session?: ClientSession): void;
}
