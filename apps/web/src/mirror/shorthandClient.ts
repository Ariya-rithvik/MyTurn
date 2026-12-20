import { compareProtectedSpans } from './deliveryContract.js';

export const DEFAULT_MEDIA_HUB_URL =
  (import.meta.env?.VITE_MEDIA_HUB_URL as string | undefined) || 'http://127.0.0.1:8799';

export type BridgeMode = 'live' | 'cloud-musetalk' | 'lite';
export type PlateMode = 'tier-a' | 'tier-b';

export interface HubSession {
  sessionId: string;
  token: string;
  armed: boolean;
  expiresAt: number;
}

export interface LightingStatus {
  meanLuma: number;
  contrast: number;
  rating: 'good' | 'dark' | 'bright' | 'unknown';
}

export interface HubStatus {
  ok: boolean;
  dryRun: boolean;
  dormant?: boolean;
  cameraOpen: boolean;
  virtualCamActive: boolean;
  virtualMicDevice: string | null;
  monitorDevice: string | null;
  sinkConflict?: boolean;
  mode: BridgeMode;
  plateMode: PlateMode;
  plateReady: boolean;
  transparentSigning?: boolean;
  lighting?: LightingStatus;
  assistiveBadge: boolean;
  signModelLoaded: boolean;
  signLabels: string[];
  cloudConfigured: boolean;
  cloudHealthy: boolean;
  cloudRttMs: number | null;
  llmProvider: string | null;
  externalLlmEnabled?: boolean;
  floorHoldActive: boolean;
  sessionArmed?: boolean;
  lastClientQuestion?: string;
  personalVsrEnabled?: boolean;
  personalVsrCount?: number;
}

export interface DiffPart {
  text: string;
  kind: 'same' | 'added' | 'removed';
  isNumeric: boolean;
}

export interface DraftProposal {
  source: 'shorthand' | 'sign' | 'vsr';
  original: string;
  proposed: string;
  provider: string;
  diff: DiffPart[];
  changedNumbers: boolean;
  warnings: string[];
  hypotheses?: string[];
  latencyMs?: number;
}

const NUMBER_TOKEN_RE = /^(?:[$€£₹]?\d[\d,.:/%-]*[kKmMbB]?|\d+(?:st|nd|rd|th)?)$/;
const DATE_WORD_RE = /^(?:jan|january|feb|february|mar|march|apr|april|may|jun|june|jul|july|aug|august|sep|sept|september|oct|october|nov|november|dec|december|mon|monday|tue|tuesday|wed|wednesday|thu|thursday|fri|friday|sat|saturday|sun|sunday|today|tomorrow|yesterday|q[1-4])$/i;

function tokenize(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean);
}

function cleanToken(token: string): string {
  return token.replace(/^[^\p{L}\p{N}$€£₹]+|[^\p{L}\p{N}%]+$/gu, '');
}

function isNumericOrDate(token: string): boolean {
  const c = cleanToken(token);
  return NUMBER_TOKEN_RE.test(c) || DATE_WORD_RE.test(c);
}

export function extractCriticalTokens(text: string): string[] {
  return tokenize(text)
    .map(cleanToken)
    .filter((t) => NUMBER_TOKEN_RE.test(t) || DATE_WORD_RE.test(t))
    .map((t) => t.toLowerCase());
}

/** Word-level diff (LCS) that highlights changed words and flags any mutated numbers or dates. */
export function diffWords(original: string, proposed: string): {
  diff: DiffPart[];
  changedNumbers: boolean;
  warnings: string[];
} {
  const a = tokenize(original);
  const b = tokenize(proposed);
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i]![j] = a[i]!.toLowerCase() === b[j]!.toLowerCase()
        ? dp[i + 1]![j + 1]! + 1
        : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const diff: DiffPart[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i]!.toLowerCase() === b[j]!.toLowerCase()) {
      diff.push({ text: b[j]!, kind: 'same', isNumeric: isNumericOrDate(b[j]!) });
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      diff.push({ text: a[i]!, kind: 'removed', isNumeric: isNumericOrDate(a[i]!) });
      i += 1;
    } else {
      diff.push({ text: b[j]!, kind: 'added', isNumeric: isNumericOrDate(b[j]!) });
      j += 1;
    }
  }
  while (i < m) {
    diff.push({ text: a[i]!, kind: 'removed', isNumeric: isNumericOrDate(a[i]!) });
    i += 1;
  }
  while (j < n) {
    diff.push({ text: b[j]!, kind: 'added', isNumeric: isNumericOrDate(b[j]!) });
    j += 1;
  }

  const origCrit = extractCriticalTokens(original);
  const propCrit = extractCriticalTokens(proposed);
  const warnings: string[] = [];
  const missing = origCrit.filter((t) => !propCrit.includes(t));
  const extra = propCrit.filter((t) => !origCrit.includes(t));
  if (missing.length) warnings.push(`Removed/changed number or date: ${missing.join(', ')}`);
  if (extra.length) warnings.push(`Added number or date: ${extra.join(', ')}`);
  return { diff, changedNumbers: missing.length > 0 || extra.length > 0, warnings };
}

