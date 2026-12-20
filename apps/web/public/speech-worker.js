// Keep the offline synthesizer outside the UI thread and load it only on demand.
// Preserves request IDs for clause-prefetching while retaining eSpeak guide audio
// so Piper and OpenVoice waveforms can be aligned monotonically before playback.
import init from './vision/espeak-ng.js';
const moduleReady = init();
const ready = moduleReady.then((m) => new m.eSpeakNGWorker());
self.onmessage = async ({ data: { id, text, language, rate } }) => {
  try {
    const voice = await ready;
    const neural = language === 'neural';
    if (voice.set_voice(neural ? 'en' : language) !== 0) throw Error('Missing language');
    voice.set_rate(Math.round(153 * rate));
    const chunks = [], marks = [];
    let length = 0;
    voice.synthesize(text, (audio, events) => {
      for (const event of events) {
        if (event.type === 'phoneme') marks.push([event.audio_position, event.id]);
      }
      chunks.push(audio);
      length += audio.length;
      return false;
    });
    if (!length) throw Error('Empty audio');
    const guide = new Float32Array(length);
    let offset = 0;
    for (const chunk of chunks) for (const x of chunk) guide[offset++] = x / 32768;
    const guideRate = voice.get_samplerate();
    if (neural) {
      const { generate } = await import('./neural.js');
      const output = await generate(await moduleReady, voice, text, rate);
      self.postMessage(
        { id, samples: output, marks, sampleRate: 22050, guide, guideRate },
        [output.buffer, guide.buffer],
      );
      return;
    }
    self.postMessage({ id, samples: guide, marks, sampleRate: guideRate }, [guide.buffer]);
  } catch {
    self.postMessage({ id, failed: true });
  }
};
