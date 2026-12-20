import { ApiGatewayManagementApiClient, PostToConnectionCommand } from '@aws-sdk/client-apigatewaymanagementapi';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { ServerEvent } from '@myturn/protocol';
import { DynamoRoomStore } from './dynamoStore.js';
import { EngineError, MyTurnEngine, type EmittedEvent } from './engine.js';
import { createLocalMockSynthesizer, createPollySynthesizer } from './polly.js';

interface HttpApiEventV2 {
  rawPath?: string;
  headers?: Record<string, string | undefined>;
  queryStringParameters?: Record<string, string | undefined>;
  requestContext?: {
    http?: { method?: string; path?: string };
  };
  body?: string | null;
  isBase64Encoded?: boolean;
}

const TABLE_NAME = process.env.TABLE_NAME ?? 'MyTurnEphemeral';
const REGION = process.env.AWS_REGION ?? 'ap-south-1';
const WS_ENDPOINT = process.env.WS_MANAGEMENT_ENDPOINT ?? '';

const ddbDoc = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }), {
  marshallOptions: { removeUndefinedValues: true },
});
const store = new DynamoRoomStore({ tableName: TABLE_NAME, client: ddbDoc });

async function fanoutEvent(roomId: string, emitted: EmittedEvent): Promise<void> {
  if (!WS_ENDPOINT) return;
  const apigw = new ApiGatewayManagementApiClient({ endpoint: WS_ENDPOINT, region: REGION });
  const connsRes = await ddbDoc.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
      ExpressionAttributeValues: {
        ':pk': `ROOM#${roomId}`,
        ':prefix': 'CONN#',
      },
    }),
  );

  const room = await store.getRoom(roomId);
  const engineForHelper = new MyTurnEngine({
    store,
    synthesizer: createLocalMockSynthesizer(),
  });

  for (const item of connsRes.Items ?? []) {
    const connectionId = item.connectionId as string;
    const role = item.role as string;
    const memberId = item.memberId as string | undefined;

    if (emitted.event.type === 'PLAYBACK' && role !== 'stage') continue;
    if (emitted.audience === 'member') {
      if (role !== 'guest' || memberId !== emitted.memberId) continue;
    }

    let eventToSend: ServerEvent = emitted.event;
    if (emitted.event.type === 'STATE' && role === 'guest' && memberId && room) {
      const member = await store.getMember(roomId, memberId);
      if (member) {
        const self = await engineForHelper.buildPrivateMemberState(room, member);
        eventToSend = { ...emitted.event, self };
      }
    }

    try {
      await apigw.send(
        new PostToConnectionCommand({
          ConnectionId: connectionId,
          Data: Buffer.from(JSON.stringify(eventToSend), 'utf8'),
        }),
      );
    } catch (err) {
      if (err instanceof Error && err.name === 'GoneException') {
        await ddbDoc.send(
          new DeleteCommand({
            TableName: TABLE_NAME,
            Key: { pk: `ROOM#${roomId}`, sk: `CONN#${connectionId}` },
          }),
        );
      }
    }
  }
}

const synthesizer =
  process.env.AWS_POLLY_ENABLED === 'false'
    ? createLocalMockSynthesizer()
    : createPollySynthesizer({ region: REGION });

const engine = new MyTurnEngine({
  store,
  synthesizer,
  onEmit: fanoutEvent,
  onLog: (entry) => console.log(JSON.stringify(entry)),
});

function response(statusCode: number, body: unknown) {
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
    body: JSON.stringify(body),
  };
}

function getHeader(headers: Record<string, string | undefined> | undefined, name: string): string {
  if (!headers) return '';
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower && typeof v === 'string') return v;
  }
  return '';
}

function parseBody(event: HttpApiEventV2): Record<string, unknown> {
  if (!event.body) return {};
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body, 'base64').toString('utf8')
    : event.body;
  return JSON.parse(raw) as Record<string, unknown>;
}

export async function handler(event: HttpApiEventV2) {
  const method = (event.requestContext?.http?.method ?? 'GET').toUpperCase();
  const path = (event.rawPath ?? event.requestContext?.http?.path ?? '/').replace(/^\/prod\//, '/');

  try {
    if (method === 'POST' && path === '/rooms') {
      const body = parseBody(event);
      const res = await engine.createRoom({
        roomName: typeof body.roomName === 'string' ? body.roomName : undefined,
        prompt: typeof body.prompt === 'string' ? body.prompt : undefined,
      });
      return response(201, res);
    }

    if (method === 'POST' && path === '/preview') {
      const body = parseBody(event);
      const res = await engine.previewRoom(
        typeof body.roomId === 'string' ? body.roomId : '',
        typeof body.inviteSecret === 'string' ? body.inviteSecret : '',
      );
      return response(200, res);
    }

    if (method === 'POST' && path === '/join') {
      const body = parseBody(event);
      const res = await engine.joinRoom(
        typeof body.roomId === 'string' ? body.roomId : '',
        typeof body.inviteSecret === 'string' ? body.inviteSecret : '',
        typeof body.alias === 'string' ? body.alias : '',
      );
      return response(200, res);
    }

    const authHeader = getHeader(event.headers, 'authorization');
    const credential = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

    if (method === 'POST' && path === '/commands') {
      const body = parseBody(event);
      const res = await engine.executeCommand(credential, body);
      return response(res.ok ? 200 : 400, res);
    }

    const roomId =
      getHeader(event.headers, 'x-room-id') || event.queryStringParameters?.roomId || '';

    if (method === 'GET' && path === '/snapshot') {
      const res = await engine.getSnapshot(roomId, credential);
      return response(200, res);
    }

    if (method === 'GET' && path.startsWith('/media/')) {
      const playbackId = decodeURIComponent(path.slice('/media/'.length));
      const res = await engine.getMedia(roomId, credential, playbackId);
      return response(200, res);
    }

    return response(404, { code: 'INVALID', message: 'Route not found.' });
  } catch (err) {
    if (err instanceof EngineError) {
      return response(err.status, { code: err.code, message: err.message });
    }
    return response(500, { code: 'INVALID', message: 'Unexpected server error.' });
  }
}
