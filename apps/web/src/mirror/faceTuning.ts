import { FACE_DETAIL_KEYS, neutral, type Controls, type FaceDetailKey, type FaceDetails, type Pose } from '@myturn/protocol';

export const defaultTuning = {
  head: 100, eyes: 100, brows: 100, cheeks: 100, mouth: 100, gaze: true, hands: true,
};
export type Tuning = typeof defaultTuning;
export type FaceRegion = Exclude<keyof Tuning, 'hands' | 'gaze'>;
export type ReferenceFace = Pick<Pose, 'face' | 'details'>;

export type CalibrationPhase = 'idle' | 'rest' | 'express' | 'done' | 'failed';

export interface CalibrationRegionStats {
  noise: number;
  usableRange: number;
  recommendedGain: number;
}

export interface CalibrationResult {
  rest: ReferenceFace;
  tuning: Tuning;
  stats: Record<FaceRegion, CalibrationRegionStats>;
  noiseByRegion: Record<FaceRegion, number>;
}

export interface CalibrationProgress {
  phase: CalibrationPhase;
  message: string;
  progress: number;
  result: CalibrationResult | null;
}

export const CALIBRATION_REST_MS = 2_000;
export const CALIBRATION_EXPRESS_MS = 2_000;
const CALIBRATION_MAX_GAP_MS = 650;
const CALIBRATION_MIN_SAMPLES = 5;
const ALL_REGIONS: readonly FaceRegion[] = ['head', 'eyes', 'brows', 'cheeks', 'mouth'];

const controls = Object.keys(neutral) as (keyof Controls)[];
const region: Record<keyof Controls, FaceRegion> = {
  yaw: 'head', pitch: 'head', roll: 'head', blinkLeft: 'eyes', blinkRight: 'eyes',
  lookX: 'eyes', lookY: 'eyes', brows: 'brows', smile: 'mouth', frown: 'mouth', round: 'mouth', jaw: 'mouth',
};

function detailRegion(key: FaceDetailKey): FaceRegion {
  if (key.startsWith('eye')) return 'eyes';
  if (key.startsWith('brow')) return 'brows';
  if (key.startsWith('cheek') || key.startsWith('nose')) return 'cheeks';
  return 'mouth';
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = clamp01(p) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! * (1 - (pos - lo)) + sorted[hi]! * (pos - lo);
}

// A reference contains control values only. Never retain camera pixels, coordinates or hands.
export function referenceFace(samples: ReferenceFace[]): ReferenceFace {
  if (!samples.length) throw new Error('A resting face needs samples.');
  const face = { ...neutral };
  for (const k of controls) {
    face[k] = percentile(samples.map((s) => s.face[k]), 0.5);
  }
  const detailed = samples.filter((s) => s.details);
  if (!detailed.length) return { face };
  const details = {} as FaceDetails;
  for (const k of FACE_DETAIL_KEYS) {
    details[k] = percentile(detailed.map((s) => s.details![k]), 0.5);
  }
  return { face, details };
}

// Compute the movement before gain or display limits. Signed controls can
// legitimately travel farther than one unit from an off-center baseline.
function responseDelta(value: number, baseline: number, deadband: number, signed: boolean) {
  const delta = value - baseline;
  const clean = Math.sign(delta) * Math.max(0, Math.abs(delta) - deadband);
  return signed ? clean : Math.max(0, clean) / Math.max(.35, 1 - baseline);
}

function measureRegionMagnitudes(
  pose: ReferenceFace,
  baseline: ReferenceFace | null,
  response?: { noise: Record<FaceRegion, number>; gaze: boolean },
): Record<FaceRegion, number> {
  const out: Record<FaceRegion, number> = { head: 0, eyes: 0, brows: 0, cheeks: 0, mouth: 0 };
  function observe(r: FaceRegion, value: number, base: number, gaze: boolean, signed: boolean) {
    if (response && gaze && !response.gaze) return;
    const magnitude = response
      ? Math.abs(responseDelta(value, base, response.noise[r], signed))
      : clamp01(Math.abs(value - base));
    out[r] = Math.max(out[r], magnitude);
  }
  for (const key of controls) {
    const r = region[key];
    const gaze = key === 'lookX' || key === 'lookY';
    observe(r, pose.face[key], baseline?.face[key] ?? 0, gaze, r === 'head' || key === 'brows' || gaze);
  }
  if (pose.details) {
    for (const key of FACE_DETAIL_KEYS) {
      observe(detailRegion(key), pose.details[key], baseline?.details?.[key] ?? 0, key.startsWith('eyeLook'), false);
    }
  }
  return out;
}

function nonBlinkRegionDrift(a: ReferenceFace, b: ReferenceFace): number {
  // A one-sided brow raise or lip press can leave the averaged controls flat.
  // Natural blinks and small gaze changes may occur during a resting sample.
  const { head, brows, cheeks, mouth } = measureRegionMagnitudes(a, b);
  return Math.max(head, brows, cheeks, mouth);
}

