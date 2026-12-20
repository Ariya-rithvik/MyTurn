import { describe, expect, it } from 'vitest';
import { VisionSchedule } from './visionSchedule.js';

const stamp = (captureAtMs: number, frameTimeMs = captureAtMs, epoch = 1) =>
  ({ epoch, frameTimeMs, captureAtMs });

describe('vision frame scheduling', () => {
  it('keeps fast hands live and bases alternating holds on full inferences only', () => {
    for (const fullCost of [20, 40]) {
      const schedule = new VisionSchedule();
      const modes = [];
      for (let i = 0; i < 6; i++) {
        const mode = schedule.selectHands(true, false, stamp(i * 42));
        modes.push(mode);
        const cost = mode === 'hold' ? 12 : fullCost;
        schedule.complete(cost + 1, cost, true);
      }
      expect(modes).toEqual(fullCost === 20
        ? Array(6).fill('run') : ['run', 'hold', 'run', 'hold', 'run', 'hold']);
    }
  });

  it('reduces resolution under mixed sustained load and restores it only with stable headroom', () => {
    const schedule = new VisionSchedule();
    for (let i = 0; i < 8; i++) {
      expect(schedule.maxEdge).toBe(640);
      const mode = schedule.selectHands(true, false, stamp(i * 55));
      const cost = mode === 'run' ? 65 : 26;
      schedule.complete(cost, cost - 1, true);
    }
    expect(schedule.maxEdge).toBe(480);
    for (let i = 0; i < 24; i++) {
      expect(schedule.maxEdge).toBe(480);
      schedule.complete(27, 25, true);
    }
    expect(schedule.maxEdge).toBe(640);
    schedule.complete(1100, 20, true);
    for (let i = 0; i < 10; i++) schedule.complete(25, 20, true);
    expect(schedule.maxEdge).toBe(640);
  });

  it('never reuses stale hands after a seek, rewind, pause, stall or fast playback jump', () => {
    for (const next of [stamp(125, 125, 2), stamp(130, 90), stamp(130, 100), stamp(205, 130), stamp(130, 205)]) {
      const schedule = new VisionSchedule();
      schedule.selectHands(true, false, stamp(100));
      schedule.complete(40, 35, true);
      expect(schedule.selectHands(true, false, next)).toBe('run');
    }
    const schedule = new VisionSchedule();
    schedule.selectHands(true, false, stamp(100));
    schedule.complete(44, 40, true);
    expect(schedule.selectHands(true, true, stamp(145))).toBe('run');
    schedule.complete(45, 40, true);
    expect(schedule.selectHands(true, false, stamp(190))).toBe('run');
    schedule.complete(45, 40, true);
    schedule.invalidateHands();
    expect(schedule.selectHands(true, false, stamp(235))).toBe('run');
  });

  it('allows one face-only update after slow hand inference but never after a stall', () => {
    for (const [cost, delay, mode] of [[124, 128, 'hold'], [124, 149, 'run'], [156, 158, 'run']] as const) {
      const schedule = new VisionSchedule();
      schedule.selectHands(true, false, stamp(0));
      schedule.complete(cost + 1, cost, true);
      expect(schedule.selectHands(true, false, stamp(delay))).toBe(mode);
    }
  });

  it('requires a successful new sample after disable, loss of face or a cancelled capture', () => {
    const schedule = new VisionSchedule();
    schedule.selectHands(true, false, stamp(0));
    schedule.complete(38, 34, true);
    expect(schedule.selectHands(false, false, stamp(40))).toBe('skip');
    schedule.complete(15, 12, true);
    expect(schedule.selectHands(true, false, stamp(60))).toBe('run');
    schedule.complete(15, 12, false);
    expect(schedule.selectHands(true, false, stamp(80))).toBe('run');
    expect(schedule.selectHands(true, false, stamp(100))).toBe('run');
    schedule.complete(38, 34, true);
    expect(schedule.selectHands(true, false, stamp(140))).toBe('hold');
  });
});
