import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AudioSampleBuffer,
  cancelAllLiveSpeech,
  createAudioStreamAnalyzer,
  getLocalVoices,
  LiveTypingBuffer,
  speakWithVisemes,
  startMicListener,
} from './liveSpeech.js';

afterEach(() => {
  cancelAllLiveSpeech();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function mockMic(suspended = false) {
  const track = Object.assign(new EventTarget(), { stop: vi.fn(), readyState: 'live' });
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [track] }));
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal('isSecureContext', true);
  const resume = vi.fn(() => new Promise<void>(() => {}));
  const close = vi.fn(async () => {});
  vi.stubGlobal('AudioContext', class {
    state = suspended ? 'suspended' : 'running';
    resume = resume;
    close = close;
    createMediaStreamSource() { return { connect: vi.fn() }; }
    createAnalyser() { return { frequencyBinCount: 256, getByteFrequencyData: vi.fn(), getFloatTimeDomainData: vi.fn() }; }
  });
  const recognition = {
    start: vi.fn(),
    abort: vi.fn(),
    onerror: null as ((event: { error: string }) => void) | null,
    onend: null as (() => void) | null,
  };
  vi.stubGlobal('SpeechRecognition', class { constructor() { return recognition; } });
  const callbacks = { onTranscript: vi.fn(), onAudioFrame: vi.fn(), onStatus: vi.fn(), onError: vi.fn() };
  return { track, recognition, callbacks, resume, close };
}

describe('Live speech privacy and cancellation', () => {
  it('estimates tone separately from spectral brightness and waits for sound before measuring pauses', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    let hz = 0;
    const analyser = {
      frequencyBinCount: 1024,
      getByteFrequencyData: (bins: Uint8Array) => bins.fill(180, 130, 180),
      getFloatTimeDomainData: (samples: Float32Array) => {
        let seed = 42;
        for (let i = 0; i < samples.length; i++) {
          seed = (16807 * seed) % 2147483647;
          samples[i] = hz < 0 ? seed / 2147483647 - 0.5 : 0.1 * Math.sin(2 * Math.PI * hz * i / 48000);
        }
      },
    };
    const context = { sampleRate: 48000, createAnalyser: () => analyser } as unknown as AudioContext;
    const source = { connect: vi.fn(), disconnect: vi.fn() };
    const frame = vi.fn();
    const stop = createAudioStreamAnalyzer(context, source as unknown as AudioNode, frame);
    vi.advanceTimersByTime(1500);
    expect(frame.mock.lastCall?.[2]).toMatchObject({ pitchBand: 'silent', pauseMs: 0, emphasisCount: 0 });
    for (const [tone, expected] of [[110, 'low'], [190, 'mid'], [320, 'high'], [-1, 'unclear']] as const) {
      hz = tone;
      vi.advanceTimersByTime(48);
      expect(frame.mock.lastCall?.[2]).toMatchObject({ pitchBand: expected, speaking: true, emphasisCount: 1 });
    }
    hz = 0;
    vi.advanceTimersByTime(1200);
    expect(frame.mock.lastCall?.[2].pauseMs).toBeGreaterThan(1100);
    stop();
    stop();
    frame.mockClear();
    vi.advanceTimersByTime(48);
    expect(frame).not.toHaveBeenCalled();
    expect(source.disconnect).toHaveBeenCalledTimes(1);
  });

  it('releases late permissions and a suspended audio context on cancellation', async () => {
    for (const suspended of [false, true]) {
      const { callbacks, track, recognition, close, resume } = mockMic(suspended);
      const abort = new AbortController();
      const pending = startMicListener(callbacks, { signal: abort.signal, transcribe: true });
      if (suspended) await vi.waitFor(() => expect(resume).toHaveBeenCalled());
      abort.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      expect(track.stop).toHaveBeenCalledTimes(1);
      expect(close).toHaveBeenCalledTimes(suspended ? 1 : 0);
      expect(recognition.start).not.toHaveBeenCalled();
      expect(callbacks.onError).not.toHaveBeenCalled();
    }
  });

  it('starts only local animation by default and releases resources on disconnect', async () => {
    const { callbacks, track, recognition, close } = mockMic();
    const controller = await startMicListener(callbacks);
    expect(recognition.start).not.toHaveBeenCalled();
    expect(callbacks.onStatus).toHaveBeenCalledWith(false);
    track.dispatchEvent(new Event('ended'));
    expect(callbacks.onError).toHaveBeenCalledWith(expect.stringContaining('disconnected'));
    expect(close).toHaveBeenCalledTimes(1);
    controller.stop();
    expect(track.stop).toHaveBeenCalledTimes(1);
  });

  it('never restarts speech recognition after denial', async () => {
    const { callbacks, track, recognition } = mockMic();
    await startMicListener(callbacks, { transcribe: true });
    expect(callbacks.onStatus).toHaveBeenCalledWith(true);
    const ended = recognition.onend;
    recognition.onerror?.({ error: 'not-allowed' });
    ended?.();
    expect(recognition.start).toHaveBeenCalledTimes(1);
    expect(recognition.abort).toHaveBeenCalledTimes(1);
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(callbacks.onError).toHaveBeenCalledTimes(1);
  });

  it('keeps remote-only voices silent and cancels only the currently owned preview', () => {
    vi.useFakeTimers();
    const voices = [{ lang: 'en-US', localService: false }];
    const synth = { getVoices: () => voices, speak: vi.fn(), cancel: vi.fn(), speaking: false };
    vi.stubGlobal('speechSynthesis', synth);
    vi.stubGlobal('SpeechSynthesisUtterance', class {});
    const options = { onPose: vi.fn() };
    speakWithVisemes('private', options)();
    expect(synth.speak).not.toHaveBeenCalled();
    expect(options.onPose).toHaveBeenCalledWith(expect.any(String), true);
    voices.push({ lang: 'en-US', localService: true });
    synth.speaking = true;
    speakWithVisemes('busy', options)();
    cancelAllLiveSpeech();
    expect(synth.cancel).not.toHaveBeenCalled();
    synth.speaking = false;
    const stop = speakWithVisemes('preview', options);
    expect(synth.speak).toHaveBeenCalledWith(expect.objectContaining({ voice: voices[1] }));
    vi.advanceTimersByTime(3000);
    stop();
    stop();
    expect(synth.cancel).toHaveBeenCalledTimes(1);
  });
});

