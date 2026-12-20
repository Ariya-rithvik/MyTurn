import type { PlaybackMedia } from '@myturn/protocol';
import type {
  MemberRecord,
  PermitRecord,
  RequestRecord,
  RoomRecord,
  RoomStore,
} from './store.js';

function clone<T>(value: T): T {
  return structuredClone(value);
}

export class MemoryRoomStore implements RoomStore {
  private readonly rooms = new Map<string, RoomRecord>();
  private readonly members = new Map<string, MemberRecord>();
  private readonly permits = new Map<string, PermitRecord>();
  private readonly media = new Map<string, PlaybackMedia & { expiresAt: number }>();
  private readonly requests = new Map<string, RequestRecord>();

  // Mirror DynamoDB expiry in long-running local sessions.
  sweep(now: number): void {
    for (const [id, room] of this.rooms) {
      if (now > room.expiresAt) this.rooms.delete(id);
    }
    for (const records of [this.members, this.permits, this.requests, this.media]) {
      for (const [key, item] of records) {
        if (now > item.expiresAt || !this.rooms.has(item.roomId)) records.delete(key);
      }
    }
  }

  async createRoom(room: RoomRecord): Promise<void> {
    if (this.rooms.has(room.roomId)) {
      throw new Error('ROOM_EXISTS');
    }
    this.rooms.set(room.roomId, clone(room));
  }

  async getRoom(roomId: string): Promise<RoomRecord | null> {
    const r = this.rooms.get(roomId);
    return r ? clone(r) : null;
  }

  async updateRoomConditional(expectedRevision: number, nextRoom: RoomRecord): Promise<boolean> {
    const current = this.rooms.get(nextRoom.roomId);
    if (!current || current.revision !== expectedRevision) {
      return false;
    }
    this.rooms.set(nextRoom.roomId, clone(nextRoom));
    return true;
  }

  async listRooms(): Promise<RoomRecord[]> {
    return Array.from(this.rooms.values(), clone);
  }

  async putMember(member: MemberRecord): Promise<void> {
    this.members.set(`${member.roomId}#${member.memberId}`, clone(member));
  }

  async getMember(roomId: string, memberId: string): Promise<MemberRecord | null> {
    const m = this.members.get(`${roomId}#${memberId}`);
    return m ? clone(m) : null;
  }

  async findMemberByTokenHash(roomId: string, tokenHash: string): Promise<MemberRecord | null> {
    for (const m of this.members.values()) {
      if (m.roomId === roomId && m.tokenHash === tokenHash) {
        return clone(m);
      }
    }
    return null;
  }

  async listMembers(roomId: string): Promise<MemberRecord[]> {
    const out: MemberRecord[] = [];
    for (const m of this.members.values()) {
      if (m.roomId === roomId) {
        out.push(clone(m));
      }
    }
    return out;
  }

  async putPermit(permit: PermitRecord): Promise<void> {
    this.permits.set(`${permit.roomId}#${permit.permitId}`, clone(permit));
  }

  async getPermit(roomId: string, permitId: string): Promise<PermitRecord | null> {
    const p = this.permits.get(`${roomId}#${permitId}`);
    return p ? clone(p) : null;
  }

  async updatePermit(permit: PermitRecord): Promise<void> {
    this.permits.set(`${permit.roomId}#${permit.permitId}`, clone(permit));
  }

  async cancelPermitsForTurn(roomId: string, turnId: string): Promise<void> {
    for (const [key, permit] of this.permits.entries()) {
      if (permit.roomId === roomId && permit.turnId === turnId && !permit.used) {
        this.permits.set(key, { ...permit, cancelled: true });
      }
    }
  }

  async putMedia(media: PlaybackMedia & { expiresAt: number }): Promise<void> {
    this.media.set(`${media.roomId}#${media.playbackId}`, clone(media));
  }

  async getMedia(
    roomId: string,
    playbackId: string,
  ): Promise<(PlaybackMedia & { expiresAt: number }) | null> {
    const m = this.media.get(`${roomId}#${playbackId}`);
    return m ? clone(m) : null;
  }

  async deleteMedia(roomId: string, playbackId: string): Promise<void> {
    this.media.delete(`${roomId}#${playbackId}`);
  }

  async deleteRoomMedia(roomId: string): Promise<void> {
    const prefix = `${roomId}#`;
    for (const key of this.media.keys()) {
      if (key.startsWith(prefix)) {
        this.media.delete(key);
      }
    }
  }

  async getRequest(roomId: string, actorKey: string, requestId: string): Promise<RequestRecord | null> {
    const r = this.requests.get(`${roomId}#${actorKey}#${requestId}`);
    return r ? clone(r) : null;
  }

  async putRequest(req: RequestRecord): Promise<void> {
    this.requests.set(`${req.roomId}#${req.actorKey}#${req.requestId}`, clone(req));
  }
}
