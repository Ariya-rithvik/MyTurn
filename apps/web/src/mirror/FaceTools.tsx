import { useEffect, useMemo, useRef } from 'react';
import { FACE_DETAIL_KEYS, type FaceDetails, type Pose } from '@myturn/protocol';
import AdjustmentPanel from './dashboard/AdjustmentPanel.js';
import ObservationPanel from './dashboard/ObservationPanel.js';
import type {
  AdjustmentProps as DashboardAdjustmentProps,
  Cue,
  Focus,
  LogEntry,
  Signal,
} from './dashboard/contract.js';
import type { ActivitySample, CueLogEntry, CueObservation, VocalMetrics } from './cueAnalyzer.js';
import { defaultTuning, type CalibrationPhase, type Tuning } from './faceTuning.js';

export interface FaceFrame {
  pose: Pose;
  points?: Float32Array | undefined;
  aspect: number;
}

// Ordered MediaPipe feature contours. Only the local monitor receives these positions.
const lines: readonly (readonly number[])[] = [
  [10,338,297,332,284,251,389,356,454,323,361,288,397,365,379,378,400,377,152,148,176,149,150,136,172,58,132,93,234,127,162,21,54,103,67,109,10],
  [168,6,197,195,5,4,1,19,94,2], [98,97,2,326,327],
  [70,63,105,66,107], [336,296,334,293,300],
  [33,246,161,160,159,158,157,173,133,155,154,153,145,144,163,7,33],
  [362,398,384,385,386,387,388,466,263,249,390,373,374,380,381,382,362],
  [469,470,471,472,469], [474,475,476,477,474],
  [61,185,40,39,37,0,267,269,270,409,291,375,321,405,314,17,84,181,91,146,61],
  [78,191,80,81,82,13,312,311,310,415,308,324,318,402,317,14,87,178,88,95,78],
];

type CloseupRegion = Exclude<Focus, 'auto' | 'off'>;

const CLOSEUP_LANDMARKS: Record<CloseupRegion, readonly number[]> = {
  brows: [70, 63, 105, 66, 107, 336, 296, 334, 293, 300, 168, 9],
  eyes: [
    33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7,
    362, 398, 384, 385, 386, 387, 388, 466, 263, 249, 390, 373, 374, 380, 381, 382,
    469, 470, 471, 472, 474, 475, 476, 477,
  ],
  mouth: [
    61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146,
    78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95,
  ],
  head: [
    10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377,
    152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
    168, 6, 197, 195, 5, 4, 1, 19, 94, 2,
  ],
};

const CLOSEUP_LINES: Record<CloseupRegion, readonly number[]> = {
  brows: [3, 4],
  eyes: [5, 6, 7, 8],
  mouth: [9, 10],
  head: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
};

// Keep coordinates in the adapter. The dashboard receives ordinary canvas
// elements, so even the slots' React props contain no frame or point arrays.
function useFaceMap(frame: FaceFrame | null) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const pts = frame?.points;
    const ctx = canvas.current?.getContext('2d');
    if (!ctx || !pts || !frame) return;
    const { width, height } = ctx.canvas;
    ctx.clearRect(0, 0, width, height);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < pts.length; i += 2) {
      minX = Math.min(minX, pts[i]!);
      minY = Math.min(minY, pts[i + 1]!);
      maxX = Math.max(maxX, pts[i]!);
      maxY = Math.max(maxY, pts[i + 1]!);
    }
    const scale = 0.88 * Math.min(
      width / Math.max(0.01, (maxX - minX) * frame.aspect),
      height / Math.max(0.01, maxY - minY),
    );
    const x = (i: number) => width / 2 + (pts[i * 2]! - (maxX + minX) / 2) * scale * frame.aspect;
    const y = (i: number) => height / 2 + (pts[i * 2 + 1]! - (maxY + minY) / 2) * scale;
    ctx.fillStyle = '#91ddd2ab';
    for (let i = 0; i < pts.length / 2; i++) {
      ctx.beginPath();
      ctx.arc(x(i), y(i), 1.7, 0, 2 * Math.PI);
      ctx.fill();
    }
    ctx.lineJoin = 'round';
    lines.forEach((indices, k) => {
      ctx.lineWidth = k < 3 ? 1.7 : 3;
      ctx.strokeStyle = k < 3 ? '#88ebd6a6' : k > 8 ? '#ffc680' : '#9dffdf';
      ctx.beginPath();
      indices.forEach((i, index) => (index ? ctx.lineTo(x(i), y(i)) : ctx.moveTo(x(i), y(i))));
      ctx.stroke();
    });
  }, [frame]);
  return frame ? <canvas className="face-map" width={440} height={400} ref={canvas} aria-label="Mirrored face outline on this device" /> : null;
}

