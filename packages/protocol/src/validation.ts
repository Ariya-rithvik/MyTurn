import {
  ALLOWED_EXPRESSIONS,
  ALLOWED_VOICES,
  COMMAND_KINDS,
  ERROR_CODES,
  MAX_ALIAS_CODEPOINTS,
  MAX_LINE_CODEPOINTS,
  MAX_PROMPT_CODEPOINTS,
  MAX_ROOM_NAME_CODEPOINTS,
  PROTOCOL_VERSION,
} from './constants.js';
import type {
  ClientCommand,
  CommandKind,
  CommandPayloads,
  ErrorCode,
  ExpressionId,
  MouthPose,
  ServerEvent,
  VisemeMark,
  VoiceId,
} from './types.js';

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: ErrorCode; message: string };

export function countCodepoints(value: string): number {
  return Array.from(value).length;
}

export function stripDisallowedControlChars(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      out += ' ';
      continue;
    }
    if ((code >= 0x00 && code < 0x20) || code === 0x7f) {
      continue;
    }
    out += ch;
  }
  return out;
}

export function normalizeSingleLine(value: string): string {
  return stripDisallowedControlChars(value).replace(/\s+/g, ' ').trim();
}

export function validateLineText(raw: string): ValidationResult<string> {
  if (typeof raw !== 'string') {
    return { ok: false, code: 'INVALID', message: 'Line text must be plain text.' };
  }
  const normalized = normalizeSingleLine(raw);
  if (normalized.length === 0) {
    return { ok: false, code: 'INVALID', message: 'Write a short line before sharing.' };
  }
  if (countCodepoints(normalized) > MAX_LINE_CODEPOINTS) {
    return {
      ok: false,
      code: 'INVALID',
      message: `Keep each line within ${MAX_LINE_CODEPOINTS} characters.`,
    };
  }
  return { ok: true, value: normalized };
}

export function validateAlias(raw: string): ValidationResult<string> {
  if (typeof raw !== 'string') {
    return { ok: false, code: 'INVALID', message: 'Please enter a display name.' };
  }
  const normalized = normalizeSingleLine(raw);
  if (normalized.length === 0) {
    return { ok: false, code: 'INVALID', message: 'Please enter a display name.' };
  }
  if (countCodepoints(normalized) > MAX_ALIAS_CODEPOINTS) {
    return {
      ok: false,
      code: 'INVALID',
      message: `Display name must be at most ${MAX_ALIAS_CODEPOINTS} characters.`,
    };
  }
  return { ok: true, value: normalized };
}

export function validateRoomName(raw: string): ValidationResult<string> {
  const normalized = normalizeSingleLine(raw);
  if (normalized.length === 0) {
    return { ok: false, code: 'INVALID', message: 'Room name cannot be empty.' };
  }
  if (countCodepoints(normalized) > MAX_ROOM_NAME_CODEPOINTS) {
    return {
      ok: false,
      code: 'INVALID',
      message: `Room name must be at most ${MAX_ROOM_NAME_CODEPOINTS} characters.`,
    };
  }
  return { ok: true, value: normalized };
}

export function validatePrompt(raw: string): ValidationResult<string> {
  const normalized = normalizeSingleLine(raw);
  if (normalized.length === 0) {
    return { ok: false, code: 'INVALID', message: 'Prompt cannot be empty.' };
  }
  if (countCodepoints(normalized) > MAX_PROMPT_CODEPOINTS) {
    return {
      ok: false,
      code: 'INVALID',
      message: `Prompt must be at most ${MAX_PROMPT_CODEPOINTS} characters.`,
    };
  }
  return { ok: true, value: normalized };
}

export function isVoiceId(value: unknown): value is VoiceId {
  return typeof value === 'string' && (ALLOWED_VOICES as readonly string[]).includes(value);
}

export function isExpressionId(value: unknown): value is ExpressionId {
  return typeof value === 'string' && (ALLOWED_EXPRESSIONS as readonly string[]).includes(value);
}

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && (ERROR_CODES as readonly string[]).includes(value);
}

export function isCommandKind(value: unknown): value is CommandKind {
  return typeof value === 'string' && (COMMAND_KINDS as readonly string[]).includes(value);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 128;
}

