import type { MouthPose } from '@myturn/protocol';

export type AudioMotion = { jaw: number; mouth: MouthPose };
export type MotionRef = { current: AudioMotion | null };
export type PhonemeMark = [number, string];

// eSpeak may prefix vowels with primary or secondary stress and use IPA symbols.
export function phonemeShape(sound: string): MouthPose {
  const s = sound.replace(/^[\sˈˌ',%]+/u, '');
  if (!s || s.startsWith('_')) return 'rest';
  if (/^[pbm]/i.test(s)) return 'closed';
  if (/^[fvszʃʒθð]/i.test(s)) return 'teeth';
  if (/^(?:əʊ|[uowʊɔɒʉøɥ])/i.test(s)) return 'rounded';
  if (/^[ieyjɪɛæ]/i.test(s)) return 'wide';
  return 'open';
}

// Short-window energy and crossing rate vary less across speakers than amplitude
// samples. Keep the comparison bounded even for long passages at minimum speed.
function envelope(audio: Float32Array, bins: number) {
  const values = new Float32Array(bins);
  const hiss = new Float32Array(bins);
  let peak = 0.001;
  for (let i = 0; i < bins; i += 1) {
    const start = Math.floor((audio.length * i) / bins);
    const end = Math.floor((audio.length * (i + 1)) / bins);
    let energy = 0;
    let crossings = 0;
    for (let j = start; j < end; j += 1) {
      const x = audio[j]!;
      energy += x * x;
      if (j > start && x * audio[j - 1]! < 0) crossings += 1;
    }
    const n = Math.max(1, end - start);
    values[i] = Math.sqrt(energy / n);
    peak = Math.max(peak, values[i]!);
    hiss[i] = Math.min(1, (5 * crossings) / n);
  }
  for (let i = 0; i < bins; i += 1) {
    values[i] = Math.min(1, Math.log1p((35 * values[i]!) / peak) / Math.log(25));
    hiss[i] = hiss[i]! * Math.min(1, values[i]! * 4);
  }
  return { values, hiss };
}

// eSpeak provides the phoneme labels, but Piper and OpenVoice can place pauses
// differently. Align their envelopes once, before playback. No extra synthesis.
export function alignMarks(
  marks: PhonemeMark[],
  guide: Float32Array,
  audio: Float32Array,
  rate: number,
  guideRate: number = rate,
): PhonemeMark[] {
  if (!marks.length || !guide.length || !audio.length || !(rate > 0) || !(guideRate > 0)) return [];
  const guideDurMs = (guide.length / guideRate) * 1000;
  const audioDurMs = (audio.length / rate) * 1000;
  const bins = (durMs: number) => Math.max(1, Math.min(1600, Math.round(durMs / 15)));
  const n = bins(guideDurMs);
  const m = bins(audioDurMs);
  const a = envelope(guide, n);
  const b = envelope(audio, m);
  // A band around the linear estimate prevents unrelated sentences matching.
  const radius = Math.max(8, Math.ceil(m * 0.17));
  const direction = new Uint8Array(n * m);
  let prev = new Float32Array(m + 1).fill(Infinity);
  let row = new Float32Array(m + 1);
  prev[0] = 0;
  for (let i = 1; i <= n; i += 1) {
    row.fill(Infinity);
    const center = Math.round((i * m) / n);
    const end = Math.min(m, center + radius);
    for (let j = Math.max(1, center - radius); j <= end; j += 1) {
      const cost = Math.abs(a.values[i - 1]! - b.values[j - 1]!) + 0.32 * Math.abs(a.hiss[i - 1]! - b.hiss[j - 1]!);
      const diag = prev[j - 1]!;
      const up = prev[j]! + 0.095;
      const left = row[j - 1]! + 0.095;
      const best = Math.min(diag, up, left);
      row[j] = best + cost;
      direction[(i - 1) * m + j - 1] = best === diag ? 0 : best === up ? 1 : 2;
    }
    [row, prev] = [prev, row];
  }
  const mapping = new Float32Array(n + 1);
  mapping[n] = m;
  for (let i = n, j = m; i > 0 && j > 0; ) {
    const step = direction[(i - 1) * m + j - 1];
    if (step !== 1) j -= 1;
    if (step !== 2) mapping[--i] = j;
  }
  const ratio = audioDurMs / guideDurMs;
  const finite = Number.isFinite(prev[m]);
  let lastMs = 0;
  return marks.map(([ms, label]) => {
    const index = Math.max(0, Math.min(n, (ms * n) / guideDurMs));
    const lo = Math.floor(index);
    const hi = Math.min(n, lo + 1);
    const bin = mapping[lo]! + (mapping[hi]! - mapping[lo]!) * (index - lo);
    const alignedMs = finite ? (bin * audioDurMs) / m : ms * ratio;
    const clamped = Math.max(lastMs, Math.min(audioDurMs, alignedMs));
    lastMs = clamped;
    return [clamped, label];
  });
}

// A phoneme hint must not hold lips shut across a missed or shifted vowel.
export function hintAt(marks: PhonemeMark[], ms: number, neural: boolean): MouthPose | undefined {
  let lo = 0;
  let hi = marks.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (marks[mid]![0] <= ms) lo = mid + 1;
    else hi = mid;
  }
  if (!lo) return undefined;
  const [time, label] = marks[lo - 1]!;
  const shape = phonemeShape(label);
  if (!neural) return shape;
  if (ms - time > (shape === 'closed' ? 105 : 190)) return undefined;
  if (shape !== 'rest' && lo > 1) {
    const prior = marks[lo - 2]!;
    if (ms - prior[0] < 36 && phonemeShape(prior[1]) === 'closed') return 'closed';
  }
  return shape;
}

// Use the audible output clock if the browser provides one. During warm-up
// getOutputTimestamp can return an all-zero placeholder.
export function outputTime(context: AudioContext) {
  const stamp = context.getOutputTimestamp?.();
  const now = context.currentTime;
  const ctxTime = stamp?.contextTime;
  const perfTime = stamp?.performanceTime;
  if (typeof ctxTime === 'number' && typeof perfTime === 'number' && ctxTime > 0 && perfTime > 0) {
    const elapsed = Math.max(0, performance.now() - perfTime) / 1000;
    if (elapsed < 0.2) return Math.min(now, ctxTime + elapsed);
  }
  return now - (context.baseLatency || 0) - (context.outputLatency || 0);
}

// A narrow center gate closes immediately in a pause. The surrounding 48 ms
// window averages pitch fluctuations without keeping a quiet gap open.
export function articulation(samples: Float32Array, rate: number, seconds: number, hint?: MouthPose): AudioMotion {
  const mid = Math.floor(seconds * rate);
  if (mid < 0 || mid >= samples.length) return { jaw: 0, mouth: 'rest' };
  const half = Math.ceil(rate * 0.024);
  const center = Math.ceil(rate * 0.006);
  const start = Math.max(0, mid - half);
  const end = Math.min(samples.length, mid + half);
  let power = 0;
  let crossings = 0;
  let centerPower = 0;
  let count = 0;
  for (let i = start; i < end; i += 1) {
    const x = samples[i]!;
    power += x * x;
    if (Math.abs(i - mid) < center) {
      centerPower += x * x;
      count += 1;
    }
    if (i > start && x * samples[i - 1]! < 0) crossings += 1;
  }
  if (centerPower < 0.005 * 0.005 * count) return { jaw: 0, mouth: 'rest' };
  if (hint === 'closed') return { jaw: 0, mouth: 'closed' };
  const n = Math.max(1, end - start);
  const volume = Math.sqrt(power / n);
  const hz = (crossings * rate) / (2 * n);
  const mouth: MouthPose =
    hint && hint !== 'rest' ? hint : hz > 2200 ? 'teeth' : hz < 330 ? 'rounded' : hz > 1150 ? 'wide' : 'open';
  const amplitude = Math.min(1, Math.sqrt(Math.max(0, volume - 0.005) * 6));
  const jaw =
    mouth === 'teeth'
      ? 0.035 + 0.085 * amplitude
      : (0.03 + 0.33 * amplitude) * (mouth === 'rounded' ? 0.76 : mouth === 'wide' ? 0.72 : 1);
  return { mouth, jaw };
}

export function phraseKey(text: string) {
  return text.trim().replace(/\s+/g, ' ');
}
