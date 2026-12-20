import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type { PlaybackMedia } from '@myturn/protocol';
import type {
  MemberRecord,
  PermitRecord,
  RequestRecord,
  RoomRecord,
  RoomStore,
} from './store.js';

export class DynamoRoomStore implements RoomStore {
  private readonly doc: DynamoDBDocumentClient;
  private readonly tableName: string;

  constructor(options?: { tableName?: string; region?: string; client?: DynamoDBDocumentClient }) {
    this.tableName = options?.tableName ?? process.env.TABLE_NAME ?? 'MyTurnEphemeral';
    if (options?.client) {
      this.doc = options.client;
    } else {
      const client = new DynamoDBClient({ region: options?.region ?? process.env.AWS_REGION ?? 'ap-south-1' });
      this.doc = DynamoDBDocumentClient.from(client, {
        marshallOptions: { removeUndefinedValues: true },
      });
    }
  }

  private pk(roomId: string): string {
    return `ROOM#${roomId}`;
  }

  private ttl(expiresAt: number): number {
    return Math.ceil(expiresAt / 1000);
  }

  async createRoom(room: RoomRecord): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          pk: this.pk(room.roomId),
          sk: 'META',
          entityType: 'ROOM',
          ttlEpoch: this.ttl(room.expiresAt),
          ...room,
        },
        ConditionExpression: 'attribute_not_exists(pk)',
      }),
    );
  }

  async getRoom(roomId: string): Promise<RoomRecord | null> {
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { pk: this.pk(roomId), sk: 'META' },
        ConsistentRead: true,
      }),
    );
    return (res.Item as RoomRecord | undefined) ?? null;
  }

  async updateRoomConditional(expectedRevision: number, nextRoom: RoomRecord): Promise<boolean> {
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.tableName,
          Item: {
            pk: this.pk(nextRoom.roomId),
            sk: 'META',
            entityType: 'ROOM',
            ttlEpoch: this.ttl(nextRoom.expiresAt),
            ...nextRoom,
          },
          ConditionExpression: 'revision = :expected',
          ExpressionAttributeValues: {
            ':expected': expectedRevision,
          },
        }),
      );
      return true;
    } catch (err) {
      if (err instanceof Error && err.name === 'ConditionalCheckFailedException') {
        return false;
      }
      throw err;
    }
  }

  async listRooms(): Promise<RoomRecord[]> {
    return [];
  }

  async putMember(member: MemberRecord): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          pk: this.pk(member.roomId),
          sk: `MEMBER#${member.memberId}`,
          entityType: 'MEMBER',
          ttlEpoch: this.ttl(member.expiresAt),
          ...member,
        },
      }),
    );
  }

  async getMember(roomId: string, memberId: string): Promise<MemberRecord | null> {
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { pk: this.pk(roomId), sk: `MEMBER#${memberId}` },
        ConsistentRead: true,
      }),
    );
    return (res.Item as MemberRecord | undefined) ?? null;
  }

  async findMemberByTokenHash(roomId: string, tokenHash: string): Promise<MemberRecord | null> {
    const members = await this.listMembers(roomId);
    return members.find((m) => m.tokenHash === tokenHash) ?? null;
  }

  async listMembers(roomId: string): Promise<MemberRecord[]> {
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
        ExpressionAttributeValues: {
          ':pk': this.pk(roomId),
          ':prefix': 'MEMBER#',
        },
        ConsistentRead: true,
      }),
    );
    return (res.Items as MemberRecord[] | undefined) ?? [];
  }

  async putPermit(permit: PermitRecord): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          pk: this.pk(permit.roomId),
          sk: `PERMIT#${permit.permitId}`,
          entityType: 'PERMIT',
          ttlEpoch: this.ttl(permit.expiresAt),
          ...permit,
        },
      }),
    );
  }

  async getPermit(roomId: string, permitId: string): Promise<PermitRecord | null> {
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { pk: this.pk(roomId), sk: `PERMIT#${permitId}` },
        ConsistentRead: true,
      }),
    );
    return (res.Item as PermitRecord | undefined) ?? null;
  }

  async updatePermit(permit: PermitRecord): Promise<void> {
    await this.putPermit(permit);
  }

  async cancelPermitsForTurn(roomId: string, turnId: string): Promise<void> {
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
        ExpressionAttributeValues: {
          ':pk': this.pk(roomId),
          ':prefix': 'PERMIT#',
        },
      }),
    );
    const items = (res.Items as PermitRecord[] | undefined) ?? [];
    for (const p of items) {
      if (p.turnId === turnId && !p.used && !p.cancelled) {
        await this.doc.send(
          new UpdateCommand({
            TableName: this.tableName,
            Key: { pk: this.pk(roomId), sk: `PERMIT#${p.permitId}` },
            UpdateExpression: 'SET cancelled = :trueVal',
            ExpressionAttributeValues: { ':trueVal': true },
          }),
        );
      }
    }
  }

  async putMedia(media: PlaybackMedia & { expiresAt: number }): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          ...media,
          pk: this.pk(media.roomId),
          sk: `MEDIA#${media.playbackId}`,
          entityType: 'MEDIA',
          ttlEpoch: this.ttl(media.expiresAt),
        },
      }),
    );
  }

  async getMedia(
    roomId: string,
    playbackId: string,
  ): Promise<(PlaybackMedia & { expiresAt: number }) | null> {
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { pk: this.pk(roomId), sk: `MEDIA#${playbackId}` },
        ConsistentRead: true,
      }),
    );
    if (!res.Item) return null;
    const { pk, sk, entityType, ttlEpoch, ...media } = res.Item;
    return media as PlaybackMedia & { expiresAt: number };
  }

  async deleteMedia(roomId: string, playbackId: string): Promise<void> {
    await this.doc.send(
      new DeleteCommand({
        TableName: this.tableName,
        Key: { pk: this.pk(roomId), sk: `MEDIA#${playbackId}` },
      }),
    );
  }

  async deleteRoomMedia(roomId: string): Promise<void> {
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
        ExpressionAttributeValues: {
          ':pk': this.pk(roomId),
          ':prefix': 'MEDIA#',
        },
      }),
    );
    for (const item of res.Items ?? []) {
      await this.doc.send(
        new DeleteCommand({
          TableName: this.tableName,
          Key: { pk: this.pk(roomId), sk: item.sk as string },
        }),
      );
    }
  }

  async getRequest(roomId: string, actorKey: string, requestId: string): Promise<RequestRecord | null> {
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { pk: this.pk(roomId), sk: `REQ#${actorKey}#${requestId}` },
        ConsistentRead: true,
      }),
    );
    return (res.Item as RequestRecord | undefined) ?? null;
  }

  async putRequest(req: RequestRecord): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          pk: this.pk(req.roomId),
          sk: `REQ#${req.actorKey}#${req.requestId}`,
          entityType: 'REQUEST',
          ttlEpoch: this.ttl(req.expiresAt),
          ...req,
        },
      }),
    );
  }
}
