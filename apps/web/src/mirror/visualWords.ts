import type { MouthSignals } from '@myturn/protocol';
import { cueDistance, type Trace } from './personalCues.js';

export type VisualFrame = { signals: MouthSignals; atMs: number };
export type VisualExample = { text: string; trace: Trace; parts?: number };
export type VisualMatch = {
  status: 'matched' | 'ambiguous' | 'unknown' | 'invalid';
  choices: { text: string; score: number }[];
  message: string;
};
export const MAX_VISUAL_WORDS = 50;
export const MAX_VISUAL_EXAMPLES = 5;
export const MAX_VISUAL_MS = 10_000;

// Retain articulation only. Smiling, frowning, blinking or lifting an eyebrow
// by itself should not recall somebody's words.
export const articulationChannels = [
  'jawOpen', 'mouthClose', 'mouthFunnel', 'mouthPucker',
  'mouthStretch', 'mouthPress', 'mouthUpperUp', 'mouthLowerDown',
] as const;
const maxSteps = 48;
const median3 = (a: number, b: number, c: number) =>
  a + b + c - Math.min(a, b, c) - Math.max(a, b, c);

export function readArticulation(frames: readonly VisualFrame[]) {
  if (frames.length < 6) throw Error('Try a slightly longer movement with your face in view.');
  const start = frames[0]!.atMs;
  const duration = frames[frames.length - 1]!.atMs - start;
  if (duration > MAX_VISUAL_MS || frames.length > 2000) throw Error('Try one shorter word or phrase, up to ten seconds.');
  if (duration < 160) throw Error('Leave a short pause before mouthing the word.');
  const raw = frames.map(({ atMs, signals }, i) => {
    const gap = i ? atMs - frames[i - 1]!.atMs : 0;
    if (!Number.isFinite(atMs) || (i && gap <= 0) || gap > 450) {
      throw Error('The camera missed part of that movement. Please try again.');
    }
    return articulationChannels.map(key => {
      const v = signals?.[key];
      if (!Number.isFinite(v) || v < 0 || v > 1) {
        throw Error('Mouth tracking was unclear. Face the camera and try again.');
      }
      return v;
    });
  });

  // A brief neutral lead-in compensates for different resting mouth shapes.
  // Filtering before interpolation prevents one bad detection becoming a word.
  const rest = raw[0]!.map((v, k) => frames[2]!.atMs - start <= 150
    ? median3(v, raw[1]![k]!, raw[2]![k]!) : v);
  const rows = raw.map((row, i) => row.map((v, k) => {
    const delta = median3(raw[i - 1]?.[k] ?? v, v, raw[i + 1]?.[k] ?? v) - rest[k]!;
    return Math.sign(delta) * Math.max(0, Math.abs(delta) - .007);
  }));
  const levels = rows.map(row => Math.max(...row.map(Math.abs)));
  // Cut near the middle of a deliberate pause at rest. Keep the quiet
  // lead-in for the next word. A dropped camera frame alone is not a pause.
  const cuts = [0];
  let previous = -1;
  for (let i = 0; i < levels.length; i++) {
    if (levels[i]! < .026) continue;
    if (previous >= 0 && i - previous >= 4 &&
        frames[i - 1]!.atMs - frames[previous + 1]!.atMs >= 340) {
      const midpoint = (frames[previous]!.atMs + frames[i]!.atMs) / 2;
      let j = previous + 1;
      while (frames[j]!.atMs < midpoint) j++;
      cuts.push(j);
    }
    previous = i;
  }
  return { rows, levels, cuts };
}

