import type { Controls, FaceDetails } from '@myturn/protocol';

type Head = Pick<Controls, 'yaw' | 'pitch' | 'roll'>;
type Point = { x: number; y: number };

const clamp = (n: number) => Math.min(1, Math.max(0, n));
const control = (n: number) => Math.round(Math.min(1, Math.max(-1, n)) * 1000) / 1000 || 0;

// Decompose the column-major transform in the rig's YXZ order. Mirroring
// across X reverses yaw and roll, while pitch retains its original sign.
export function mirroredHead(m: readonly number[]): Head | null {
  const right = Math.hypot(m[0]!, m[1]!, m[2]!);
  const up = Math.hypot(m[4]!, m[5]!, m[6]!);
  const horizontal = Math.hypot(m[8]!, m[10]!);
  if (!Number.isFinite(right + up + horizontal + m[9]!) ||
      Math.min(right, up, horizontal) < 1e-6) return null;
  // Ratios cancel scale. asin(m[9]) would change pitch as the scale varies.
  return {
    yaw: -Math.atan2(m[8]!, m[10]!),
    pitch: -Math.atan2(m[9]!, horizontal),
    roll: -Math.atan2(m[1]! / right, m[5]! / up),
  };
}

function blink(score: number, points: readonly Point[], aspect: number,
               outer: number, inner: number, upper: number, lower: number): number {
  const a = points[outer]!, b = points[inner]!, top = points[upper]!, bottom = points[lower]!;
  const x = b.x - a.x;
  const y = (b.y - a.y) * aspect;
  const widthSquared = x * x + y * y;
  // Avoid exaggerating a small blink score from a cheek lift. Let a strong
  // blink close the avatar's eye even when the camera misses the peak.
  const model = clamp(score * (1 + 0.38 * clamp((score - 0.2) / 0.54)));
  if (widthSquared < 0.0001) return model;
  // Lid gap perpendicular to the eye corners, in eye widths. This ratio is
  // invariant to image roll and scale. Never infer a blink from geometry alone.
  const gap = Math.abs(x * (bottom.y - top.y) * aspect - y * (bottom.x - top.x)) / widthSquared;
  if (!Number.isFinite(gap)) return model;
  const corroboration = clamp((0.19 - gap) / 0.12) * clamp((score - 0.2) / 0.33);
  return Math.max(model, corroboration);
}

// No dead zone. Filter small changes using the capture interval, then bypass
// the filter entirely on a quick turn or saccade. Rendering interpolates too.
function follow(previous: number, next: number, dt: number, immediateAt: number) {
  const motion = clamp(Math.abs(next - previous) / immediateAt);
  return next + (previous - next) * (1 - motion) * Math.exp(-dt / 42);
}

export class TrackingFilter {
  private previous: Controls | null = null;
  private lastTime = -Infinity;
  private lastGaze = -Infinity;

  reset() {
    this.previous = null;
    this.lastTime = this.lastGaze = -Infinity;
  }

  update(head: Head, d: FaceDetails, points: readonly Point[], aspect: number, time: number): Controls {
    const dt = time - this.lastTime;
    const prev = this.previous;
    // Unflipped camera landmarks. The subject's left eye (outer corner 263)
    // appears on the left of the mirrored display. Preserve anatomical labels.
    const blinkLeft = blink(d.eyeBlinkLeft, points, aspect, 263, 362, 386, 374);
    const blinkRight = blink(d.eyeBlinkRight, points, aspect, 33, 133, 159, 145);
    const left = clamp((0.62 - blinkLeft) / 0.38);
    const right = clamp((0.62 - blinkRight) / 0.38);
    const weight = left + right;
    let lookX = 0, lookY = 0;
    if (weight > 0.2) {
      // A wink should not drag the other eye towards the closing lid.
      lookX = ((d.eyeLookInLeft - d.eyeLookOutLeft) * left
        + (d.eyeLookOutRight - d.eyeLookInRight) * right) * 1.44 / weight;
      lookY = ((d.eyeLookUpLeft - d.eyeLookDownLeft) * left
        + (d.eyeLookUpRight - d.eyeLookDownRight) * right) * 1.3 / weight;
      this.lastGaze = time;
    } else if (prev && time - this.lastGaze <= 150) {
      lookX = prev.lookX;
      lookY = prev.lookY;
    }

    const face: Controls = {
      yaw: prev ? follow(prev.yaw, head.yaw, dt, 0.04) : head.yaw,
      pitch: prev ? follow(prev.pitch, head.pitch, dt, 0.04) : head.pitch,
      roll: prev ? follow(prev.roll, head.roll, dt, 0.04) : head.roll,
      blinkLeft, blinkRight,
      lookX: prev ? follow(prev.lookX, lookX, dt, 0.12) : lookX,
      lookY: prev ? follow(prev.lookY, lookY, dt, 0.12) : lookY,
      smile: (d.mouthSmileLeft + d.mouthSmileRight) * 0.625,
      frown: (d.mouthFrownLeft + d.mouthFrownRight) * 0.7,
      jaw: d.jawOpen * 1.7,
      round: d.mouthPucker + d.mouthFunnel,
      brows: d.browInnerUp + (d.browOuterUpLeft + d.browOuterUpRight - d.browDownLeft - d.browDownRight) / 2,
    };
    // Retain unrounded values for the next sample so slow movement accumulates.
    this.previous = face;
    this.lastTime = time;
    return {
      yaw: control(face.yaw), pitch: control(face.pitch), roll: control(face.roll),
      blinkLeft: control(blinkLeft), blinkRight: control(blinkRight),
      lookX: control(face.lookX), lookY: control(face.lookY),
      smile: control(face.smile), frown: control(face.frown), jaw: control(face.jaw),
      round: control(face.round), brows: control(face.brows),
    };
  }
}
