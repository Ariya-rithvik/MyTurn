import { describe, expect, it } from 'vitest';
import type { MouthPose, MouthSignals } from '@myturn/protocol';
import { suggestPhrases } from './visualPhrases.js';
import { teachVisualWord, type VisualExample, type VisualFrame } from './visualWords.js';

const baseline: MouthSignals = {
  jawOpen: .04, mouthClose: 0, mouthFunnel: 0, mouthPucker: 0, mouthSmile: 0,
  mouthFrown: 0, mouthStretch: 0, mouthPress: 0, mouthUpperUp: 0, mouthLowerDown: 0,
  browUp: 0, eyeWide: 0, cheekSquint: 0,
};
const poses: Record<MouthPose, Partial<MouthSignals>> = {
  rest: {}, open: { jawOpen: .42 }, closed: { mouthPress: .4 },
  wide: { mouthStretch: .37 }, rounded: { mouthPucker: .45 },
  teeth: { mouthUpperUp: .32, mouthLowerDown: .2, jawOpen: .22 },
};

function capture(...parts: MouthPose[][]) {
  const frames: VisualFrame[] = [];
  function hold(pose: MouthPose, count: number) {
    for (let n = 0; n < count; n++) {
      frames.push({ atMs: frames.length * 40, signals: { ...baseline, ...poses[pose] } });
    }
  }
  hold('rest', 6);
  parts.forEach((segment, index) => {
    if (index > 0) hold('rest', 12);
    segment.forEach(p => hold(p, 5));
  });
  return frames;
}

describe('paused visual phrases', () => {
  it('retains a five-part draft in order across a shifted cadence with small numeric noise', () => {
    // These are synthetic personal cues, not a measured accuracy claim about human speech.
    const labels = ['Could', 'I', 'have', 'more', 'time'];
    const motions: MouthPose[][] = [
      ['wide', 'rounded'], ['open'], ['open', 'teeth'], ['closed', 'rounded'], ['wide', 'closed'],
    ];
    const library = labels.reduce<VisualExample[]>((list, text, i) =>
      teachVisualWord(list, text, capture(motions[i]!)), []);
    const heldOut = capture(...motions).map(({ atMs, signals }, i) => ({
      atMs: atMs * 1.15 + 5 * Math.sin(i),
      signals: { ...signals, jawOpen: signals.jawOpen * .88 + .01 * Math.sin(3 * i) },
    }));
    expect(suggestPhrases(library, heldOut, [])).toEqual(
      labels.map(text => ({ source: 'personal', choices: [text] })),
    );
  });

  it('keeps taught words in order and marks an unknown moving gap between them', () => {
    const left = teachVisualWord([], 'I', capture(['closed']));
    const right = teachVisualWord(left, 'time', capture(['rounded']));
    expect(suggestPhrases(right, capture(['closed'], ['wide'], ['rounded']), [])).toEqual([
      { choices: ['I'], source: 'personal' },
      { choices: [], source: 'unknown' },
      { choices: ['time'], source: 'personal' },
    ]);
  });

  it('prefers a taught phrase with internal pauses and offers all close labels for that whole phrase', () => {
    const phrase = capture(['open'], ['rounded']);
    const first = teachVisualWord([], 'Please wait', phrase);
    const second = teachVisualWord(first, 'Please stay', phrase);
    expect(suggestPhrases(second, phrase, ['Wow'])).toEqual([
      { choices: ['Please wait', 'Please stay'], source: 'personal' },
    ]);
  });

  it('keeps intentional repetitions separate when the stored template has a single movement', () => {
    const word = teachVisualWord([], 'more', capture(['open']));
    expect(suggestPhrases(word, capture(['open'], ['open']), [])).toEqual([
      { choices: ['more'], source: 'personal' }, { choices: ['more'], source: 'personal' },
    ]);
  });

  it('shows built-in shape candidates and exact user hints without expression-based ranking', () => {
    const frames = capture(['open', 'wide'], ['wide', 'rounded']);
    const suggestions = suggestPhrases([], frames, []);
    expect(suggestions[0]?.source).toBe('shapes');
    expect(suggestions[0]?.choices).toContain('hi');
    expect(suggestions[1]?.choices).toContain('no');
    const changedExpression = frames.map(f => ({
      ...f, signals: { ...f.signals, eyeWide: .9, browUp: .9, mouthSmile: .9, mouthFrown: .9 },
    }));
    expect(suggestPhrases([], changedExpression, [])).toEqual(suggestions);
    const hints = suggestPhrases([], frames, ['At', 'at', 'AD', 'AG', 'AK']);
    expect(hints[0]?.choices).toEqual(['At', 'AD', 'AG']);
    expect(hints[1]).toEqual(suggestions[1]);
  });

  it('can mix a learned word with a shape hint across a pause', () => {
    const first = teachVisualWord([], 'I', capture(['closed']));
    const parts = suggestPhrases(first, capture(['closed'], ['open', 'wide']), ['add']);
    expect(parts[0]).toEqual({ choices: ['I'], source: 'personal' });
    expect(parts[1]?.source).toBe('shapes');
    expect(parts[1]?.choices[0]).toBe('add');
  });

  it('rejects idle video, expression only, brief noise, irregular timestamps and camera gaps', () => {
    const idle = capture(['rest']);
    idle.forEach((f, i) => {
      f.signals.jawOpen += Math.sin(i) * .014;
      f.signals.mouthSmile = .85;
      f.signals.eyeWide = .85;
    });
    idle[8]!.signals.mouthPucker = .9;
    expect(suggestPhrases([], idle, ['At'])).toEqual([]);
    const signal = capture(['open', 'wide']);
    signal[7]!.atMs = signal[6]!.atMs;
    expect(suggestPhrases([], signal, [])).toEqual([]);
    const gap = capture(['closed'], ['open']);
    gap.slice(11).forEach(f => { f.atMs += 700; });
    expect(suggestPhrases([], gap, [])).toEqual([]);
  });
});