export class CalibrationSession {
  private phase: CalibrationPhase = 'idle';
  private phaseStartMs: number | null = null;
  private lastSampleMs: number | null = null;
  private restSamples: ReferenceFace[] = [];
  private expressSamples: ReferenceFace[] = [];
  private provisionalRest: ReferenceFace | null = null;
  private completedResult: CalibrationResult | null = null;
  private baseTuning: Tuning = defaultTuning;

  start(baseTuning: Tuning = defaultTuning): CalibrationProgress {
    this.baseTuning = { ...baseTuning };
    this.phase = 'rest';
    this.phaseStartMs = null;
    this.lastSampleMs = null;
    this.restSamples = [];
    this.expressSamples = [];
    this.provisionalRest = null;
    this.completedResult = null;
    return this.status();
  }

  reset(): CalibrationProgress {
    this.phase = 'idle';
    this.phaseStartMs = null;
    this.lastSampleMs = null;
    this.restSamples = [];
    this.expressSamples = [];
    this.provisionalRest = null;
    this.completedResult = null;
    return this.status();
  }

  status(message?: string): CalibrationProgress {
    if (this.phase === 'rest') {
      const span = this.lastSampleMs !== null && this.phaseStartMs !== null
        ? Math.max(0, this.lastSampleMs - this.phaseStartMs)
        : 0;
      return {
        phase: 'rest',
        message: message ?? 'First, hold a comfortable resting face for 2 seconds.',
        progress: clamp01(span / CALIBRATION_REST_MS) * 0.5,
        result: null,
      };
    }
    if (this.phase === 'express') {
      const span = this.lastSampleMs !== null && this.phaseStartMs !== null
        ? Math.max(0, this.lastSampleMs - this.phaseStartMs)
        : 0;
      return {
        phase: 'express',
        message: message ?? 'Now move your brows, eyes, mouth or head comfortably for 2 seconds.',
        progress: 0.5 + clamp01(span / CALIBRATION_EXPRESS_MS) * 0.5,
        result: null,
      };
    }
    if (this.phase === 'done') {
      return {
        phase: 'done',
        message: message ?? 'Resting face set. Check the movement bars and adjust the gains as needed.',
        progress: 1,
        result: this.completedResult,
      };
    }
    if (this.phase === 'failed') {
      return {
        phase: 'failed',
        message: message ?? 'Calibration was interrupted. Keep one clear face in view and retry.',
        progress: 0,
        result: null,
      };
    }
    return {
      phase: 'idle',
      message: message ?? '',
      progress: 0,
      result: null,
    };
  }

  private fail(reason: string): CalibrationProgress {
    this.phase = 'failed';
    this.restSamples = [];
    this.expressSamples = [];
    this.provisionalRest = null;
    return this.status(reason);
  }

  private finishCalibration(): CalibrationProgress {
    const rest = this.provisionalRest ?? referenceFace(this.restSamples);
    const restDeviations = this.restSamples.map((s) => measureRegionMagnitudes(s, rest));
    const stats = {} as Record<FaceRegion, CalibrationRegionStats>;
    const noiseByRegion = {} as Record<FaceRegion, number>;
    const nextTuning = { ...this.baseTuning };
    const noise = {} as Record<FaceRegion, number>;
    for (const name of ALL_REGIONS) {
      noise[name] = percentile(restDeviations.map(d => d[name]), .75);
      noiseByRegion[name] = Math.min(.035, noise[name]);
    }

    // Calibrate in the same units the avatar receives. At a high resting
    // baseline a small raw increase can already span most of a channel.
    const response = { noise: noiseByRegion, gaze: this.baseTuning.gaze };
    const movements = this.expressSamples.map(sample => measureRegionMagnitudes(sample, rest, response));
    for (const regionName of ALL_REGIONS) {
      const values = movements.map(m => m[regionName]);
      const usableRange = percentile(values, .95);
      let recommendedGain = this.baseTuning[regionName];
      // Preserve disabled and unmeasured regions. Reserve room for peaks
      // above the comfortable range, including short one-sided gestures.
      if (recommendedGain > 0 && usableRange > Math.max(.06, noise[regionName] * 2)) {
        // A completed blink needs the full closing range. Attenuating it to
        // the smile target leaves the rendered eyes half-open.
        const target = regionName === 'eyes' ? 100 : 72;
        const ideal = Math.round(target / usableRange / 5) * 5;
        const cap = Math.floor(Math.max(95, target) / Math.max(...values) / 5) * 5;
        recommendedGain = Math.min(200, ideal, cap);
      }
      stats[regionName] = { noise: noise[regionName], usableRange, recommendedGain };
      nextTuning[regionName] = recommendedGain;
    }

    this.completedResult = { rest, tuning: nextTuning, stats, noiseByRegion };
    this.restSamples = [];
    this.expressSamples = [];
    this.provisionalRest = null;
    this.phase = 'done';
    return this.status();
  }

