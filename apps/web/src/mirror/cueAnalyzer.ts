import type { FaceDetails, MouthSignals, Pose } from '@myturn/protocol';
import type { ReferenceFace } from './faceTuning.js';

export interface VocalMetrics {
  level: number;
  speaking: boolean;
  pitchBand: 'silent' | 'unclear' | 'low' | 'mid' | 'high';
  brightness: number;
  pauseMs: number;
  emphasisCount: number;
}

export type CueCategory = 'brows' | 'mouth' | 'eyes' | 'head' | 'voice';

export interface CueObservation {
  id: string;
  category: CueCategory;
  label: string;
  strength: number;
  detail: string;
}

export interface CueLogEntry {
  id: number;
  timeLabel: string;
  category: CueCategory;
  label: string;
  detail: string;
}

export type CloseupRegion = 'brows' | 'eyes' | 'mouth' | 'head';
export type FocusMode = 'auto' | CloseupRegion | 'off';

export interface ActivitySample {
  motion: number | null;
  audio: number | null;
}

export interface CueSnapshot {
  activeCues: CueObservation[];
  blinkRatePerMin: number;
  blinkReady?: boolean;
  log: CueLogEntry[];
  activeRegion?: CloseupRegion | null;
  regionScores?: Record<CloseupRegion, number>;
  motionLevel?: number | null;
  history?: readonly ActivitySample[];
}

const CLOSEUP_REGIONS: readonly CloseupRegion[] = ['brows', 'eyes', 'mouth', 'head'];
const FOCUS_MIN_SCORE = 0.08;
const FOCUS_LEAD_MS = 250;
const FOCUS_HOLD_MS = 800;
const FOCUS_SWITCH_MARGIN = 0.04;
const HISTORY_BIN_MS = 100;
const HISTORY_MAX_BINS = 100;

const BLINK_WARMUP_MS = 15_000;
const BLINK_WINDOW_MS = 30_000;
const MAX_FRAME_GAP_MS = 1_500;

// Use the same baseline adjustment for blink timing and gaze suppression.
function eyelids(pose: Pose, rest: ReferenceFace | null) {
  const closure = (key: 'blinkLeft' | 'blinkRight') => {
    const baseline = rest?.face[key] ?? 0;
    return (pose.face[key] - baseline) / Math.max(0.35, 1 - baseline);
  };
  const left = closure('blinkLeft');
  const right = closure('blinkRight');
  return { open: Math.max(left, right) <= 0.32, closed: Math.min(left, right) >= 0.55 };
}

function formatTime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function subtractBaselineSignals(
  signals: MouthSignals,
  rest: ReferenceFace | null,
): MouthSignals {
  if (!rest?.details) return signals;
  const rd = rest.details;
  const delta = (val: number, base: number) =>
    Math.round(Math.max(0, Math.min(1, (val - base) / Math.max(0.35, 1 - base))) * 100) / 100;
  return {
    jawOpen: delta(signals.jawOpen, rd.jawOpen),
    mouthClose: delta(signals.mouthClose, rd.mouthClose),
    mouthFunnel: delta(signals.mouthFunnel, rd.mouthFunnel),
    mouthPucker: delta(signals.mouthPucker, rd.mouthPucker),
    mouthSmile: delta(signals.mouthSmile, (rd.mouthSmileLeft + rd.mouthSmileRight) / 2),
    mouthFrown: delta(signals.mouthFrown, (rd.mouthFrownLeft + rd.mouthFrownRight) / 2),
    mouthStretch: delta(signals.mouthStretch, (rd.mouthStretchLeft + rd.mouthStretchRight) / 2),
    mouthPress: delta(signals.mouthPress, (rd.mouthPressLeft + rd.mouthPressRight) / 2),
    mouthUpperUp: delta(signals.mouthUpperUp, (rd.mouthUpperUpLeft + rd.mouthUpperUpRight) / 2),
    mouthLowerDown: delta(signals.mouthLowerDown, (rd.mouthLowerDownLeft + rd.mouthLowerDownRight) / 2),
    browUp: delta(signals.browUp, rd.browInnerUp + (rd.browOuterUpLeft + rd.browOuterUpRight) * 0.25),
    eyeWide: delta(signals.eyeWide, (rd.eyeWideLeft + rd.eyeWideRight) / 2),
    cheekSquint: delta(signals.cheekSquint, (rd.cheekSquintLeft + rd.cheekSquintRight) / 2),
  };
}

