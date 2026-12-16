import type {
  CommandResult,
  ExpressionId,
  PlaybackMedia,
  PublicPlaybackSummary,
  RoomStatus,
  TurnActivity,
  VoiceId,
} from '@myturn/protocol';

export interface RoomRecord {
  roomId: string;
  roomName: string;
  prompt: string;
  status: RoomStatus;
  locked: boolean;
  stageReady: boolean;
  stageAudioEnabled: boolean;
  revision: number;
  hostTokenHash: string;
  displayTokenHash: string;
  inviteSecretHash: string;
  activeMemberId: string | null;
  activeAlias: string | null;
  turnId: string | null;
  turnActivity: TurnActivity;
  takingMoreTime: boolean;
  queue: string[];
  lightCount: number;
  treeTaps: string[];
  activePermitId: string | null;
  pendingPrepareId: string | null;
  activePlayback: PublicPlaybackSummary | null;
  createdAt: number;
  expiresAt: number;
}

export interface MemberRecord {
  roomId: string;
  memberId: string;
  alias: string;
  tokenHash: string;
  lastError: {
    code: CommandResult['error'] extends { code: infer C } | undefined ? NonNullable<C> : never;
    message: string;
    at: number;
  } | null;
  joinedAt: number;
  expiresAt: number;
}

export interface PermitRecord {
  roomId: string;
  permitId: string;
  memberId: string;
  turnId: string;
  text: string;
  voice: VoiceId;
  expression: ExpressionId;
  contentDigest: string;
  used: boolean;
  cancelled: boolean;
  createdAt: number;
  expiresAt: number;
}

export interface RequestRecord {
  roomId: string;
  actorKey: string;
  requestId: string;
  payloadHash: string;
  result: CommandResult;
  expiresAt: number;
}

export interface RoomStore {
  createRoom(room: RoomRecord): Promise<void>;
  getRoom(roomId: string): Promise<RoomRecord | null>;
  updateRoomConditional(expectedRevision: number, nextRoom: RoomRecord): Promise<boolean>;
  listRooms(): Promise<RoomRecord[]>;

  putMember(member: MemberRecord): Promise<void>;
  getMember(roomId: string, memberId: string): Promise<MemberRecord | null>;
  findMemberByTokenHash(roomId: string, tokenHash: string): Promise<MemberRecord | null>;
  listMembers(roomId: string): Promise<MemberRecord[]>;

  putPermit(permit: PermitRecord): Promise<void>;
  getPermit(roomId: string, permitId: string): Promise<PermitRecord | null>;
  updatePermit(permit: PermitRecord): Promise<void>;
  cancelPermitsForTurn(roomId: string, turnId: string): Promise<void>;

  putMedia(media: PlaybackMedia & { expiresAt: number }): Promise<void>;
  getMedia(roomId: string, playbackId: string): Promise<(PlaybackMedia & { expiresAt: number }) | null>;
  deleteMedia(roomId: string, playbackId: string): Promise<void>;
  deleteRoomMedia(roomId: string): Promise<void>;

  getRequest(roomId: string, actorKey: string, requestId: string): Promise<RequestRecord | null>;
  putRequest(req: RequestRecord): Promise<void>;
}
