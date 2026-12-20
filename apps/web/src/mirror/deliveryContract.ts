export type DeliveryDestination = 'private' | 'presentation' | 'virtualMic';

export type TurnAction =
  | 'draft'
  | 'typing-pause'
  | 'preview'
  | 'auto-type-rehearsal'
  | 'eye-rehearsal'
  | 'present'
  | 'call-send'
  | 'authorized-hotkey';

export type TurnStatus =
  | 'draft'
  | 'reviewing'
  | 'accepted'
  | 'scheduled'
  | 'playing'
  | 'drained'
  | 'cancelled'
  | 'failed';

export interface DeliveryDecision {
  destination: DeliveryDestination;
  allowPublicAudio: boolean;
  allowPublicCaption: boolean;
  allowPublicMotion: boolean;
  requiresConfirmation: boolean;
}

/**
 * Single typed delivery decision shared by every input method.
 * Public intent is NEVER inferred from standalone mode, device existence,
 * WebSocket health, window focus, or popup visibility.
 */
export function resolveDelivery(
  action: TurnAction,
  options: { callArmed: boolean; confirmed: boolean; presentationOpen?: boolean },
): DeliveryDecision {
  switch (action) {
    case 'draft':
    case 'typing-pause':
    case 'preview':
    case 'auto-type-rehearsal':
    case 'eye-rehearsal':
      return {
        destination: 'private',
        allowPublicAudio: false,
        allowPublicCaption: false,
        allowPublicMotion: false,
        requiresConfirmation: false,
      };
    case 'present':
      if (!options.confirmed || !options.presentationOpen) {
        return {
          destination: 'private',
          allowPublicAudio: false,
          allowPublicCaption: false,
          allowPublicMotion: false,
          requiresConfirmation: true,
        };
      }
      return {
        destination: 'presentation',
        allowPublicAudio: false,
        allowPublicCaption: true,
        allowPublicMotion: true,
        requiresConfirmation: true,
      };
    case 'call-send':
    case 'authorized-hotkey':
      if (!options.callArmed || !options.confirmed) {
        return {
          destination: 'private',
          allowPublicAudio: false,
          allowPublicCaption: false,
          allowPublicMotion: false,
          requiresConfirmation: true,
        };
      }
      return {
        destination: 'virtualMic',
        allowPublicAudio: true,
        allowPublicCaption: true,
        allowPublicMotion: true,
        requiresConfirmation: true,
      };
  }
}

export interface TurnApproval {
  sessionId: string;
  turnId: string;
  revision: number;
  text: string;
  destination: DeliveryDestination;
  clauseIndex: number;
  final: boolean;
  confirmed: boolean;
}

let turnSeq = 0;
export function createTurnId(): string {
  turnSeq += 1;
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `turn_${crypto.randomUUID()}`;
  }
  return `turn_${Date.now()}_${turnSeq}`;
}

export interface ProtectedSpanReport {
  ok: boolean;
  missing: string[];
  added: string[];
  reordered: boolean;
  negationChanged: boolean;
  warnings: string[];
}

const NUMBER_OR_CODE_RE = /^(?:[$€£₹]?\d[\d,.:/%-]*[kKmMbB]?|\d+(?:st|nd|rd|th)?|[A-Z]{1,4}\d+[A-Z0-9-]*)$/;
const DATE_OR_MONTH_RE = /^(?:jan|january|feb|february|mar|march|apr|april|may|jun|june|jul|july|aug|august|sep|sept|september|oct|october|nov|november|dec|december|mon|monday|tue|tuesday|wed|wednesday|thu|thursday|fri|friday|sat|saturday|sun|sunday|today|tomorrow|yesterday|q[1-4])$/i;
const NEGATION_RE = /^(?:no|not|never|none|cannot|cant|don't|dont|won't|wont|wouldn't|shouldn't|isn't|aren't|wasn't|weren't|without)$/i;
const COMMITMENT_RE = /^(?:confirm|confirmed|commit|committed|guarantee|guaranteed|promise|promised|deliver|ship|approve|approved|cancel|cancelled|decline|declined|reject|rejected)$/i;