export function detectObservableCues(
  pose: Pose | null,
  rest: ReferenceFace | null = null,
  vocal: VocalMetrics | null = null,
): CueObservation[] {
  const cues: CueObservation[] = [];

  if (pose) {
    const d: Partial<FaceDetails> = pose.details ?? {};
    const rd: Partial<FaceDetails> = rest?.details ?? {};
    const dDelta = (k: keyof FaceDetails) => Math.max(0, (d[k] ?? 0) - (rd[k] ?? 0));

    const browRaise = Math.max(
      dDelta('browInnerUp'),
      dDelta('browOuterUpLeft'),
      dDelta('browOuterUpRight'),
    );
    if (browRaise >= 0.26) {
      cues.push({
        id: 'brow-lift',
        category: 'brows',
        label: 'Brow lift',
        strength: browRaise,
        detail: `${Math.round(browRaise * 100)}%`,
      });
    }

    const browFurrow = Math.max(dDelta('browDownLeft'), dDelta('browDownRight'));
    if (browFurrow >= 0.26) {
      cues.push({
        id: 'brow-furrow',
        category: 'brows',
        label: 'Brow lowered',
        strength: browFurrow,
        detail: `${Math.round(browFurrow * 100)}%`,
      });
    }

    const leftPress = dDelta('mouthPressLeft');
    const rightPress = dDelta('mouthPressRight');
    const lipPress = Math.max(leftPress, rightPress);
    const lipRoll = Math.max(dDelta('mouthRollUpper'), dDelta('mouthRollLower'));
    const lipTighten = Math.max(lipPress, lipRoll);
    if (lipTighten >= 0.25) {
      cues.push({
        id: 'lip-tighten',
        category: 'mouth',
        label: lipRoll > lipPress ? 'Lips rolled in' : 'Lip press',
        strength: lipTighten,
        detail: lipPress >= lipRoll && Math.abs(leftPress - rightPress) >= .16
          ? `L ${Math.round(leftPress * 100)}% / R ${Math.round(rightPress * 100)}%`
          : `${Math.round(lipTighten * 100)}%`,
      });
    }

    const smileL = dDelta('mouthSmileLeft');
    const smileR = dDelta('mouthSmileRight');
    const smileAvg = (smileL + smileR) / 2;
    const smileAsym = Math.abs(smileL - smileR);
    if (smileAsym >= 0.16 && Math.max(smileL, smileR) >= 0.25) {
      cues.push({
        id: 'smile-asym',
        category: 'mouth',
        label: 'Uneven smile shape',
        strength: smileAsym,
        detail: `L ${Math.round(smileL * 100)}% / R ${Math.round(smileR * 100)}%`,
      });
    } else if (smileAvg >= 0.25) {
      cues.push({
        id: 'smile',
        category: 'mouth',
        label: 'Smile shape',
        strength: smileAvg,
        detail: `${Math.round(smileAvg * 100)}%`,
      });
    }

    const jawOpen = Math.max(dDelta('jawOpen'), (pose.face.jaw - (rest?.face.jaw ?? 0)) * 0.6);
    if (jawOpen >= 0.28) {
      cues.push({
        id: 'jaw-open',
        category: 'mouth',
        label: 'Jaw open',
        strength: Math.min(1, jawOpen),
        detail: `${Math.round(Math.min(1, jawOpen) * 100)}%`,
      });
    }

    const lookX = pose.face.lookX - (rest?.face.lookX ?? 0);
    const lookY = pose.face.lookY - (rest?.face.lookY ?? 0);
    const lookMag = Math.hypot(lookX, lookY);
    if (lookMag >= 0.34 && eyelids(pose, rest).open) {
      cues.push({
        id: 'gaze-shift',
        category: 'eyes',
        label: 'Gaze shift',
        strength: Math.min(1, lookMag),
        detail: Math.abs(lookX) >= Math.abs(lookY)
          ? lookX > 0 ? 'Right' : 'Left'
          : lookY > 0 ? 'Up' : 'Down',
      });
    }

    const yawDeg = Math.round(((pose.face.yaw - (rest?.face.yaw ?? 0)) * 180) / Math.PI);
    const pitchDeg = Math.round(((pose.face.pitch - (rest?.face.pitch ?? 0)) * 180) / Math.PI);
    const rollDeg = Math.round(((pose.face.roll - (rest?.face.roll ?? 0)) * 180) / Math.PI);
    const angles: string[] = [];
    const degrees = (n: number) => `${n > 0 ? '+' : ''}${n}°`;
    if (Math.abs(yawDeg) >= 12) angles.push(`${degrees(yawDeg)} turn`);
    if (Math.abs(pitchDeg) >= 11) angles.push(`${degrees(pitchDeg)} pitch`);
    if (Math.abs(rollDeg) >= 12) angles.push(`${degrees(rollDeg)} tilt`);
    if (angles.length) {
      cues.push({
        id: 'head-shift',
        category: 'head',
        label: 'Head shift',
        strength: Math.min(1, Math.max(Math.abs(yawDeg), Math.abs(pitchDeg), Math.abs(rollDeg)) / 45),
        detail: angles.join(' · '),
      });
    }
  }

  if (vocal) {
    if (vocal.speaking && vocal.level >= 0.58) {
      const pitch = vocal.pitchBand === 'unclear' || vocal.pitchBand === 'silent'
        ? '' : `${vocal.pitchBand} pitch · `;
      cues.push({
        id: 'vocal-emphasis',
        category: 'voice',
        label: 'High audio level',
        strength: vocal.level,
        detail: `${pitch}${Math.round(vocal.level * 100)}%`,
      });
    } else if (!vocal.speaking && vocal.pauseMs >= 1100 && vocal.pauseMs <= 12000) {
      cues.push({
        id: 'vocal-pause',
        category: 'voice',
        label: 'Quiet interval',
        strength: Math.min(1, vocal.pauseMs / 3000),
        detail: `${(vocal.pauseMs / 1000).toFixed(1)}s`,
      });
    }
  }

  return cues;
}