const SAFE_ABBREVS: ReadonlyArray<[RegExp, string]> = [
  [/\btmrw\b/gi, 'tomorrow'],
  [/\bwk\b/gi, 'week'],
  [/\bwks\b/gi, 'weeks'],
  [/\bpls\b/gi, 'please'],
  [/\bthx\b/gi, 'thanks'],
  [/\bimo\b/gi, 'in my view'],
  [/\beta\b/gi, 'estimated time'],
  [/\basap\b/gi, 'as soon as possible'],
  [/\bmsg\b/gi, 'message'],
  [/\bmon\b/gi, 'Monday'],
  [/\btue\b/gi, 'Tuesday'],
  [/\bwed\b/gi, 'Wednesday'],
  [/\bthu\b/gi, 'Thursday'],
  [/\bfri\b/gi, 'Friday'],
  [/\boct\b/gi, 'October'],
  [/\bnov\b/gi, 'November'],
  [/\bdec\b/gi, 'December'],
];

/** Deterministic offline fallback that expands safe abbreviations and preserves all numbers verbatim. */
export function expandShorthandOffline(raw: string): string {
  let out = raw.replace(/\s+/g, ' ').trim();
  if (!out) return '';
  for (const [pattern, replacement] of SAFE_ABBREVS) {
    out = out.replace(pattern, replacement);
  }
  out = out.replace(/\s*,\s*/g, ', ');
  out = out[0]!.toUpperCase() + out.slice(1);
  if (!/[.!?]$/.test(out)) out += '.';
  return out;
}

export function buildLocalProposal(
  source: 'shorthand' | 'sign' | 'vsr',
  original: string,
  proposed: string,
  provider: string,
  extra?: { hypotheses?: string[]; latencyMs?: number },
): DraftProposal {
  const { diff } = diffWords(original, proposed);
  const spanReport = compareProtectedSpans(original, proposed);
  return {
    source,
    original,
    proposed,
    provider,
    diff,
    changedNumbers: !spanReport.ok,
    warnings: spanReport.warnings,
    ...(extra?.hypotheses ? { hypotheses: extra.hypotheses } : {}),
    ...(extra?.latencyMs !== undefined ? { latencyMs: extra.latencyMs } : {}),
  };
}

let activeSessionToken = '';
export function setActiveHubSessionToken(token: string): void {
  activeSessionToken = token;
}
export function getActiveHubSessionToken(): string {
  return activeSessionToken;
}