  push(pose: ReferenceFace | null, nowMs: number): CalibrationProgress {
    if (this.phase === 'idle' || this.phase === 'done' || this.phase === 'failed') {
      return this.status();
    }
    if (!pose || !Number.isFinite(nowMs) || controls.some(k => !Number.isFinite(pose.face[k]))
      || (pose.details && FACE_DETAIL_KEYS.some(k => !Number.isFinite(pose.details?.[k])))) {
      return this.fail('Calibration interrupted. Keep one clear face visible and retry.');
    }
    if (nowMs === this.lastSampleMs) return this.status();
    if (this.lastSampleMs !== null && (nowMs < this.lastSampleMs || nowMs - this.lastSampleMs > CALIBRATION_MAX_GAP_MS)) {
      return this.fail('Calibration interrupted by a pause or delay. Resume tracking and try again.');
    }

    const first = this.restSamples[0];
    if (first && Boolean(first.details) !== Boolean(pose.details)) {
      return this.fail('Calibration interrupted. Some face measurements were lost. Please retry.');
    }
    const cloned: ReferenceFace = {
      face: { ...pose.face },
      ...(pose.details ? { details: { ...pose.details } } : {}),
    };
    this.phaseStartMs ??= nowMs;
    this.lastSampleMs = nowMs;

    if (this.phase === 'rest') {
      if (this.restSamples.length > 0 && nonBlinkRegionDrift(cloned, this.restSamples[0]!) > 0.34) {
        return this.fail('Head or expression shifted too far during rest calibration — stay steady and retry.');
      }
      this.restSamples.push(cloned);
      if (nowMs - this.phaseStartMs >= CALIBRATION_REST_MS && this.restSamples.length >= CALIBRATION_MIN_SAMPLES) {
        const rest = referenceFace(this.restSamples);
        const spreads = this.restSamples.map((s) => nonBlinkRegionDrift(s, rest));
        if (percentile(spreads, 0.85) > 0.1) {
          return this.fail('Could not lock a steady resting baseline — relax gently and retry.');
        }
        this.provisionalRest = rest;
        this.phase = 'express';
        this.phaseStartMs = nowMs;
        this.expressSamples = [];
      }
      return this.status();
    }

    this.expressSamples.push(cloned);
    if (nowMs - this.phaseStartMs >= CALIBRATION_EXPRESS_MS && this.expressSamples.length >= CALIBRATION_MIN_SAMPLES) {
      return this.finishCalibration();
    }
    return this.status();
  }
}

export function tunePose(
  input: Pose,
  options: Tuning,
  rest: ReferenceFace | null,
  holdNeutral: boolean,
  noiseByRegion: Partial<Record<FaceRegion, number>> | null = null,
): Pose {
  function map(value: number, baseline: number, group: FaceRegion, signed = false, gaze = false) {
    if (gaze && !options.gaze) return 0;
    if (holdNeutral && group !== 'head' && group !== 'eyes') return 0;
    const adjusted = responseDelta(value, baseline, noiseByRegion?.[group] ?? 0, signed) * options[group] / 100;
    const rounded = Math.round(Math.max(signed ? -1 : 0, Math.min(1, adjusted)) * 1000) / 1000;
    return rounded === 0 ? 0 : rounded;
  }
  const face = { ...neutral };
  for (const key of controls) {
    const gaze = key === 'lookX' || key === 'lookY';
    const signed = region[key] === 'head' || key === 'brows' || gaze;
    face[key] = map(input.face[key], rest?.face[key] ?? 0, region[key], signed, gaze);
  }
  const pose: Pose = { face, hands: options.hands ? input.hands : [] };
  if (options.hands && input.handSides) pose.handSides = input.handSides;
  if (input.details) {
    const details = {} as FaceDetails;
    for (const key of FACE_DETAIL_KEYS) {
      const gaze = key.startsWith('eyeLook');
      details[key] = holdNeutral && !gaze && !key.startsWith('eyeBlink') ? 0
        : map(input.details[key], rest?.details?.[key] ?? 0, detailRegion(key), false, gaze);
    }
    pose.details = details;
  }
  return pose;
}

export function computeRegionComparison(
  rawInput: Pose | null,
  rest: ReferenceFace | null,
  tuning: Tuning,
  holdNeutral = false,
  noiseByRegion: Partial<Record<FaceRegion, number>> | null = null,
): Record<FaceRegion, { input: number; output: number }> | null {
  if (!rawInput) return null;
  const rawMag = measureRegionMagnitudes(rawInput, rest);
  const tunedPose = tunePose(rawInput, tuning, rest, holdNeutral, noiseByRegion);
  const outMag = measureRegionMagnitudes(tunedPose, null);
  return {
    head: { input: rawMag.head, output: outMag.head },
    eyes: { input: rawMag.eyes, output: outMag.eyes },
    brows: { input: rawMag.brows, output: outMag.brows },
    cheeks: { input: rawMag.cheeks, output: outMag.cheeks },
    mouth: { input: rawMag.mouth, output: outMag.mouth },
  };
}