function normalizeSpan(token: string): string {
  return token.replace(/^[^\p{L}\p{N}$€£₹]+|[^\p{L}\p{N}%]+$/gu, '');
}

export function extractOrderedProtectedSpans(text: string): {
  values: string[];
  negations: string[];
  commitments: string[];
} {
  const values: string[] = [];
  const negations: string[] = [];
  const commitments: string[] = [];
  const rawTokens = text.trim().split(/\s+/).filter(Boolean);
  for (const raw of rawTokens) {
    const clean = normalizeSpan(raw);
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (NUMBER_OR_CODE_RE.test(clean) || DATE_OR_MONTH_RE.test(clean)) {
      values.push(lower);
    } else if (NEGATION_RE.test(lower)) {
      negations.push(lower);
    } else if (COMMITMENT_RE.test(lower)) {
      commitments.push(lower);
    }
  }
  return { values, negations, commitments };
}

function multisetDiff(expected: string[], actual: string[]): { missing: string[]; added: string[] } {
  const remaining = new Map<string, number>();
  for (const item of actual) remaining.set(item, (remaining.get(item) ?? 0) + 1);
  const missing: string[] = [];
  for (const item of expected) {
    const count = remaining.get(item) ?? 0;
    if (count > 0) remaining.set(item, count - 1);
    else missing.push(item);
  }
  const expectedCounts = new Map<string, number>();
  for (const item of expected) expectedCounts.set(item, (expectedCounts.get(item) ?? 0) + 1);
  const added: string[] = [];
  for (const item of actual) {
    const count = expectedCounts.get(item) ?? 0;
    if (count > 0) expectedCounts.set(item, count - 1);
    else added.push(item);
  }
  return { missing, added };
}

/**
 * Compares ordered multisets of numbers, currencies, dates, codes, negations,
 * and commitments so reordered prices, dropped duplicates, or missing "do not"
 * are always flagged before speaking.
 */
export function compareProtectedSpans(original: string, proposed: string): ProtectedSpanReport {
  const a = extractOrderedProtectedSpans(original);
  const b = extractOrderedProtectedSpans(proposed);

  const valDiff = multisetDiff(a.values, b.values);
  const negDiff = multisetDiff(a.negations, b.negations);
  const comDiff = multisetDiff(a.commitments, b.commitments);

  const reordered =
    valDiff.missing.length === 0 &&
    valDiff.added.length === 0 &&
    a.values.length > 1 &&
    a.values.some((v, idx) => v !== b.values[idx]);

  const negationChanged = negDiff.missing.length > 0 || negDiff.added.length > 0;
  const warnings: string[] = [];

  if (valDiff.missing.length) warnings.push(`Missing/changed number, date, or code: ${valDiff.missing.join(', ')}`);
  if (valDiff.added.length) warnings.push(`Added number, date, or code: ${valDiff.added.join(', ')}`);
  if (reordered) warnings.push('Order of numbers/dates changed — verify carefully');
  if (negDiff.missing.length) warnings.push(`Negation removed: ${negDiff.missing.join(', ')}`);
  if (negDiff.added.length) warnings.push(`Negation added: ${negDiff.added.join(', ')}`);
  if (comDiff.missing.length || comDiff.added.length) {
    warnings.push(
      `Commitment wording changed (${[...comDiff.missing.map((w) => `-${w}`), ...comDiff.added.map((w) => `+${w}`)].join(', ')})`,
    );
  }

  return {
    ok: warnings.length === 0,
    missing: [...valDiff.missing, ...negDiff.missing, ...comDiff.missing],
    added: [...valDiff.added, ...negDiff.added, ...comDiff.added],
    reordered,
    negationChanged,
    warnings,
  };
}
