import { describe, expect, it } from 'vitest';
import {
  buildJoinUrl,
  classifyMouthFromSignals,
  computeApprovalDigest,
  countCodepoints,
  FACE_DETAIL_KEYS,
  findActiveMouthPose,
  inferExpressionFromText,
  isMotion,
  MAX_AGENTS_PER_ROOM,
  MAX_LINE_CODEPOINTS,
  MAX_MEMBERS_PER_ROOM,
  mouthPoseToControls,
  neutral,
  parseInviteString,
  parseVisemeMarksJsonl,
  PROTOCOL_VERSION,
  textToVisemes,
  validateCommand,
  validateLineText,
  wordToVisemeSignature,
} from './index.js';

describe('@myturn/protocol', () => {
  it('accepts a complete set of quantized movement coefficients with or without hand sides', () => {
    expect(new Set(FACE_DETAIL_KEYS).size).toBe(51);
    const details = Object.fromEntries(FACE_DETAIL_KEYS.map((key) => [key, 0.567]));
    const pose = { face: neutral, hands: [Array(63).fill(0)] };
    const live = { expression: 'neutral', mouthPose: 'rest' };
    const frame = { type: 'MOTION', turnId: 'trn_1', seq: 1, pose, live };
    expect(isMotion(frame)).toBe(true);
    expect(isMotion({ ...frame, pose: { ...pose, details } })).toBe(true);
    for (const style of ['studio', 'winter']) {
      expect(isMotion({
        ...frame,
        pose: { ...pose, details: { ...details, jawOpen: 0, cheekPuff: 1 }, handSides: ['left'] },
        live: { ...live, style },
      })).toBe(true);
    }
    expect(isMotion({ ...frame, live: { ...live, style: 'other' } })).toBe(false);
  });

  it('keeps face landmark coordinates private and rejects missing, extra or invalid controls', () => {
    const details = Object.fromEntries(FACE_DETAIL_KEYS.map((key) => [key, 0]));
    const pose = { face: neutral, hands: [], details };
    const frame = { type: 'MOTION', turnId: 'trn_1', seq: 1, pose };
    const points = new Float32Array(478 * 2);
    expect(isMotion({ ...frame, points })).toBe(false);
    expect(isMotion({ ...frame, pose: { ...pose, points } })).toBe(false);
    expect(isMotion({ ...frame, live: { expression: 'neutral', mouthPose: 'rest', points } })).toBe(false);
    const { jawOpen, ...partial } = details;
    for (const invalid of [null, [], partial, { ...partial, points }, { ...details, _neutral: jawOpen }]) {
      expect(isMotion({ ...frame, pose: { ...pose, details: invalid } })).toBe(false);
    }
    for (const score of [-0.001, 1.001, 0.1234, NaN, Infinity, '0.5', points]) {
      expect(isMotion({ ...frame, pose: { ...pose, details: { ...details, jawOpen: score } } })).toBe(false);
    }
  });

  it('requires one unique arm per tracked hand when mirrored sides are given', () => {
    const hand = Array(63).fill(0);
    const frame = (handSides: string[]) => ({
      type: 'MOTION', turnId: 'trn_1', seq: 1,
      pose: { face: neutral, hands: [hand, hand], handSides },
    });
    expect(isMotion(frame(['right', 'left']))).toBe(true);
    expect(isMotion(frame(['left', 'left']))).toBe(false);
    expect(isMotion(frame(['left']))).toBe(false);
    expect(isMotion(frame(['right', 'other']))).toBe(false);
  });
  it('counts Unicode codepoints accurately for 200-character limit', () => {
    const exact = '🎄'.repeat(MAX_LINE_CODEPOINTS);
    expect(countCodepoints(exact)).toBe(200);
    expect(validateLineText(exact).ok).toBe(true);

    const over = '🎄'.repeat(MAX_LINE_CODEPOINTS + 1);
    expect(countCodepoints(over)).toBe(201);
    expect(validateLineText(over).ok).toBe(false);
  });

  it('rejects free-form text in PLAY commands', () => {
    const res = validateCommand({
      v: PROTOCOL_VERSION,
      requestId: 'req-1',
      roomId: 'room-1',
      turnId: 'turn-1',
      kind: 'PLAY',
      payload: {
        permitId: 'perm-1',
        contentDigest: 'abc123',
        text: 'Unauthorized injection',
      },
    });
    expect(res.ok).toBe(false);
  });

  it('parses and sorts viseme marks and maps poses across time', () => {
    const jsonl = [
      '{"time":320,"type":"viseme","value":"o"}',
      'not-valid-json',
      '{"time":0,"type":"viseme","value":"p"}',
      '{"time":140,"type":"viseme","value":"a"}',
      '{"time":480,"type":"viseme","value":"f"}',
      '{"time":600,"type":"viseme","value":"sil"}',
    ].join('\n');
    const marks = parseVisemeMarksJsonl(jsonl);
    expect(marks.map((m) => m.time)).toEqual([0, 140, 320, 480, 600]);
    expect(findActiveMouthPose(marks, -1)).toBe('rest');
    expect(findActiveMouthPose(marks, 50)).toBe('closed');
    expect(findActiveMouthPose(marks, 200)).toBe('open');
    expect(findActiveMouthPose(marks, 350)).toBe('rounded');
    expect(findActiveMouthPose(marks, 500)).toBe('teeth');
    expect(findActiveMouthPose(marks, 650)).toBe('rest');
  });

  it('builds and parses fragment-based join URLs without query strings', () => {
    const url = buildJoinUrl('https://myturn.example', 'WINTER-42', 'secret-token');
    expect(url).toBe('https://myturn.example/join#invite=WINTER-42.secret-token');
    expect(url.includes('?')).toBe(false);
    expect(parseInviteString(url)).toEqual({
      roomId: 'WINTER-42',
      inviteSecret: 'secret-token',
    });
    expect(parseInviteString('WINTER-42.secret-token')).toEqual({
      roomId: 'WINTER-42',
      inviteSecret: 'secret-token',
    });
  });

  it('changes approval digest when one word changes', async () => {
    const base = await computeApprovalDigest({
      actorId: 'm-1',
      roomId: 'r-1',
      turnId: 't-1',
      text: 'Last Christmas I almost missed the train.',
      mode: 'AVATAR',
      expression: 'smiling',
      voice: 'Kajal',
    });
    const edited = await computeApprovalDigest({
      actorId: 'm-1',
      roomId: 'r-1',
      turnId: 't-1',
      text: 'Last Christmas I almost missed the bus.',
      mode: 'AVATAR',
      expression: 'smiling',
      voice: 'Kajal',
    });
    expect(base).not.toBe(edited);
  });

  it('supports 200+ agents capacity, validates live motion packets, and maps visemes & expressions', () => {
    expect(MAX_MEMBERS_PER_ROOM).toBeGreaterThanOrEqual(200);
    expect(MAX_AGENTS_PER_ROOM).toBe(200);

    expect(wordToVisemeSignature('hello')).toEqual(['open', 'wide', 'rounded']);
    expect(wordToVisemeSignature('wow')).toEqual(['rounded', 'open', 'rounded']);

    const { visemes, durationMs } = textToVisemes('Hello friends!');
    expect(durationMs).toBeGreaterThan(300);
    expect(visemes[visemes.length - 1]?.value).toBe('sil');
    expect(inferExpressionFromText('Happy cheers!')).toBe('smiling');
    expect(inferExpressionFromText('What??')).toBe('surprised');
    expect(inferExpressionFromText('Sorry :(')).toBe('frowning');

    const ctrl = mouthPoseToControls('rounded', 'smiling');
    expect(ctrl.round).toBeGreaterThan(0.7);
    expect(ctrl.smile).toBeGreaterThan(0.5);

    const classified = classifyMouthFromSignals({
      jawOpen: 0.45,
      mouthClose: 0,
      mouthFunnel: 0,
      mouthPucker: 0,
      mouthSmile: 0.65,
      mouthFrown: 0,
      mouthStretch: 0.1,
      mouthPress: 0,
      mouthUpperUp: 0.1,
      mouthLowerDown: 0.1,
      browUp: 0.1,
      eyeWide: 0.1,
      cheekSquint: 0.5,
    });
    expect(classified.mouthPose).toBe('open');
    expect(classified.expression).toBe('laughing');

    expect(
      isMotion({
        type: 'MOTION',
        turnId: 'trn_1',
        seq: 1,
        pose: { face: { ...neutral }, hands: [] },
        live: {
          mouthPose: 'open',
          expression: 'smiling',
          text: 'Hello everyone',
          spokenWord: 'everyone',
          utteranceId: 'utt_1',
          predictedWord: 'hello',
          predictedConfidence: 0.88,
          predictions: [{ word: 'hello', confidence: 0.88 }],
          inputSource: 'hybrid',
          speaking: true,
        },
      }),
    ).toBe(true);

    expect(
      isMotion({
        type: 'MOTION',
        turnId: 'trn_1',
        seq: 2,
        pose: null,
        live: {
          mouthPose: 'invalid_pose',
          expression: 'smiling',
        },
      }),
    ).toBe(false);
  });
});
