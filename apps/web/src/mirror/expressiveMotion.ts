import { neutral, type Pose } from '@myturn/protocol';
import type { TrialResponse } from './trialMetrics.js';

export type MotionSettings = {
  gain?: number;
  browGain?: number;
  smileGain?: number;
  speechGain?: number;
  browNoise?: number;
  smileNoise?: number;
};

export const defaults = { gain: 1.5, browGain: 2.6, smileGain: 2, speechGain: 1 };
const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));

// Apply a soft noise floor and progressively less extra gain as movement grows.
// The two sides are independent so a raised brow cannot lower the other one.
function express(input: number, gain: number, noise: number) {
  const floor = clamp(noise * 1.5, 0.003, 0.045);
  const magnitude = Math.abs(input);
  const filtered = (magnitude * magnitude) / (magnitude + floor);
  const g = clamp(gain, 0.4, 15);
  return Math.sign(input) * clamp((g * filtered) / (1 + Math.max(0, g - 1) * filtered));
}

export function faceMotion(pose: Pose | null, settings: MotionSettings) {
  const f = pose?.face ?? neutral;
  const d = pose?.details;
  const broad = settings.gain ?? defaults.gain;
  const bg = broad * (settings.browGain ?? defaults.browGain);
  const sg = broad * (settings.smileGain ?? defaults.smileGain);
  const browOffset = d ? (d.browOuterUpLeft - d.browDownLeft - (d.browOuterUpRight - d.browDownRight)) * 0.5 : 0;
  const smileOffset = d ? (d.mouthSmileLeft - d.mouthSmileRight - d.mouthFrownLeft + d.mouthFrownRight) * 0.5 : 0;
  const left = f.brows + browOffset;
  const right = f.brows - browOffset;
  const corner = f.smile - f.frown;
  const browL = express(left, bg, settings.browNoise ?? 0.003);
  const browR = express(right, bg, settings.browNoise ?? 0.003);
  const smileL = express(corner + smileOffset, sg, settings.smileNoise ?? 0.003);
  const smileR = express(corner - smileOffset, sg, settings.smileNoise ?? 0.003);
  // The camera's generic rig already scales jawOpen by 1.7. Do not
  // apply the brow/smile multiplier again or convert tracking noise to speech.
  return {
    browL,
    browR,
    smileL,
    smileR,
    browIn: clamp(Math.max(Math.abs(left), Math.abs(right))),
    smileIn: clamp(Math.abs(corner) + Math.abs(smileOffset)),
    jawIn: clamp(f.jaw),
    jaw: clamp((f.jaw - 0.022) * 0.48, 0, 0.46),
  };
}

export function speechJaw(raw: number, settings: MotionSettings) {
  return clamp(raw * (settings.speechGain ?? defaults.speechGain), 0, 0.45);
}

export function calibrateRegion(signal: TrialResponse | null, gain: number, current: number) {
  if (!signal || signal.change <= Math.max(0.008, signal.noise * 3)) return current;
  const effective = (signal.change ** 2) / (signal.change + clamp(signal.noise * 1.5, 0.003, 0.045));
  // Aim for roughly 45% of the expression range at the prompted movement.
  const proposed = (0.45 * (1 - effective)) / (0.55 * effective * gain);
  return Math.round(clamp(proposed, 1, 5) * 10) / 10;
}
