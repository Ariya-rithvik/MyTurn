import { FACE_DETAIL_KEYS, neutral, type FaceDetails } from '@myturn/protocol';
import { Euler, Matrix4, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { defaultTuning, referenceFace, tunePose } from './faceTuning.js';
import { mirroredHead, TrackingFilter } from './trackingFilter.js';

const details = (changes: Partial<FaceDetails> = {}) =>
  Object.assign(Object.fromEntries(FACE_DETAIL_KEYS.map(key => [key, 0])), changes) as FaceDetails;

// Construct a left eye at x=.7 in an unflipped image. Rotate in pixel space
// before converting to the camera's normalized coordinates.
function eye(gap: number, roll = 0, aspect = 1) {
  const points = Array.from({ length: 478 }, () => ({ x: 0, y: 0 }));
  const point = (x: number, y: number) => ({
    x: 0.7 + 0.1 * (x * Math.cos(roll) - y * Math.sin(roll)),
    y: 0.4 + 0.1 * (x * Math.sin(roll) + y * Math.cos(roll)) / aspect,
  });
  points[263] = point(0.5, 0);
  points[362] = point(-0.5, 0);
  points[386] = point(0, -gap / 2);
  points[374] = point(0, gap / 2);
  return points;
}

describe('mirrored head and eye tracking', () => {
  it('recovers YXZ with reflected yaw and roll regardless of scale or translation', () => {
    const matrix = new Matrix4().makeRotationFromEuler(new Euler(-0.34, 0.47, -0.29, 'YXZ'))
      .scale(new Vector3(0.87, 1.23, 1.4)).setPosition(1, 0.7, -45);
    const head = mirroredHead(matrix.elements)!;
    expect(head.yaw).toBeCloseTo(-0.47, 6);
    expect(head.pitch).toBeCloseTo(-0.34, 6);
    expect(head.roll).toBeCloseTo(0.29, 6);
    expect(mirroredHead([])).toBeNull();
    expect(mirroredHead(Array(16).fill(0))).toBeNull();
  });

  it('keeps eyelid sides independent and corroborates short blinks across head rolls and aspect ratios', () => {
    const filter = new TrackingFilter();
    const d = details({ eyeBlinkLeft: 0.54, eyeBlinkRight: 0.08 });
    const open = eye(0.3);
    expect(filter.update(neutral, details(), eye(0.01), 1, 0).blinkLeft).toBe(0);
    for (const [time, aspect, angle] of [[16, 0.56, 0.43], [33, 1.78, -0.38]] as const) {
      const face = filter.update(neutral, d, eye(0.05, angle, aspect), aspect, time);
      expect(face.blinkLeft).toBe(1);
      expect(face.blinkRight).toBe(0.08);
    }
    expect(filter.update(neutral, details({ eyeBlinkRight: 0.9 }), open, 1, 49))
      .toMatchObject({ blinkLeft: 0, blinkRight: 1 });
    expect(d.eyeBlinkLeft).toBe(0.54);
  });

  it('uses the visible eye during a wink and rejects blink-induced gaze jumps', () => {
    const filter = new TrackingFilter();
    const open = eye(0.3);
    const gaze = details({ eyeLookInLeft: 0.45, eyeLookOutRight: 0.45, eyeLookUpRight: 0.4, eyeLookUpLeft: 0.4 });
    const wink = { ...gaze, eyeBlinkLeft: 0.96, eyeLookInLeft: 0, eyeLookOutLeft: 1, eyeLookDownLeft: 1 };
    const closed = { ...wink, eyeBlinkRight: 0.95, eyeLookInRight: 1 };
    const initial = filter.update(neutral, gaze, open, 1, 0);
    expect(initial).toMatchObject({ lookX: 0.648, lookY: 0.52 });
    expect(filter.update(neutral, wink, open, 1, 33)).toMatchObject({ lookX: 0.648, lookY: 0.52 });
    expect(filter.update(neutral, closed, open, 1, 100)).toMatchObject({ lookX: 0.648, lookY: 0.52 });
    expect(filter.update(neutral, closed, open, 1, 230)).toMatchObject({ lookX: 0, lookY: 0 });
    expect(filter.update(neutral, details({ eyeLookOutLeft: 0.5, eyeLookInRight: 0.5 }), open, 1, 246).lookX)
      .toBe(-0.72);
  });

  it('damps jitter without losing small calibrated motion or delaying a rapid turn', () => {
    const filter = new TrackingFilter();
    const open = eye(0.3);
    const d = details({ jawOpen: 0.003 });
    const sample = (roll: number, time: number) => filter.update({ ...neutral, roll }, d, open, 1, time);
    const rest = referenceFace([{ face: sample(0.22, 0) }]);
    const jitter = sample(0.226, 16);
    expect(jitter.roll).toBeGreaterThan(0.22);
    expect(jitter.roll).toBeLessThan(0.226);
    expect(jitter.jaw).toBe(0.005);
    const held = sample(0.226, 150);
    const tuned = tunePose({ face: held, hands: [] }, defaultTuning, rest, false);
    expect(tuned.face.roll).toBeCloseTo(0.006, 3);
    expect(sample(-0.4, 166).roll).toBe(-0.4);
    filter.reset();
    expect(sample(-0.396, 170).roll).toBe(-0.396);
  });
});
