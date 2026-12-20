import { describe, expect, it } from 'vitest';
import { FACE_DETAIL_KEYS, neutral, type FaceDetails, mouthPoseToControls } from '@myturn/protocol';
import { portraitWeights } from './portrait.js';

function details(): FaceDetails {
  return Object.fromEntries(FACE_DETAIL_KEYS.map(key => [key, 0])) as FaceDetails;
}

describe('Studio portrait', () => {
  it('keeps a wink, one-sided grin, cheek lift, gaze and lip offset independent', () => {
    const controls = { ...neutral, blinkLeft: 1, lookX: -.15, lookY: .12 };
    const raw = {...details(), mouthSmileRight:.67, cheekSquintRight:.52, mouthLeft:.27, eyeWideLeft:.23};
    const w = portraitWeights(controls,raw,'rest','neutral',false);
    expect(w.eyeBlinkLeft).toBe(1);
    expect(w.eyeWideLeft).toBe(0);
    expect(w.eyeBlinkRight).toBe(0);
    expect(w.eyeLookInRight).toBeGreaterThan(0);
    expect(w.eyeLookUpRight).toBeGreaterThan(0);
    expect(w.mouthSmileRight).toBeGreaterThan(.5);
    expect(w.mouthSmileLeft).toBe(0);
    expect(w.cheekSquintRight).toBe(.52);
    expect(w.mouthLeft).toBe(.27);
  });
  it('avoids adding partial squint, down-gaze and lid closure into a false blink', () => {
    const raw = { ...details(), eyeSquintLeft: .34, eyeSquintRight: .34 };
    const w = portraitWeights({ ...neutral, blinkLeft:.26, blinkRight:1, lookY:-.4 }, raw,'rest','neutral',false);
    expect(w.eyeBlinkLeft + w.eyeSquintLeft + w.eyeLookDownLeft).toBeLessThan(.5);
    expect(w.eyeBlinkLeft).toBeGreaterThan(0);
    expect(w.eyeLookDownLeft).toBeGreaterThan(0);
    expect(w.eyeBlinkRight).toBe(1);
    expect(w.eyeSquintRight).toBe(0);
  });
  it('closes lips on a spoken consonant despite an open camera jaw, then restores the tracked pose', () => {
    const raw = {...details(),jawOpen:.56, mouthPucker:.45, browOuterUpLeft:.63};
    const closed = portraitWeights(neutral,raw,'closed','neutral',true);
    expect(closed.jawOpen).toBe(0);
    expect(closed.mouthPucker).toBe(0);
    expect(closed.browOuterUpLeft).toBe(.63);
    const tracked=portraitWeights(neutral,raw,'rest','neutral',false,closed);
    expect(tracked.jawOpen).toBeGreaterThan(.55);
    expect(tracked.mouthPucker).toBe(.45);
    expect(tracked.mouthPressRight).toBe(0);
  });
  it('separates vowel shapes and manual expressions even without camera data', () => {
    const result = (mouth:'open'|'rounded'|'wide'|'teeth') =>
      portraitWeights(mouthPoseToControls(mouth,'smiling'),undefined,mouth,'smiling',true);
    expect(result('open').jawOpen).toBeGreaterThan(result('teeth').jawOpen);
    expect(result('wide').mouthStretchLeft).toBeGreaterThan(result('rounded').mouthStretchLeft);
    expect(result('rounded').mouthFunnel).toBeGreaterThan(.4);
    expect(result('teeth').mouthUpperUpRight).toBeGreaterThan(.3);
    expect(result('wide').mouthSmileLeft).toBeGreaterThan(.4);
  });
});
