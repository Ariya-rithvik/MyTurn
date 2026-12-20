const frameBudget = 1000 / 24;
const handDeadlineMs = 150;

type Stamp = { epoch: number; frameTimeMs: number; captureAtMs: number };

/** One worker request at a time. Only timings are kept here, never camera data. */
export class VisionSchedule {
  private fullInferMs = 0;
  private fullRequest: Stamp | null = null;
  private reusable: Stamp | null = null;
  private durations: number[] = [];
  private edge = 640;

  get maxEdge() { return this.edge; }

  invalidateHands() {
    this.fullRequest = this.reusable = null;
  }

  selectHands(enabled: boolean, paused: boolean, stamp: Stamp): 'skip' | 'run' | 'hold' {
    const previous = this.reusable;
    this.invalidateHands();
    if (!enabled) return 'skip';
    if (paused) return 'run';
    if (previous && previous.epoch === stamp.epoch && this.fullInferMs > 28) {
      const sourceAge = stamp.frameTimeMs - previous.frameTimeMs;
      const wallAge = stamp.captureAtMs - previous.captureAtMs;
      // A slow detector can already have used two frame budgets when
      // the result arrives. Permit one immediate face-only frame, but
      // never carry wrists through a stall or across the time limit.
      const maxHandAge = Math.min(handDeadlineMs, Math.max(2*frameBudget, this.fullInferMs + 16));
      if (sourceAge > 0 && sourceAge <= maxHandAge && wallAge > 0 && wallAge <= maxHandAge) return 'hold';
    }
    this.fullRequest = stamp;
    return 'run';
  }

  complete(elapsedMs: number, inferMs: number | undefined, hasFace: boolean) {
    if (this.fullRequest && hasFace) {
      // Held frames only run the face detector. Including those faster
      // samples in this estimate repeatedly turns hand throttling off.
      const cost = inferMs ?? elapsedMs;
      this.fullInferMs = this.fullInferMs ? 0.75 * this.fullInferMs + 0.25 * cost : cost;
      this.reusable = this.fullRequest;
    }
    this.fullRequest = null;

    // Average the entire capture-to-result path, including held frames.
    // Limit the impact of a single cold start and require sustained headroom
    // before restoring the larger input.
    const window = this.edge === 640 ? 8 : 24;
    this.durations.push(Math.min(3 * frameBudget, elapsedMs));
    if (this.durations.length < window) return;
    const mean = this.durations.reduce((sum, duration) => sum + duration, 0) / window;
    if (this.edge === 640 ? mean > 1.05 * frameBudget : mean < 0.75 * frameBudget) {
      this.edge = this.edge === 640 ? 480 : 640;
      this.durations.length = 0;
    } else this.durations.shift();
  }
}