export function validateCommand(raw: unknown): ValidationResult<ClientCommand> {
  if (!isPlainRecord(raw)) {
    return { ok: false, code: 'INVALID', message: 'Command must be a JSON object.' };
  }
  if (raw.v !== PROTOCOL_VERSION) {
    return { ok: false, code: 'INVALID', message: 'Unsupported protocol version.' };
  }
  if (!isNonEmptyId(raw.requestId)) {
    return { ok: false, code: 'INVALID', message: 'Missing requestId.' };
  }
  if (!isNonEmptyId(raw.roomId)) {
    return { ok: false, code: 'INVALID', message: 'Missing roomId.' };
  }
  if (raw.turnId !== undefined && !isNonEmptyId(raw.turnId)) {
    return { ok: false, code: 'INVALID', message: 'Invalid turnId.' };
  }
  if (!isCommandKind(raw.kind)) {
    return { ok: false, code: 'INVALID', message: 'Unknown command kind.' };
  }
  if (!isPlainRecord(raw.payload)) {
    return { ok: false, code: 'INVALID', message: 'Command payload must be an object.' };
  }

  const kind = raw.kind;
  const p = raw.payload;
  let validatedPayload: CommandPayloads[CommandKind];

  switch (kind) {
    case 'QUEUE':
    case 'WITHDRAW':
    case 'MORE_TIME':
    case 'SAY_SELF':
    case 'FINISH':
    case 'PASS':
    case 'CLOSE':
    case 'TAP_TREE':
      if (Object.keys(p).length > 0) {
        return { ok: false, code: 'INVALID', message: `${kind} takes no payload fields.` };
      }
      validatedPayload = {};
      break;
    case 'PREPARE': {
      const textRes = validateLineText(p.text as string);
      if (!textRes.ok) return textRes;
      if (!isVoiceId(p.voice)) {
        return { ok: false, code: 'INVALID', message: 'Unsupported voice selection.' };
      }
      if (!isExpressionId(p.expression)) {
        return { ok: false, code: 'INVALID', message: 'Unsupported expression selection.' };
      }
      validatedPayload = {
        text: textRes.value,
        voice: p.voice,
        expression: p.expression,
      };
      break;
    }
    case 'PLAY': {
      if (!isNonEmptyId(p.permitId) || !isNonEmptyId(p.contentDigest)) {
        return { ok: false, code: 'INVALID', message: 'PLAY requires permitId and contentDigest.' };
      }
      if ('text' in p) {
        return { ok: false, code: 'INVALID', message: 'PLAY cannot contain free-form text.' };
      }
      validatedPayload = {
        permitId: p.permitId,
        contentDigest: p.contentDigest,
      };
      break;
    }
    case 'SHOW_TEXT': {
      const textRes = validateLineText(p.text as string);
      if (!textRes.ok) return textRes;
      if (!isExpressionId(p.expression)) {
        return { ok: false, code: 'INVALID', message: 'Unsupported expression selection.' };
      }
      validatedPayload = {
        text: textRes.value,
        expression: p.expression,
      };
      break;
    }
    case 'STOP': {
      const playbackId =
        p.playbackId === undefined
          ? undefined
          : isNonEmptyId(p.playbackId)
            ? p.playbackId
            : null;
      if (playbackId === null) {
        return { ok: false, code: 'INVALID', message: 'Invalid playbackId in STOP.' };
      }
      const reason =
        p.reason === undefined
          ? undefined
          : p.reason === 'USER_STOP' || p.reason === 'HOST_CLEAR'
            ? p.reason
            : null;
      if (reason === null) {
        return { ok: false, code: 'INVALID', message: 'Invalid stop reason.' };
      }
      validatedPayload = { playbackId, reason };
      break;
    }
    case 'STAGE_READY': {
      if (typeof p.audioEnabled !== 'boolean') {
        return { ok: false, code: 'INVALID', message: 'STAGE_READY requires audioEnabled boolean.' };
      }
      validatedPayload = { audioEnabled: p.audioEnabled };
      break;
    }
    case 'STARTED':
    case 'ENDED':
    case 'RENEW_LEASE': {
      if (!isNonEmptyId(p.playbackId)) {
        return { ok: false, code: 'INVALID', message: `${kind} requires playbackId.` };
      }
      validatedPayload = { playbackId: p.playbackId };
      break;
    }
    case 'FAILED': {
      if (!isNonEmptyId(p.playbackId)) {
        return { ok: false, code: 'INVALID', message: 'FAILED requires playbackId.' };
      }
      if (p.code !== 'AUDIO_BLOCKED' && p.code !== 'SPEECH_UNAVAILABLE' && p.code !== 'INVALID') {
        return { ok: false, code: 'INVALID', message: 'Invalid failure code.' };
      }
      const message = typeof p.message === 'string' ? normalizeSingleLine(p.message) : undefined;
      validatedPayload = { playbackId: p.playbackId, code: p.code, message };
      break;
    }
    case 'LOCK': {
      if (typeof p.locked !== 'boolean') {
        return { ok: false, code: 'INVALID', message: 'LOCK requires boolean locked field.' };
      }
      validatedPayload = { locked: p.locked };
      break;
    }
  }

  return {
    ok: true,
    value: {
      v: PROTOCOL_VERSION,
      requestId: raw.requestId,
      roomId: raw.roomId,
      turnId: raw.turnId,
      kind,
      payload: validatedPayload,
    },
  };
}