export function rankRegionChanges(
  pose: Pose | null,
  rest: ReferenceFace | null = null,
): Record<CloseupRegion, number> {
  if (!pose) {
    return { brows: 0, eyes: 0, mouth: 0, head: 0 };
  }
  const d: Partial<FaceDetails> = pose.details ?? {};
  const rd: Partial<FaceDetails> = rest?.details ?? {};
  const rf = rest?.face;
  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  const dDiff = (k: keyof FaceDetails) => d[k] === undefined ? 0 : Math.abs(d[k] - (rd[k] ?? 0));

  const brows = clamp01(Math.max(
    Math.abs(pose.face.brows - (rf?.brows ?? 0)),
    dDiff('browInnerUp'),
    dDiff('browOuterUpLeft'),
    dDiff('browOuterUpRight'),
    dDiff('browDownLeft'),
    dDiff('browDownRight'),
  ));

  const gazeDelta = eyelids(pose, rest).open
    ? Math.hypot(pose.face.lookX - (rf?.lookX ?? 0), pose.face.lookY - (rf?.lookY ?? 0)) * 0.9
    : 0;
  const eyes = clamp01(Math.max(
    Math.abs(pose.face.blinkLeft - (rf?.blinkLeft ?? 0)),
    Math.abs(pose.face.blinkRight - (rf?.blinkRight ?? 0)),
    dDiff('eyeBlinkLeft'),
    dDiff('eyeBlinkRight'),
    dDiff('eyeWideLeft'),
    dDiff('eyeWideRight'),
    dDiff('eyeSquintLeft'),
    dDiff('eyeSquintRight'),
    gazeDelta,
  ));

  const mouth = clamp01(Math.max(
    Math.abs(pose.face.smile - (rf?.smile ?? 0)),
    Math.abs(pose.face.frown - (rf?.frown ?? 0)),
    Math.abs(pose.face.round - (rf?.round ?? 0)),
    Math.abs((pose.face.jaw ?? 0) - (rf?.jaw ?? 0)) * 0.6,
    dDiff('jawOpen'),
    dDiff('jawLeft'),
    dDiff('jawRight'),
    dDiff('mouthLeft'),
    dDiff('mouthRight'),
    dDiff('mouthRollUpper'),
    dDiff('mouthRollLower'),
    dDiff('mouthSmileLeft'),
    dDiff('mouthSmileRight'),
    dDiff('mouthPucker'),
    dDiff('mouthFunnel'),
    dDiff('mouthFrownLeft'),
    dDiff('mouthFrownRight'),
    dDiff('mouthPressLeft'),
    dDiff('mouthPressRight'),
    dDiff('mouthUpperUpLeft'),
    dDiff('mouthUpperUpRight'),
    dDiff('mouthLowerDownLeft'),
    dDiff('mouthLowerDownRight'),
    dDiff('mouthStretchLeft'),
    dDiff('mouthStretchRight'),
  ));

  const head = clamp01(Math.max(
    Math.abs(pose.face.yaw - (rf?.yaw ?? 0)),
    Math.abs(pose.face.pitch - (rf?.pitch ?? 0)),
    Math.abs(pose.face.roll - (rf?.roll ?? 0)),
  ) / 0.42);

  return { brows, eyes, mouth, head };
}

