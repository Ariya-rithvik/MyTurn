import { handTraceDistance, normalizeRigHand, type CustomSign, type HandTrace } from './signRecognizer.js';

// Keep only sampled hand coordinates, never a camera frame. MyTurn's rig stores
// wrist x/y relative to the face, with x mirrored and positive y upwards.
type Hand = { shape: number[]; x: number; y: number; palm: number };
type Frame = { hands: Hand[]; time: number };
const MAX_FRAMES = 28;
export const MAX_SIGNS = 48;
export const MAX_EXAMPLES = 4;
export const MAX_SIGN_MS = 5000;
const GAP_MS = 330;

function hand(raw: number[]): Hand | null {
  const shape = normalizeRigHand(raw);
  if (!shape) return null;
  const x = raw[0]!;
  const y = raw[1]!;
  const palm = Math.hypot(raw[27]! - x, raw[28]! - y, raw[29]! - raw[2]!);
  if (palm < .04 || shape.some((v) => Math.abs(v) > 5)) return null;
  return { shape, x, y, palm };
}

// Order the pair by proximity to the previous pair. The detector can swap
// hand indices between frames. Include shape when wrists cross.
function distance(a: Hand, b: Hand): number {
  let total = 0;
  for (let i = 0; i < 63; i++) total += (a.shape[i]! - b.shape[i]!) ** 2;
  return Math.hypot(a.x - b.x, a.y - b.y) + .2 * Math.sqrt(total / 21);
}

function encode(frames: Frame[]): HandTrace | null {
  const one = frames.filter(f => f.hands.length === 1);
  const pair = frames.filter(f => f.hands.length === 2);
  // Discard brief glitches, abstain if hands appeared/disappeared mid-sign.
  const consistent = pair.length > one.length ? pair : one;
  if (consistent.length < 4 || consistent.length < frames.length * .76) return null;
  const first = consistent[0]!;
  const last = consistent.at(-1)!;
  if (last.time - first.time < 220) return null;
  let prev = first.hands.slice().sort((a, b) => a.x - b.x);
  const origins = prev;
  const palms = consistent.flatMap(f => f.hands.map(h => h.palm)).sort((a, b) => a - b);
  const scale = palms[Math.floor(palms.length / 2)]!;
  const samples: HandTrace = [];
  let lastTime = first.time;
  for (const { hands, time } of consistent) {
    if (time - lastTime > 450) return null;
    lastTime = time;
    let ordered = hands;
    if (hands.length === 2) {
      const [a,b] = hands as [Hand, Hand];
      if (distance(prev[0]!, b) + distance(prev[1]!, a) < distance(prev[0]!, a) + distance(prev[1]!, b)) ordered = [b,a];
    }
    prev = ordered;
    // Wrist-centering alone makes a moving sign indistinguishable from
    // holding a pose. Keep travel, position and apparent depth as well.
    samples.push(ordered.flatMap((h,i) => [
      ...h.shape,
      2.5 * (h.x - origins[i]!.x) / scale, 2.5 * (h.y - origins[i]!.y) / scale,
      h.x * 1.65, h.y * 1.65, Math.log(h.palm / scale) * 2,
    ]));
  }
  // Bound the cost of aligning many saved examples and retain both endpoints.
  if (samples.length <= MAX_FRAMES) return samples;
  return Array.from({length: MAX_FRAMES}, (_,i) => samples[Math.round(i*(samples.length-1)/(MAX_FRAMES-1))]!);
}

export type SignSegment = { type: 'capturing'; count: number }
  | { type: 'waiting' | 'invalid' | 'tooLong' }
  | { type: 'complete'; trace: HandTrace };

export class SignCapture {
  private frames: Frame[] = [];
  private blocked = false;
  private lastSeen = -Infinity;
  private previous = -Infinity;

  push(raw: number[][], time: number): SignSegment {
    if (!Number.isFinite(time) || time <= this.previous) return { type: 'waiting' };
    const gap = time - this.previous;
    this.previous = time;
    if (this.frames.length && gap > 500) {
      this.reset();
      return { type: 'invalid' };
    }
    const hands = raw.map(hand).filter((h): h is Hand => h !== null);
    if (hands.length !== raw.length || hands.length > 2) {
      this.reset();
      return { type: 'invalid' };
    }
    if (!hands.length) {
      if (time - this.lastSeen >= GAP_MS) {
        this.blocked = false;
        if (this.frames.length) return this.finish(false);
      }
      return { type: 'waiting' };
    }
    this.lastSeen = time;
    if (this.blocked) return { type: 'waiting' };
    if (this.frames.length && time - this.frames[0]!.time > MAX_SIGN_MS) {
      this.reset(true);
      return { type: 'tooLong' };
    }
    if (!this.frames.length || time - this.frames.at(-1)!.time >= 35) this.frames.push({ hands, time });
    return { type: 'capturing', count: this.frames.length };
  }

  finish(block = true): SignSegment {
    const trace = encode(this.frames);
    this.reset(block);
    return trace ? { type: 'complete', trace } : { type: 'invalid' };
  }

  reset(block = false) {
    this.frames = [];
    this.blocked = block;
    this.previous = -Infinity;
  }
}

export function addExample(signs: CustomSign[], label: string, trace: HandTrace): CustomSign[] {
  const existing = signs.find(s => s.label === label);
  if (!existing) return signs.length >= MAX_SIGNS ? signs : [...signs, {label, samples:[trace]}];
  return signs.map(s => s === existing ? {...s, samples:[...s.samples.slice(1 - MAX_EXAMPLES), trace]} : s);
}

export function recognizeSequence(trace: HandTrace, signs: CustomSign[]): string | null {
  let best = Infinity, second = Infinity;
  let label: string | null = null;
  for (const sign of signs) {
    let score = Infinity;
    for (const sample of sign.samples) {
      if (sample[0]?.length !== trace[0]?.length) continue;
      // Require the same movement direction where a sign has a trajectory.
      // The 68-float descriptors end with the five position features.
      let endpointError = 0;
      for (let i=63; i<trace[0]!.length; i+=68) {
        const a=trace.at(-1)!, b=sample.at(-1)!;
        endpointError = Math.max(endpointError, Math.hypot(a[i]!-b[i]!, a[i+1]!-b[i+1]!));
      }
      if (endpointError > 2.4) continue;
      score = Math.min(score, handTraceDistance(trace,sample) + endpointError * .022);
    }
    if (score < best) {
      second = best;
      best = score;
      label = sign.label;
    } else if (score < second) second = score;
  }
  if (best > .225 || second - best < .04) return null;
  return label;
}

// Preserve the speaker's original wording and punctuation. Taught single
// letters can be combined to spell names. "Space" inserts a word boundary.
export function joinPersonalSigns(words: readonly string[]): string {
  let previousLetter = false;
  let result = '';
  for (const word of words) {
    if (word === ' ') { previousLetter = false; continue; }
    const letter = /^[A-Za-z0-9]$/.test(word);
    if (result && !(previousLetter && letter)) result += ' ';
    result += word;
    previousLetter = letter;
  }
  return result;
}
