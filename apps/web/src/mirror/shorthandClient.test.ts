import { describe, expect, it } from 'vitest';
import {
  diffWords,
  encodeWavBuffer,
  encodeWavMono16,
  expandShorthandOffline,
  extractCriticalTokens,
} from './shorthandClient.js';

describe('shorthandClient', () => {
  it('expands safe abbreviations offline while preserving numbers and dates verbatim', () => {
    const out = expandShorthandOffline('q3 budget 45k, ships fri oct 15 thx');
    expect(out).toBe('Q3 budget 45k, ships Friday October 15 thanks.');
  });

  it('flags mutated numbers or dates in diff output', () => {
    const safe = diffWords('ship app for 45k', 'We can ship the app for 45k.');
    expect(safe.changedNumbers).toBe(false);

    const risky = diffWords('price is 15k friday', 'The price is 50k Friday.');
    expect(risky.changedNumbers).toBe(true);
    expect(risky.warnings.join(' ')).toContain('15k');
    expect(risky.warnings.join(' ')).toContain('50k');
    expect(extractCriticalTokens('Budget $45,000 due Oct 15')).toEqual(['$45,000', 'oct', '15']);
  });

  it('encodes valid 16-bit mono PCM WAV headers', () => {
    const pcm = new Float32Array([0, 0.5, -0.5, 0.25]);
    const buf = encodeWavBuffer(pcm, 22050);
    const bytes = new Uint8Array(buf);
    expect(bytes.byteLength).toBe(44 + pcm.length * 2);
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe('RIFF');
    expect(String.fromCharCode(...bytes.slice(8, 12))).toBe('WAVE');
    const blob = encodeWavMono16(pcm, 22050);
    expect(blob.type).toBe('audio/wav');
    expect(blob.size).toBe(44 + pcm.length * 2);
  });
});
