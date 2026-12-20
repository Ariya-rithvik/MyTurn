/**
 * Local zero-shot + custom trainable sign recognizer (browser-side, $0, no external calls).
 *
 * Adapted and upgraded from the user's SignLingua prototype:
 * - Uses palm-normalized, wrist-centered 3D landmarks (translation & scale invariant).
 * - Fixes SignLingua's original Yes/No priority bug (thumbs-up checked before closed fist).
 * - Separates spread palm (HELLO) from flat closed-finger palm (WAIT).
 * - Supports custom taught signs via normalized landmark DTW with explicit abstention.
 * - Tracks honest, user-labeled session accuracy (e.g. "4 / 5 correct").
 * - Never auto-speaks: outputs draft sentences for explicit user review and confirmation.
 */

export type Vec3 = readonly [number, number, number];
export type HandTrace = number[][]; // Each frame describes the same number of hands.

export interface SignDefinition {
  label: string;
  cue: string;
  defaultPhrase: string;
}

export const BUILTIN_SIGNS: readonly SignDefinition[] = [
  { label: 'HELLO', cue: 'Open palm, fingers spread apart', defaultPhrase: 'Hello.' },
  { label: 'WAIT', cue: 'Flat palm, fingers pressed together', defaultPhrase: 'One moment, please.' },
  { label: 'OK', cue: 'Thumb and index tips touching, other 3 fingers open', defaultPhrase: 'Okay.' },
  { label: 'YES', cue: 'Thumbs up (other 4 fingers curled)', defaultPhrase: 'Yes.' },
  { label: 'NO', cue: 'Closed fist (all fingers & thumb curled)', defaultPhrase: 'No.' },
  { label: 'GOOD', cue: 'Index and middle open (V / peace)', defaultPhrase: 'That looks good.' },
  { label: 'YOU', cue: 'Index finger only (thumb curled)', defaultPhrase: 'You.' },
  { label: 'QUESTION', cue: 'L-shape (thumb and index open, others curled)', defaultPhrase: 'I have a quick question.' },
  { label: 'HELP', cue: 'Pinky open (or pinky + thumb), middle fingers curled', defaultPhrase: 'Could you clarify that?' },
  { label: 'TIMELINE', cue: 'Index, middle, and ring open (pinky curled)', defaultPhrase: 'Let us check the timeline.' },
];

export interface SignTemplate {
  pattern: readonly string[];
  sentence: string;
}

// Original SignLingua 2-gesture templates + workplace meeting templates.
export const SIGN_TEMPLATES: readonly SignTemplate[] = [
  { pattern: ['HELLO', 'YOU'], sentence: 'Hello, how are you?' },
  { pattern: ['YOU', 'HELP'], sentence: 'Do you need help?' },
  { pattern: ['HELP', 'YOU'], sentence: 'Can I help you?' },
  { pattern: ['GOOD', 'OK'], sentence: 'Everything is good.' },
  { pattern: ['NO', 'HELP'], sentence: "I don't need help." },
  { pattern: ['YES', 'HELP'], sentence: 'Yes, I need help.' },
  { pattern: ['YOU', 'GOOD'], sentence: 'You are good.' },
  { pattern: ['HELLO', 'WAIT'], sentence: 'Hello, please give me a moment.' },
  { pattern: ['OK', 'WAIT'], sentence: 'Okay, give me one moment.' },
  { pattern: ['YES', 'TIMELINE'], sentence: 'Yes, the timeline works for me.' },
  { pattern: ['GOOD', 'TIMELINE'], sentence: 'The timeline looks good.' },
  { pattern: ['QUESTION', 'TIMELINE'], sentence: 'Can we review the timeline?' },
  { pattern: ['NO', 'TIMELINE'], sentence: 'We need to adjust the timeline.' },
  { pattern: ['QUESTION', 'HELP'], sentence: 'Could you help explain that?' },
];

export interface CustomSign {
  label: string;
  samples: HandTrace[];
}

export interface SignPrediction {
  label: string;
  source: 'builtin' | 'custom';
  confidence: number;
}

export interface SignEvalSummary {
  total: number;
  correct: number;
  wrong: number;
  accuracy: number | null;
  display: string;
  perLabel: Record<string, { total: number; correct: number }>;
}

const FINGER_JOINTS: ReadonlyArray<[number, number, number]> = [
  [8, 6, 5],   // index tip, pip, mcp
  [12, 10, 9], // middle
  [16, 14, 13], // ring
  [20, 18, 17], // pinky
];

