import { neutral, type Controls, type LiveExpression, type MouthSignals } from './motion.js';
import type { MouthPose, VisemeMark } from './types.js';
import { mapVisemeToMouthPose } from './validation.js';

const CHAR_TO_POLLY_VISEME: Record<string, string> = {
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
  z: 's',
  c: 'k',
  k: 'k',
  g: 'k',
  n: 't',
  l: 't',
  r: 'r',
  w: 'u',
  y: 'i',
  j: 'J',
  q: 'u',
  x: 's',
  h: 'a',
};

export interface GraphemeToken {
  viseme: string;
  pose: MouthPose;
}

export function tokenizeWordToVisemes(word: string): GraphemeToken[] {
  const clean = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!clean) return [];
  const tokens: GraphemeToken[] = [];
  let i = 0;
  while (i < clean.length) {
    const pair = clean.slice(i, i + 2);
    let viseme: string | undefined;
    let step = 1;

    if (pair === 'th') {
      viseme = 'T';
      step = 2;
    } else if (pair === 'sh' || pair === 'ch') {
      viseme = 'S';
      step = 2;
    } else if (pair === 'ph') {
      viseme = 'f';
      step = 2;
    } else if (pair === 'qu') {
      viseme = 'u';
      step = 2;
    } else if (pair === 'oo' || pair === 'ou') {
      viseme = 'o';
      step = 2;
    } else if (pair === 'ow') {
      tokens.push({ viseme: 'a', pose: 'open' });
      tokens.push({ viseme: 'o', pose: 'rounded' });
      i += 2;
      continue;
    } else if (pair === 'ee' || pair === 'ea' || pair === 'ie') {
      viseme = 'i';
      step = 2;
    } else if (pair === 'wh') {
      viseme = 'u';
      step = 2;
    } else if (pair === 'ng') {
      viseme = 'k';
      step = 2;
    } else {
      const ch = clean[i]!;
      // Silent trailing e after a consonant
      if (ch === 'e' && i === clean.length - 1 && clean.length > 2) {
        i += 1;
        continue;
      }
      viseme = CHAR_TO_POLLY_VISEME[ch] ?? 'a';
    }

    const pose = mapVisemeToMouthPose(viseme);
    if (tokens.length === 0 || tokens[tokens.length - 1]!.pose !== pose) {
      tokens.push({ viseme, pose });
    }
    i += step;
  }
  return tokens;
}

export function wordToVisemeSignature(word: string): MouthPose[] {
  return tokenizeWordToVisemes(word).map((t) => t.pose);
}

export function charToMouthPose(ch: string): MouthPose {
  const letters = ch.toLowerCase().replace(/[^a-z]/g, '');
  if (!letters) return 'rest';
  const v = CHAR_TO_POLLY_VISEME[letters[0]!] ?? 'a';
  return mapVisemeToMouthPose(v);
}

export interface GeneratedSpeechVisemes {
  visemes: VisemeMark[];
  durationMs: number;
}

export function textToVisemes(text: string, wordsPerMinute = 150): GeneratedSpeechVisemes {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return { visemes: [{ time: 0, type: 'viseme', value: 'sil' }], durationMs: 0 };
  }

  const msPerWord = Math.max(240, Math.round(60_000 / Math.max(80, wordsPerMinute)));
  const visemes: VisemeMark[] = [];
  let cursor = 15;

  for (const word of words) {
    const tokens = tokenizeWordToVisemes(word);
    const wordSpan = Math.max(220, Math.min(720, Math.round(msPerWord * (0.65 + tokens.length * 0.14))));
    if (tokens.length === 0) {
      visemes.push({ time: cursor, type: 'viseme', value: 'a' });
      cursor += wordSpan;
      continue;
    }
    const step = Math.max(55, Math.floor((wordSpan - 40) / tokens.length));
    for (const token of tokens) {
      visemes.push({ time: cursor, type: 'viseme', value: token.viseme });
      cursor += step;
    }
    cursor += 45;
  }

  const durationMs = Math.max(280, cursor + 60);
  visemes.push({ time: Math.max(20, durationMs - 40), type: 'viseme', value: 'sil' });
  return { visemes, durationMs };
}

export function inferExpressionFromText(
  text: string,
  fallback: LiveExpression = 'neutral',
): LiveExpression {
  const trimmed = text.trim();
  if (!trimmed) return fallback;
  const lower = trimmed.toLowerCase();

  if (/(:\(|:\-\(|😢|😭|\bsad\b|\bsorry\b|\bmiss\b|\bhurt\b|\bfrown\b)/.test(lower)) {
    return 'frowning';
  }
  if (/(\bwow\b|\bwhoa\b|\bomg\b|\breally\?|\bsurprise\b|😮|😲)/.test(lower) || /\?{2,}|\?\s*$/.test(trimmed)) {
    return 'surprised';
  }
  if (/(\bhaha\b|\blol\b|\blaugh\b|😂|🤣)/.test(lower)) {
    return 'laughing';
  }
  if (
    /(:\)|:\-\)|😄|😊|🎄|❤️|✨|\bhappy\b|\bcheers\b|\bthank\b|\bthanks\b|\blove\b|\bgreat\b|\byay\b|\bwonderful\b|\bsmile\b)/.test(
      lower,
    ) ||
    /!/.test(trimmed)
  ) {
    return 'smiling';
  }
  return fallback;
}

