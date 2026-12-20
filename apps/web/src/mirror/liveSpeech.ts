import {
  charToMouthPose,
  findActiveMouthPose,
  inferExpressionFromText,
  textToVisemes,
  type LiveExpression,
  type MouthPose,
  type VisemeMark,
} from '@myturn/protocol';

import type { VocalMetrics } from './cueAnalyzer.js';

export interface SpokenSegment {
  utteranceId: string;
  spokenWord: string;
  text: string;
  expression: LiveExpression;
  visemes: VisemeMark[];
  durationMs: number;
}

let utteranceSeq = 1;
function nextUtteranceId(): string {
  return `utt_${Date.now().toString(36)}_${utteranceSeq++}`;
}

/**
 * Tracks live keyboard typing and emits:
 * - Instant character-level mouth preview while typing
 * - Newly completed word segments on space/punctuation/flush for immediate speech
 */
export class LiveTypingBuffer {
  private spokenCount = 0;
  private lastText = '';

  reset(): void {
    this.spokenCount = 0;
    this.lastText = '';
  }

  onTextChange(
    nextText: string,
    selectedExpression: LiveExpression | 'auto' = 'auto',
    autoSpeak = true,
  ): {
    previewPose: MouthPose;
    expression: LiveExpression;
    segment: SpokenSegment | null;
  } {
    const expression =
      selectedExpression === 'auto'
        ? inferExpressionFromText(nextText, 'neutral')
        : selectedExpression;

    let common = 0;
    while (common < nextText.length && nextText[common] === this.lastText[common]) common++;
    const deletion = common === nextText.length && common < this.lastText.length;
    // Edits can replace a previously committed word without changing the
    // overall length. Keep only the unchanged, complete prefix committed.
    if (deletion) {
      // Backspacing alone should never trigger audio or a deferred flush.
      this.spokenCount = common;
    } else if (common <= this.spokenCount) {
      this.spokenCount = common;
      if (nextText[common] && !/[\s.,!?;:]/.test(nextText[common]!)) {
        while (this.spokenCount > 0 && !/[\s.,!?;:]/.test(nextText[this.spokenCount - 1]!)) {
          this.spokenCount--;
        }
      }
    }
    const lastChar = !deletion ? nextText.at(-1) ?? '' : '';
    this.lastText = nextText;
    const previewPose = lastChar && /[a-zA-Z]/.test(lastChar) ? charToMouthPose(lastChar) : 'rest';

    if (!autoSpeak) {
      return { previewPose, expression, segment: null };
    }

    // A paste or a dictation update can supply a whole phrase at once.
    // Send it in one segment so the last word isn't stranded in the buffer.
    const tail = nextText.slice(this.spokenCount);
    const phrase = nextText.length - common > 1 && /\s/.test(tail);
    if (!phrase && !/[\s.,!?;:]$/.test(tail)) {
      return { previewPose, expression, segment: null };
    }

    this.spokenCount = nextText.length;
    const spokenWord = tail.trim();
    if (!spokenWord || /^[.,!?;:]+$/.test(spokenWord)) {
      return { previewPose, expression, segment: null };
    }

    const { visemes, durationMs } = textToVisemes(spokenWord);
    return {
      previewPose: findActiveMouthPose(visemes, 20),
      expression,
      segment: {
        utteranceId: nextUtteranceId(),
        spokenWord,
        text: nextText.trim(),
        expression,
        visemes,
        durationMs,
      },
    };
  }

  flush(
    currentText: string,
    selectedExpression: LiveExpression | 'auto' = 'auto',
    speakAllIfAlreadySpoken = false,
  ): SpokenSegment | null {
    const expression =
      selectedExpression === 'auto'
        ? inferExpressionFromText(currentText, 'neutral')
        : selectedExpression;
    const source = speakAllIfAlreadySpoken ? currentText : currentText.slice(this.spokenCount);
    const spokenWord = source.trim();
    this.spokenCount = currentText.length;
    this.lastText = currentText;
    if (!spokenWord) return null;

    const { visemes, durationMs } = textToVisemes(spokenWord);
    return {
      utteranceId: nextUtteranceId(),
      spokenWord,
      text: currentText.trim(),
      expression,
      visemes,
      durationMs,
    };
  }
}

