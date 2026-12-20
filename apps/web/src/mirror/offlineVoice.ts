import { convertVoice } from './localInference.js';
import { splitSpeechClauses } from './speechClauses.js';
import {
  alignMarks,
  articulation,
  hintAt,
  outputTime,
  type MotionRef,
  type PhonemeMark,
} from './speechMotion.js';
import type { MouthPose } from '@myturn/protocol';

let context: AudioContext | undefined;
let worker: Worker | undefined;
let reqSeq = 0;

interface SynthPayload {
  id?: number;
  samples: Float32Array;
  sampleRate: number;
  marks: PhonemeMark[];
  guide?: Float32Array;
  guideRate?: number;
  failed?: boolean;
}

const pendingJobs = new Map<
  number,
  {
    resolve: (data: SynthPayload) => void;
    reject: (err: Error) => void;
  }
>();

function ensureWorker(): Worker {
  if (!worker) {
    worker = new Worker('/speech-worker.js', { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<SynthPayload>) => {
      const id = data.id;
      if (id === undefined) return;
      const job = pendingJobs.get(id);
      if (!job) return;
      pendingJobs.delete(id);
      if (data.failed || !data.samples) job.reject(new Error('Synthesis failed'));
      else job.resolve(data);
    };
    worker.onerror = () => {
      for (const job of pendingJobs.values()) job.reject(new Error('Speech worker failed'));
      pendingJobs.clear();
      worker?.terminate();
      worker = undefined;
    };
  }
  return worker;
}

function synthesizeInWorker(
  text: string,
  language: 'ta' | 'en-us' | 'neural',
  rate: number,
  signal: AbortSignal,
): Promise<SynthPayload> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const id = ++reqSeq;
    const w = ensureWorker();
    const onAbort = () => {
      pendingJobs.delete(id);
      reject(new Error('Aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    pendingJobs.set(id, {
      resolve: (data) => {
        signal.removeEventListener('abort', onAbort);
        resolve(data);
      },
      reject: (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    });
    w.postMessage({ id, text, language, rate });
  });
}

// Call in the initial trusted click, before gaze events can drive playback.
export function unlockVoice() {
  try {
    context ??= new AudioContext();
    if (context.state !== 'running') void context.resume().catch(() => {});
  } catch {
    /* Captions remain available. */
  }
}

export function releaseVoice() {
  for (const job of pendingJobs.values()) job.reject(new Error('Released'));
  pendingJobs.clear();
  worker?.terminate();
  worker = undefined;
  void context?.close().catch(() => {});
  context = undefined;
}

export async function decodePhrase(blob: Blob) {
  if (!blob.size || blob.size > 16_000_000) throw Error('Choose a recording under 16 MB.');
  unlockVoice();
  if (!context) throw Error('Audio is unavailable.');
  const decoded = await context.decodeAudioData(await blob.arrayBuffer());
  if (decoded.duration > 60 || decoded.duration < 0.15) throw Error('Use a clip between 0.15 and 60 seconds.');
  const mono = new Float32Array(decoded.length);
  for (let c = 0; c < decoded.numberOfChannels; c += 1) {
    const track = decoded.getChannelData(c);
    for (let i = 0; i < mono.length; i += 1) mono[i] = mono[i]! + track[i]! / decoded.numberOfChannels;
  }
  if (!mono.some((x) => Math.abs(x) > 0.009)) throw Error('Recording is silent.');
  return { samples: mono, sampleRate: decoded.sampleRate };
}

export type Recording = Awaited<ReturnType<typeof decodePhrase>>;

export interface OfflineSpeechHooks {
  approvedClip?: ((audio: AudioContext,source: AudioBufferSourceNode)=>void) | undefined;
  reference?: Float32Array | null;
  motion?: MotionRef;
  recording?: Recording | undefined;
  /** Optional sink ONLY invoked by callers with an explicitly authorized virtualMic turn. */
  onAudioChunk?: ((samples: Float32Array, sampleRate: number, clauseIndex: number, isFinal: boolean) => void) | undefined;
  /** If true, suppress local AudioContext speaker output (e.g., when avoiding duplicate public monitoring). */
  suppressLocalAudio?: boolean;
  start: () => void;
  pose: (p: MouthPose) => void;
  finish: (failed: boolean) => void;
}

/**
 * Synthesizes and plays speech offline with clause-level splitting, 1-ahead
 * prefetching, worker request-ID cancellation, and envelope-aligned phoneme timing.
 */
