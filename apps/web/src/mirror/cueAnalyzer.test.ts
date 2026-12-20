import { describe, expect, it } from 'vitest';
import { FACE_DETAIL_KEYS, neutral, type FaceDetails, type MouthSignals, type Pose } from '@myturn/protocol';
import {
  CueTracker,
  detectObservableCues,
  rankRegionChanges,
  subtractBaselineSignals,
} from './cueAnalyzer.js';
import type { ReferenceFace } from './faceTuning.js';

function makePose(overrides: Partial<FaceDetails> = {}, faceOverrides: Partial<Pose['face']> = {}): Pose {
  const details = Object.fromEntries(FACE_DETAIL_KEYS.map((k) => [k, 0])) as FaceDetails;
  Object.assign(details, overrides);
  return {
    face: { ...neutral, ...faceOverrides },
    details,
    hands: [],
  };
}

describe('Observable facial and vocal cue analyzer', () => {
  it('retains clip playhead time across seeks and elapsed time for a live source', () => {
    const tracker = new CueTracker();
    const pose = makePose({ browInnerUp:.43 });
    expect(tracker.update(pose, null, null, 83_500, 'auto', 0).log[0]?.timeLabel).toBe('01:23');
    expect(tracker.update(pose, null, null, 19_000, 'auto', 0).log[0]?.timeLabel).toBe('00:19');
    tracker.reset();
    expect(tracker.update(pose, null, null, 83_500).log[0]?.timeLabel).toBe('00:00');
  });

  it('tracks one-sided presses and winks without mistaking lost coefficients for movement', () => {
    const oneSided = makePose({ mouthPressLeft: .37 }, { blinkRight: .63, lookX: .9 });
    expect(detectObservableCues(oneSided)).toMatchObject([{id:'lip-tighten', detail:'L 37% / R 0%'}]);
    expect(rankRegionChanges(oneSided)).toMatchObject({ eyes: .63, mouth: .37 });
    expect(rankRegionChanges({face: neutral, hands: []}, makePose({browInnerUp:.54})).brows).toBe(0);
    expect(rankRegionChanges(makePose({mouthRollUpper:.48})).mouth).toBe(.48);
  });

  it('preserves skipped 100 ms bins and starts a new focus hold after a tracking gap', () => {
    const tracker = new CueTracker();
    const gesture = makePose({browOuterUpRight:.56});
    tracker.update(gesture, null, null, 5);
    const next = tracker.update(gesture, null, null, 220);
    expect(next.history).toHaveLength(3);
    expect(next.history?.[1]).toEqual({ motion:null, audio:null });
    expect(tracker.update(gesture, null, null, 270).activeRegion).toBe('brows');
    expect(tracker.update(gesture, null, null, 2400).activeRegion).toBeNull();
    expect(tracker.update(gesture, null, null, 2450).activeRegion).toBeNull();
    expect(tracker.update(gesture, null, null, 2670).activeRegion).toBe('brows');
  });

  it('detects brow lifts, lip tightening, asymmetric smiles, gaze shifts, head turns, and vocal pauses', () => {
    const pose = makePose(
      {
        browInnerUp: 0.62,
        mouthPressLeft: 0.48,
        mouthPressRight: 0.44,
        mouthSmileLeft: 0.55,
        mouthSmileRight: 0.2,
      },
      { yaw: 0.35, lookX: 0.45 },
    );

    const cues = detectObservableCues(pose, null, {
      level: 0.1,
      speaking: false,
      pitchBand: 'silent',
      brightness: 0,
      pauseMs: 1600,
      emphasisCount: 0,
    });

    const ids = cues.map((c) => c.id);
    expect(ids).toContain('brow-lift');
    expect(ids).toContain('lip-tighten');
    expect(ids).toContain('smile-asym');
    expect(ids).toContain('gaze-shift');
    expect(ids).toContain('head-shift');
    expect(ids).toContain('vocal-pause');
  });

  it('subtracts resting baseline so normal resting expression does not trigger false cues', () => {
    const restingPose = makePose({ mouthSmileLeft: 0.4, mouthSmileRight: 0.4, browInnerUp: 0.3 });
    const rest: ReferenceFace = { face: restingPose.face, ...(restingPose.details ? { details: restingPose.details } : {}) };

    expect(detectObservableCues(restingPose, rest, null)).toEqual([]);

    const signals: MouthSignals = {
      jawOpen: 0.1,
      mouthClose: 0.1,
      mouthFunnel: 0,
      mouthPucker: 0,
      mouthSmile: 0.4,
      mouthFrown: 0,
      mouthStretch: 0,
      mouthPress: 0,
      mouthUpperUp: 0,
      mouthLowerDown: 0,
      browUp: 0.3,
      eyeWide: 0,
      cheekSquint: 0,
    };
    const zeroed = subtractBaselineSignals(signals, rest);
    expect(zeroed.mouthSmile).toBe(0);
  });

  it('reports the dominant gaze change from rest and only the head axes that moved', () => {
    const rest = makePose({}, { lookX: 0.7, lookY: 0.65 });
    const pose = makePose({}, { lookX: 0.7, lookY: 0.2, pitch: -0.25, roll: 0.3 });
    const cues = detectObservableCues(pose, rest);
    expect(cues.find(cue => cue.id === 'gaze-shift')?.detail).toBe('Down');
    expect(cues.find(cue => cue.id === 'head-shift')?.detail).toBe('-14° pitch · +17° tilt');
    pose.face.blinkLeft = 0.8;
    expect(detectObservableCues(pose, rest).some(cue => cue.id === 'gaze-shift')).toBe(false);
  });

  it('avoids reading tension from a closed mouth or claiming a pitch for unclear audio', () => {
    const cues = detectObservableCues(makePose({ mouthClose: 0.85 }), null, {
      level: 0.7, speaking: true, pitchBand: 'unclear', brightness: 0.6, pauseMs: 0, emphasisCount: 0,
    });
    expect(cues).toMatchObject([{ category: 'voice', label: 'High audio level', detail: '70%' }]);
  });

  it('estimates completed blinks over observed face time and logs rate-limited onsets', () => {
    const tracker = new CueTracker();
    const open = makePose({ browInnerUp: 0.4 }, { blinkLeft: 0.1, blinkRight: 0.1 });
    const closed = makePose({ browInnerUp: 0.4 }, { blinkLeft: 0.85, blinkRight: 0.82 });

    const s1 = tracker.update(open, null, null, 1000);
    expect(s1.log.length).toBe(1);
    expect(s1.log[0]?.label).toBe('Brow lift');

    tracker.update(closed, null, null, 1500);
    tracker.update(open, null, null, 1700);
    tracker.update(closed, null, null, 2500);
    tracker.update(open, null, null, 2650);
    for (let t = 3000; t < 16_000; t += 1000) {
      expect(tracker.update(open, null, null, t).blinkReady).toBe(false);
    }
    const s2 = tracker.update(open, null, null, 16_000);

    // Steady brow lift logs once on onset even after 15s
    expect(s2.log.filter((e) => e.label === 'Brow lift')).toHaveLength(1);
    expect(s2.blinkReady).toBe(true);
    expect(s2.blinkRatePerMin).toBe(8);

    // Relax and raise again after cooldown logs a fresh onset
    tracker.update(makePose({}), null, null, 17_000);
    const s3 = tracker.update(open, null, null, 18_500);
    expect(s3.log.filter((e) => e.label === 'Brow lift')).toHaveLength(2);

    tracker.clearLog();
    expect(tracker.update(open, null, null, 18_600).log).toEqual([]);
    tracker.update(makePose(), null, null, 18_700);
    expect(tracker.update(open, null, null, 18_800).log).toHaveLength(1);
  });

  it('ignores winks, long closures, a closed first frame and threshold jitter', () => {
    const tracker = new CueTracker();
    const sample = (time: number, left: number, right = left) =>
      tracker.update(makePose({}, { blinkLeft: left, blinkRight: right }), null, null, time);
    sample(0, 0.9);
    sample(120, 0.1);
    sample(400, 0.95, 0.1);
    sample(550, 0.1);
    sample(800, 0.9);
    sample(1700, 0.1);
    sample(2000, 0.9);
    sample(2020, 0.1);
    for (let t = 3000; t <= 14_000; t += 1000) sample(t, 0.1);
    expect(sample(15_000, 0.1)).toMatchObject({ blinkReady: true, blinkRatePerMin: 0 });
    sample(15_100, 0.8);
    sample(15_170, 0.5);
    sample(15_240, 0.8);
    expect(sample(15_310, 0.1).blinkRatePerMin).toBe(4);
    for (let t = 16_000; t <= 45_000; t += 1000) sample(t, 0.1);
    expect(sample(45_310, 0.1)).toMatchObject({ blinkReady: true, blinkRatePerMin: 0 });
  });

  it('starts a fresh face window after missing data and never counts voice-only time', () => {
    const tracker = new CueTracker();
    const open = makePose({ browInnerUp: 0.7 });
    tracker.update(null, null, null, 0);
    expect(tracker.update(open, null, null, 30_000).blinkReady).toBe(false);
    for (let t = 31_000; t <= 45_000; t += 1000) tracker.update(open, null, null, t);
    expect(tracker.update(open, null, null, 45_100).blinkReady).toBe(true);
    expect(tracker.update(open, null, null, 47_000).blinkReady).toBe(false);
    const missing = tracker.update(null, null, null, 47_100);
    expect(missing).toMatchObject({ activeCues: [], blinkReady: false, blinkRatePerMin: 0 });
    expect(tracker.update(open, null, null, 47_200).blinkReady).toBe(false);
    expect(tracker.update(null, null, null, 0).log).toEqual([]);
  });

  it('requires 250ms continuous lead and 800ms hold for auto focus, allows manual pin, and clears immediately on face loss', () => {
    const tracker = new CueTracker();
    const restPose = makePose();
    const browMove = makePose({ browInnerUp: 0.45 });
    const mouthMove = makePose({ jawOpen: 0.72, mouthSmileLeft: 0.65, mouthSmileRight: 0.65 });

    // Below 250ms lead: stays null
    expect(tracker.update(browMove, restPose, null, 1000, 'auto').activeRegion).toBeNull();
    expect(tracker.update(browMove, restPose, null, 1200, 'auto').activeRegion).toBeNull();
    // At 250ms continuous lead: promotes brows
    expect(tracker.update(browMove, restPose, null, 1250, 'auto').activeRegion).toBe('brows');

    // Challenger starts during 800ms hold: holds brows until both 800ms hold and 250ms lead pass
    expect(tracker.update(mouthMove, restPose, null, 1700, 'auto').activeRegion).toBe('brows');
    expect(tracker.update(mouthMove, restPose, null, 2000, 'auto').activeRegion).toBe('brows');
    expect(tracker.update(mouthMove, restPose, null, 2050, 'auto').activeRegion).toBe('mouth');

    // Manual pin overrides auto immediately when face is tracked
    expect(tracker.update(browMove, restPose, null, 2100, 'head').activeRegion).toBe('head');

    // Off clears immediately
    expect(tracker.update(browMove, restPose, null, 2200, 'off').activeRegion).toBeNull();

    // Face loss clears immediately even under manual pin
    expect(tracker.update(browMove, restPose, null, 2300, 'mouth').activeRegion).toBe('mouth');
    expect(tracker.update(null, restPose, null, 2400, 'mouth').activeRegion).toBeNull();

    const ranked = rankRegionChanges(makePose({}, { yaw: 0.35 }), restPose);
    expect(ranked.head).toBeGreaterThan(0.7);
  });

  it('bounds 10-second activity history to 100 bins and leaves gaps for unavailable inputs', () => {
    const tracker = new CueTracker();
    const smile = makePose({ mouthSmileLeft: 0.4, mouthSmileRight: 0.4 });
    const voice = { level: 0.45, speaking: true, pitchBand: 'mid' as const, brightness: 0.2, pauseMs: 0, emphasisCount: 0 };

    const s0 = tracker.update(smile, null, null, 0);
    expect(s0.history).toEqual([{ motion: 0.4, audio: null }]);

    // Missing >= 250ms creates null gap bins
    const s1 = tracker.update(smile, null, voice, 400);
    expect(s1.history).toHaveLength(5);
    expect(s1.history?.[1]).toEqual({ motion: null, audio: null });
    expect(s1.history?.[4]).toEqual({ motion: 0.4, audio: 0.45 });

    // Running past 10s keeps bounded 100-bin window, oldest first
    let lastSnapshot = s1;
    for (let t = 500; t <= 12_500; t += 100) {
      lastSnapshot = tracker.update(smile, null, voice, t);
    }
    expect(lastSnapshot.history).toHaveLength(100);

    // Seeking backwards resets history cleanly
    const rewound = tracker.update(smile, null, null, 200);
    expect(rewound.history).toHaveLength(1);
  });
});