/** Local voices only. Browsers may populate this list after voiceschanged. */
export function getLocalVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined') return [];
  try {
    const voices = window.speechSynthesis?.getVoices?.() ?? [];
    const rank = (v: SpeechSynthesisVoice) => (v.lang.startsWith('en') ? 0 : 2) + (v.default ? 0 : 1);
    return voices.filter((v) => v.localService).sort((a, b) => rank(a) - rank(b));
  } catch {
    return [];
  }
}

// Browser speech boundaries use UTF-16 indices in the unmodified input.
// Keep word anchors alongside estimated mouth shapes for engines without
// phoneme events. Punctuation pauses let the face relax between phrases.
function speechTimeline(text: string) {
  const visemes: VisemeMark[] = [];
  const words: { index: number; time: number }[] = [];
  let cursor = 0;
  for (const match of text.matchAll(/\S+/gu)) {
    const word = match[0];
    const normalized = word.normalize('NFD').replace(/\p{M}/gu, '');
    words.push({ index: match.index!, time: cursor });
    if (!/[a-z]/i.test(normalized)) {
      // Approximate the rhythm of scripts outside the English viseme map.
      const length = Array.from(normalized).filter((c) => /[\p{L}\p{N}]/u.test(c)).length;
      const pulses = Math.min(5, Math.ceil(length / 2));
      for (let i = 0; i < pulses; i++) {
        visemes.push({ time: cursor, type: 'viseme', value: 'a' });
        visemes.push({ time: cursor + 105, type: 'viseme', value: 'p' });
        cursor += 170;
      }
    } else {
      const marks = textToVisemes(normalized);
      const start = marks.visemes[0]?.time ?? 0;
      for (const mark of marks.visemes) {
        if (mark.value !== 'sil') visemes.push({ ...mark, time: cursor + mark.time - start });
      }
      cursor += (marks.visemes.at(-1)?.time ?? marks.durationMs) - start;
    }
    const pause = /[.!?…。！？।]$/u.test(word) ? 200 : /[,;:，、]$/u.test(word) ? 105 : 0;
    if (pause) {
      visemes.push({ time: cursor, type: 'viseme', value: 'sil' });
      cursor += pause;
    }
  }
  visemes.push({ time: cursor, type: 'viseme', value: 'sil' });
  return { visemes, words, durationMs: cursor + 40 };
}

// SpeechSynthesis.cancel() affects the entire page. A preview never queues
// behind regular stage speech and only its own stop function can cancel it.
let stopActivePreview: (() => void) | null = null;

