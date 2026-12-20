import type { ReactNode } from 'react';

// Read-only boundary. The parent owns measurements, rendering, calibration and media.
export type Focus = 'auto' | 'brows' | 'eyes' | 'mouth' | 'head' | 'off';
export type Region = 'head' | 'eyes' | 'brows' | 'cheeks' | 'mouth';
export type Tuning = Record<Region, number> & { gaze: boolean; hands: boolean };
export type Signal = Readonly<{ label: string; value: number }>; // 0..1
export type Cue = Readonly<{
  id: string; category: 'brows' | 'eyes' | 'mouth' | 'head' | 'voice';
  label: string; detail: string; strength: number;
}>;
export type LogEntry = Readonly<{
  id: number; category: Cue['category']; timeLabel: string; label: string; detail: string;
}>;

export interface ObservationProps {
  source: 'off' | 'camera' | 'clip';
  paused: boolean;
  status: 'off' | 'starting' | 'searching' | 'multiple' | 'tracking' | 'error';
  // Empty whenever tracking is unavailable. Nodes are rendered by the parent.
  faceMap: ReactNode;
  closeup: ReactNode;
  focus: Focus;
  activeRegion: Exclude<Focus, 'auto' | 'off'> | null;
  onFocus: (value: Focus) => void;
  angles: Readonly<{ turn: number; nod: number; tilt: number }> | null; // degrees
  pointCount: number;
  blinkRate: number | null; // null while warming up
  overview: readonly Signal[]; // 8 when available
  signals: readonly Signal[]; // all 51 when available
  cues: readonly Cue[];
  log: readonly LogEntry[]; // newest first, no stored frames
  onClearLog: () => void;
  audio: Readonly<{
    level: number; // 0..1
    pitchBand: 'silent' | 'unclear' | 'low' | 'mid' | 'high';
    pauseMs: number;
    speaking: boolean;
  }> | null;
  // Up to 100 samples, oldest first, equal 100 ms bins, 0..1. Null means missing.
  history: readonly Readonly<{ motion: number | null; audio: number | null }>[];
}

export interface AdjustmentProps {
  tuning: Readonly<Tuning>; // regional gains 0..200, step 5
  update: (next: Tuning) => void;
  tracking: boolean; // parent also disables calibration when a clip is paused
  calibrated: boolean;
  calibrating: boolean;
  calibrate: () => void;
  reset: () => void;
  // Representative input/output movement per region in 0..1, if available.
  comparison: Readonly<Record<Region, { input: number; output: number }>> | null;
}
