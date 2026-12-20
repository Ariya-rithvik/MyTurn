import {
  classifyMouthFromSignals,
  wordToVisemeSignature,
  type Controls,
  type LiveExpression,
  type MouthPose,
  type MouthSignals,
} from '@myturn/protocol';

interface LexiconEntry {
  word: string;
  signature: MouthPose[];
  affinities: LiveExpression[];
}

const DEFAULT_PHRASES: Array<{ word: string; affinities?: LiveExpression[] }> = [
  { word: 'hello', affinities: ['smiling', 'surprised'] },
  { word: 'hi', affinities: ['smiling'] },
  { word: 'hey', affinities: ['smiling'] },
  { word: 'thank you', affinities: ['smiling'] },
  { word: 'thanks', affinities: ['smiling'] },
  { word: 'yes', affinities: ['smiling'] },
  { word: 'no', affinities: ['frowning', 'neutral'] },
  { word: 'maybe', affinities: ['neutral'] },
  { word: 'please', affinities: ['neutral', 'smiling'] },
  { word: 'sorry', affinities: ['frowning'] },
  { word: 'welcome', affinities: ['smiling'] },
  { word: 'cheers', affinities: ['smiling', 'laughing'] },
  { word: 'happy', affinities: ['smiling', 'laughing'] },
  { word: 'love', affinities: ['smiling'] },
  { word: 'wow', affinities: ['surprised'] },
  { word: 'really', affinities: ['surprised'] },
  { word: 'amazing', affinities: ['surprised', 'smiling'] },
  { word: 'wonderful', affinities: ['smiling'] },
  { word: 'great', affinities: ['smiling'] },
  { word: 'good', affinities: ['smiling'] },
  { word: 'awesome', affinities: ['smiling', 'surprised'] },
  { word: 'bye', affinities: ['smiling'] },
  { word: 'goodbye', affinities: ['smiling'] },
  { word: 'friend', affinities: ['smiling'] },
  { word: 'friends', affinities: ['smiling'] },
  { word: 'family', affinities: ['smiling'] },
  { word: 'together', affinities: ['smiling'] },
  { word: 'everyone', affinities: ['smiling'] },
  { word: 'speak', affinities: ['speaking'] },
  { word: 'listen', affinities: ['neutral'] },
  { word: 'smile', affinities: ['smiling', 'laughing'] },
  { word: 'laugh', affinities: ['laughing'] },
  { word: 'okay', affinities: ['neutral', 'smiling'] },
  { word: 'stop', affinities: ['frowning', 'surprised'] },
  { word: 'start', affinities: ['neutral'] },
  { word: 'help', affinities: ['surprised', 'frowning'] },
  { word: 'more', affinities: ['neutral'] },
  { word: 'time', affinities: ['neutral'] },
  { word: 'wait', affinities: ['neutral'] },
  { word: 'look', affinities: ['surprised'] },
  { word: 'warm', affinities: ['smiling'] },
  { word: 'heart', affinities: ['smiling'] },
  { word: 'peace', affinities: ['smiling'] },
  { word: 'joy', affinities: ['smiling', 'laughing'] },
  { word: 'hope', affinities: ['smiling'] },
  { word: 'wish', affinities: ['smiling'] },
  { word: 'merry', affinities: ['smiling', 'laughing'] },
  { word: 'christmas', affinities: ['smiling'] },
  { word: 'holiday', affinities: ['smiling'] },
  { word: 'tonight', affinities: ['smiling'] },
  { word: 'star', affinities: ['smiling'] },
  { word: 'light', affinities: ['smiling'] },
  { word: 'tree', affinities: ['smiling'] },
  { word: 'home', affinities: ['smiling'] },
  { word: 'saved', affinities: ['smiling'] },
  { word: 'cake', affinities: ['smiling'] },
  { word: 'toast', affinities: ['smiling'] },
  { word: 'one', affinities: ['neutral'] },
  { word: 'two', affinities: ['neutral'] },
  { word: 'three', affinities: ['neutral'] },
  { word: 'four', affinities: ['neutral'] },
  { word: 'five', affinities: ['neutral'] },
  { word: 'mama', affinities: ['smiling'] },
  { word: 'what', affinities: ['surprised'] },
  { word: 'who', affinities: ['surprised'] },
  { word: 'when', affinities: ['neutral'] },
  { word: 'where', affinities: ['surprised'] },
  { word: 'why', affinities: ['surprised', 'frowning'] },
  { word: 'how are you', affinities: ['smiling'] },
  { word: 'i love you', affinities: ['smiling'] },
  { word: 'see you', affinities: ['smiling'] },
  { word: 'good night', affinities: ['smiling'] },
];