function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function getPt(norm: readonly number[], i: number): Vec3 {
  const o = i * 3;
  return [norm[o] ?? 0, norm[o + 1] ?? 0, norm[o + 2] ?? 0];
}

/** Convert 63 rig/landmark floats (21 xyz points) into wrist-centered, palm-scaled floats. */
export function normalizeRigHand(raw: readonly number[]): number[] | null {
  if (raw.length !== 63 || !raw.every(Number.isFinite)) return null;
  const wx = raw[0]!;
  const wy = raw[1]!;
  const wz = raw[2]!;
  const mx = raw[27]! - wx; // landmark 9 (middle MCP)
  const my = raw[28]! - wy;
  const mz = raw[29]! - wz;
  const palmLen = Math.hypot(mx, my, mz);
  if (!Number.isFinite(palmLen) || palmLen < 1e-4) return null;
  const out = new Array<number>(63);
  for (let i = 0; i < 21; i += 1) {
    const o = i * 3;
    out[o] = (raw[o]! - wx) / palmLen;
    out[o + 1] = (raw[o + 1]! - wy) / palmLen;
    out[o + 2] = (raw[o + 2]! - wz) / palmLen;
  }
  return out;
}

/** Rotation- and scale-invariant finger extension check using distance to wrist. */
function isFingerExtended(norm: readonly number[], tipIdx: number, pipIdx: number, mcpIdx: number): boolean {
  const wrist = getPt(norm, 0);
  const tipD = dist3(getPt(norm, tipIdx), wrist);
  const pipD = dist3(getPt(norm, pipIdx), wrist);
  const mcpD = dist3(getPt(norm, mcpIdx), wrist);
  return tipD > pipD * 1.09 && tipD > mcpD * 1.28;
}

function isThumbExtended(norm: readonly number[]): boolean {
  const thumbTip = getPt(norm, 4);
  const thumbIp = getPt(norm, 3);
  const thumbMcp = getPt(norm, 2);
  const indexMcp = getPt(norm, 5);
  const pinkyMcp = getPt(norm, 17);
  const tipToPinky = dist3(thumbTip, pinkyMcp);
  const ipToPinky = dist3(thumbIp, pinkyMcp);
  const mcpToPinky = dist3(thumbMcp, pinkyMcp);
  const tipToIndex = dist3(thumbTip, indexMcp);
  return tipToPinky > ipToPinky * 1.12 && tipToPinky > mcpToPinky * 1.18 && tipToIndex > 0.48;
}

/** Zero-shot palm-normalized classifier upgraded from SignLingua (tilt-robust, fixed Yes/No order). */
export function classifyBuiltinHand(raw: readonly number[]): SignPrediction | null {
  const norm = normalizeRigHand(raw);
  if (!norm) return null;

  const [indexOpen, middleOpen, ringOpen, pinkyOpen] = FINGER_JOINTS.map(([tip, pip, mcp]) =>
    isFingerExtended(norm, tip, pip, mcp),
  ) as [boolean, boolean, boolean, boolean];
  const thumbOpen = isThumbExtended(norm);
  const okDist = dist3(getPt(norm, 8), getPt(norm, 4));
  const fingerSpread = dist3(getPt(norm, 8), getPt(norm, 20));
  const fourOpen = indexOpen && middleOpen && ringOpen && pinkyOpen;

  // 1. OK pinch (thumb+index close, remaining 3 fingers extended)
  if (okDist < 0.45 && middleOpen && ringOpen && pinkyOpen) {
    return { label: 'OK', source: 'builtin', confidence: 0.9 };
  }
  // 2. HELP (pinky extended, inner 3 fingers curled; thumb optional)
  if (!indexOpen && !middleOpen && !ringOpen && pinkyOpen) {
    return { label: 'HELP', source: 'builtin', confidence: 0.86 };
  }
  // 3. TIMELINE (index + middle + ring extended, pinky curled)
  if (indexOpen && middleOpen && ringOpen && !pinkyOpen) {
    return { label: 'TIMELINE', source: 'builtin', confidence: 0.84 };
  }
  // 4. GOOD / V (index + middle extended, ring + pinky curled)
  if (indexOpen && middleOpen && !ringOpen && !pinkyOpen) {
    return { label: 'GOOD', source: 'builtin', confidence: 0.88 };
  }
  // 5. QUESTION (L-shape: index + thumb extended, others curled)
  if (indexOpen && thumbOpen && !middleOpen && !ringOpen && !pinkyOpen) {
    return { label: 'QUESTION', source: 'builtin', confidence: 0.84 };
  }
  // 6. YOU (index only, thumb curled)
  if (indexOpen && !thumbOpen && !middleOpen && !ringOpen && !pinkyOpen) {
    return { label: 'YOU', source: 'builtin', confidence: 0.86 };
  }
  // 7. YES (thumbs-up — MUST come before NO so closed-4-finger thumb-up is reachable!)
  if (thumbOpen && !indexOpen && !middleOpen && !ringOpen && !pinkyOpen) {
    return { label: 'YES', source: 'builtin', confidence: 0.88 };
  }
  // 8. NO (closed fist — all 5 curled)
  if (!thumbOpen && !indexOpen && !middleOpen && !ringOpen && !pinkyOpen) {
    return { label: 'NO', source: 'builtin', confidence: 0.85 };
  }
  // 9. HELLO vs WAIT (both have 4 fingers open; spread separates them)
  if (fourOpen) {
    if (fingerSpread >= 1.15) return { label: 'HELLO', source: 'builtin', confidence: 0.84 };
    if (fingerSpread <= 0.92) return { label: 'WAIT', source: 'builtin', confidence: 0.8 };
    // Ambiguous mid-spread zone abstains rather than guessing.
    return null;
  }
  return null;
}

