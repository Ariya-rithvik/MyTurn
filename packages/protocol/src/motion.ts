import {
  LIVE_EXPRESSIONS,
  LIVE_INPUT_SOURCES,
  MAX_LINE_CODEPOINTS,
  MOUTH_POSES,
} from './constants.js';
import type { MouthPose } from './types.js';

// Animation controls only. Face shape, pixels and audio never belong here.
export const neutral = {
  yaw: 0, pitch: 0, roll: 0, blinkLeft: 0, blinkRight: 0,
  smile: 0, frown: 0, jaw: 0, round: 0, brows: 0, lookX: 0, lookY: 0,
};

export type Controls = typeof neutral;
export type LiveExpression = (typeof LIVE_EXPRESSIONS)[number];
export type LiveInputSource = (typeof LIVE_INPUT_SOURCES)[number];
export type AvatarStyle = 'studio' | 'winter';

// The bundled Face Landmarker model's movement coefficients, excluding _neutral.
// This allowlist deliberately excludes raw face coordinates and model metadata.
export const FACE_DETAIL_KEYS = [
  'browDownLeft', 'browDownRight', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight',
  'cheekPuff', 'cheekSquintLeft', 'cheekSquintRight',
  'eyeBlinkLeft', 'eyeBlinkRight', 'eyeLookDownLeft', 'eyeLookDownRight',
  'eyeLookInLeft', 'eyeLookInRight', 'eyeLookOutLeft', 'eyeLookOutRight',
  'eyeLookUpLeft', 'eyeLookUpRight', 'eyeSquintLeft', 'eyeSquintRight',
  'eyeWideLeft', 'eyeWideRight', 'jawForward', 'jawLeft', 'jawOpen', 'jawRight',
  'mouthClose', 'mouthDimpleLeft', 'mouthDimpleRight', 'mouthFrownLeft', 'mouthFrownRight',
  'mouthFunnel', 'mouthLeft', 'mouthLowerDownLeft', 'mouthLowerDownRight',
  'mouthPressLeft', 'mouthPressRight', 'mouthPucker', 'mouthRight',
  'mouthRollLower', 'mouthRollUpper', 'mouthShrugLower', 'mouthShrugUpper',
  'mouthSmileLeft', 'mouthSmileRight', 'mouthStretchLeft', 'mouthStretchRight',
  'mouthUpperUpLeft', 'mouthUpperUpRight', 'noseSneerLeft', 'noseSneerRight',
] as const;
export type FaceDetailKey = (typeof FACE_DETAIL_KEYS)[number];
export type FaceDetails = Record<FaceDetailKey, number>;

export interface LivePrediction {
  word: string;
  confidence: number;
}

export interface LiveAvatarState {
  mouthPose: MouthPose;
  expression: LiveExpression;
  style?: AvatarStyle;
  text?: string | undefined;
  spokenWord?: string | undefined;
  utteranceId?: string | undefined;
  predictedWord?: string | undefined;
  predictedConfidence?: number | undefined;
  predictions?: LivePrediction[] | undefined;
  inputSource?: LiveInputSource | undefined;
  speaking?: boolean | undefined;
}

export interface MouthSignals {
  jawOpen: number;
  mouthClose: number;
  mouthFunnel: number;
  mouthPucker: number;
  mouthSmile: number;
  mouthFrown: number;
  mouthStretch: number;
  mouthPress: number;
  mouthUpperUp: number;
  mouthLowerDown: number;
  browUp: number;
  eyeWide: number;
  cheekSquint: number;
}

export interface Pose {
  face: Controls;
  /** Optional for older clients. Values run from 0 to 1 in steps of 0.001. */
  details?: FaceDetails;
  // Up to two sets of 21 rig points (x,y,z relative to the avatar).
  hands: number[][];
  /** Arm assignment in mirrored screen coordinates, in the same order as hands. */
  handSides?: Array<'left' | 'right'>;
}

export interface Motion {
  type: 'MOTION';
  turnId: string;
  seq: number;
  pose: Pose | null;
  live?: LiveAvatarState | undefined;
}

const LIVE_KEYS = new Set([
  'mouthPose',
  'expression',
  'style',
  'text',
  'spokenWord',
  'utteranceId',
  'predictedWord',
  'predictedConfidence',
  'predictions',
  'inputSource',
  'speaking',
]);

