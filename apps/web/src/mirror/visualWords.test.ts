import { describe, expect, it } from 'vitest';
import type { MouthSignals } from '@myturn/protocol';
import {
  matchVisualWord, teachVisualWord, type VisualFrame,
  MAX_VISUAL_EXAMPLES, MAX_VISUAL_WORDS, MAX_VISUAL_MS,
} from './visualWords.js';

const rest: MouthSignals = {
  jawOpen: 0, mouthClose: 0, mouthFunnel: 0, mouthPucker: 0,
  mouthSmile: 0, mouthFrown: 0, mouthStretch: 0, mouthPress: 0,
  mouthUpperUp: 0, mouthLowerDown: 0, browUp: 0, eyeWide: 0, cheekSquint: 0,
};

// Synthetic trajectories exercise the matcher, not any linguistic assumptions
// about which word is being articulated. The user supplies all labels.
type Options = {
  speed?: number; strength?: number; lead?: number; tail?: number;
  step?: number; noise?: number; offset?: number; jitter?: number;
};
function clip(sequence: (keyof MouthSignals)[], options: Options = {}): VisualFrame[] {
  const { speed = 1, strength = .33, lead = 250, tail = 200, step = 40,
    noise = 0, offset = 0, jitter = 0 } = options;
  const frames: VisualFrame[] = [];
  const wave = 400 / speed;
  for (let i = 0; i * step < lead + tail + sequence.length * wave; i++) {
    const atMs = i * step + jitter * Math.sin(i * 1.51);
    const signals = { ...rest };
    for (const [index, key] of sequence.entries()) {
      const t = (atMs - lead) / wave - index;
      if (t >= 0 && t < 1) signals[key] += Math.sin(t * Math.PI) * strength;
    }
    for (const [k, key] of (Object.keys(rest) as (keyof MouthSignals)[]).entries()) {
      signals[key] = Math.round(Math.max(0, signals[key] + offset + noise * Math.sin(i * 2.7 + k)) * 100) / 100;
    }
    frames.push({ atMs, signals });
  }
  return frames;
}
const a = clip(['mouthPucker', 'jawOpen']);
const b = clip(['jawOpen', 'mouthPucker']);
const library = teachVisualWord(teachVisualWord([], 'Please wait', a), 'Hello', b);

describe('personal visual words', () => {
  it('distinguishes the same movements in opposite order despite changes to pace, amplitude and rest', () => {
    for (const speed of [.60, .85, 1.15, 1.45]) {
      const options = { speed, offset: .09, noise: .017, jitter: 8, step: 34, strength: .21, lead: 380, tail: 0 };
      const first = matchVisualWord(library, clip(['mouthPucker', 'jawOpen'], options));
      const second = matchVisualWord(library, clip(['jawOpen', 'mouthPucker'], options));
      expect(first.status).toBe('matched');
      expect(first.choices[0]?.text).toBe('Please wait');
      expect(first.choices[0]?.score).toBeGreaterThan(.55);
      expect(second.status).toBe('matched');
      expect(second.choices[0]?.text).toBe('Hello');
    }
  });

  it('handles modest articulation and holds internal pauses without retaining camera frames', () => {
    const subtle = clip(['jawOpen'], { strength: .065, lead: 190, tail: 0 });
    const taught = teachVisualWord([], 'Yes', subtle);
    expect(matchVisualWord(taught, clip(['jawOpen'], { strength: .08, step: 32 })).status).toBe('matched');
    const long = clip(['mouthPress', 'mouthPucker'], { speed: .10, step: 20 });
    const [example] = teachVisualWord([], 'Please', long);
    expect(Object.keys(example!).sort()).toEqual(['text', 'trace']);
    expect(example!.trace).toHaveLength(48);
    expect(example!.trace.every(row => row.length === 8 && row.every(Number.isFinite))).toBe(true);
    expect(Math.max(...example!.trace[23]!)).toBeLessThan(.2);
    long[50]!.signals.jawOpen = 1;
    expect(example!.trace.every(row => row[0] === 0)).toBe(true);
  });

  it('retains different examples per label without duplicate candidates and rotates out the oldest', () => {
    let taught = teachVisualWord([], ' Help   me ', a);
    const oldest = taught[0];
    const second = clip(['mouthStretch']);
    taught = teachVisualWord(taught, 'help me', second);
    expect(matchVisualWord(taught, a).choices).toEqual([{ text: 'Help me', score: 1 }]);
    expect(matchVisualWord(taught, second).choices).toEqual([{ text: 'Help me', score: 1 }]);
    for (let i = 0; i < MAX_VISUAL_EXAMPLES; i++) taught = teachVisualWord(taught, 'Help me', a);
    expect(taught).toHaveLength(MAX_VISUAL_EXAMPLES);
    expect(taught).not.toContain(oldest);
    expect(() => teachVisualWord(taught, ' ', a)).toThrow();
    const full = Array.from({ length: MAX_VISUAL_WORDS }, (_, i) => ({ text: String(i), trace: library[0]!.trace }));
    expect(() => teachVisualWord(full, 'Extra', a)).toThrow();
    expect(teachVisualWord(full, '0', b)).toHaveLength(MAX_VISUAL_WORDS + 1);
  });

  it('reports ties as ambiguous and rejects unrelated articulation even with one saved choice', () => {
    const tied = teachVisualWord(library, 'Thank you', a);
    const result = matchVisualWord(tied, a);
    expect(result.status).toBe('ambiguous');
    expect(result.choices.map(c => c.text)).toEqual(['Please wait', 'Thank you']);
    expect(matchVisualWord(library.slice(0, 1), clip(['mouthStretch']))).toMatchObject({
      status: 'unknown', choices: [],
    });
    expect(matchVisualWord([], a).choices).toEqual([]);
  });

  it('rejects camera gaps, stale timestamps, invalid signals, single-frame spikes and non-speech expression', () => {
    const spike = clip([]);
    spike[5]!.signals.jawOpen = 1;
    const invalid = clip(['mouthPucker']);
    invalid[6]!.signals.mouthPress = NaN;
    for (const frames of [
      [], a.slice(0, 3), clip([], { noise: .01 }), spike, invalid,
      clip(['browUp', 'eyeWide', 'mouthSmile', 'mouthFrown']),
      [...a.slice(0, 7), ...a.slice(7).map(f => ({ ...f, atMs: f.atMs + 500 }))],
      [...a, a[0]!], clip(['jawOpen'], { tail: MAX_VISUAL_MS }),
    ]) {
      expect(matchVisualWord(library, frames)).toMatchObject({ status: 'invalid', choices: [] });
      expect(() => teachVisualWord(library, 'No', frames)).toThrow();
    }
  });
});