function frameDistance(a: readonly number[], b: readonly number[]): number {
  let sum = 0;
  if (a.length !== b.length) return Infinity;
  const n = a.length;
  if (!n) return Infinity;
  for (let i = 0; i < n; i += 1) {
    const d = a[i]! - b[i]!;
    sum += d * d;
  }
  return Math.sqrt(sum / (n / 3));
}

/** Normalized Dynamic Time Warping distance across two hand landmark traces. */
export function handTraceDistance(a: HandTrace, b: HandTrace): number {
  if (!a.length || !b.length) return Infinity;
  if (Math.max(a.length, b.length) > 4 * Math.min(a.length, b.length)) return Infinity;
  const prev = new Float64Array(b.length + 1).fill(Infinity);
  prev[0] = 0;
  for (let i = 0; i < a.length; i += 1) {
    const curr = new Float64Array(b.length + 1).fill(Infinity);
    const frameA = a[i]!;
    for (let j = 0; j < b.length; j += 1) {
      const cost = frameDistance(frameA, b[j]!);
      const best = Math.min(prev[j]!, prev[j + 1]!, curr[j]!);
      curr[j + 1] = cost + best;
    }
    prev.set(curr);
  }
  return prev[b.length]! / (a.length + b.length);
}

/** Match a recent normalized hand trace against user-recorded custom signs with abstention. */
export function matchCustomSign(
  trace: HandTrace,
  customSigns: readonly CustomSign[],
  maxDistance = 0.28,
  minMargin = 0.03,
): SignPrediction | null {
  if (trace.length < 3 || !customSigns.length) return null;
  const scored: Array<{ label: string; dist: number }> = [];
  for (const sign of customSigns) {
    let best = Infinity;
    for (const sample of sign.samples) {
      const d = handTraceDistance(trace, sample);
      if (d < best) best = d;
    }
    if (Number.isFinite(best)) scored.push({ label: sign.label, dist: best });
  }
  if (!scored.length) return null;
  scored.sort((x, y) => x.dist - y.dist);
  const top = scored[0]!;
  if (top.dist > maxDistance) return null;
  const second = scored[1];
  if (second && second.dist - top.dist < minMargin) return null;
  const confidence = Math.max(0.55, Math.min(0.98, 1 - top.dist / (maxDistance * 1.6)));
  return { label: top.label, source: 'custom', confidence: Math.round(confidence * 100) / 100 };
}

/** Debounce repeated frame predictions into clean gloss events (matches Python GlossBuffer rules). */
export class SignDebounce {
  private candidate: string | null = null;
  private streak = 0;
  private lastLabel: string | null = null;
  private lastAt = -1e9;
  private lastFrame = -Infinity;
  private since = 0;
  private releasedAt: number | null = null;
  private held = false;
  public glosses: string[] = [];

  constructor(
    public readonly minConfidence = 0.72,
    public readonly minConsecutive = 4,
    public readonly cooldownMs = 1100,
    public readonly maxGlosses = 12,
  ) {}

