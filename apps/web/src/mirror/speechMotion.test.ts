import { it, expect } from 'vitest';
import {
  alignMarks,
  articulation,
  hintAt,
  outputTime,
  phonemeShape,
  phraseKey,
  type PhonemeMark,
} from './speechMotion.js';

it('uses the actual sound and closes through pauses and lip closures', () => {
  const wave = Float32Array.from({ length: 16000 }, (_, i) =>
    i < 4000 ? 0 : (i < 8000 ? 0.024 : 0.24) * Math.sin(i * 0.3),
  );
  expect(articulation(wave, 16000, 0.1, 'open')).toEqual({ mouth: 'rest', jaw: 0 });
  expect(articulation(wave, 16000, 0.7, 'closed').jaw).toBe(0);
  expect(articulation(wave, 16000, 0.7).jaw).toBeGreaterThan(articulation(wave, 16000, 0.4).jaw);
  expect(articulation(wave, 16000, 1.3).jaw).toBe(0);
});

it('keeps different statements and questions distinct', () => {
  expect(phraseKey('  I  agree ')).toBe('I agree');
  expect(phraseKey('I agree?')).not.toBe(phraseKey('I agree.'));
});

it('classifies stressed IPA vowels and dental sounds', () => {
  expect(phonemeShape('ˈiː')).toBe('wide');
  expect(phonemeShape('ˈəʊ')).toBe('rounded');
  expect(phonemeShape('ˌɒ')).toBe('rounded');
  expect(phonemeShape('ð')).toBe('teeth');
  expect(phonemeShape('ˈm')).toBe('closed');
  expect(phonemeShape('_:')).toBe('rest');
});

it('holds a brief lip closure and expires stale neural hints', () => {
  const marks: PhonemeMark[] = [
    [40, 'p'],
    [52, 'a'],
    [200, 'b'],
  ];
  expect(hintAt(marks, 20, true)).toBeUndefined();
  expect(hintAt(marks, 60, true)).toBe('closed');
  expect(hintAt(marks, 60, false)).toBe('open');
  expect(hintAt(marks, 90, true)).toBe('open');
  expect(hintAt(marks, 310, true)).toBeUndefined();
  expect(hintAt(marks, 310, false)).toBe('closed');
});

it('keeps jaw movement modest on loud vowels and closes in a short gap', () => {
  const samples = Float32Array.from({ length: 1000 }, (_, i) => (i >= 490 && i < 510 ? 0 : 0.8));
  expect(articulation(samples, 1000, 0.4, 'open').jaw).toBeCloseTo(0.36);
  expect(articulation(samples, 1000, 0.5, 'open')).toEqual({ jaw: 0, mouth: 'rest' });
  expect(articulation(samples, 1000, -0.001, 'open').jaw).toBe(0);
});

it('corrects local pause drift without changing phoneme order or words', () => {
  const rate = 8000;
  function clip(onset: number) {
    return Float32Array.from({ length: rate }, (_, i) =>
      i < rate * 0.24 || (i >= rate * onset && i < rate * 0.9) ? 0.15 * Math.sin(0.4 * i) : 0,
    );
  }
  const marks: PhonemeMark[] = [
    [0, 'm'],
    [240, '_'],
    [495, 'ˈiː'],
    [900, '_'],
  ];
  const result = alignMarks(marks, clip(0.495), clip(0.6), rate);
  expect(result.map((v) => v[1])).toEqual(marks.map((v) => v[1]));
  expect(Math.abs(result[2]![0] - 600)).toBeLessThan(35);
  expect(Math.abs(result[1]![0] - 240)).toBeLessThan(35);
  expect(result.every((mark, i) => !i || mark[0] >= result[i - 1]![0])).toBe(true);
});

it('prefers a device timestamp and accounts for latency during startup', () => {
  const fallback = { currentTime: 1, baseLatency: 0.01, outputLatency: 0.05 };
  expect(outputTime(fallback as AudioContext)).toBeCloseTo(0.94);
  const stamp = { ...fallback, getOutputTimestamp: () => ({ contextTime: 0.85, performanceTime: performance.now() }) };
  expect(outputTime(stamp as AudioContext)).toBeCloseTo(0.85, 2);
});
