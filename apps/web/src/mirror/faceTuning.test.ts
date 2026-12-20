import { describe, expect, it } from 'vitest';
import { FACE_DETAIL_KEYS, isMotion, neutral, type FaceDetails, type Pose } from '@myturn/protocol';
import {
  CalibrationSession,
  computeRegionComparison,
  defaultTuning,
  referenceFace,
  tunePose,
} from './faceTuning.js';

function capture(): Pose {
  const details = Object.fromEntries(FACE_DETAIL_KEYS.map(k => [k, 0])) as FaceDetails;
  Object.assign(details, { eyeBlinkLeft: .7, eyeLookOutRight: .55, jawOpen: .5, mouthSmileRight: .2, cheekPuff: .21 });
  return {
    face: { ...neutral, jaw:.5, smile:.3, yaw:-.22, lookX:.55, blinkLeft:.7 },
    details, hands:[Array(63).fill(.1)], handSides:['right'],
  };
}

describe('personal movement controls', () => {
  it('measures the usable range after baseline correction and keeps frozen or untouched controls', () => {
    const session = new CalibrationSession();
    session.start({ ...defaultTuning, head: 0, cheeks: 135, gaze: false, hands: false });
    const rest = capture();
    rest.details!.mouthSmileLeft = .6;
    rest.details!.mouthSmileRight = .25;
    for (let t = 0; t <= 2000; t += 100) session.push(rest, t);
    const express = capture();
    express.face.yaw = .32;
    express.details!.mouthSmileLeft = .94;
    express.details!.mouthSmileRight = .45;
    for (let t = 2100; t <= 4000; t += 100) session.push(express, t);
    const result = session.status().result!;
    expect(result.tuning).toMatchObject({ head: 0, cheeks: 135, gaze: false, hands: false });
    const tuned = tunePose(express, result.tuning, result.rest, false, result.noiseByRegion);
    expect(tuned.details!.mouthSmileLeft).toBeCloseTo(.72, 1);
    expect(tuned.details!.mouthSmileRight).toBeLessThan(.3);
    expect(tuned.face.yaw).toBe(0);
    expect(tuned.hands).toHaveLength(0);
  });

  it('rejects sustained one-sided drift, lost coefficients and invalid timestamps during rest', () => {
    const session = new CalibrationSession();
    session.start();
    for (let t = 0; t <= 2000; t += 100) {
      const sample = capture();
      sample.details!.browOuterUpLeft = t > 1000 ? .23 : 0;
      session.push(sample, t);
    }
    expect(session.status().phase).toBe('failed');
    session.start();
    session.push(capture(), 0);
    expect(session.push({face: neutral}, 80).phase).toBe('failed');
    session.start();
    expect(session.push(capture(), Number.NaN).phase).toBe('failed');
  });

  it('retains headroom when a signed control crosses its center during calibration', () => {
    const session = new CalibrationSession();
    session.start();
    const pose = capture();
    pose.face.yaw = -.82;
    for (let t = 0; t <= 2000; t += 100) session.push(pose, t);
    pose.face.yaw = .78;
    for (let t = 2100; t <= 4000; t += 100) session.push(pose, t);
    const result = session.status().result!;
    expect(tunePose(pose, result.tuning, result.rest, false, result.noiseByRegion).face.yaw).toBeCloseTo(.72);
  });

  it('preserves complete one-sided eyelid closure during personalized calibration', () => {
    const session = new CalibrationSession();
    session.start();
    const pose = capture();
    pose.face.blinkLeft = pose.details!.eyeBlinkLeft = .05;
    for (let t = 0; t <= 2000; t += 100) session.push(pose, t);
    pose.face.blinkLeft = pose.details!.eyeBlinkLeft = 1;
    for (let t = 2100; t <= 4000; t += 100) session.push(pose, t);
    const result = session.status().result!;
    const out = tunePose(pose, result.tuning, result.rest, false, result.noiseByRegion);
    expect(out.face).toMatchObject({ blinkLeft:1, blinkRight:0 });
  });

  it('scales selected areas and removes hidden hands and gaze from outgoing poses', () => {
    const input = capture();
    const output = tunePose(input, {...defaultTuning, head:0, gaze:false, hands:false, mouth:200}, null, false);
    expect(output.face).toMatchObject({ yaw:0, blinkLeft:.7, jaw:1, smile:.6, lookX:0 });
    expect(output.details).toMatchObject({ eyeLookOutRight:0, mouthSmileRight:.4, jawOpen:1, eyeBlinkLeft:.7 });
    expect(output.hands).toEqual([]);
    expect(output.handSides).toBeUndefined();
    expect(input).toEqual(capture());
    expect(isMotion({type:'MOTION', turnId:'turn', seq:1, pose:output})).toBe(true);
  });

  it('subtracts resting values while retaining head direction and bounding movement', () => {
    const first = capture();
    const second = capture();
    second.face.yaw = -.42;
    const rest = referenceFace([first,second]);
    expect(rest).not.toHaveProperty('hands');
    const current = capture();
    current.details!.mouthSmileRight = .6;
    current.face.pitch = -.9;
    const out = tunePose(current, {...defaultTuning, head:200}, rest, false);
    expect(out.face).toMatchObject({yaw:.2, pitch:-1, smile:0, blinkLeft:0});
    expect(out.details).toMatchObject({mouthSmileRight:.5, cheekPuff:0});
  });

  it('can hold a neutral expression without losing blinks, turns or gestures', () => {
    const out = tunePose(capture(),defaultTuning,null,true);
    expect(out.face).toMatchObject({jaw:0, smile:0, yaw:-.22, blinkLeft:.7});
    expect(out.details).toMatchObject({eyeBlinkLeft:.7, cheekPuff:0, mouthSmileRight:0});
    expect(out.hands.length).toBe(1);
    const legacy = tunePose({face:neutral,hands:[]}, defaultTuning, null, false);
    expect(legacy).not.toHaveProperty('details');
  });

  it('collects 2s stable rest then voluntary movement, tolerates blinks, rejects interruptions, preserves asymmetry, and avoids drift or clipping', () => {
    const session = new CalibrationSession();
    expect(session.start(defaultTuning).phase).toBe('rest');

    // Feed 2s of steady rest with subtle 1% jitter and a natural blink at t=800
    for (let t = 0; t <= 2000; t += 100) {
      const base = capture();
      base.face.yaw = 0.05 + ((t % 200 === 0) ? 0.01 : -0.01);
      base.face.blinkLeft = t === 800 ? 0.85 : 0.05;
      base.face.blinkRight = t === 800 ? 0.85 : 0.05;
      base.details!.eyeBlinkLeft = base.face.blinkLeft;
      base.details!.eyeBlinkRight = base.face.blinkRight;
      base.details!.browInnerUp = 0.12 + ((t % 200 === 0) ? 0.01 : -0.01);
      base.details!.mouthSmileLeft = 0.1;
      base.details!.mouthSmileRight = 0.1;
      session.push(base, t);
    }

    expect(session.status().phase).toBe('express');

    // Feed 2s of subtle brow lift and strong asymmetric smile + head turn
    let done = session.status();
    for (let t = 2100; t <= 4100; t += 100) {
      const move = capture();
      move.face.yaw = t === 3000 ? 0.45 : 0.05;
      move.face.blinkLeft = 0.05;
      move.face.blinkRight = 0.05;
      move.details!.browInnerUp = t % 400 === 0 ? 0.28 : 0.12; // subtle +0.16 brow range
      move.details!.mouthSmileLeft = t % 400 === 0 ? 0.55 : 0.1;
      move.details!.mouthSmileRight = t % 400 === 0 ? 0.2 : 0.1;
      done = session.push(move, t);
    }

    expect(done.phase).toBe('done');
    const result = done.result!;
    // Median rest ignored the natural blink and noisy swing
    expect(result.rest.face.blinkLeft).toBeCloseTo(0.05, 2);
    expect(result.tuning.brows).toBeGreaterThanOrEqual(150);
    expect(result.tuning.brows).toBeLessThanOrEqual(200);

    // Resting drift remains < 5% even with amplified tuning
    const steadyRest = capture();
    steadyRest.face.yaw = 0.055;
    steadyRest.face.blinkLeft = 0.05;
    steadyRest.face.blinkRight = 0.05;
    steadyRest.details!.eyeBlinkLeft = 0.05;
    steadyRest.details!.eyeBlinkRight = 0.05;
    steadyRest.details!.browInnerUp = 0.125;
    steadyRest.details!.mouthSmileLeft = 0.105;
    steadyRest.details!.mouthSmileRight = 0.1;
    const tunedRest = tunePose(steadyRest, result.tuning, result.rest, false, result.noiseByRegion);
    expect(Math.abs(tunedRest.face.yaw)).toBeLessThan(0.05);
    expect(tunedRest.details!.browInnerUp).toBeLessThan(0.05);

    // Asymmetric subtle smile preserves L > R ratio and comfortable range does not clip at 1.0
    const asym = capture();
    asym.face.yaw = 0.05;
    asym.details!.mouthSmileLeft = 0.45;
    asym.details!.mouthSmileRight = 0.2;
    const tunedAsym = tunePose(asym, result.tuning, result.rest, false, result.noiseByRegion);
    expect(tunedAsym.details!.mouthSmileLeft).toBeGreaterThan(tunedAsym.details!.mouthSmileRight);
    expect(tunedAsym.details!.mouthSmileLeft).toBeLessThan(1);

    // Comparison reports independent raw input vs single-pass tuned output
    const comp = computeRegionComparison(
      asym,
      result.rest,
      { ...defaultTuning, brows: 0, mouth: 150 },
      false,
      result.noiseByRegion,
    );
    expect(comp!.mouth.output).toBeGreaterThan(comp!.mouth.input);

    // Interrupted calibration rejects and allows clean retry
    const retry = new CalibrationSession();
    retry.start();
    retry.push(capture(), 0);
    const interrupted = retry.push(null, 100);
    expect(interrupted.phase).toBe('failed');
    expect(retry.start().phase).toBe('rest');
  });
});
