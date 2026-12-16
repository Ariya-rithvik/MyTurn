import { describe, expect, it } from 'vitest';
import {
  buildJoinUrl,
  computeApprovalDigest,
  countCodepoints,
  findActiveMouthPose,
  MAX_LINE_CODEPOINTS,
  parseInviteString,
  parseVisemeMarksJsonl,
  PROTOCOL_VERSION,
  validateCommand,
  validateLineText,
} from './index.js';

describe('@myturn/protocol', () => {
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
});