function isLiveAvatarState(input: unknown): input is LiveAvatarState {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const live = input as Record<string, unknown>;
  for (const key of Object.keys(live)) {
    if (!LIVE_KEYS.has(key)) return false;
  }
  if (typeof live.mouthPose !== 'string' || !(MOUTH_POSES as readonly string[]).includes(live.mouthPose)) {
    return false;
  }
  if (typeof live.expression !== 'string' || !(LIVE_EXPRESSIONS as readonly string[]).includes(live.expression)) {
    return false;
  }
  if (live.style !== undefined && live.style !== 'studio' && live.style !== 'winter') return false;
  if (live.text !== undefined && (typeof live.text !== 'string' || Array.from(live.text).length > MAX_LINE_CODEPOINTS)) {
    return false;
  }
  if (
    live.spokenWord !== undefined &&
    (typeof live.spokenWord !== 'string' || Array.from(live.spokenWord).length > MAX_LINE_CODEPOINTS)
  ) {
    return false;
  }
  if (live.utteranceId !== undefined && (typeof live.utteranceId !== 'string' || live.utteranceId.length > 64)) {
    return false;
  }
  if (live.predictedWord !== undefined && (typeof live.predictedWord !== 'string' || live.predictedWord.length > 64)) {
    return false;
  }
  if (
    live.predictedConfidence !== undefined &&
    (typeof live.predictedConfidence !== 'number' ||
      !Number.isFinite(live.predictedConfidence) ||
      live.predictedConfidence < 0 ||
      live.predictedConfidence > 1)
  ) {
    return false;
  }
  if (live.predictions !== undefined) {
    if (!Array.isArray(live.predictions) || live.predictions.length > 3) return false;
    for (const item of live.predictions) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
      const p = item as Record<string, unknown>;
      if (Object.keys(p).length !== 2) return false;
      if (typeof p.word !== 'string' || p.word.length === 0 || p.word.length > 64) return false;
      if (typeof p.confidence !== 'number' || !Number.isFinite(p.confidence) || p.confidence < 0 || p.confidence > 1) {
        return false;
      }
    }
  }
  if (
    live.inputSource !== undefined &&
    (typeof live.inputSource !== 'string' || !(LIVE_INPUT_SOURCES as readonly string[]).includes(live.inputSource))
  ) {
    return false;
  }
  if (live.speaking !== undefined && typeof live.speaking !== 'boolean') {
    return false;
  }
  return true;
}

const CONTROL_KEYS = Object.keys(neutral) as (keyof Controls)[];

function isFaceDetails(details: FaceDetails): boolean {
  if (!details || typeof details !== 'object' || Array.isArray(details) ||
      Object.keys(details).length !== FACE_DETAIL_KEYS.length) return false;
  for (const key of FACE_DETAIL_KEYS) {
    const score = details[key];
    if (!Object.hasOwn(details, key) || !Number.isFinite(score) || score < 0 || score > 1 ||
        !Number.isInteger(score * 1000)) return false;
  }
  return true;
}

export function isMotion(input: unknown): input is Motion {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const m = input as Motion;
  const keysCount = Object.keys(m).length;
  if (
    m.type !== 'MOTION' ||
    (keysCount !== 4 && !(keysCount === 5 && m.live !== undefined)) ||
    typeof m.turnId !== 'string' ||
    m.turnId.length > 100 ||
    !Number.isSafeInteger(m.seq) ||
    m.seq < 0
  ) {
    return false;
  }
  if (m.live !== undefined && !isLiveAvatarState(m.live)) return false;
  if (m.pose === null) return true;
  if (!m.pose || typeof m.pose !== 'object') return false;
  const { face, hands, handSides, details } = m.pose;
  if (Object.keys(m.pose).length !== 2 + Number(handSides !== undefined) + Number(details !== undefined)) return false;
  if (details !== undefined && !isFaceDetails(details)) return false;
  return (
    !!face &&
    typeof face === 'object' &&
    Object.keys(face).length === CONTROL_KEYS.length &&
    CONTROL_KEYS.every((key) => Number.isFinite(face[key]) && Math.abs(face[key]) <= 1) &&
    Array.isArray(hands) &&
    hands.length <= 2 &&
    (handSides === undefined ||
      (Array.isArray(handSides) &&
        handSides.length === hands.length &&
        handSides.every((side) => side === 'left' || side === 'right') &&
        new Set(handSides).size === handSides.length)) &&
    hands.every(
      (hand) =>
        Array.isArray(hand) &&
        hand.length === 63 &&
        hand.every((v) => Number.isFinite(v) && Math.abs(v) <= 3),
    )
  );
}
