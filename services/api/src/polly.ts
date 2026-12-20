import { PollyClient, SynthesizeSpeechCommand } from '@aws-sdk/client-polly';
import {
  MAX_MEDIA_BYTES,
  parseVisemeMarksJsonl,
  type VisemeMark,
  type VoiceId,
} from '@myturn/protocol';

export interface SynthesisInput {
  text: string;
  voice: VoiceId;
}

export interface SynthesisOutput {
  mimeType: 'audio/mpeg' | 'audio/wav' | 'text/plain';
  audioBase64: string;
  visemes: VisemeMark[];
  durationMs: number;
  source: 'aws-polly' | 'browser-speech' | 'local-mock';
}

export interface SpeechSynthesizer {
  synthesize(input: SynthesisInput, signal?: AbortSignal): Promise<SynthesisOutput>;
}

const VOICE_LANGUAGE_MAP: Record<VoiceId, string> = {
  Kajal: 'en-IN',
  Joanna: 'en-US',
};

async function streamToBuffer(body: unknown): Promise<Buffer> {
  if (!body) return Buffer.alloc(0);
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (typeof body === 'object' && 'transformToByteArray' in body) {
    const arr = await (body as { transformToByteArray(): Promise<Uint8Array> }).transformToByteArray();
    return Buffer.from(arr);
  }
  const chunks: Buffer[] = [];
  for await (const chunk of body as AsyncIterable<Uint8Array>) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export function createPollySynthesizer(options?: {
  region?: string;
  engine?: 'neural' | 'standard';
  client?: PollyClient;
}): SpeechSynthesizer {
  const region = options?.region ?? process.env.AWS_REGION ?? 'ap-south-1';
  const engine = options?.engine ?? (process.env.POLLY_ENGINE === 'standard' ? 'standard' : 'neural');
  const client = options?.client ?? new PollyClient({ region });

  return {
    async synthesize(input: SynthesisInput, signal?: AbortSignal): Promise<SynthesisOutput> {
      const languageCode = VOICE_LANGUAGE_MAP[input.voice];
      const common = {
        Engine: engine,
        LanguageCode: languageCode as 'en-IN' | 'en-US',
        Text: input.text,
        TextType: 'text' as const,
        VoiceId: input.voice,
      };

      const audioPromise = client.send(
        new SynthesizeSpeechCommand({
          ...common,
          OutputFormat: 'mp3',
        }),
        signal ? { abortSignal: signal } : undefined,
      );

      const marksPromise = client
        .send(
          new SynthesizeSpeechCommand({
            ...common,
            OutputFormat: 'json',
            SpeechMarkTypes: ['viseme'],
          }),
          signal ? { abortSignal: signal } : undefined,
        )
        .catch(() => null);

      const [audioRes, marksRes] = await Promise.all([audioPromise, marksPromise]);
      const audioBuf = await streamToBuffer(audioRes.AudioStream);

      if (audioBuf.length === 0 || audioBuf.length > 240 * 1024) {
        throw new Error('SPEECH_UNAVAILABLE');
      }

      let visemes: VisemeMark[] = [];
      if (marksRes?.AudioStream) {
        try {
          const marksBuf = await streamToBuffer(marksRes.AudioStream);
          // Reserve space for DynamoDB attribute overhead alongside the base64 audio.
          if (marksBuf.length <= 32 * 1024) visemes = parseVisemeMarksJsonl(marksBuf.toString('utf8'));
        } catch {
          // If speech marks fail, allow audio playback with static talking indicator.
          visemes = [];
        }
      }

      const lastMarkTime = visemes.length > 0 ? visemes[visemes.length - 1]!.time : 0;
      const estimatedMs = Math.max(lastMarkTime + 260, Math.min(18_000, input.text.length * 65));

      return {
        mimeType: 'audio/mpeg',
        audioBase64: audioBuf.toString('base64'),
        visemes,
        durationMs: estimatedMs,
        source: 'aws-polly',
      };
    },
  };
}

function encodePcm16MonoWav(samples: Int16Array, sampleRate: number): Buffer {
  const dataSize = samples.length * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples.length; i += 1) {
    buf.writeInt16LE(samples[i] ?? 0, 44 + i * 2);
  }
  return buf;
}