export async function hubRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST';
    body?: unknown;
    timeoutMs?: number;
    hubUrl?: string;
    signal?: AbortSignal;
    sessionToken?: string;
  } = {},
): Promise<T> {
  const base = (options.hubUrl ?? DEFAULT_MEDIA_HUB_URL).replace(/\/+$/, '');
  const method = options.method ?? (options.body !== undefined ? 'POST' : 'GET');
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);
  const onExternalAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onExternalAbort, { once: true });
  const token = options.sessionToken ?? activeSessionToken;
  try {
    const res = await fetch(`${base}${path}`, {
      method,
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      headers: {
        'X-MyTurn': '1',
        ...(token ? { 'X-MyTurn-Session': token } : {}),
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Media hub HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    window.clearTimeout(timeout);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function startHubSession(hubUrl = DEFAULT_MEDIA_HUB_URL): Promise<HubSession | null> {
  try {
    const session = await hubRequest<HubSession>('/session/start', { body: {}, timeoutMs: 2000, hubUrl });
    activeSessionToken = session.token;
    return session;
  } catch {
    return null;
  }
}

export async function setHubArmed(armed: boolean, hubUrl = DEFAULT_MEDIA_HUB_URL): Promise<boolean> {
  try {
    const res = await hubRequest<{ armed: boolean }>(armed ? '/session/arm' : '/session/disarm', {
      body: {},
      timeoutMs: 2000,
      hubUrl,
    });
    return res.armed;
  } catch {
    return false;
  }
}

export async function endHubSession(hubUrl = DEFAULT_MEDIA_HUB_URL): Promise<boolean> {
  try {
    await hubRequest('/session/end', { body: {}, timeoutMs: 2000, hubUrl });
    activeSessionToken = '';
    return true;
  } catch {
    activeSessionToken = '';
    return false;
  }
}

export async function getHubStatus(hubUrl = DEFAULT_MEDIA_HUB_URL): Promise<HubStatus | null> {
  try {
    return await hubRequest<HubStatus>('/status', { method: 'GET', timeoutMs: 1200, hubUrl });
  } catch {
    return null;
  }
}

export async function expandShorthand(
  text: string,
  glossary: string,
  hubUrl = DEFAULT_MEDIA_HUB_URL,
): Promise<DraftProposal> {
  const started = performance.now();
  try {
    const res = await hubRequest<{ proposed: string; provider: string }>('/shorthand', {
      body: { text, glossary },
      timeoutMs: 6000,
      hubUrl,
    });
    return buildLocalProposal('shorthand', text, res.proposed, res.provider, {
      latencyMs: Math.round(performance.now() - started),
    });
  } catch {
    const proposed = expandShorthandOffline(text);
    return buildLocalProposal('shorthand', text, proposed, 'offline-template', {
      latencyMs: Math.round(performance.now() - started),
    });
  }
}

export async function glossToSentence(
  glosses: string[],
  glossary: string,
  hubUrl = DEFAULT_MEDIA_HUB_URL,
): Promise<DraftProposal> {
  const raw = glosses.join(' ');
  const started = performance.now();
  try {
    const res = await hubRequest<{ proposed: string; provider: string }>('/gloss', {
      body: { glosses, glossary },
      timeoutMs: 6000,
      hubUrl,
    });
    return buildLocalProposal('sign', raw, res.proposed, res.provider, {
      latencyMs: Math.round(performance.now() - started),
    });
  } catch {
    const proposed = expandShorthandOffline(raw.toLowerCase());
    return buildLocalProposal('sign', raw, proposed, 'offline-template', {
      latencyMs: Math.round(performance.now() - started),
    });
  }
}

export async function captureVsrStart(hubUrl = DEFAULT_MEDIA_HUB_URL): Promise<void> {
  await hubRequest('/vsr/start', { body: {}, timeoutMs: 2500, hubUrl });
}

export async function captureVsrStop(
  context: { lastQuestion: string; glossary: string },
  hubUrl = DEFAULT_MEDIA_HUB_URL,
): Promise<DraftProposal> {
  const started = performance.now();
  const res = await hubRequest<{
    rawText: string;
    proposed: string;
    hypotheses?: string[];
    provider: string;
  }>('/vsr/stop', {
    body: context,
    timeoutMs: 20000,
    hubUrl,
  });
  return buildLocalProposal('vsr', res.rawText, res.proposed, res.provider, {
    ...(res.hypotheses ? { hypotheses: res.hypotheses } : {}),
    latencyMs: Math.round(performance.now() - started),
  });
}

export async function triggerHubFloorHold(phrase: string, hubUrl = DEFAULT_MEDIA_HUB_URL): Promise<boolean> {
  try {
    await hubRequest('/floor-hold', { body: { active: true, phrase }, timeoutMs: 1200, hubUrl });
    return true;
  } catch {
    return false;
  }
}

export async function clearHubFloorHold(hubUrl = DEFAULT_MEDIA_HUB_URL): Promise<void> {
  try {
    await hubRequest('/floor-hold', { body: { active: false, phrase: '' }, timeoutMs: 1200, hubUrl });
  } catch {
    // Ignore when hub offline
  }
}

export async function setHubState(
  patch: Partial<{
    mode: BridgeMode;
    plateMode: PlateMode;
    assistiveBadge: boolean;
    transparentSigning: boolean;
    headYawDeg: number;
    personalVsrEnabled: boolean;
  }>,
  hubUrl = DEFAULT_MEDIA_HUB_URL,
): Promise<HubStatus | null> {
  try {
    return await hubRequest<HubStatus>('/state', { body: patch, timeoutMs: 2000, hubUrl });
  } catch {
    return null;
  }
}

export async function pushHubGlossary(glossary: string, hubUrl = DEFAULT_MEDIA_HUB_URL): Promise<boolean> {
  try {
    await hubRequest('/context/glossary', { body: { glossary }, timeoutMs: 1500, hubUrl });
    return true;
  } catch {
    return false;
  }
}

export async function pushHubTranscript(
  text: string,
  speaker: 'client' | 'user' = 'client',
  hubUrl = DEFAULT_MEDIA_HUB_URL,
): Promise<boolean> {
  try {
    await hubRequest('/context/transcript', { body: { text, speaker }, timeoutMs: 1500, hubUrl });
    return true;
  } catch {
    return false;
  }
}

export async function playHubChime(
  destination: 'private' | 'virtualMic',
  hubUrl = DEFAULT_MEDIA_HUB_URL,
): Promise<boolean> {
  try {
    await hubRequest(`/audio/chime?destination=${destination}`, {
      body: { destination, confirmed: destination === 'virtualMic' },
      timeoutMs: 2000,
      hubUrl,
    });
    return true;
  } catch {
    return false;
  }
}

export async function cleanDisfluencyOffline(text: string, removeFillers = true): Promise<{ cleaned: string; changes: string[] }> {
  if (!text.trim()) return { cleaned: '', changes: [] };
  const changes: string[] = [];
  let working = text.trim().replace(/\b(?:([A-Za-z])\1{0,4}-){1,5}(\1[A-Za-z]+)\b/gi, (full, _c: string, tail: string) => {
    changes.push(`part-word: ${full} -> ${tail}`);
    return tail;
  });
  const keep = new Set(['had', 'that', 'very', 'really', 'bye', 'ha', 'no', 'wait']);
  const fillers = new Set(['uh', 'um', 'uhm', 'er', 'erm', 'ah']);
  const out: string[] = [];
  let prev = '';
  for (const raw of working.split(/\s+/)) {
    const core = raw.replace(/^[^\w$€£₹%]*|[^\w%]*$/g, '');
    if (/\d/.test(core)) {
      out.push(raw);
      prev = core.toLowerCase();
      continue;
    }
    const norm = core.toLowerCase();
    if (removeFillers && fillers.has(norm)) {
      changes.push(`filler: ${core}`);
      continue;
    }
    const collapsed = core.length > 4 || !/^[A-Z]+$/.test(core)
      ? core.replace(/([A-Za-z])\1{2,}/g, '$1')
      : core;
    if (collapsed !== core) changes.push(`prolongation: ${core} -> ${collapsed}`);
    const nextRaw = collapsed !== core ? raw.replace(core, collapsed) : raw;
    const nextNorm = collapsed.toLowerCase();
    if (prev && nextNorm === prev && !keep.has(nextNorm)) {
      changes.push(`repeat: ${collapsed}`);
      continue;
    }
    out.push(nextRaw);
    prev = nextNorm;
  }
  const joined = out.join(' ').trim();
  const cleaned = joined ? joined[0]!.toUpperCase() + joined.slice(1) : '';
  return { cleaned, changes };
}

export async function smoothDisfluency(
  text: string,
  removeFillers = true,
  hubUrl = DEFAULT_MEDIA_HUB_URL,
): Promise<DraftProposal> {
  try {
    const res = await hubRequest<{ cleaned: string; changes: string[] }>('/disfluency/clean', {
      body: { text, removeFillers },
      timeoutMs: 2500,
      hubUrl,
    });
    return buildLocalProposal('shorthand', text, res.cleaned, `disfluency-beta (${res.changes.length} fixed)`);
  } catch {
    const local = await cleanDisfluencyOffline(text, removeFillers);
    return buildLocalProposal('shorthand', text, local.cleaned, `disfluency-offline (${local.changes.length} fixed)`);
  }
}

export async function confirmPersonalVsrSample(
  text: string,
  rawVsr: string,
  hubUrl = DEFAULT_MEDIA_HUB_URL,
): Promise<number | null> {
  try {
    const res = await hubRequest<{ saved: boolean; count: number }>('/personal-vsr/confirm', {
      body: { text, rawVsr },
      timeoutMs: 2000,
      hubUrl,
    });
    return res.count;
  } catch {
    return null;
  }
}

export async function wipeHubBiometrics(hubUrl = DEFAULT_MEDIA_HUB_URL): Promise<boolean> {
  try {
    await hubRequest('/wipe', { body: {}, timeoutMs: 2500, hubUrl });
    return true;
  } catch {
    return false;
  }
}

export async function recordHubSeatedPlate(seconds = 5, hubUrl = DEFAULT_MEDIA_HUB_URL): Promise<boolean> {
  try {
    await hubRequest('/plate/record', { body: { seconds }, timeoutMs: (seconds + 4) * 1000, hubUrl });
    return true;
  } catch {
    return false;
  }
}

export async function stopHubAudio(hubUrl = DEFAULT_MEDIA_HUB_URL, turnId?: string): Promise<void> {
  try {
    await hubRequest('/stop', { body: turnId ? { turnId } : {}, timeoutMs: 1500, hubUrl });
  } catch {
    // Ignore when hub offline
  }
}

export interface HubAudioOptions {
  /** REQUIRED explicit destination — never defaults to public virtualMic. */
  destination: 'private' | 'virtualMic';
  confirmed?: boolean;
  turnId: string;
  clauseIndex?: number;
  isFinal?: boolean;
  sessionToken?: string;
  hubUrl?: string;
}

export async function sendAudioToHub(
  wavBlob: Blob,
  options: HubAudioOptions,
): Promise<boolean> {
  if (options.destination === 'virtualMic' && !options.confirmed) {
    throw new Error('Refusing unconfirmed audio send to virtualMic.');
  }
  const base = (options.hubUrl ?? DEFAULT_MEDIA_HUB_URL).replace(/\/+$/, '');
  const token = options.sessionToken ?? activeSessionToken;
  const params = new URLSearchParams({
    destination: options.destination,
    confirmed: options.confirmed ? '1' : '0',
    turnId: options.turnId,
    clauseIndex: String(options.clauseIndex ?? 0),
    final: options.isFinal ? '1' : '0',
  });
  try {
    const res = await fetch(`${base}/audio/play?${params.toString()}`, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'omit',
      headers: {
        'X-MyTurn': '1',
        'Content-Type': 'audio/wav',
        ...(token ? { 'X-MyTurn-Session': token } : {}),
      },
      body: wavBlob,
      signal: AbortSignal.timeout(10000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Encode mono Float32 PCM into a standard 16-bit WAV ArrayBuffer. */
export function encodeWavBuffer(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }
  return buffer;
}

/** Encode mono Float32 PCM into a standard 16-bit WAV Blob for Virtual Mic routing. */
export function encodeWavMono16(samples: Float32Array, sampleRate: number): Blob {
  return new Blob([encodeWavBuffer(samples, sampleRate)], { type: 'audio/wav' });
}

export interface HubEvent {
  type: 'status' | 'sign_gloss' | 'floor_hold' | 'error';
  gloss?: string;
  glosses?: string[];
  confidence?: number;
  message?: string;
  status?: HubStatus;
}

export function openHubSocket(
  onEvent: (event: HubEvent) => void,
  hubUrl = DEFAULT_MEDIA_HUB_URL,
): () => void {
  const wsUrl = hubUrl.replace(/^http/i, 'ws').replace(/\/+$/, '') + '/ws';
  let closed = false;
  let ws: WebSocket | undefined;
  try {
    ws = new WebSocket(wsUrl);
    ws.onmessage = (msg) => {
      try {
        onEvent(JSON.parse(String(msg.data)) as HubEvent);
      } catch {
        // Ignore malformed events
      }
    };
  } catch {
    // Offline fallback stays silent
  }
  return () => {
    closed = true;
    if (ws && !closed) ws.close();
    try { ws?.close(); } catch { /* ignore */ }
  };
}