export function speakWithVisemes(
  text: string,
  options: {
    muteAudio?: boolean;
    voiceURI?: string;
    rate?: number;
    onPose: (pose: MouthPose, speaking: boolean) => void;
    onStart?: () => void;
    onEnd?: () => void;
  },
): () => void {
  const clean = text.trim();
  if (!clean) {
    options.onPose('rest', false);
    options.onEnd?.();
    return () => {};
  }

  const rate = Number.isFinite(options.rate) ? Math.min(1.3, Math.max(0.65, options.rate!)) : 1;
  const { visemes, words, durationMs } = speechTimeline(clean);
  let utterance: SpeechSynthesisUtterance | null = null;
  let finished = false;
  let rafId = 0;
  let startTimer = 0;
  let watchdog = 0;
  let origin = 0;
  let lastBoundary = -1;
  let voiceStarted = false;
  let timelineStarted = false;

  function releaseAudio(cancel: boolean) {
    if (!utterance || stopActivePreview !== stop) return;
    stopActivePreview = null;
    utterance.onstart = utterance.onboundary = utterance.onend = utterance.onerror = null;
    utterance = null;
    if (cancel) {
      try { window.speechSynthesis.cancel(); } catch { /* Already stopped. */ }
    }
  }

  function finish(natural: boolean) {
    if (finished) return;
    finished = true;
    releaseAudio(true);
    cancelAnimationFrame(rafId);
    window.clearTimeout(startTimer);
    window.clearTimeout(watchdog);
    options.onPose('rest', false);
    if (natural) options.onEnd?.();
  }

  function stop() { finish(false); }

  function tick() {
    if (finished) return;
    const elapsed = Math.round((performance.now() - origin) * rate);
    if (elapsed >= durationMs) {
      // A slow voice may still be mid-phrase. The next boundary wakes the
      // animation. Only the voice end or its watchdog finishes playback.
      if (utterance && (voiceStarted || window.speechSynthesis.speaking || window.speechSynthesis.pending)) {
        options.onPose('rest', true);
      } else {
        finish(true);
      }
      return;
    }
    options.onPose(findActiveMouthPose(visemes, elapsed), true);
    rafId = requestAnimationFrame(tick);
  }

  function align(time = 0) {
    if (finished) return;
    if (!timelineStarted) {
      timelineStarted = true;
      options.onStart?.();
    }
    window.clearTimeout(startTimer);
    window.clearTimeout(watchdog);
    cancelAnimationFrame(rafId);
    origin = performance.now() - time / rate;
    const remaining = (durationMs - time) / rate;
    const timeout = utterance ? 3500 + remaining * 2 : 500 + remaining;
    watchdog = window.setTimeout(() => finish(true), timeout);
    tick();
  }

  const voices = options.muteAudio ? [] : getLocalVoices();
  const voice = voices.find((v) => v.voiceURI === options.voiceURI) ?? voices[0];
  if (
    voice && !stopActivePreview &&
    !window.speechSynthesis.speaking && !window.speechSynthesis.pending &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  ) {
    try {
      const utt = new SpeechSynthesisUtterance(clean);
      utt.rate = rate;
      utt.voice = voice;
      utt.lang = voice.lang;
      utterance = utt;
      stopActivePreview = stop;
      utt.onstart = () => {
        if (utterance !== utt || voiceStarted) return;
        voiceStarted = true;
        align();
      };
      utt.onboundary = (event) => {
        if (utterance !== utt || (event.name && event.name !== 'word')) return;
        const word = words.find((item) => item.index === event.charIndex);
        if (!word || word.index <= lastBoundary) return;
        voiceStarted = true;
        lastBoundary = word.index;
        align(word.time);
      };
      utt.onend = () => {
        if (utterance !== utt) return;
        releaseAudio(false);
        finish(true);
      };
      utt.onerror = () => {
        if (utterance !== utt) return;
        releaseAudio(false);
        if (!voiceStarted) align();
        else finish(true);
      };
      // An installed voice can take seconds to warm up. Playing an estimate
      // while it is queued makes the character say the line twice. Wait for
      // start or a word event. Abort a stalled request without late playback.
      options.onPose('rest', true);
      startTimer = window.setTimeout(() => finish(true), 8000);
      window.speechSynthesis.speak(utt);
      return stop;
    } catch {
      releaseAudio(false);
    }
  }
  align();
  return stop;
}

export function cancelAllLiveSpeech(): void {
  stopActivePreview?.();
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence?: number;
}
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}
interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort?(): void;
}

export interface MicListenerCallbacks {
  onAudioFrame: (level: number, estimatedPose: MouthPose, vocal?: VocalMetrics, clockMs?: number) => void;
  onTranscript: (interimText: string, finalSegment: SpokenSegment | null) => void;
  onStatus: (speechApiSupported: boolean) => void;
  onError: (message: string) => void;
}

