import { once } from 'node:events';
import { neutral, PROTOCOL_VERSION, type Motion } from '@myturn/protocol';
import { expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { handler } from './lambdaWs.js';
import { createLocalMyTurnServer } from './localServer.js';

const { dynamo, post } = vi.hoisted(() => ({ dynamo: vi.fn(), post: vi.fn() }));

vi.mock('@aws-sdk/lib-dynamodb', async (load) => ({
  ...(await load<typeof import('@aws-sdk/lib-dynamodb')>()),
  DynamoDBDocumentClient: { from: () => ({ send: dynamo }) },
}));
vi.mock('@aws-sdk/client-apigatewaymanagementapi', async (load) => ({
  ...(await load<typeof import('@aws-sdk/client-apigatewaymanagementapi')>()),
  ApiGatewayManagementApiClient: class {
    send = post;
  },
}));

function motion(turnId: string): Motion {
  return {
    type: 'MOTION', turnId, seq: 1,
    pose: { face: { ...neutral, smile: 0.7 }, hands: [] },
    live: { mouthPose: 'open', expression: 'smiling', text: 'Stage only' },
  };
}

it('ignores guest and host requests to subscribe to the local stage stream', async () => {
  const server = await createLocalMyTurnServer({ host: '127.0.0.1', port: 0, quietLogs: true });
  const sockets: WebSocket[] = [];
  try {
    const room = await server.engine.createRoom();
    const { roomId, guestInviteSecret } = room;
    const speaker = await server.engine.joinRoom(roomId, guestInviteSecret, 'Speaker');
    const guest = await server.engine.joinRoom(roomId, guestInviteSecret, 'Guest');
    const turn = await server.engine.executeCommand(speaker.memberCredential, {
      v: PROTOCOL_VERSION, roomId, kind: 'QUEUE', payload: {}, requestId: 'speaker-queue',
    });

    async function connect(credential: string) {
      const socket = new WebSocket(server.wsUrl);
      sockets.push(socket);
      await once(socket, 'open');
      const state = once(socket, 'message');
      socket.send(JSON.stringify({ type: 'AUTH', roomId, credential, subscribeMotion: true }));
      expect(JSON.parse(String((await state)[0])).type).toBe('STATE');
      return socket;
    }

    const sender = await connect(speaker.memberCredential);
    const omitted = [await connect(guest.memberCredential), await connect(room.hostCredential)];
    const stage = await connect(room.displayCredential);
    const leaked = vi.fn();
    for (const socket of omitted) {
      socket.on('message', (raw) => {
        if (JSON.parse(raw.toString()).type === 'MOTION') leaked();
      });
    }
    const received = once(stage, 'message');
    const frame = motion(turn.state.turnId!);
    sender.send(JSON.stringify(frame));
    expect(JSON.parse(String((await received)[0]))).toEqual(frame);

    // PONG follows any earlier frame on each socket, so no timing delay is needed.
    for (const socket of omitted) {
      const reply = once(socket, 'message');
      socket.send(JSON.stringify({ type: 'PING' }));
      expect(JSON.parse(String((await reply)[0])).type).toBe('PONG');
    }
    expect(leaked).not.toHaveBeenCalled();
  } finally {
    for (const socket of sockets) socket.close();
    await server.close();
  }
});

it('ignores legacy subscription flags in Lambda connection records and keeps all stage observers', async () => {
  const room = { roomId: 'room', turnId: 'turn', activeMemberId: 'member', status: 'OPEN', expiresAt: Date.now() + 60000 };
  const peers = [
    { role: 'guest', connectionId: 'speaker', memberId: 'member' },
    { role: 'guest', connectionId: 'listener', subscribeMotion: true },
    { role: 'host', connectionId: 'host', subscribeMotion: true },
    { role: 'stage', connectionId: 'stage' },
    { role: 'stage', connectionId: 'observer', subscribeMotion: true },
  ];
  dynamo.mockResolvedValueOnce({ Item: { roomId: room.roomId } })
    .mockResolvedValueOnce({ Item: room })
    .mockResolvedValueOnce({ Items: peers });
  const result = await handler({
    requestContext: { connectionId: 'speaker', domainName: 'example.invalid', stage: 'test', routeKey: '$default' },
    body: JSON.stringify(motion(room.turnId)),
  });
  expect(result.statusCode).toBe(200);
  expect(post.mock.calls.map(([cmd]) => cmd.input.ConnectionId)).toEqual(['stage', 'observer']);
});