function prepare(frames: readonly VisualFrame[]) {
  const { rows, levels, cuts } = readArticulation(frames);
  const peak = levels.reduce((a, b) => Math.max(a, b), 0);
  const active = levels.map(level => level >= Math.max(.026, peak * .10));
  const first = active.indexOf(true);
  const last = active.lastIndexOf(true);
  if (peak < .037 || active.filter(Boolean).length < 3 ||
      frames[last]!.atMs - frames[first]!.atMs < 60) {
    throw Error('No distinct mouth movement. Start relaxed, then mouth the word clearly.');
  }
  // Keep internal pauses. Bound both storage and dynamic time warping cost.
  const from = Math.max(0, first - 1);
  const to = Math.min(last + 1, rows.length - 1);
  const begin = frames[from]!.atMs;
  const span = frames[to]!.atMs - begin;
  const steps = Math.min(maxSteps, Math.max(8, Math.round(span / 40)));
  const scale = peak * .85 + .025; // compensate for quieter repetitions without amplifying noise
  let j = from;
  const trace = Array.from({ length: steps }, (_, i) => {
    const t = begin + span * i / (steps - 1);
    while (j + 1 < to && frames[j + 1]!.atMs < t) j++;
    const ratio = (t - frames[j]!.atMs) / (frames[j + 1]!.atMs - frames[j]!.atMs);
    return rows[j]!.map((v, k) => (v + (rows[j + 1]![k]! - v) * ratio) / scale);
  });
  return { trace, parts: cuts.length };
}

export function teachVisualWord(
  library: readonly VisualExample[], text: string, frames: readonly VisualFrame[],
): VisualExample[] {
  const label = text.trim().replace(/\s+/g, ' ');
  if (!label || label.length > 500) throw Error('Enter the word or short phrase you want to teach.');
  const matches = library.filter(e => e.text.toLowerCase() === label.toLowerCase());
  if (!matches.length && new Set(library.map(e => e.text)).size >= MAX_VISUAL_WORDS) {
    throw Error('Your word list is full. Remove a word before adding another.');
  }
  const next = [...library];
  if (matches.length >= MAX_VISUAL_EXAMPLES) next.splice(next.indexOf(matches[0]!), 1);
  const { trace, parts } = prepare(frames);
  next.push({ text: matches[0]?.text ?? label, trace, ...(parts > 1 ? { parts } : {}) });
  return next;
}

// Compare the range of each channel as well as time-aligned shapes. A brief
// distinctive lip press might otherwise disappear into a long stretch of jaw motion.
function range(trace: Trace) {
  return articulationChannels.map((_, k) => {
    const values = trace.map(row => row[k]!);
    return Math.max(0, ...values) - Math.min(0, ...values);
  });
}

export function matchVisualWord(
  library: readonly VisualExample[], frames: readonly VisualFrame[],
): VisualMatch {
  let trace: Trace;
  let parts: number;
  try {
    ({ trace, parts } = prepare(frames));
  } catch (error) {
    return { status: 'invalid', choices: [], message: (error as Error).message };
  }
  if (!library.length) {
    return { status: 'unknown', choices: [], message: 'Teach a word first.' };
  }
  const observed = range(trace);
  const costs = new Map<string, number>();
  for (const example of library) {
    // Time warping can collapse a repeated word onto a single saved example.
    // Respect the deliberate pauses in both the template and the observation.
    if ((example.parts ?? 1) !== parts) continue;
    const distance = cueDistance(trace, example.trace);
    if (!Number.isFinite(distance)) continue;
    const delta = range(example.trace).reduce((sum, v, k) => sum + (observed[k]! - v) ** 2, 0);
    const cost = .8 * distance + .2 * Math.sqrt(delta / articulationChannels.length);
    // Different pronunciations of the same word must never compete as separate choices.
    costs.set(example.text, Math.min(costs.get(example.text) ?? Infinity, cost));
  }
  const ranked = Array.from(costs, ([text, cost]) => ({ text, cost })).sort((a, b) => a.cost - b.cost);
  const [best, second] = ranked;
  // These are conservative shape similarity heuristics, not calibrated probabilities.
  if (!best || best.cost > .115) {
    return { status: 'unknown', choices: [], message: 'No close match. Repeat, teach another example or type.' };
  }
  const ambiguous = !!second && second.cost - best.cost < .023 + .15 * best.cost;
  return {
    status: ambiguous ? 'ambiguous' : 'matched',
    choices: ranked.filter(r => r.cost <= best.cost + .05).slice(0, 3)
      .map(({ text, cost }) => ({ text, score: Math.max(0, 1 - 4 * cost) })),
    message: ambiguous ? 'Several words look similar. Choose one or try again.' : 'Check this suggestion before adding it.',
  };
}