  push(pred: SignPrediction | null, nowMs: number): string | null {
    if (!Number.isFinite(nowMs) || nowMs <= this.lastFrame) return null;
    if (nowMs - this.lastFrame > 450) this.resetDetection();
    this.lastFrame = nowMs;
    if (!pred || !Number.isFinite(pred.confidence) || pred.confidence < this.minConfidence) {
      this.candidate = null;
      this.streak = 0;
      this.releasedAt ??= nowMs;
      if (nowMs - this.releasedAt >= 250) this.held = false;
      return null;
    }
    this.releasedAt = null;
    if (pred.label === this.lastLabel && (this.held || nowMs - this.lastAt < this.cooldownMs)) {
      this.candidate = null;
      this.streak = 0;
      return null;
    }
    if (pred.label === this.candidate) {
      this.streak += 1;
    } else {
      this.candidate = pred.label;
      this.streak = 1;
      this.since = nowMs;
    }
    if (this.streak >= this.minConsecutive && nowMs - this.since >= Math.min(225, (this.minConsecutive - 1) * 90)) {
      if (this.glosses.length >= this.maxGlosses) return null;
      this.held = true;
      this.lastLabel = pred.label;
      this.lastAt = nowMs;
      this.candidate = null;
      this.streak = 0;
      this.glosses = [...this.glosses, pred.label];
      return pred.label;
    }
    return null;
  }

  resetDetection(): void {
    this.candidate = null;
    this.streak = 0;
    this.lastLabel = null;
    this.lastAt = -1e9;
    this.lastFrame = -Infinity;
    this.held = false;
    this.releasedAt = null;
  }

  clear(): void {
    this.resetDetection();
    this.glosses = [];
  }
}

/** Turn confirmed glosses into a natural English draft sentence (never auto-spoken). */
export function glossesToSentence(glosses: readonly string[]): string {
  const clean = glosses.map((g) => g.trim().toUpperCase()).filter(Boolean);
  if (!clean.length) return '';
  if (clean.length >= 2) {
    const tail = clean.slice(-2);
    const pair = SIGN_TEMPLATES.find((t) => t.pattern[0] === tail[0] && t.pattern[1] === tail[1]);
    if (pair) {
      if (clean.length === 2) return pair.sentence;
      const prefix = clean.slice(0, -2).map((w) => w.toLowerCase().replace(/_/g, ' ')).join(' ');
      return `${prefix[0]!.toUpperCase()}${prefix.slice(1)}. ${pair.sentence}`;
    }
  }
  if (clean.length === 1) {
    const match = BUILTIN_SIGNS.find((s) => s.label === clean[0]);
    if (match) return match.defaultPhrase;
    const single = clean[0]!.toLowerCase().replace(/_/g, ' ');
    return `${single[0]!.toUpperCase()}${single.slice(1)}.`;
  }
  const joined = clean.map((w) => w.toLowerCase().replace(/_/g, ' ')).join(' ');
  return `${joined[0]!.toUpperCase()}${joined.slice(1)}.`;
}

/** Honest local session accuracy tracker (e.g. "4 / 5 correct · 80%"). */
export class SignEvalTracker {
  private total = 0;
  private correct = 0;
  private perLabel = new Map<string, { total: number; correct: number }>();

  record(predictedLabel: string, isCorrect: boolean): SignEvalSummary {
    const key = predictedLabel.trim().toUpperCase() || 'UNKNOWN';
    this.total += 1;
    if (isCorrect) this.correct += 1;
    const entry = this.perLabel.get(key) ?? { total: 0, correct: 0 };
    entry.total += 1;
    if (isCorrect) entry.correct += 1;
    this.perLabel.set(key, entry);
    return this.summary();
  }

  summary(): SignEvalSummary {
    const wrong = this.total - this.correct;
    const accuracy = this.total ? Math.round((this.correct / this.total) * 100) / 100 : null;
    const display = this.total
      ? `${this.correct} / ${this.total} correct (${Math.round((this.correct / this.total) * 100)}%)`
      : 'No labeled trials yet';
    const perLabel: Record<string, { total: number; correct: number }> = {};
    for (const [k, v] of this.perLabel.entries()) perLabel[k] = { ...v };
    return { total: this.total, correct: this.correct, wrong, accuracy, display, perLabel };
  }

  reset(): void {
    this.total = 0;
    this.correct = 0;
    this.perLabel.clear();
  }
}