export function isServerEvent(raw: unknown): raw is ServerEvent {
  if (!isPlainRecord(raw)) return false;
  if (raw.v !== PROTOCOL_VERSION) return false;
  if (typeof raw.roomId !== 'string' || raw.roomId.length === 0) return false;
  switch (raw.type) {
    case 'CLOSED':
      return true;
    case 'STATE':
      return typeof raw.revision === 'number' && isPlainRecord(raw.state);
    case 'PREPARED':
      return (
        typeof raw.revision === 'number' &&
        typeof raw.turnId === 'string' &&
        typeof raw.permitId === 'string' &&
        typeof raw.contentDigest === 'string'
      );
    case 'PLAYBACK':
      return (
        typeof raw.revision === 'number' &&
        typeof raw.turnId === 'string' &&
        typeof raw.caption === 'string' &&
        (raw.mode === 'AVATAR' || raw.mode === 'CAPTION')
      );
    case 'STOPPED':
      return typeof raw.revision === 'number' && typeof raw.reason === 'string';
    case 'ERROR':
      return (
        typeof raw.revision === 'number' &&
        isErrorCode(raw.code) &&
        typeof raw.message === 'string'
      );
    default:
      return false;
  }
}

const VISEME_TO_POSE: Record<string, MouthPose> = {
  sil: 'rest',
  p: 'closed',
  b: 'closed',
  m: 'closed',
  a: 'open',
  '@': 'open',
  E: 'open',
  o: 'rounded',
  O: 'rounded',
  u: 'rounded',
  w: 'rounded',
  i: 'wide',
  e: 'wide',
  t: 'wide',
  d: 'wide',
  s: 'wide',
  z: 'wide',
  k: 'wide',
  g: 'wide',
  n: 'wide',
  l: 'wide',
  r: 'rounded',
  S: 'rounded',
  J: 'rounded',
  f: 'teeth',
  v: 'teeth',
  T: 'teeth',
};

export function mapVisemeToMouthPose(visemeValue: string | null | undefined): MouthPose {
  if (!visemeValue) return 'rest';
  return VISEME_TO_POSE[visemeValue] ?? 'open';
}

export function parseVisemeMarksJsonl(raw: string): VisemeMark[] {
  const marks: VisemeMark[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (
        isPlainRecord(parsed) &&
        parsed.type === 'viseme' &&
        typeof parsed.time === 'number' &&
        Number.isFinite(parsed.time) &&
        parsed.time >= 0 &&
        typeof parsed.value === 'string'
      ) {
        marks.push({
          time: parsed.time,
          type: 'viseme',
          value: parsed.value,
        });
      }
    } catch {
      // Ignore malformed trailing lines rather than failing audio playback.
    }
  }
  marks.sort((a, b) => a.time - b.time);
  return marks;
}

export function findActiveMouthPose(
  visemes: readonly VisemeMark[],
  currentTimeMs: number,
): MouthPose {
  if (visemes.length === 0 || !Number.isFinite(currentTimeMs) || currentTimeMs < 0) {
    return 'rest';
  }
  let lo = 0;
  let hi = visemes.length - 1;
  let match: VisemeMark | undefined;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const candidate = visemes[mid];
    if (!candidate) break;
    if (candidate.time <= currentTimeMs) {
      match = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return mapVisemeToMouthPose(match?.value);
}