function buildLexiconEntry(word: string, affinities: LiveExpression[] = []): LexiconEntry | null {
  const tokens = word.trim().split(/\s+/).filter(Boolean);
  const signature: MouthPose[] = [];
  for (const token of tokens) {
    for (const pose of wordToVisemeSignature(token)) {
      if (signature.length === 0 || signature[signature.length - 1] !== pose) {
        signature.push(pose);
      }
    }
  }
  if (signature.length < 2) return null;
  return { word: word.trim(), signature, affinities };
}

function substitutionCost(a: MouthPose, b: MouthPose): number {
  if (a === b) return 0;
  // Visually adjacent mouth shapes have lower substitution penalty.
  if ((a === 'open' && b === 'wide') || (a === 'wide' && b === 'open')) return 0.42;
  if ((a === 'open' && b === 'rounded') || (a === 'rounded' && b === 'open')) return 0.55;
  if ((a === 'wide' && b === 'teeth') || (a === 'teeth' && b === 'wide')) return 0.45;
  if ((a === 'closed' && b === 'teeth') || (a === 'teeth' && b === 'closed')) return 0.6;
  return 1.0;
}

function visemeDistance(observed: readonly MouthPose[], target: readonly MouthPose[]): number {
  const n = observed.length;
  const m = target.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => Array<number>(m + 1).fill(0));
  for (let i = 0; i <= n; i += 1) dp[i]![0] = i * 0.65;
  for (let j = 0; j <= m; j += 1) dp[0]![j] = j * 0.65;
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      const sub = dp[i - 1]![j - 1]! + substitutionCost(observed[i - 1]!, target[j - 1]!);
      const del = dp[i - 1]![j]! + 0.65;
      const ins = dp[i]![j - 1]! + 0.65;
      dp[i]![j] = Math.min(sub, del, ins);
    }
  }
  return dp[n]![m]!;
}

const REST_MS = 480;
const STILL_MS = 1000;
export const SUGGESTION_HOLD_MS = 3500;

// A visual pattern can fit several phrases. Never treat a similarity ranking
// as a calibrated probability or as permission to speak.
export interface MouthSuggestion {
  word: string;
}

export interface MouthPredictionResult {
  mouthPose: MouthPose;
  expression: LiveExpression;
  sequence: MouthPose[];
  predictions: MouthSuggestion[];
}

export class MouthPredictor {
  private lexicon: LexiconEntry[];
  private sequence: MouthPose[] = [];
  private candidatePose: MouthPose = 'rest';
  private candidateCount = 0;
  private stablePose: MouthPose = 'rest';
  private lastExpression: LiveExpression = 'neutral';
  private previousPose: MouthPose = 'rest';
  private lastSampleMs: number | null = null;
  private finishAtMs = Infinity;
  private suggestions: MouthSuggestion[] = [];

  constructor(extraPhrases: string[] = []) {
    this.lexicon = DEFAULT_PHRASES
      .map((entry) => buildLexiconEntry(entry.word, entry.affinities))
      .filter((entry): entry is LexiconEntry => entry !== null);
    this.addCustomPhrases(extraPhrases);
  }

  addCustomPhrases(phrases: string[]): void {
    const existing = new Set(this.lexicon.map((e) => e.word.toLowerCase()));
    for (const raw of phrases) {
      const clean = raw.trim();
      if (!clean || existing.has(clean.toLowerCase())) continue;
      const built = buildLexiconEntry(clean);
      if (built) {
        this.lexicon.push(built);
        existing.add(clean.toLowerCase());
      }
    }
  }