export function speakOffline(
  text: string,
  language: 'ta' | 'en-us' | 'neural',
  rate: number,
  hooks: OfflineSpeechHooks,
) {
  unlockVoice();
  const controller = new AbortController();
  const audio = context;
  let source: AudioBufferSourceNode | undefined;
  let raf = 0;
  let ended = false;
  let startedOnce = false;
  let timer = 0;
  let deadline = window.setTimeout(() => finish(true), 45000);

  const clauses =
    hooks.recording || language !== 'neural' ? [text.trim()] : splitSpeechClauses(text.trim(), 115);

  function finish(failed = false) {
    if (ended) return;
    ended = true;
    controller.abort();
    clearTimeout(deadline);
    clearTimeout(timer);
    cancelAnimationFrame(raf);
    if (hooks.motion) hooks.motion.current = null;
    if (source) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        /* already stopped */
      }
      source.disconnect();
      source = undefined;
    }
    if (failed && !hooks.recording && pendingJobs.size > 0) {
      for (const job of pendingJobs.values()) job.reject(new Error('Speech aborted'));
      pendingJobs.clear();
      worker?.terminate();
      worker = undefined;
    }
    hooks.finish(failed);
  }

  async function prepareClause(index: number): Promise<SynthPayload> {
    if (hooks.recording) {
      return { ...hooks.recording, marks: [] };
    }
    const payload = await synthesizeInWorker(clauses[index]!, language, rate, controller.signal);
    if (controller.signal.aborted) throw new Error('Aborted');
    let samples = payload.samples;
    if (hooks.reference && language === 'neural') {
      const converted = await convertVoice(samples, hooks.reference, controller.signal);
      if (controller.signal.aborted) throw new Error('Aborted');
      samples = converted;
    }
    const marks =
      payload.guide && payload.marks.length
        ? alignMarks(payload.marks, payload.guide, samples, payload.sampleRate, payload.guideRate ?? payload.sampleRate)
        : payload.marks;
    return { samples, sampleRate: payload.sampleRate, marks };
  }

  function playOne(data: SynthPayload, clauseIndex: number, isFinal: boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      if (ended) {
        resolve();
        return;
      }
      if (!audio) {
        reject(new Error('No audio context'));
        return;
      }
      void audio
        .resume()
        .then(() => {
          if (ended) {
            resolve();
            return;
          }
          hooks.onAudioChunk?.(data.samples, data.sampleRate, clauseIndex, isFinal);
          const durationSec = data.samples.length / Math.max(1, data.sampleRate);
          clearTimeout(deadline);
          deadline = window.setTimeout(() => finish(true), durationSec * 1000 + 3500);
          if (!startedOnce) {
            startedOnce = true;
            hooks.start();
          }

          const origin = audio.currentTime;
          const finishClause = () => {
            cancelAnimationFrame(raf);
            if (hooks.motion) hooks.motion.current = null;
            hooks.pose('rest');
            resolve();
          };

          if (!hooks.suppressLocalAudio) {
            const buffer = audio.createBuffer(1, data.samples.length, data.sampleRate);
            buffer.getChannelData(0).set(data.samples);
            source = audio.createBufferSource();
            source.buffer = buffer;
            source.connect(audio.destination);
            hooks.approvedClip?.(audio,source);
            source.onended = () => {
              if (ended) return;
              // The render graph can finish before the output device drains its buffer.
              const tail = Math.min(1, origin + buffer.duration - outputTime(audio));
              if (tail > 0) timer = window.setTimeout(finishClause, tail * 1000);
              else finishClause();
            };
            source.start(origin);
          } else {
            timer = window.setTimeout(finishClause, Math.max(80, durationSec * 1000));
          }

          let previous: MouthPose | undefined;
          let last = -Infinity;
          const draw = () => {
            if (ended) return;
            const rawHead = hooks.suppressLocalAudio ? audio.currentTime - origin : outputTime(audio) - origin;
            last = Math.max(last, rawHead);
            const time = last < 0 ? last : last + 0.02;
            if (time > durationSec + 0.15) return;
            const hint = hintAt(data.marks, time * 1000, language === 'neural');
            const motion = articulation(data.samples, data.sampleRate, time, hint);
            if (hooks.motion) hooks.motion.current = motion;
            if (previous !== motion.mouth) {
              hooks.pose(motion.mouth);
              previous = motion.mouth;
            }
            raf = requestAnimationFrame(draw);
          };
          draw();
        })
        .catch(reject);
    });
  }

  async function run() {
    if (!audio || clauses.length === 0) throw new Error('Audio unavailable');
    let nextPromise: Promise<SynthPayload> | null = prepareClause(0);
    for (let i = 0; i < clauses.length; i += 1) {
      if (ended) return;
      const current = await nextPromise!;
      if (ended) return;
      // Prefetch clause N+1 immediately while clause N plays (zero dead-air gap).
      nextPromise = i + 1 < clauses.length ? prepareClause(i + 1) : null;
      if (nextPromise) nextPromise.catch(() => { /* handled when awaited */ });
      await playOne(current, i, i === clauses.length - 1);
    }
    finish(false);
  }

  void run().catch(() => finish(true));
  return () => finish(false);
}