function useCloseupMap(frame: FaceFrame | null, region: CloseupRegion | null, pinned: boolean, reducedMotion: boolean) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const boxRef = useRef<{
    region: CloseupRegion;
    cx: number;
    cy: number;
    spanX: number;
    spanY: number;
  } | null>(null);

  useEffect(() => {
    const pts = frame?.points;
    const ctx = canvas.current?.getContext('2d');
    if (!ctx || !pts || !frame || !region) {
      boxRef.current = null;
      return;
    }

    const indices = CLOSEUP_LANDMARKS[region];
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const idx of indices) {
      const px = pts[idx * 2]! * frame.aspect;
      const py = pts[idx * 2 + 1]!;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }

    const targetCx = (minX + maxX) / 2;
    const targetCy = (minY + maxY) / 2;
    const targetSpanX = Math.max(0.08 * frame.aspect, (maxX - minX) * 1.48);
    const targetSpanY = Math.max(0.06, (maxY - minY) * 1.48);

    const prev = boxRef.current;
    // Pinning locks the selected feature. Reframe when the person moves
    // closer or shifts far enough that smoothing would crop a contour.
    if (!prev || prev.region !== region
      || Math.max(maxX - prev.cx, prev.cx - minX) > prev.spanX * .48
      || Math.max(maxY - prev.cy, prev.cy - minY) > prev.spanY * .48
      || (targetSpanX < prev.spanX * .55 && targetSpanY < prev.spanY * .7)) {
      boxRef.current = { region, cx: targetCx, cy: targetCy, spanX: targetSpanX, spanY: targetSpanY };
    } else if (pinned || reducedMotion) {
      // Hold pinned framing steady to avoid speech or micro-jitter pumping the crop box.
      const dx = Math.abs(targetCx - prev.cx);
      const dy = Math.abs(targetCy - prev.cy);
      if (dx > prev.spanX * 0.22 || dy > prev.spanY * 0.22) {
        const step = reducedMotion ? 1 : 0.28;
        prev.cx += (targetCx - prev.cx) * step;
        prev.cy += (targetCy - prev.cy) * step;
      }
    } else {
      prev.cx += (targetCx - prev.cx) * 0.22;
      prev.cy += (targetCy - prev.cy) * 0.22;
      prev.spanX += (targetSpanX - prev.spanX) * 0.2;
      prev.spanY += (targetSpanY - prev.spanY) * 0.2;
    }

    const box = boxRef.current!;
    const { width, height } = ctx.canvas;
    ctx.clearRect(0, 0, width, height);
    const scale = 0.88 * Math.min(width / Math.max(0.01, box.spanX), height / Math.max(0.01, box.spanY));
    const px = (i: number) => width / 2 + (pts[i * 2]! * frame.aspect - box.cx) * scale;
    const py = (i: number) => height / 2 + (pts[i * 2 + 1]! - box.cy) * scale;

    ctx.fillStyle = '#9ee9d8b5';
    for (const idx of indices) {
      ctx.beginPath();
      ctx.arc(px(idx), py(idx), 2.1, 0, 2 * Math.PI);
      ctx.fill();
    }

    ctx.lineJoin = 'round';
    for (const lineIdx of CLOSEUP_LINES[region]) {
      const linePts = lines[lineIdx]!;
      ctx.lineWidth = lineIdx < 3 ? 2 : 3.2;
      ctx.strokeStyle = lineIdx > 8 ? '#ffc680' : '#9dffdf';
      ctx.beginPath();
      linePts.forEach((ptIdx, k) => (k ? ctx.lineTo(px(ptIdx), py(ptIdx)) : ctx.moveTo(px(ptIdx), py(ptIdx))));
      ctx.stroke();
    }
  }, [frame, region, pinned, reducedMotion]);

  return frame && region ? (
    <canvas
      className="face-map"
      width={280}
      height={160}
      ref={canvas}
      aria-label={`Magnified ${region} contour on this device`}
    />
  ) : null;
}

function buildOverview(d: FaceDetails): Signal[] {
  return [
    { label: 'Left blink', value: d.eyeBlinkLeft },
    { label: 'Right blink', value: d.eyeBlinkRight },
    { label: 'Left brow lift', value: d.browOuterUpLeft },
    { label: 'Right brow lift', value: d.browOuterUpRight },
    { label: 'Left smile', value: d.mouthSmileLeft },
    { label: 'Right smile', value: d.mouthSmileRight },
    { label: 'Jaw open', value: d.jawOpen },
    { label: 'Lips pursed', value: d.mouthPucker },
  ];
}

function buildAllSignals(d: FaceDetails): Signal[] {
  return FACE_DETAIL_KEYS.map((key) => ({
    label: key.replace(/([A-Z])/g, ' $1').toLowerCase(),
    value: d[key],
  }));
}