const CHAR_TO_VISEME: Record<string, string> = {
  a: 'a',
  e: 'e',
  i: 'i',
  o: 'o',
  u: 'u',
  b: 'p',
  m: 'p',
  p: 'p',
  f: 'f',
  v: 'f',
  t: 't',
  d: 't',
  s: 's',
  k: 'k',
  c: 'k',
  l: 't',
  n: 't',
  r: 'r',
  w: 'u',
};

export function createLocalMockSynthesizer(options?: {
  delayMs?: number;
  omitVisemes?: boolean;
}): SpeechSynthesizer {
  return {
    async synthesize(input: SynthesisInput, signal?: AbortSignal): Promise<SynthesisOutput> {
      const delayMs = options?.delayMs ?? 30;
      if (delayMs > 0) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, delayMs);
          if (signal) {
            if (signal.aborted) {
              clearTimeout(timer);
              reject(new Error('CANCELLED'));
              return;
            }
            signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                reject(new Error('CANCELLED'));
              },
              { once: true },
            );
          }
        });
      }

      const words = input.text.trim().split(/\s+/).filter(Boolean);
      const durationMs = Math.max(1100, Math.min(4800, words.length * 240 + 450));
      const sampleRate = 8000;
      const sampleCount = Math.floor((sampleRate * durationMs) / 1000);
      const samples = new Int16Array(sampleCount);

      const baseFreq = input.voice === 'Kajal' ? 330 : 294;
      for (let i = 0; i < sampleCount; i += 1) {
        const t = i / sampleRate;
        const wordPos = (t * 1000) / 240;
        const localFrac = wordPos - Math.floor(wordPos);
        const envelope =
          localFrac < 0.78
            ? Math.sin((localFrac / 0.78) * Math.PI)
            : 0.08;
        const globalFade =
          t < 0.04 ? t / 0.04 : t > durationMs / 1000 - 0.06 ? Math.max(0, (durationMs / 1000 - t) / 0.06) : 1;
        const pitchMod = 1 + 0.06 * Math.sin(2 * Math.PI * 2.1 * t);
        const wave =
          0.65 * Math.sin(2 * Math.PI * baseFreq * pitchMod * t) +
          0.25 * Math.sin(2 * Math.PI * baseFreq * 1.5 * pitchMod * t);
        samples[i] = Math.round(wave * envelope * globalFade * 5200);
      }

      const wav = encodePcm16MonoWav(samples, sampleRate);
      if (wav.length > MAX_MEDIA_BYTES) {
        throw new Error('SPEECH_UNAVAILABLE');
      }

      const visemes: VisemeMark[] = [];
      if (!options?.omitVisemes) {
        let cursor = 40;
        const step = Math.max(70, Math.floor((durationMs - 140) / Math.max(1, words.length * 2)));
        for (const word of words) {
          const letters = word.toLowerCase().replace(/[^a-z]/g, '');
          const first = letters[0] ?? 'a';
          const mid = letters[Math.floor(letters.length / 2)] ?? 'o';
          visemes.push({ time: cursor, type: 'viseme', value: CHAR_TO_VISEME[first] ?? 'a' });
          cursor += step;
          if (cursor < durationMs - 80) {
            visemes.push({ time: cursor, type: 'viseme', value: CHAR_TO_VISEME[mid] ?? 'o' });
            cursor += step;
          }
        }
        visemes.push({ time: Math.max(80, durationMs - 60), type: 'viseme', value: 'sil' });
      }

      return {
        mimeType: 'audio/wav',
        audioBase64: wav.toString('base64'),
        visemes,
        durationMs,
        source: 'local-mock',
      };
    },
  };
}