  reset(): void {
    this.sequence = [];
    this.candidatePose = 'rest';
    this.candidateCount = 0;
    this.stablePose = 'rest';
    this.previousPose = 'rest';
    this.lastSampleMs = null;
    this.lastExpression = 'neutral';
    this.finishAtMs = Infinity;
    this.suggestions = [];
  }

  predictFromSequence(
    observed: readonly MouthPose[],
    expression: LiveExpression | null = this.lastExpression,
  ): MouthSuggestion[] {
    const clean: MouthPose[] = [];
    for (const pose of observed) {
      if (pose !== 'rest' && pose !== clean.at(-1)) clean.push(pose);
    }
    if (clean.length < 2) return [];

    const ranked: Array<{ word: string; cost: number }> = [];
    for (const entry of this.lexicon) {
      const gap = Math.abs(clean.length - entry.signature.length);
      if (gap > 1) continue;
      const distance = visemeDistance(clean, entry.signature);
      // Short patterns have very little information. Only exact matches
      // qualify there. Longer sequences can tolerate a dropped shape.
      if (distance > (clean.length === 2 ? 0 : clean.length * 0.22)) continue;
      const tieBreak = expression === null || entry.affinities.includes(expression) ? 0 : 0.01;
      ranked.push({ word: entry.word, cost: distance + gap * 0.08 + tieBreak });
    }
    ranked.sort((a, b) => a.cost - b.cost);
    return ranked.slice(0, 3).map(({ word }) => ({ word }));
  }

  pushViseme(
    pose: MouthPose,
    expression: LiveExpression = 'neutral',
    nowMs: number = performance.now(),
  ): MouthPredictionResult {
    if (this.lastSampleMs !== null && nowMs < this.lastSampleMs) this.reset();
    this.lastSampleMs = nowMs;
    const changed = pose !== this.previousPose;
    this.previousPose = pose;
    if (pose === 'rest' && this.sequence.length) {
      this.finishAtMs = Math.min(this.finishAtMs, nowMs + REST_MS);
    }
    // Keep useful suggestions long enough to tap during a pause. A new
    // movement starts a fresh phrase; holding one shape never refreshes it.
    if (nowMs >= this.finishAtMs &&
        (!this.suggestions.length || (changed && pose !== 'rest') || nowMs >= this.finishAtMs + SUGGESTION_HOLD_MS)) {
      this.sequence = [];
      this.suggestions = [];
      this.finishAtMs = Infinity;
    }
    if (changed && pose !== 'rest') {
      this.lastExpression = expression;
      this.finishAtMs = nowMs + STILL_MS;
      if (this.sequence.at(-1) !== pose) {
        this.sequence = [...this.sequence.slice(-7), pose];
        this.suggestions = this.predictFromSequence(this.sequence, expression);
      }
    }

    return {
      mouthPose: pose,
      expression,
      sequence: this.sequence,
      predictions: this.suggestions,
    };
  }

  updateFromSignals(
    signals: MouthSignals | null | undefined,
    face?: Controls,
    nowMs: number = performance.now(),
  ): MouthPredictionResult {
    if (!signals && !face) {
      this.reset();
      return this.pushViseme('rest', 'neutral', nowMs);
    }
    const classified = signals
      ? classifyMouthFromSignals(signals, face)
      : {
          mouthPose: (face && face.jaw > 0.25 ? 'open' : face && face.round > 0.3 ? 'rounded' : 'rest') as MouthPose,
          expression: (face && face.smile > 0.3 ? 'smiling' : face && face.frown > 0.3 ? 'frowning' : 'neutral') as LiveExpression,
        };

    // Require two consecutive non-rest frames to reject isolated jitter.
    if (classified.mouthPose === this.candidatePose) {
      this.candidateCount += 1;
    } else {
      this.candidatePose = classified.mouthPose;
      this.candidateCount = 1;
    }

    if (this.candidateCount >= 2 || classified.mouthPose === 'rest') {
      this.stablePose = this.candidatePose;
    }

    return this.pushViseme(this.stablePose, classified.expression, nowMs);
  }

}