// Estimate a coarse fundamental from repeating waveform periods. Spectral
// brightness alone cannot distinguish a high pitch from bright harmonics.
function pitchBand(samples: Float32Array, sampleRate: number): VocalMetrics['pitchBand'] {
  const stride = Math.max(1, Math.floor(sampleRate / 8000));
  const hz = sampleRate / stride;
  const count = Math.floor(samples.length / stride);
  // Decimate in place. The analyser overwrites this buffer on every sample.
  for (let i = 0; i < count; i++) {
    let sum = 0;
    for (let j = 0; j < stride; j++) sum += samples[i * stride + j]!;
    samples[i] = sum / stride;
  }
  const maxLag = Math.min(Math.ceil(hz / 70) + 1, Math.floor(count / 2));
  let previous = 1;
  let rising = false;
  let best = 0.62;
  let period = 0;
  for (let lag = 1; lag <= maxLag; lag++) {
    let product = 0;
    let power = 0;
    for (let i = 0; i < count - maxLag; i++) {
      const x = samples[i]!;
      const y = samples[i + lag]!;
      product += x * y;
      power += x * x + y * y;
    }
    const score = (2 * product) / Math.max(1e-9, power);
    // Prefer the first clear peak over equally strong multiples of the period.
    if (rising && score < previous && previous > best) {
      period = lag - 1;
      best = previous + 0.08;
    }
    rising = score > previous;
    previous = score;
  }
  const fundamental = hz / period;
  if (!period || fundamental < 70 || fundamental > 480) return 'unclear';
  return fundamental < 150 ? 'low' : fundamental < 240 ? 'mid' : 'high';
}

export interface TimestampedAudioSample {
  timeMs: number;
  level: number;
  pose: MouthPose;
  vocal: VocalMetrics;
}

export class AudioSampleBuffer {
  private samples: TimestampedAudioSample[] = [];
  constructor(private readonly maxSamples = 180) {}

  clear(): void {
    this.samples = [];
  }

  push(sample: TimestampedAudioSample): void {
    const prev = this.samples.at(-1);
    if (prev && sample.timeMs < prev.timeMs) {
      this.samples = [];
    }
    this.samples.push(sample);
    if (this.samples.length > this.maxSamples) {
      this.samples = this.samples.slice(-this.maxSamples);
    }
  }

  nearest(targetMs: number, toleranceMs = 100): TimestampedAudioSample | null {
    let best: TimestampedAudioSample | null = null;
    let bestDiff = toleranceMs;
    for (const sample of this.samples) {
      const diff = Math.abs(sample.timeMs - targetMs);
      if (diff <= bestDiff) {
        bestDiff = diff;
        best = sample;
      }
    }
    return best;
  }
}

export interface AudioAnalyzerClockOptions {
  readClockMs?: () => number | null;
  readEpoch?: () => number;
  isPaused?: () => boolean;
}