export class CueTracker {
  private blinkTimestamps: number[] = [];
  private faceSinceMs: number | null = null;
  private lastUpdateMs: number | null = null;
  private eyesWereOpen = false;
  private closedSinceMs: number | null = null;
  private previousActiveIds = new Set<string>();
  private lastLoggedAt = new Map<string, number>();
  private logEntries: CueLogEntry[] = [];
  private seq = 1;
  private startMs: number | null = null;
  private activeRegion: CloseupRegion | null = null;
  private regionHeldSinceMs: number | null = null;
  private candidateRegion: CloseupRegion | null = null;
  private candidateSinceMs: number | null = null;
  private historyBins: ActivitySample[] = [];
  private lastHistoryBin: number | null = null;

  private resetBlinks(): void {
    this.blinkTimestamps.length = 0;
    this.faceSinceMs = null;
    this.eyesWereOpen = false;
    this.closedSinceMs = null;
  }

  private resetFocusState(): void {
    this.activeRegion = null;
    this.regionHeldSinceMs = null;
    this.candidateRegion = null;
    this.candidateSinceMs = null;
  }

  reset(): void {
    this.resetBlinks();
    this.resetFocusState();
    this.historyBins = [];
    this.lastHistoryBin = null;
    this.lastUpdateMs = null;
    this.previousActiveIds.clear();
    this.clearLog();
    this.startMs = null;
  }

  clearLog(): void {
    // Keep current onsets so holding a pose doesn't immediately refill a cleared log.
    this.logEntries = [];
    this.lastLoggedAt.clear();
  }

