import { ApiGatewayManagementApiClient, PostToConnectionCommand } from '@aws-sdk/client-apigatewaymanagementapi';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { PROTOCOL_VERSION, ROOM_TTL_MS, isMotion } from '@myturn/protocol';
import { DynamoRoomStore } from './dynamoStore.js';
import { MyTurnEngine } from './engine.js';
import { createLocalMockSynthesizer } from './polly.js';

interface WsEvent {
  requestContext: {
    routeKey: string;
    connectionId: string;
    domainName?: string;
    stage?: string;
  };
  body?: string | null;
}

const TABLE_NAME = process.env.TABLE_NAME ?? 'MyTurnEphemeral';
const REGION = process.env.AWS_REGION ?? 'ap-south-1';

const ddbDoc = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }), {
  marshallOptions: { removeUndefinedValues: true },
});
const store = new DynamoRoomStore({ tableName: TABLE_NAME, client: ddbDoc });
const engine = new MyTurnEngine({
  store,
  synthesizer: createLocalMockSynthesizer(),
});

export async function handler(event: WsEvent) {
  const { routeKey, connectionId, domainName, stage } = event.requestContext;

  if (routeKey === '$connect') {
    return { statusCode: 200, body: 'Connected' };
  }

  if (routeKey === '$disconnect') {
    const idx = await ddbDoc.send(
      new GetCommand({
        TableName: TABLE_NAME,
        Key: { pk: `CONNMAP#${connectionId}`, sk: 'META' },
      }),
    );
    const roomId = idx.Item?.roomId as string | undefined;
    if (roomId) {
      await ddbDoc.send(
        new DeleteCommand({
          TableName: TABLE_NAME,
          Key: { pk: `ROOM#${roomId}`, sk: `CONN#${connectionId}` },
        }),
      );
      await ddbDoc.send(
        new DeleteCommand({
          TableName: TABLE_NAME,
          Key: { pk: `CONNMAP#${connectionId}`, sk: 'META' },
        }),
      );
    }
    return { statusCode: 200, body: 'Disconnected' };
  }

  const body = event.body ? (JSON.parse(event.body) as Record<string, unknown>) : {};
  if (isMotion(body) && domainName && stage) {
    const binding = await ddbDoc.send(new GetCommand({
      TableName: TABLE_NAME, Key: { pk: `CONNMAP#${connectionId}`, sk: 'META' }, ConsistentRead: true,
    }));
    const roomId = binding.Item?.roomId;
    if (!roomId) return { statusCode: 403 };
    const [room, peers] = await Promise.all([
      store.getRoom(roomId),
      ddbDoc.send(new QueryCommand({
        TableName: TABLE_NAME, ConsistentRead: true,
        KeyConditionExpression: 'pk = :room AND begins_with(sk, :prefix)',
        ExpressionAttributeValues: { ':room': `ROOM#${roomId}`, ':prefix': 'CONN#' },
      })),
    ]);
    const sender = peers.Items?.find(peer => peer.connectionId === connectionId);
    if (room?.status !== 'OPEN' || room.expiresAt <= Date.now() || room.turnId !== body.turnId ||
        sender?.role !== 'guest' || !sender.memberId || sender.memberId !== room.activeMemberId) {
      return { statusCode: 403 };
    }
    const api = new ApiGatewayManagementApiClient({ endpoint: `https://${domainName}/${stage}`, region: REGION });
    const recipients = (peers.Items ?? []).filter(
      (peer) => peer.connectionId !== connectionId && peer.role === 'stage',
    );
    const payload = Buffer.from(JSON.stringify(body));
    for (let i = 0; i < recipients.length; i += 50) {
      await Promise.allSettled(
        recipients.slice(i, i + 50).map((peer) =>
          api.send(new PostToConnectionCommand({ ConnectionId: peer.connectionId, Data: payload })),
        ),
      );
    }
    return { statusCode: 200 };
  }

  if (body.type === 'AUTH') {
    const roomId = typeof body.roomId === 'string' ? body.roomId : '';
    const credential = typeof body.credential === 'string' ? body.credential : '';
    try {
      const actor = await engine.authenticate(roomId, credential);
      const ttlEpoch = Math.ceil((Date.now() + ROOM_TTL_MS) / 1000);
      await ddbDoc.send(
        new PutCommand({
          TableName: TABLE_NAME,
          Item: {
            pk: `ROOM#${roomId}`,
            sk: `CONN#${connectionId}`,
            connectionId,
            roomId,
            role: actor.role,
            memberId: actor.member?.memberId,
            ttlEpoch,
          },
        }),
      );
      await ddbDoc.send(
        new PutCommand({
          TableName: TABLE_NAME,
          Item: {
            pk: `CONNMAP#${connectionId}`,
            sk: 'META',
            roomId,
            ttlEpoch,
          },
        }),
      );

      if (domainName && stage) {
        const snap = await engine.getSnapshot(roomId, credential);
        const apigw = new ApiGatewayManagementApiClient({
          endpoint: `https://${domainName}/${stage}`,
          region: REGION,
        });
        await apigw.send(
          new PostToConnectionCommand({
            ConnectionId: connectionId,
            Data: Buffer.from(
              JSON.stringify({
                v: PROTOCOL_VERSION,
                type: 'STATE',
                revision: snap.state.revision,
                roomId,
                state: snap.state,
                ...(snap.self ? { self: snap.self } : {}),
              }),
              'utf8',
            ),
          }),
        );
      }
      return { statusCode: 200, body: 'Authenticated' };
    } catch {
      return { statusCode: 401, body: 'Unauthorized' };
    }
  }

  if (body.type === 'PING' && domainName && stage) {
    const apigw = new ApiGatewayManagementApiClient({
      endpoint: `https://${domainName}/${stage}`,
      region: REGION,
    });
    await apigw.send(
      new PostToConnectionCommand({
        ConnectionId: connectionId,
        Data: Buffer.from(JSON.stringify({ type: 'PONG' }), 'utf8'),
      }),
    );
  }

  return { statusCode: 200, body: 'OK' };
}
