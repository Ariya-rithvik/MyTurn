export const PROTOCOL_VERSION = 1 as const;

export const MAX_LINE_CODEPOINTS = 200;
export const MAX_LINES_PER_GUEST = 6;
export const MAX_ALIAS_CODEPOINTS = 32;
export const MAX_ROOM_NAME_CODEPOINTS = 48;
export const MAX_PROMPT_CODEPOINTS = 140;
export const MAX_MEMBERS_PER_ROOM = 250;
export const MAX_AGENTS_PER_ROOM = 200;
export const MAX_MEDIA_BYTES = 340 * 1024;

export const ROOM_TTL_MS = 2 * 60 * 60 * 1000;
export const PERMIT_TTL_MS = 30_000;
export const PLAYBACK_MAX_MS = 45_000;
export const LEASE_RENEW_INTERVAL_MS = 1_000;
export const LEASE_TIMEOUT_MS = 3_500;

export const DEFAULT_ROOM_NAME = 'Christmas Toast';
export const DEFAULT_PROMPT = 'Who made this year easier for you?';

export const ALLOWED_VOICES = ['Kajal', 'Joanna'] as const;
export const DEFAULT_VOICE = 'Kajal' as const;

export const ALLOWED_EXPRESSIONS = ['neutral', 'smiling'] as const;
export const DEFAULT_EXPRESSION = 'smiling' as const;

export const LIVE_EXPRESSIONS = [
  'neutral',
  'smiling',
  'laughing',
  'surprised',
  'frowning',
  'speaking',
] as const;

export const LIVE_INPUT_SOURCES = [
  'camera',
  'keyboard',
  'mic',
  'hybrid',
] as const;

export const COMMAND_KINDS = [
  'QUEUE',
  'WITHDRAW',
  'MORE_TIME',
  'SAY_SELF',
  'PREPARE',
  'PLAY',
  'SHOW_TEXT',
  'STOP',
  'FINISH',
  'PASS',
  'STAGE_READY',
  'STARTED',
  'ENDED',
  'FAILED',
  'LOCK',
  'CLOSE',
  'RENEW_LEASE',
  'TAP_TREE',
] as const;

export const ERROR_CODES = [
  'INVALID',
  'EXPIRED',
  'WRONG_ROOM',
  'WRONG_TURN',
  'BUSY',
  'STALE',
  'USED',
  'CANCELLED',
  'RATE_LIMIT',
  'AUDIO_BLOCKED',
  'SPEECH_UNAVAILABLE',
] as const;

export const MOUTH_POSES = [
  'rest',
  'closed',
  'open',
  'rounded',
  'wide',
  'teeth',
] as const;