export function createAudioStreamAnalyzer(
  audioCtx: AudioContext,
  source: AudioNode,
  onAudioFrame: (level: number, estimatedPose: MouthPose, vocal: VocalMetrics, clockMs?: number) => void,
  clockOptions?: AudioAnalyzerClockOptions,
): () => void {
  const analyser = audioCtx.createAnalyser();
  const sampleHz = audioCtx.sampleRate || 48000;
  analyser.fftSize = sampleHz > 64000 ? 4096 : 2048;
  analyser.smoothingTimeConstant = 0.65;
  source.connect(analyser);

  const bins = new Uint8Array(analyser.frequencyBinCount);
  const samples = new Float32Array(analyser.fftSize);
  const binHz = sampleHz / analyser.fftSize;
  let rafId = 0;
  let stopped = false;
  let lastWallFrame = -Infinity;
  let lastClockMs: number | null = null;
  let lastEpoch = clockOptions?.readEpoch?.();
  let lastSpokenAt: number | null = null;
  let loud = false;
  let emphasisTimestamps: number[] = [];

  const sampleAudio = () => {
    if (stopped) return;
    const wallNow = performance.now();
    const cadenceMs = clockOptions?.readClockMs ? 18 : 32;
    if (wallNow - lastWallFrame < cadenceMs) {
      rafId = requestAnimationFrame(sampleAudio);
      return;
    }
    if (clockOptions?.isPaused?.()) {
      rafId = requestAnimationFrame(sampleAudio);
      return;
    }
    const clockNow = clockOptions?.readClockMs ? clockOptions.readClockMs() : wallNow;
    if (clockNow === null || !Number.isFinite(clockNow)) {
      rafId = requestAnimationFrame(sampleAudio);
      return;
    }
    lastWallFrame = wallNow;
    const epoch = clockOptions?.readEpoch?.();
    // Seeking forward is as much a discontinuity as replaying the clip.
    // Do not turn skipped material into a measured pause or emphasis.
    if (epoch !== lastEpoch || (lastClockMs !== null && clockNow < lastClockMs)) {
      lastEpoch = epoch;
      lastSpokenAt = null;
      emphasisTimestamps = [];
      loud = false;
    }
    lastClockMs = clockNow;

    analyser.getFloatTimeDomainData(samples);
    analyser.getByteFrequencyData(bins);
    let power = 0;
    for (const value of samples) power += value * value;
    const rms = Math.sqrt(power / samples.length);
    // Display a relative meter spanning -58 to -10 dBFS.
    const level = Math.min(1, Math.max(0, (20 * Math.log10(Math.max(1e-8, rms)) + 58) / 48));
    let low = 0;
    let mid = 0;
    let high = 0;
    for (let i = 0; i < bins.length; i += 1) {
      const hz = i * binHz;
      const v = bins[i]! / 255;
      if (hz >= 150 && hz < 700) low += v;
      else if (hz >= 700 && hz < 2400) mid += v;
      else if (hz >= 2400 && hz < 6500) high += v;
    }
    const speaking = level > 0.14;
    let pose: MouthPose = 'rest';

    if (speaking) {
      lastSpokenAt = clockNow;
      if (high > mid * 1.15 && high > low * 0.9) {
        pose = 'teeth';
      } else if (mid > low * 1.1 && level < 0.55) {
        pose = 'wide';
      } else if (low > mid * 1.35 && level < 0.62) {
        pose = 'rounded';
      } else {
        pose = 'open';
      }
      if (!loud && level >= 0.58 && clockNow - (emphasisTimestamps.at(-1) ?? -Infinity) > 250) {
        emphasisTimestamps.push(clockNow);
      }
    }
    loud = level >= (loud ? 0.42 : 0.58);
    emphasisTimestamps = emphasisTimestamps.filter((t) => clockNow - t <= 10_000);
    const brightness = Math.round((high / Math.max(0.01, low + mid + high)) * 100) / 100;
    const pauseMs = speaking || lastSpokenAt === null ? 0 : Math.round(clockNow - lastSpokenAt);

    onAudioFrame(level, pose, {
      level: Math.round(level * 100) / 100,
      speaking,
      pitchBand: speaking ? pitchBand(samples, sampleHz) : 'silent',
      brightness,
      pauseMs,
      emphasisCount: emphasisTimestamps.length,
    }, clockNow);
    if (!stopped) rafId = requestAnimationFrame(sampleAudio);
  };

  rafId = requestAnimationFrame(sampleAudio);
  return () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(rafId);
    try { source.disconnect(analyser); } catch { /* Already disconnected */ }
  };
}

export interface MicController {
  stop: () => void;
}

/**
 * Local level and mouth tracking work without transcription. Browser speech
 * recognition may use a network service, so it needs separate, explicit consent.
 */
