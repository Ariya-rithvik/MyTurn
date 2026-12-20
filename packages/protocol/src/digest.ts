import { sha256 } from '@noble/hashes/sha256';
import type { ExpressionId, VoiceId } from './types.js';

export interface ApprovalDigestInput {
  actorId: string;
  roomId: string;
  turnId: string;
  text: string;
  mode: 'AVATAR';
  expression: ExpressionId;
  voice: VoiceId;
}

export function canonicalApprovalPayload(input: ApprovalDigestInput): string {
  return JSON.stringify([
    1,
    input.actorId,
    input.roomId,
    input.turnId,
    input.mode,
    input.voice,
    input.expression,
    input.text,
  ]);
}

export async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = globalThis.crypto?.subtle
    ? await globalThis.crypto.subtle.digest('SHA-256', bytes)
    : sha256(bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function computeApprovalDigest(input: ApprovalDigestInput): Promise<string> {
  return sha256Hex(canonicalApprovalPayload(input));
}
