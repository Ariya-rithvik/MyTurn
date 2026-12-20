/** One successfully tracked frame. Signals are normalized to [0, 1]. */
export type TrialSample = { ms: number; brow: number; smile: number; blink: number };
export type TrialResponse = {
  baseline: number;
  noise: number;
  change: number;
};

const phaseMs = 3000;
const durationMs = 4 * phaseMs;
const binMs = 250;

function percentile(values: number[], fraction: number) {
  values.sort((a, b) => a - b);
  const index = (values.length - 1) * fraction;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  return values[lo]! * (1 - (index - lo)) + values[hi]! * (index - lo);
}

/** Summarize rest, brow raise, smile and blink, in that order.
 * Coverage is the fraction of quarter-second bins containing a tracked frame.
 * Gap includes missing time at the start and end of the guided sequence.
 */
export function summarizeTrial(samples: readonly TrialSample[]) {
  const frames = samples.filter(s =>
    s.ms >= 0 && s.ms < durationMs &&
    [s.brow, s.smile, s.blink].every(x => x >= 0 && x <= 1)
  ).sort((a, b) => a.ms - b.ms).filter((s, i, all) => !i || s.ms !== all[i - 1]!.ms);

  let previous = 0;
  let maxGapMs = 0;
  for (const frame of frames) {
    maxGapMs = Math.max(maxGapMs, frame.ms - previous);
    previous = frame.ms;
  }
  maxGapMs = Math.max(maxGapMs, durationMs - previous);

  const bins = (group: TrialSample[]) => new Set(group.map(s => Math.floor(s.ms / binMs))).size;
  const rest = frames.filter(s => s.ms < phaseMs);
  const enough = (group: TrialSample[]) => bins(group) >= phaseMs / binMs / 2;
  function response(key: 'brow' | 'smile' | 'blink', start: number): TrialResponse | null {
    const prompt = frames.filter(s => s.ms >= start && s.ms < start + phaseMs);
    if (!enough(rest) || !enough(prompt)) return null;
    const baseline = percentile(rest.map(s => s[key]), .5);
    const noise = percentile(rest.map(s => Math.abs(s[key] - baseline)), .75);
    // Suppress isolated spikes for held movements. A blink can last just one frame.
    const peak = percentile(prompt.map(s => s[key]), key === 'blink' ? 1 : .9);
    return { baseline, noise, change: peak - baseline };
  }
  return {
    count: frames.length, coverage: bins(frames) / (durationMs / binMs), maxGapMs,
    brow: response('brow', phaseMs),
    smile: response('smile', 2 * phaseMs),
    blink: response('blink', 3 * phaseMs),
  };
}