describe('Accessible typed speech', () => {
  it('reads a pasted phrase once and only the revised word after a correction', () => {
    const buffer = new LiveTypingBuffer();
    const paste = 'Please wait a moment';
    expect(buffer.onTextChange(paste).segment?.spokenWord).toBe(paste);
    expect(buffer.flush(paste)).toBeNull();
    expect(buffer.onTextChange('Please wait a ').segment).toBeNull();
    expect(buffer.onTextChange('Please wait a minute.').segment?.spokenWord).toBe('minute.');
    expect(buffer.onTextChange('Please wait a second.').segment?.spokenWord).toBe('second.');
    expect(buffer.flush('Please wait a second.')).toBeNull();
  });

  it('leaves deleted words silent and allows the revised word to finish', () => {
    const buffer = new LiveTypingBuffer();
    buffer.onTextChange('Thank you ');
    expect(buffer.onTextChange('Thank yo').segment).toBeNull();
    expect(buffer.flush('Thank yo')).toBeNull();
    expect(buffer.onTextChange('Thank yourself ').segment?.spokenWord).toBe('yourself');
  });

  it('honors the selected local voice and aligns delayed speech and word boundaries', () => {
    vi.useFakeTimers();
    const french = { lang: 'fr-FR', voiceURI: 'fr', localService: true };
    const english = { lang: 'en-US', voiceURI: 'en', localService: true };
    const cloud = { lang: 'en-US', voiceURI: 'cloud', localService: false };
    const synth = { getVoices: () => [french, cloud, english], speak: vi.fn(), cancel: vi.fn() };
    vi.stubGlobal('speechSynthesis', synth);
    vi.stubGlobal('SpeechSynthesisUtterance', class {});
    expect(getLocalVoices()).toEqual([english, french]);
    const onPose = vi.fn();
    const onEnd = vi.fn();
    const onStart = vi.fn();
    const stop = speakWithVisemes('Papa ici', { onPose, onStart, onEnd, voiceURI: 'fr', rate: 1.8 });
    const utt = synth.speak.mock.calls[0]![0];
    expect(utt).toMatchObject({ voice: french, lang: 'fr-FR', rate: 1.3 });
    expect(onPose).toHaveBeenLastCalledWith('rest', true);
    vi.advanceTimersByTime(4100);
    expect(onPose).toHaveBeenCalledTimes(1);
    expect(onStart).not.toHaveBeenCalled();
    utt.onstart();
    expect(onPose).toHaveBeenLastCalledWith('closed', true);
    utt.onboundary({ name: 'word', charIndex: 5 });
    expect(onPose).toHaveBeenLastCalledWith('wide', true);
    expect(onStart).toHaveBeenCalledTimes(1);
    const staleBoundary = utt.onboundary;
    utt.onend();
    staleBoundary({ name: 'word', charIndex: 0 });
    stop();
    vi.advanceTimersByTime(5000);
    expect(onPose).toHaveBeenLastCalledWith('rest', false);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(synth.cancel).not.toHaveBeenCalled();
  });

  it('applies the speed setting to silent animation and returns to rest', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setTimeout', 'clearTimeout'] });
    const onPose = vi.fn();
    const fast = vi.fn();
    const slow = vi.fn();
    speakWithVisemes('Hello', { onPose, onEnd: fast, muteAudio: true, rate: 1.3 });
    speakWithVisemes('Hello', { onPose, onEnd: slow, muteAudio: true, rate: 0.65 });
    vi.advanceTimersByTime(530);
    expect(fast).toHaveBeenCalledTimes(1);
    expect(slow).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(slow).toHaveBeenCalledTimes(1);
    expect(onPose).toHaveBeenLastCalledWith('rest', false);
  });

  it('waits for pending offline speech and detaches events on stop', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setTimeout', 'clearTimeout'] });
    const synth = {
      getVoices: () => [{ lang: 'en-US', voiceURI: 'en', localService: true }],
      speak: vi.fn(),
      cancel: vi.fn(),
      pending: false,
    };
    vi.stubGlobal('speechSynthesis', synth);
    vi.stubGlobal('SpeechSynthesisUtterance', class {});
    const onPose = vi.fn();
    const onEnd = vi.fn();
    const stop = speakWithVisemes('Hi', { onPose, onEnd, rate: 0.1 });
    const utt = synth.speak.mock.calls[0]![0];
    expect(utt.rate).toBe(0.65);
    synth.pending = true;
    vi.advanceTimersByTime(1000);
    expect(synth.cancel).not.toHaveBeenCalled();
    expect(onEnd).not.toHaveBeenCalled();
    const staleStart = utt.onstart;
    stop();
    staleStart();
    vi.advanceTimersByTime(5000);
    expect(onPose).toHaveBeenLastCalledWith('rest', false);
    expect(synth.cancel).toHaveBeenCalledTimes(1);
    expect(onEnd).not.toHaveBeenCalled();
  });

  it('timestamps audio on the source clock, freezes when paused, and pairs within 100 ms', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    const context = {
      sampleRate: 48000,
      createAnalyser: () => ({
        frequencyBinCount: 1024,
        getByteFrequencyData: (bins: Uint8Array) => bins.fill(150, 100, 160),
        getFloatTimeDomainData: (samples: Float32Array) => {
          for (let i = 0; i < samples.length; i++) samples[i] = 0.1 * Math.sin(2 * Math.PI * 190 * i / 48000);
        },
      }),
    } as unknown as AudioContext;
    const source = { connect: vi.fn(), disconnect: vi.fn() };
    let clipTimeMs = 1000;
    let paused = false;
    const ring = new AudioSampleBuffer();
    const stop = createAudioStreamAnalyzer(
      context,
      source as unknown as AudioNode,
      (level, pose, vocal, clockMs = 0) => ring.push({ timeMs: clockMs, level, pose, vocal }),
      { readClockMs: () => clipTimeMs, isPaused: () => paused },
    );

    vi.advanceTimersByTime(50);
    expect(ring.nearest(1040, 100)?.vocal.pitchBand).toBe('mid');
    expect(ring.nearest(1150, 100)).toBeNull();

    paused = true;
    clipTimeMs = 1200;
    vi.advanceTimersByTime(200);
    expect(ring.nearest(1200, 100)).toBeNull();

    paused = false;
    clipTimeMs = 400; // backward seek clears prior buffer
    vi.advanceTimersByTime(50);
    expect(ring.nearest(1000, 100)).toBeNull();
    expect(ring.nearest(410, 100)?.timeMs).toBe(400);
    stop();
  });

  it('does not count a forward clip seek as a pause or reuse previous peaks', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    let epoch = 0;
    const context = {
      sampleRate: 48000,
      createAnalyser: () => ({
        frequencyBinCount: 1024,
        getByteFrequencyData: (bins: Uint8Array) => bins.fill(0),
        getFloatTimeDomainData: (samples: Float32Array) => samples.fill(epoch ? 0 : 0.1),
      }),
    } as unknown as AudioContext;
    const frame = vi.fn();
    const stop = createAudioStreamAnalyzer(
      context, { connect: vi.fn(), disconnect: vi.fn() } as unknown as AudioNode, frame,
      { readClockMs: () => epoch ? 6000 : 1000, readEpoch: () => epoch },
    );
    vi.advanceTimersByTime(50);
    expect(frame.mock.lastCall?.[2]).toMatchObject({ speaking: true, emphasisCount: 1 });
    epoch++;
    vi.advanceTimersByTime(50);
    expect(frame.mock.lastCall?.[2]).toMatchObject({ speaking: false, emphasisCount: 0, pauseMs: 0 });
    stop();
  });
});