export async function startMicListener(
  callbacks: MicListenerCallbacks,
  { signal, transcribe = false }: { signal?: AbortSignal; transcribe?: boolean } = {},
): Promise<MicController> {
  const aborted = () => new DOMException('Microphone start cancelled.', 'AbortError');
  if (signal?.aborted) throw aborted();
  if (!navigator.mediaDevices?.getUserMedia || !window.isSecureContext) {
    throw new Error('Microphone access needs HTTPS or localhost.');
  }

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) throw new Error('This browser does not support microphone animation.');

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: false,
  });
  const tracks = stream.getTracks();
  let stopped = false;
  let stopAudioAnalyzer: (() => void) | null = null;
  let audioCtx: AudioContext | null = null;
  let recognition: SpeechRecognitionLike | null = null;
  let abortResume: (() => void) | undefined;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    signal?.removeEventListener('abort', stop);
    for (const track of tracks) {
      track.removeEventListener('ended', disconnected);
      track.stop();
    }
    stopAudioAnalyzer?.();
    abortResume?.();
    if (audioCtx) void audioCtx.close().catch(() => {});
    if (recognition) {
      recognition.onend = recognition.onresult = recognition.onerror = null;
      try {
        if (recognition.abort) recognition.abort();
        else recognition.stop();
      } catch {
        // Browsers can throw if recognition has already finished.
      }
    }
  };
  const fail = (message: string) => {
    if (stopped) return;
    stop();
    callbacks.onError(message);
  };
  const disconnected = () => fail('Microphone disconnected. Start listening again to reconnect.');

  try {
    // Permission prompts can resolve long after the page has closed its panel.
    if (signal?.aborted) throw aborted();
    signal?.addEventListener('abort', stop, { once: true });
    if (!tracks.length || tracks.some((t) => t.readyState === 'ended')) {
      throw new Error('Microphone disconnected. Check your audio device.');
    }
    for (const track of tracks) track.addEventListener('ended', disconnected, { once: true });

    audioCtx = new AudioCtx();
    if (audioCtx.state === 'suspended') {
      // Some browsers leave resume pending indefinitely after a permission prompt.
      let timeout = 0;
      try {
        await Promise.race([
          audioCtx.resume(),
          new Promise<never>((_, reject) => {
            abortResume = () => reject(aborted());
            timeout = window.setTimeout(() => reject(new Error('Could not start microphone audio. Try again.')), 5000);
          }),
        ]);
      } finally {
        abortResume = undefined;
        window.clearTimeout(timeout);
      }
      if (stopped) throw aborted();
    }

    const source = audioCtx.createMediaStreamSource(stream);
    stopAudioAnalyzer = createAudioStreamAnalyzer(audioCtx, source, callbacks.onAudioFrame);

    const speech = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const Recognition = transcribe && (speech.SpeechRecognition ?? speech.webkitSpeechRecognition);
    if (Recognition) {
      recognition = new Recognition();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = 'en-US';
      recognition.onresult = (event) => {
        if (stopped) return;
        let interim = '';
        let finalChunk = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const res = event.results[i];
          const transcript = res?.[0]?.transcript ?? '';
          if (res?.isFinal) finalChunk += ` ${transcript}`;
          else interim += ` ${transcript}`;
        }
        const cleanFinal = finalChunk.trim();
        const cleanInterim = interim.trim();
        if (cleanFinal) {
          const { visemes, durationMs } = textToVisemes(cleanFinal);
          callbacks.onTranscript(cleanInterim, {
            utteranceId: nextUtteranceId(),
            spokenWord: cleanFinal,
            text: cleanFinal,
            expression: inferExpressionFromText(cleanFinal, 'speaking'),
            visemes,
            durationMs,
          });
        } else {
          callbacks.onTranscript(cleanInterim, null);
        }
      };
      recognition.onerror = (event) => {
        fail(event.error === 'not-allowed' || event.error === 'service-not-allowed'
          ? 'Transcription permission was denied. Turn transcription off to use local microphone animation.'
          : 'Transcription stopped. Try again or turn transcription off.');
      };
      recognition.onend = () => fail('Transcription ended. Start listening again to continue.');
      recognition.start();
      if (stopped) throw aborted();
    }
    callbacks.onStatus(!!recognition);
    return { stop };
  } catch (error) {
    stop();
    throw error;
  }
}