  private observeBlink(pose: Pose, rest: ReferenceFace | null, nowMs: number) {
    this.faceSinceMs ??= nowMs;
    const { open, closed } = eyelids(pose, rest);
    // Require an open → both closed → open cycle. Ignore winks, sustained
    // closures, starting with closed eyes, and threshold noise on reopening.
    if (open) {
      if (this.closedSinceMs !== null) {
        const duration = nowMs - this.closedSinceMs;
        const last = this.blinkTimestamps.at(-1) ?? -Infinity;
        if (duration >= 40 && duration <= 650 && nowMs - last >= 140) {
          this.blinkTimestamps.push(nowMs);
        }
      }
      this.closedSinceMs = null;
      this.eyesWereOpen = true;
    } else if (closed && this.eyesWereOpen) {
      this.closedSinceMs = nowMs;
      this.eyesWereOpen = false;
    }
    while (this.blinkTimestamps.length && nowMs - this.blinkTimestamps[0]! >= BLINK_WINDOW_MS) {
      this.blinkTimestamps.shift();
    }
  }

  private updateFocus(
    pose: Pose | null,
    scores: Record<CloseupRegion, number>,
    focusMode: FocusMode,
    nowMs: number,
  ): CloseupRegion | null {
    if (!pose || focusMode === 'off') {
      this.resetFocusState();
      return null;
    }

    if (focusMode !== 'auto') {
      if (this.activeRegion !== focusMode) this.regionHeldSinceMs = nowMs;
      this.activeRegion = focusMode;
      this.candidateRegion = null;
      this.candidateSinceMs = null;
      return this.activeRegion;
    }

    let bestRegion: CloseupRegion = CLOSEUP_REGIONS[0]!;
    let bestScore = scores[bestRegion];
    for (const region of CLOSEUP_REGIONS.slice(1)) {
      const score = scores[region];
      if (score > bestScore) {
        bestRegion = region;
        bestScore = score;
      }
    }

    if (!this.activeRegion) {
      if (bestScore >= FOCUS_MIN_SCORE) {
        if (this.candidateRegion === bestRegion) {
          if (nowMs - (this.candidateSinceMs ?? nowMs) >= FOCUS_LEAD_MS) {
            this.activeRegion = bestRegion;
            this.regionHeldSinceMs = nowMs;
            this.candidateRegion = null;
            this.candidateSinceMs = null;
          }
        } else {
          this.candidateRegion = bestRegion;
          this.candidateSinceMs = nowMs;
        }
      } else {
        this.candidateRegion = null;
        this.candidateSinceMs = null;
      }
      return this.activeRegion;
    }

    const activeScore = scores[this.activeRegion];
    const shouldSwitch = bestRegion !== this.activeRegion
      && bestScore >= FOCUS_MIN_SCORE
      && (bestScore > activeScore + FOCUS_SWITCH_MARGIN || activeScore < FOCUS_MIN_SCORE * 0.5);

    if (!shouldSwitch) {
      this.candidateRegion = null;
      this.candidateSinceMs = null;
      return this.activeRegion;
    }

    if (this.candidateRegion !== bestRegion) {
      this.candidateRegion = bestRegion;
      this.candidateSinceMs = nowMs;
    }

    const leadElapsed = nowMs - (this.candidateSinceMs ?? nowMs) >= FOCUS_LEAD_MS;
    const holdElapsed = nowMs - (this.regionHeldSinceMs ?? nowMs) >= FOCUS_HOLD_MS;
    if (leadElapsed && holdElapsed) {
      this.activeRegion = bestRegion;
      this.regionHeldSinceMs = nowMs;
      this.candidateRegion = null;
      this.candidateSinceMs = null;
    }
    return this.activeRegion;
  }

