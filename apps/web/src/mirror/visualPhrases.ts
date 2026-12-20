import { classifyMouthFromSignals, wordToVisemeSignature, type MouthPose } from '@myturn/protocol';
import { MouthPredictor } from './mouthPredictor.js';
import {
  articulationChannels, matchVisualWord, readArticulation,
  type VisualExample, type VisualFrame,
} from './visualWords.js';

export type VisualPart = { choices: string[]; source: 'personal' | 'shapes' | 'unknown' };

// Ignore expression channels and require at least two consecutive detections
// per mouth shape. A single viseme cannot distinguish enough English words.
function mouthShapes(frames: readonly VisualFrame[]) {
  const { rows } = readArticulation(frames);
  const sequence: MouthPose[] = [];
  let last: MouthPose = 'rest';
  for (const row of rows) {
    const signals = { ...frames[0]!.signals, mouthSmile: 0, mouthFrown: 0, browUp: 0, eyeWide: 0, cheekSquint: 0 };
    articulationChannels.forEach((key, i) => { signals[key] = Math.max(0, row[i]!); });
    const { mouthPose } = classifyMouthFromSignals(signals);
    if (mouthPose !== 'rest' && mouthPose === last && mouthPose !== sequence.at(-1)) {
      sequence.push(mouthPose);
    }
    last = mouthPose;
  }
  return sequence;
}

function shapeDictionary(hints: readonly string[]) {
  const phrases = hints.slice(0, 64).map(h => h.trim().replace(/\s+/g, ' '))
    .filter(h => h.length <= 80 && /[a-z]/i.test(h));
  const predictor = new MouthPredictor(phrases);
  // A short shape sequence may be shared by many words. Show an exact user
  // hint ahead of a built-in word even when the predictor's first three tie.
  const exact = phrases.map(text => {
    const sequence = text.split(' ').flatMap(wordToVisemeSignature);
    const key = sequence.filter((v, i) => v !== sequence[i - 1]).join('/');
    return { text, key };
  });
  return (frames: readonly VisualFrame[]): VisualPart => {
    const shapes = mouthShapes(frames);
    if (shapes.length < 2 || shapes.length > 24) return { choices: [], source: 'unknown' };
    const key = shapes.join('/');
    const candidates = [
      ...exact.filter(h => h.key === key).map(h => h.text),
      ...predictor.predictFromSequence(shapes, null).map(p => p.word),
    ];
    const choices: string[] = [];
    for (const text of candidates) {
      if (!choices.some(v => v.toLowerCase() === text.toLowerCase())) choices.push(text);
      if (choices.length === 3) break;
    }
    return { choices, source: choices.length ? 'shapes' : 'unknown' };
  };
}

/** Suggestions for manual selection. An unknown part marks a gap, never an inferred word. */
export function suggestPhrases(
  library: readonly VisualExample[], frames: readonly VisualFrame[], hints: readonly string[],
): VisualPart[] {
  const whole = matchVisualWord(library, frames);
  if (whole.status === 'invalid') return [];
  if (whole.choices.length) {
    return [{ choices: whole.choices.map(c => c.text), source: 'personal' }];
  }
  const { cuts } = readArticulation(frames);
  const parts = cuts.map((begin, i) => frames.slice(begin, cuts[i + 1]));
  const lookup = shapeDictionary(hints);
  const result: VisualPart[] = [];
  for (const part of parts) {
    const found = parts.length === 1 ? whole : matchVisualWord(library, part);
    if (found.status === 'invalid') continue;
    if (found.choices.length) result.push({ choices: found.choices.map(c => c.text), source: 'personal' });
    else result.push(lookup(part));
  }
  return result;
}
