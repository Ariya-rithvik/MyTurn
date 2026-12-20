import { PollyClient, SynthesizeSpeechCommand } from '@aws-sdk/client-polly';
import {
  computeApprovalDigest,
  LEASE_TIMEOUT_MS,
  neutral,
  PROTOCOL_VERSION,
  type Motion,
  type ServerEvent,
} from '@myturn/protocol';
import { describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { EngineError, MyTurnEngine, type EmittedEvent } from './engine.js';
import { createLocalMyTurnServer } from './localServer.js';
import { MemoryRoomStore } from './memoryStore.js';
import { createLocalMockSynthesizer, createPollySynthesizer } from './polly.js';

function makeTestHarness(options?: { delayMs?: number; startNow?: number }) {
  let currentNow = options?.startNow ?? 1_700_000_000_000;
  const store = new MemoryRoomStore();
  const emitted: EmittedEvent[] = [];
  const engine = new MyTurnEngine({
    store,
    synthesizer: createLocalMockSynthesizer({ delayMs: options?.delayMs ?? 0 }),
    now: () => currentNow,
    onEmit: (_roomId, evt) => {
      emitted.push(evt);
    },
  });
  return {
    store,
    engine,
    emitted,
    advanceTime: (ms: number) => {
      currentNow += ms;
    },
  };
}

describe('MyTurnEngine state machine and security boundaries', () => {
  it('does not publish a rejected write and rechecks a competing turn', async () => {
    const { engine, store, emitted } = makeTestHarness();
    const room = await engine.createRoom();
    const a = await engine.joinRoom(room.roomId, room.guestInviteSecret, 'Asha');
    const base = { v: 1, roomId: room.roomId, payload: {} };
    const queued = await engine.executeCommand(a.memberCredential, {
      ...base, requestId: 'queue-test', kind: 'QUEUE',
    });
    const saved = store.updateRoomConditional.bind(store);
    vi.spyOn(store, 'updateRoomConditional').mockImplementationOnce(async revision => {
      const current = (await store.getRoom(room.roomId))!;
      await saved(revision, { ...current, revision: revision + 1, turnId: 'new-turn' });
      return false;
    });
    emitted.length = 0;
    const outcome = await engine.executeCommand(a.memberCredential, {
      ...base, requestId: 'late-caption', turnId: queued.state.turnId,
      kind: 'SHOW_TEXT', payload: { text: 'Should stay private', expression: 'neutral' },
    });
    expect(outcome.error?.code).toBe('WRONG_TURN');
    expect(emitted.some(e => e.event.type === 'PLAYBACK')).toBe(false);
  });

  it('rejects expired approvals before dispatch', async () => {
    const { engine, advanceTime, emitted } = makeTestHarness();
    const room = await engine.createRoom();
    const guest = await engine.joinRoom(room.roomId, room.guestInviteSecret, 'Jo');
    const base = { v: 1, roomId: room.roomId };
    await engine.executeCommand(room.displayCredential, {
      ...base, requestId: 'ready-stage', kind: 'STAGE_READY', payload: { audioEnabled: true },
    });
    const queued = await engine.executeCommand(guest.memberCredential, {
      ...base, requestId: 'queue-me', kind: 'QUEUE', payload: {},
    });
    const turnId = queued.state.turnId;
    const prepared = await engine.executeCommand(guest.memberCredential, {
      ...base, turnId, requestId: 'prep-expire', kind: 'PREPARE',
      payload: { text: 'One line', voice: 'Kajal', expression: 'neutral' },
    });
    const { permitId, contentDigest } = prepared.self!.activePermit!;
    advanceTime(31000);
    const result = await engine.executeCommand(guest.memberCredential, {
      ...base, turnId, requestId: 'play-expired', kind: 'PLAY', payload: { permitId, contentDigest },
    });
    expect(result.error?.code).toBe('EXPIRED');
    expect(emitted.some(e => e.event.type === 'PLAYBACK')).toBe(false);
  });

  it('coalesces concurrent retries and rejects stale control commands', async () => {
    const { engine } = makeTestHarness();
    const room = await engine.createRoom();
    const { memberCredential } = await engine.joinRoom(room.roomId, room.guestInviteSecret, 'Jo');
    const base = { v: 1, roomId: room.roomId, payload: {} };
    const queue = { ...base, kind: 'QUEUE', requestId: 'queue-once' };
    const [first, retry] = await Promise.all([
      engine.executeCommand(memberCredential, queue),
      engine.executeCommand(memberCredential, queue),
    ]);
    expect(retry).toEqual({ ...first, deduplicated: true });
    for (const kind of ['STOP', 'PASS', 'FINISH', 'SAY_SELF']) {
      const result = await engine.executeCommand(memberCredential, {
        ...base, kind, requestId: 'late-' + kind, turnId: 'obsolete-turn',
      });
      expect(result.error?.code).toBe('WRONG_TURN');
      expect(result.state.turnId).toBe(first.state.turnId);
    }
  });

  it('enforces queue FIFO, deduplicates requestId, and rejects payload reuse', async () => {
    const { engine } = makeTestHarness();
    const room = await engine.createRoom();
    await engine.executeCommand(room.displayCredential, {
      v: PROTOCOL_VERSION,
      requestId: 'stage-ready',
      roomId: room.roomId,
      kind: 'STAGE_READY',
      payload: { audioEnabled: true },
    });

    const a = await engine.joinRoom(room.roomId, room.guestInviteSecret, 'Asha');
    const b = await engine.joinRoom(room.roomId, room.guestInviteSecret, 'Rohan');

    const q1 = await engine.executeCommand(a.memberCredential, {
      v: PROTOCOL_VERSION,
      requestId: 'req-queue-a',
      roomId: room.roomId,
      kind: 'QUEUE',
      payload: {},
    });
    expect(q1.ok).toBe(true);
    expect(q1.state.activeAlias).toBe('Asha');

    const q1Dup = await engine.executeCommand(a.memberCredential, {
      v: PROTOCOL_VERSION,
      requestId: 'req-queue-a',
      roomId: room.roomId,
      kind: 'QUEUE',
      payload: {},
    });
    expect(q1Dup.deduplicated).toBe(true);

    await expect(
      engine.executeCommand(a.memberCredential, {
        v: PROTOCOL_VERSION,
        requestId: 'req-queue-a',
        roomId: room.roomId,
        kind: 'PASS',
        payload: {},
      }),
    ).rejects.toThrow(EngineError);

    const q2 = await engine.executeCommand(b.memberCredential, {
      v: PROTOCOL_VERSION,
      requestId: 'req-queue-b',
      roomId: room.roomId,
      kind: 'QUEUE',
      payload: {},
    });
    expect(q2.state.queueCount).toBe(1);
    expect(q2.self?.queuePosition).toBe(1);
  });

  it('rejects edited lines, reused permits, wrong actors, and unauthorized media fetches', async () => {
    const { engine, emitted } = makeTestHarness();
    const room = await engine.createRoom();
    await engine.executeCommand(room.displayCredential, {
      v: PROTOCOL_VERSION,
      requestId: 's-1',
      roomId: room.roomId,
      kind: 'STAGE_READY',
      payload: { audioEnabled: true },
    });

    const a = await engine.joinRoom(room.roomId, room.guestInviteSecret, 'Asha');
    const b = await engine.joinRoom(room.roomId, room.guestInviteSecret, 'Rohan');
    const q = await engine.executeCommand(a.memberCredential, {
      v: PROTOCOL_VERSION,
      requestId: 'q-a',
      roomId: room.roomId,
      kind: 'QUEUE',
      payload: {},
    });
    const turnId = q.state.turnId!;

    const prepRes = await engine.executeCommand(a.memberCredential, {
      v: PROTOCOL_VERSION,
      requestId: 'prep-a',
      roomId: room.roomId,
      turnId,
      kind: 'PREPARE',
      payload: { text: 'My friends kept a seat for me.', voice: 'Kajal', expression: 'smiling' },
    });
    expect(prepRes.ok).toBe(true);
    const permit = prepRes.self!.activePermit!;
    expect(permit).toBeTruthy();

    // Ensure PREPARED was only sent to member A and never leaked text to public events
    const preparedEvent = emitted.find((e) => e.event.type === 'PREPARED');
    expect(preparedEvent?.audience).toBe('member');
    if (preparedEvent?.audience === 'member') {
      expect(preparedEvent.memberId).toBe(a.memberId);
    }

    // Wrong actor cannot play
    const wrongActorPlay = await engine.executeCommand(b.memberCredential, {
      v: PROTOCOL_VERSION,
      requestId: 'play-b',
      roomId: room.roomId,
      turnId,
      kind: 'PLAY',
      payload: { permitId: permit.permitId, contentDigest: permit.contentDigest },
    });
    expect(wrongActorPlay.ok).toBe(false);
    expect(wrongActorPlay.error?.code).toBe('WRONG_TURN');

    // Edited line produces different digest and cannot play
    const changedDigest = await computeApprovalDigest({
      actorId: a.memberId,
      roomId: room.roomId,
      turnId,
      text: 'My friends kept a bench for me.',
      mode: 'AVATAR',
      expression: 'smiling',
      voice: 'Kajal',
    });
    const stalePlay = await engine.executeCommand(a.memberCredential, {
      v: PROTOCOL_VERSION,
      requestId: 'play-stale',
      roomId: room.roomId,
      turnId,
      kind: 'PLAY',
      payload: { permitId: permit.permitId, contentDigest: changedDigest },
    });
    expect(stalePlay.ok).toBe(false);
    expect(stalePlay.error?.code).toBe('STALE');

    // Valid PLAY succeeds once
    const playRes = await engine.executeCommand(a.memberCredential, {
      v: PROTOCOL_VERSION,
      requestId: 'play-ok',
      roomId: room.roomId,
      turnId,
      kind: 'PLAY',
      payload: { permitId: permit.permitId, contentDigest: permit.contentDigest },
    });
    expect(playRes.ok).toBe(true);
    const playbackId = playRes.state.activePlayback!.playbackId!;

    // Only stage can fetch media
    await expect(engine.getMedia(room.roomId, a.memberCredential, playbackId)).rejects.toThrow(EngineError);
    await expect(engine.getMedia(room.roomId, room.hostCredential, playbackId)).rejects.toThrow(EngineError);
    const stageMedia = await engine.getMedia(room.roomId, room.displayCredential, playbackId);
    expect(stageMedia.playbackId).toBe(playbackId);

    // Reusing the permit fails with USED
    await engine.executeCommand(room.displayCredential, {
      v: PROTOCOL_VERSION,
      requestId: 'end-1',
      roomId: room.roomId,
      kind: 'ENDED',
      payload: { playbackId },
    });
    const replay = await engine.executeCommand(a.memberCredential, {
      v: PROTOCOL_VERSION,
      requestId: 'replay-a',
      roomId: room.roomId,
      turnId,
      kind: 'PLAY',
      payload: { permitId: permit.permitId, contentDigest: permit.contentDigest },
    });
    expect(replay.ok).toBe(false);
    expect(replay.error?.code).toBe('USED');
  });

  it('cancels pending synthesis when STOP arrives before synthesis completes', async () => {
    const { engine, emitted } = makeTestHarness({ delayMs: 80 });
    const room = await engine.createRoom();
    await engine.executeCommand(room.displayCredential, {
      v: PROTOCOL_VERSION,
      requestId: 's-1',
      roomId: room.roomId,
      kind: 'STAGE_READY',
      payload: { audioEnabled: true },
    });
    const a = await engine.joinRoom(room.roomId, room.guestInviteSecret, 'Asha');
    const q = await engine.executeCommand(a.memberCredential, {
      v: PROTOCOL_VERSION,
      requestId: 'q-1',
      roomId: room.roomId,
      kind: 'QUEUE',
      payload: {},
    });

    const preparePromise = engine.executeCommand(a.memberCredential, {
      v: PROTOCOL_VERSION,
      requestId: 'prep-slow',
      roomId: room.roomId,
      turnId: q.state.turnId!,
      kind: 'PREPARE',
      payload: { text: 'Thank you for saving my seat.', voice: 'Kajal', expression: 'smiling' },
    });

    await new Promise((r) => setTimeout(r, 15));
    const stopRes = await engine.executeCommand(a.memberCredential, {
      v: PROTOCOL_VERSION,
      requestId: 'stop-fast',
      roomId: room.roomId,
      turnId: q.state.turnId!,
      kind: 'STOP',
      payload: { reason: 'USER_STOP' },
    });
    expect(stopRes.ok).toBe(true);

    const latePrepare = await preparePromise;
    expect(latePrepare.ok).toBe(false);
    expect(latePrepare.error?.code).toBe('CANCELLED');
    expect(emitted.some((e) => e.event.type === 'PREPARED')).toBe(false);
  });

  it('stops active playback on lease expiry and deletes transient media', async () => {
    const { engine, advanceTime, emitted } = makeTestHarness();
    const room = await engine.createRoom();
    await engine.executeCommand(room.displayCredential, {
      v: PROTOCOL_VERSION,
      requestId: 's-1',
      roomId: room.roomId,
      kind: 'STAGE_READY',
      payload: { audioEnabled: true },
    });
    const a = await engine.joinRoom(room.roomId, room.guestInviteSecret, 'Asha');
    const q = await engine.executeCommand(a.memberCredential, {
      v: PROTOCOL_VERSION,
      requestId: 'q-1',
      roomId: room.roomId,
      kind: 'QUEUE',
      payload: {},
    });
    const prep = await engine.executeCommand(a.memberCredential, {
      v: PROTOCOL_VERSION,
      requestId: 'prep-1',
      roomId: room.roomId,
      turnId: q.state.turnId!,
      kind: 'PREPARE',
      payload: { text: 'Happy holidays everyone.', voice: 'Kajal', expression: 'neutral' },
    });
    const play = await engine.executeCommand(a.memberCredential, {
      v: PROTOCOL_VERSION,
      requestId: 'play-1',
      roomId: room.roomId,
      turnId: q.state.turnId!,
      kind: 'PLAY',
      payload: {
        permitId: prep.self!.activePermit!.permitId,
        contentDigest: prep.self!.activePermit!.contentDigest,
      },
    });
    const playbackId = play.state.activePlayback!.playbackId!;

    advanceTime(LEASE_TIMEOUT_MS + 100);
    // Lazy expiry on snapshot (stateless Lambda path without background interval)
    const snapAfterExpiry = await engine.getSnapshot(room.roomId, room.displayCredential);
    expect(snapAfterExpiry.state.activePlayback).toBeNull();
    expect(snapAfterExpiry.state.turnActivity).toBe('COMPOSING');

    const stopped = emitted.find(
      (e): e is { audience: 'all'; event: Extract<ServerEvent, { type: 'STOPPED' }> } =>
        e.event.type === 'STOPPED' && e.event.reason === 'LEASE_EXPIRED',
    );
    expect(stopped).toBeTruthy();
    await expect(engine.getMedia(room.roomId, room.displayCredential, playbackId)).rejects.toThrow(EngineError);
  });

  it('previews room safely, marks MORE_TIME gently, and tracks TAP_TREE once per guest', async () => {
    const { engine } = makeTestHarness();
    const room = await engine.createRoom({ roomName: 'Winter Friends', prompt: 'Who helped you?' });
    const preview = await engine.previewRoom(room.roomId, room.guestInviteSecret);
    expect(preview).toEqual({
      roomId: room.roomId,
      roomName: 'Winter Friends',
      prompt: 'Who helped you?',
      status: 'OPEN',
      locked: false,
    });

    const a = await engine.joinRoom(room.roomId, room.guestInviteSecret, 'Asha');
    const q = await engine.executeCommand(a.memberCredential, {
      v: PROTOCOL_VERSION,
      requestId: 'q-1',
      roomId: room.roomId,
      kind: 'QUEUE',
      payload: {},
    });
    const more = await engine.executeCommand(a.memberCredential, {
      v: PROTOCOL_VERSION,
      requestId: 'mt-1',
      roomId: room.roomId,
      turnId: q.state.turnId!,
      kind: 'MORE_TIME',
      payload: {},
    });
    expect(more.state.takingMoreTime).toBe(true);

    const tree1 = await engine.executeCommand(a.memberCredential, {
      v: PROTOCOL_VERSION,
      requestId: 'tr-1',
      roomId: room.roomId,
      kind: 'TAP_TREE',
      payload: {},
    });
    const tree2 = await engine.executeCommand(a.memberCredential, {
      v: PROTOCOL_VERSION,
      requestId: 'tr-2',
      roomId: room.roomId,
      kind: 'TAP_TREE',
      payload: {},
    });
    expect(tree1.state.treeLights).toBe(1);
    expect(tree2.state.treeLights).toBe(1);
    expect(tree2.self?.hasTappedTree).toBe(true);
  });

  it('calls Polly MP3 and JSON viseme marks in parallel and falls back cleanly if marks fail', async () => {
    const mockClient = {
      send: vi.fn(async (cmd: SynthesizeSpeechCommand) => {
        if (cmd.input.OutputFormat === 'mp3') {
          return { AudioStream: Uint8Array.from([0x49, 0x44, 0x33, 0x03]) };
        }
        throw new Error('Speech marks temporarily unavailable');
      }),
    } as unknown as PollyClient;

    const polly = createPollySynthesizer({ region: 'ap-south-1', client: mockClient });
    const res = await polly.synthesize({ text: 'Happy holidays!', voice: 'Kajal' });
    expect(res.source).toBe('aws-polly');
    expect(res.mimeType).toBe('audio/mpeg');
    expect(res.visemes).toEqual([]);
    expect((mockClient.send as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(2);
  });

  it('fans out live mouth, expression, spoken word, and movement to 200 concurrent agents', async () => {
    const srv = await createLocalMyTurnServer({ port: 0, host: '127.0.0.1', quietLogs: true });
    const agentSockets: WebSocket[] = [];
    let speakerWs: WebSocket | null = null;
    try {
      const room = await srv.engine.createRoom({ roomName: '200 Agents Room' });
      const speaker = await srv.engine.joinRoom(room.roomId, room.guestInviteSecret, 'Speaker');
      const queued = await srv.engine.executeCommand(speaker.memberCredential, {
        v: PROTOCOL_VERSION,
        requestId: 'q-speaker',
        roomId: room.roomId,
        kind: 'QUEUE',
        payload: {},
      });
      const turnId = queued.state.turnId!;

      // Connect 200 concurrent agent WebSocket subscribers
      const receivedByAgent = Array.from({ length: 200 }, () => [] as Motion[]);
      await Promise.all(
        Array.from({ length: 200 }, (_, idx) => new Promise<void>((resolve, reject) => {
          const ws = new WebSocket(srv.wsUrl);
          agentSockets.push(ws);
          ws.on('error', reject);
          ws.on('open', () => {
            ws.send(JSON.stringify({
              type: 'AUTH',
              roomId: room.roomId,
              credential: room.displayCredential,
              subscribeMotion: true,
              agentId: `agent-${idx + 1}`,
            }));
          });
          ws.on('message', (raw) => {
            const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
            if (parsed.type === 'STATE') {
              resolve();
            } else if (parsed.type === 'MOTION') {
              receivedByAgent[idx]!.push(parsed as unknown as Motion);
            }
          });
        })),
      );

      // Connect speaker socket and wait for initial STATE
      speakerWs = await new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(srv.wsUrl);
        ws.on('error', reject);
        ws.on('open', () => {
          ws.send(JSON.stringify({
            type: 'AUTH',
            roomId: room.roomId,
            credential: speaker.memberCredential,
          }));
        });
        ws.on('message', (raw) => {
          const parsed = JSON.parse(raw.toString()) as { type?: string };
          if (parsed.type === 'STATE') resolve(ws);
        });
      });

      const statsRes = await fetch(`${srv.baseUrl}/agents?roomId=${encodeURIComponent(room.roomId)}`, {
        headers: { Authorization: `Bearer ${room.hostCredential}` },
      });
      expect(statsRes.status).toBe(200);
      const stats = (await statsRes.json()) as { agentSubscribers: number };
      expect(stats.agentSubscribers).toBe(200);

      const frame: Motion = {
        type: 'MOTION',
        turnId,
        seq: 1,
        pose: { face: { ...neutral, smile: 0.7, jaw: 0.6 }, hands: [] },
        live: {
          mouthPose: 'open',
          expression: 'smiling',
          text: 'Cheers everyone',
          spokenWord: 'everyone',
          utteranceId: 'utt_200_1',
          predictedWord: 'cheers',
          predictedConfidence: 0.91,
          inputSource: 'hybrid',
          speaking: true,
        },
      };
      speakerWs.send(JSON.stringify(frame));

      await vi.waitFor(() => {
        const delivered = receivedByAgent.filter((list) => list.length === 1).length;
        expect(delivered).toBe(200);
      }, { timeout: 5000 });

      expect(receivedByAgent[0]![0]?.live?.mouthPose).toBe('open');
      expect(receivedByAgent[199]![0]?.live?.expression).toBe('smiling');
      expect(receivedByAgent[199]![0]?.live?.spokenWord).toBe('everyone');
      expect(receivedByAgent[199]![0]?.live?.predictedWord).toBe('cheers');
    } finally {
      speakerWs?.close();
      for (const ws of agentSockets) ws.close();
      await srv.close();
    }
  });
});