  private pushHistory(nowMs: number, motionLevel: number | null, audioLevel: number | null): void {
    const bin = Math.max(0, Math.floor(nowMs / HISTORY_BIN_MS));
    const clampVal = (v: number | null) => (v === null ? null : Math.max(0, Math.min(1, v)));
    const nextSample: ActivitySample = { motion: clampVal(motionLevel), audio: clampVal(audioLevel) };

    if (this.lastHistoryBin === null) {
      this.historyBins = [nextSample];
    } else if (bin === this.lastHistoryBin) {
      const prev = this.historyBins[this.historyBins.length - 1]!;
      const merge = (a: number | null, b: number | null) =>
        a !== null && b !== null ? Math.max(a, b) : (b ?? a);
      this.historyBins[this.historyBins.length - 1] = {
        motion: merge(prev.motion, nextSample.motion),
        audio: merge(prev.audio, nextSample.audio),
      };
    } else {
      const binDiff = bin - this.lastHistoryBin;
      // Every dashboard sample spans 100 ms, even at a low camera frame rate.
      const skipped = Math.min(binDiff - 1, HISTORY_MAX_BINS - 1);
      for (let i = 0; i < skipped; i++) {
        this.historyBins.push({ motion: null, audio: null });
      }
      this.historyBins.push(nextSample);
      if (this.historyBins.length > HISTORY_MAX_BINS) this.historyBins = this.historyBins.slice(-HISTORY_MAX_BINS);
    }

    this.lastHistoryBin = bin;
  }

  update(
    pose: Pose | null,
    rest: ReferenceFace | null,
    vocal: VocalMetrics | null,
    nowMs: number = performance.now(),
    focusMode: FocusMode = 'auto',
    clockOriginMs?: number,
  ): CueSnapshot {
    if (this.lastUpdateMs !== null && nowMs < this.lastUpdateMs) this.reset();
    // Clip labels follow the playhead across seeks. A camera uses elapsed
    // capture time so its first observation starts at zero.
    this.startMs ??= clockOriginMs ?? nowMs;
    if (!pose || (this.lastUpdateMs !== null && nowMs - this.lastUpdateMs > MAX_FRAME_GAP_MS)) {
      this.resetBlinks();
      this.resetFocusState();
    } else if (this.lastUpdateMs !== null && nowMs - this.lastUpdateMs > 2 * FOCUS_LEAD_MS) {
      // Two isolated observations cannot establish a continuous lead.
      this.candidateRegion = null;
      this.candidateSinceMs = null;
    }
    this.lastUpdateMs = nowMs;
    if (pose) this.observeBlink(pose, rest, nowMs);
    const observedMs = Math.min(BLINK_WINDOW_MS, nowMs - (this.faceSinceMs ?? nowMs));
    const blinkReady = observedMs >= BLINK_WARMUP_MS;
    const blinkRatePerMin = blinkReady ? Math.round(this.blinkTimestamps.length * 60_000 / observedMs) : 0;

    const regionScores = rankRegionChanges(pose, rest);
    const activeRegion = this.updateFocus(pose, regionScores, focusMode, nowMs);
    const motionLevel = pose
      ? Math.max(regionScores.brows, regionScores.eyes, regionScores.mouth, regionScores.head)
      : null;
    const audioLevel = vocal ? Math.max(0, Math.min(1, vocal.level)) : null;
    this.pushHistory(nowMs, motionLevel, audioLevel);

    const activeCues = detectObservableCues(pose, rest, vocal);
    const nextActiveIds = new Set<string>();
    for (const cue of activeCues) {
      nextActiveIds.add(cue.id);
      const isFreshOnset = !this.previousActiveIds.has(cue.id);
      const prev = this.lastLoggedAt.get(cue.id) ?? -Infinity;
      if (isFreshOnset && nowMs - prev >= 1600) {
        this.lastLoggedAt.set(cue.id, nowMs);
        this.logEntries = [
          {
            id: this.seq++,
            timeLabel: formatTime(nowMs - this.startMs),
            category: cue.category,
            label: cue.label,
            detail: cue.detail,
          },
          ...this.logEntries.slice(0, 7),
        ];
      }
    }
    this.previousActiveIds = nextActiveIds;

    return {
      activeCues,
      blinkRatePerMin,
      blinkReady,
      log: this.logEntries,
      activeRegion,
      regionScores,
      motionLevel,
      history: [...this.historyBins],
    };
  }
}
