import type { HandLandmarkerResult } from '@mediapipe/tasks-vision';

// No second queue of camera images. Only the idle detector gets the current
// bitmap. The next face can be processed while it works on that image.
export type HandReference = { time: number; x: number; y: number; aspect: number; scale: number };
type HandResult = Pick<HandLandmarkerResult, 'landmarks' | 'handedness'>;
type Reply = { ready?: boolean; failed?: boolean; result?: HandResult };

export class HandStream<T> {
  private pending: HandReference | null = null;
  private last: { time: number; output: T } | null = null;
  private completion: Promise<void> | null = null;
  private release?: () => void;
  private deadline: ReturnType<typeof setTimeout> | undefined;
  failed = false;

  constructor(private worker: Worker, private map: (value: HandResult, ref: HandReference) => T) {
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      clearTimeout(this.deadline);
      if (!data.result || data.failed) return this.stop();
      const source = this.pending;
      this.completion = null;
      this.release?.();
      this.pending = null;
      if (source) this.last = { time: source.time, output: this.map(data.result, source) };
    };
    worker.onerror = e => { e.preventDefault(); this.stop(); };
    worker.onmessageerror = () => this.stop();
  }

  reset() {
    // An outstanding reply still releases the worker but must not repopulate
    // the next speaker's pose after tracking loss or disabled hand tracking.
    this.last = this.pending = null;
  }

  stop() {
    clearTimeout(this.deadline);
    this.worker.terminate();
    this.failed = true;
    this.completion = null;
    this.release?.();
    this.reset();
  }

  sample(frame: ImageBitmap, ref: HandReference): T | undefined {
    if (this.failed) return;
    if (!this.completion) {
      this.completion = new Promise<void>(resolve => { this.release = resolve; });
      this.pending = ref;
      try {
        this.worker.postMessage(frame, [frame]);
        this.deadline = setTimeout(() => this.stop(), 2000);
      } catch {
        this.stop();
      }
    }
    return this.current(ref.time);
  }

  // Normally the face continues immediately with a recent hand sample. With
  // two WebGL views open on a busy device the next result can miss that
  // window. Wait for fresh wrists rather than flicker between raised and
  // hidden hands. The watchdog releases both waits on detector failure.
  async follow(frame: ImageBitmap, ref: HandReference): Promise<T | undefined> {
    if (this.current(ref.time) === undefined && this.completion) await this.completion;
    const output = this.sample(frame, ref);
    if (output !== undefined || !this.completion) return output;
    await this.completion;
    return this.current(ref.time);
  }

  private current(time: number) {
    if (!this.last) return;
    const age = time - this.last.time;
    if (age >= 0 && age <= 240) return this.last.output;
    this.last = null;
  }
}

export function startHandStream<T>(map: (value: HandResult, ref: HandReference) => T) {
  return new Promise<HandStream<T> | null>(resolve => {
    let worker: Worker;
    try { worker = new Worker('/vision/tracker.js?hands'); }
    catch { return resolve(null); }
    const fail = () => {
      clearTimeout(timer);
      worker.terminate();
      resolve(null);
    };
    const timer = setTimeout(fail, 8000);
    worker.onerror = e => { e.preventDefault(); fail(); };
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (!data.ready) return fail();
      clearTimeout(timer);
      resolve(new HandStream(worker, map));
    };
  });
}
