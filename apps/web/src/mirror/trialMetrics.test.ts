import { expect, it } from 'vitest';
import { summarizeTrial, type TrialSample } from './trialMetrics.js';

function sample(ms: number): TrialSample {
  return { ms, brow: .2, smile: .1, blink: 0 };
}
const sequence = Array.from({ length: 48 }, (_, i) => sample(i * 250));

it('compares each movement with rest and preserves a short blink', () => {
  const frames = sequence.map(({ ms }) => ({
    ms,
    brow: ms < 3000 ? (ms % 500 === 0 ? .19 : .21) : ms === 4000 ? 1 : .23,
    smile: ms >= 6000 && ms < 9000 ? .08 : .1,
    blink: ms === 9500 ? .82 : 0,
  }));
  const result = summarizeTrial(frames);
  expect(result).toMatchObject({ count: 48, coverage: 1, maxGapMs: 250 });
  expect(result.brow!.baseline).toBeCloseTo(.2);
  expect(result.brow!.noise).toBeCloseTo(.01);
  expect(result.brow!.change).toBeCloseTo(.03);
  expect(result.smile!.change).toBeCloseTo(-.02);
  expect(result.blink!.change).toBeCloseTo(.82);
});

it('handles missing phases and ignores repeated, invalid or out-of-window frames', () => {
  const frames = sequence.filter(s => s.ms < 6000 || s.ms >= 9000).reverse();
  const result = summarizeTrial([...frames, sample(0), sample(-1), sample(12000), { ...sample(6250), brow: NaN }]);
  expect(result).toMatchObject({ count: 36, coverage: .75, maxGapMs: 3250, smile: null });
  expect(result.brow?.change).toBeCloseTo(0);
  expect(result.blink?.change).toBeCloseTo(0);
});

it('reports edge gaps and withholds responses when rest has too little coverage', () => {
  expect(summarizeTrial([])).toEqual({ count: 0, coverage: 0, maxGapMs: 12000, brow: null, smile: null, blink: null });
  const burst = Array.from({ length: 50 }, (_, i) => sample(i));
  const result = summarizeTrial([...burst, ...sequence.slice(12)]);
  expect(result).toMatchObject({ brow: null, smile: null, blink: null });
  expect(summarizeTrial(sequence.slice(12)).maxGapMs).toBe(3000);
  expect(summarizeTrial(sequence.slice(0, 12)).maxGapMs).toBe(9250);
});