const POSE_MOUTH_CONTROLS: Record<MouthPose, { jaw: number; round: number; smileBoost: number }> = {
  rest: { jaw: 0, round: 0, smileBoost: 0 },
  closed: { jaw: 0, round: 0, smileBoost: 0.05 },
  open: { jaw: 0.82, round: 0.05, smileBoost: 0 },
  rounded: { jaw: 0.36, round: 0.88, smileBoost: 0 },
  wide: { jaw: 0.24, round: 0, smileBoost: 0.42 },
  teeth: { jaw: 0.14, round: 0.05, smileBoost: 0.18 },
};

export function expressionToControls(expression: LiveExpression): Partial<Controls> {
  switch (expression) {
    case 'smiling':
      return { smile: 0.68, frown: 0, brows: 0.18 };
    case 'laughing':
      return { smile: 0.92, frown: 0, jaw: 0.45, brows: 0.32 };
    case 'surprised':
      return { smile: 0.05, frown: 0, brows: 0.82, jaw: 0.35, round: 0.42 };
    case 'frowning':
      return { smile: 0, frown: 0.72, brows: -0.45 };
    case 'speaking':
      return { smile: 0.22, frown: 0, brows: 0.14 };
    case 'neutral':
    default:
      return { smile: 0.1, frown: 0, brows: 0 };
  }
}

export function mouthPoseToControls(
  mouthPose: MouthPose,
  expression: LiveExpression,
  baseFace?: Controls | null,
): Controls {
  const m = POSE_MOUTH_CONTROLS[mouthPose] ?? POSE_MOUTH_CONTROLS.rest;
  const exp = expressionToControls(expression);
  const base = baseFace ?? neutral;

  if (baseFace) {
    // Camera is active: preserve real head, eye gaze, blinks, brows, and hands,
    // while cleanly applying speech mouth visemes when actively speaking.
    const speakingMouthActive = mouthPose !== 'rest';
    return {
      ...base,
      smile: Math.max(base.smile, (exp.smile ?? 0) * 0.7, speakingMouthActive ? m.smileBoost : 0),
      frown: Math.max(base.frown, (exp.frown ?? 0) * 0.7),
      brows: Math.max(-1, Math.min(1, base.brows + (exp.brows ?? 0) * 0.35)),
      jaw: speakingMouthActive ? m.jaw : base.jaw,
      round: speakingMouthActive ? m.round : base.round,
    };
  }

  const smile = Math.min(1, Math.max(exp.smile ?? 0, m.smileBoost));
  const jaw = mouthPose === 'rest' ? (exp.jaw ?? 0) : m.jaw;
  const round = mouthPose === 'rest' ? (exp.round ?? 0) : m.round;
  return {
    ...neutral,
    smile,
    frown: exp.frown ?? 0,
    brows: exp.brows ?? 0,
    jaw,
    round,
  };
}

export function classifyMouthFromSignals(
  signals: MouthSignals,
  face?: Controls,
): { mouthPose: MouthPose; expression: LiveExpression } {
  const roundScore = Math.max(signals.mouthPucker, signals.mouthFunnel, face?.round ?? 0);
  const jawScore = Math.max(signals.jawOpen, (face?.jaw ?? 0) / 1.5);
  const smileScore = Math.max(signals.mouthSmile, face?.smile ?? 0);
  const frownScore = Math.max(signals.mouthFrown, face?.frown ?? 0);
  const closeScore = Math.max(signals.mouthClose, signals.mouthPress);

  let mouthPose: MouthPose = 'rest';
  if (jawScore < 0.11 && closeScore > 0.22 && roundScore < 0.22) {
    mouthPose = 'closed';
  } else if (roundScore >= 0.28) {
    mouthPose = 'rounded';
  } else if (
    signals.mouthUpperUp >= 0.2 &&
    signals.mouthLowerDown >= 0.1 &&
    jawScore >= 0.08 &&
    jawScore <= 0.42 &&
    roundScore < 0.25
  ) {
    mouthPose = 'teeth';
  } else if (
    (signals.mouthStretch >= 0.24 || (smileScore >= 0.32 && jawScore >= 0.1)) &&
    jawScore < 0.42 &&
    roundScore < 0.25
  ) {
    mouthPose = 'wide';
  } else if (jawScore >= 0.22) {
    mouthPose = 'open';
  }

  let expression: LiveExpression = 'neutral';
  if (smileScore >= 0.55 && (jawScore >= 0.28 || signals.cheekSquint >= 0.35)) {
    expression = 'laughing';
  } else if (signals.browUp >= 0.38 && (jawScore >= 0.25 || signals.eyeWide >= 0.28)) {
    expression = 'surprised';
  } else if (frownScore >= 0.28 || (face?.brows ?? 0) <= -0.3) {
    expression = 'frowning';
  } else if (smileScore >= 0.28) {
    expression = 'smiling';
  } else if (mouthPose !== 'rest') {
    expression = 'speaking';
  }

  return { mouthPose, expression };
}