export interface ObservationProps {
  frame: FaceFrame | null;
  source?: 'off' | 'camera' | 'clip';
  paused?: boolean;
  status?: 'off' | 'starting' | 'searching' | 'multiple' | 'tracking' | 'error';
  focus?: Focus;
  activeRegion?: CloseupRegion | null;
  onFocus?: (value: Focus) => void;
  cues?: CueObservation[];
  cueLog?: CueLogEntry[];
  blinkRate?: number;
  blinkReady?: boolean;
  clip?: boolean;
  vocal?: VocalMetrics | null;
  history?: readonly ActivitySample[];
  reducedMotion?: boolean;
  onClearLog?: () => void;
}

export function Observation({
  frame,
  source,
  paused = false,
  status,
  focus = 'auto',
  activeRegion = null,
  onFocus = () => {},
  cues = [],
  cueLog = [],
  blinkRate = 0,
  blinkReady = false,
  clip = false,
  vocal = null,
  history = [],
  reducedMotion = false,
  onClearLog = () => {},
}: ObservationProps) {
  const resolvedSource: 'off' | 'camera' | 'clip' = source ?? (clip ? 'clip' : frame ? 'camera' : 'off');
  const resolvedStatus: 'off' | 'starting' | 'searching' | 'multiple' | 'tracking' | 'error' =
    status ?? (frame ? 'tracking' : 'off');
  const tracked = resolvedStatus === 'tracking' && resolvedSource !== 'off' ? frame : null;
  const details = tracked?.pose.details;
  const face = tracked?.pose.face;
  const mapped = useMemo(() => tracked?.points?.length === 956
    && tracked.points.every(Number.isFinite) && Number.isFinite(tracked.aspect) && tracked.aspect > 0
    ? tracked : null, [tracked]);
  const region = !mapped || focus === 'off' ? null : focus === 'auto' ? activeRegion : focus;
  const faceMap = useFaceMap(mapped);
  const closeup = useCloseupMap(mapped, region, focus !== 'auto', reducedMotion);

  const overview = useMemo<Signal[]>(() => (details ? buildOverview(details) : []), [details]);
  const signals = useMemo<Signal[]>(() => (details ? buildAllSignals(details) : []), [details]);

  const angles = face ? {
    turn: Math.round((face.yaw * 180) / Math.PI),
    nod: Math.round((face.pitch * 180) / Math.PI),
    tilt: Math.round((face.roll * 180) / Math.PI),
  } : null;

  const pointCount = (mapped?.points?.length ?? 0) / 2;

  const panelCues: readonly Cue[] = useMemo(() => cues.map((cue) => ({
    id: cue.id,
    category: cue.category,
    label: cue.label,
    detail: cue.detail,
    strength: cue.strength,
  })), [cues]);

  const panelLog: readonly LogEntry[] = useMemo(() => cueLog.map((entry) => ({
    id: entry.id,
    category: entry.category,
    timeLabel: entry.timeLabel,
    label: entry.label,
    detail: entry.detail,
  })), [cueLog]);

  const panelAudio = vocal ? {
    level: vocal.level,
    pitchBand: vocal.pitchBand,
    pauseMs: vocal.pauseMs,
    speaking: vocal.speaking,
  } : null;

  return (
    <ObservationPanel
      source={resolvedSource}
      paused={paused}
      status={resolvedStatus}
      faceMap={faceMap}
      closeup={closeup}
      focus={focus}
      activeRegion={region}
      onFocus={onFocus}
      angles={angles}
      pointCount={pointCount}
      blinkRate={face && blinkReady ? blinkRate : null}
      overview={overview}
      signals={signals}
      cues={panelCues}
      log={panelLog}
      onClearLog={onClearLog}
      audio={panelAudio}
      history={history}
    />
  );
}

export interface AdjustmentProps {
  tuning: Tuning;
  update: (next: Tuning) => void;
  tracking: boolean;
  calibrated: boolean;
  calibrating: boolean;
  calibrate: () => void;
  reset: () => void;
  comparison?: DashboardAdjustmentProps['comparison'];
  calibrationPhase?: CalibrationPhase;
  calibrationMessage?: string;
}

export function Adjustments({
  tuning = defaultTuning,
  update,
  tracking,
  calibrated,
  calibrating,
  calibrate,
  reset,
  comparison = null,
  calibrationPhase = 'idle',
  calibrationMessage = '',
}: AdjustmentProps) {
  return (
    <div style={{ display: 'grid', gap: '0.45rem' }}>
      <AdjustmentPanel
        tuning={tuning}
        update={update}
        tracking={tracking}
        calibrated={calibrated}
        calibrating={calibrating}
        calibrate={calibrate}
        reset={reset}
        comparison={comparison}
      />
      {calibrationMessage && (
        <p
          className={calibrationPhase === 'failed' ? 'alert-box' : 'face-note'}
          role={calibrationPhase === 'failed' ? 'alert' : 'status'}
          style={{ margin: 0 }}
        >
          {calibrationMessage}
        </p>
      )}
    </div>
  );
}
