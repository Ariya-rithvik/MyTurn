import type { Recording } from './offlineVoice.js';
import { phraseKey } from './speechMotion.js';

export type VoiceBankCategory = 'floor-holders' | 'intros' | 'numbers-specs';

export const VOICE_BANK_CATEGORIES: ReadonlyArray<{
  id: VoiceBankCategory;
  label: string;
  hint: string;
}> = [
  { id: 'floor-holders', label: 'Floor-Holders', hint: 'Instant replies when a block starts' },
  { id: 'intros', label: 'Client Intros', hint: 'Name, role, greetings, sign-offs' },
  { id: 'numbers-specs', label: 'Numbers & Specs', hint: 'Prices, timelines, technical terms' },
];

export const DEFAULT_FLOOR_HOLDERS: ReadonlyArray<string> = [
  'One moment, I am responding.',
  'Good point—give me one second.',
  "I'd like to jump in here.",
];

export const MAX_VOICE_CLIPS = 50;
export const MAX_TOTAL_STORAGE_BYTES = 80 * 1024 * 1024;
const DB_NAME = 'myturn-voice-bank';
const DB_VERSION = 1;
const STORE_NAME = 'clips';
const PERSIST_PREF_KEY = 'myturn.voiceBank.persist';

export interface VoiceClipMeta {
  key: string;
  category: VoiceBankCategory;
  hotkey?: number; // 1..9 mapped to Alt+1..Alt+9
  createdAt: number;
  durationSec: number;
  tags?: string[];
}

export interface VoiceClipRecord extends VoiceClipMeta {
  recording: Recording;
}

export function normalizeClipLookup(text: string): string {
  return text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function estimateClipBytes(recording: Recording): number {
  return recording.samples.byteLength;
}

export function inferCategory(text: string): VoiceBankCategory {
  const clean = text.toLowerCase();
  if (/(moment|second|hold on|pause|wait|jump in|finish|repeat|slow|typing)/.test(clean)) {
    return 'floor-holders';
  }
  if (/\d|\$|%|€|₹|£|\b(usd|inr|q[1-4]|budget|price|deadline|monday|tuesday|wednesday|thursday|friday|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b/.test(clean)) {
    return 'numbers-specs';
  }
  return 'intros';
}

export function lookupVoiceClip(
  bank: Map<string, Recording>,
  text: string,
): { key: string; recording: Recording; exact: boolean } | null {
  const exactKey = phraseKey(text);
  if (!exactKey) return null;
  const exact = bank.get(exactKey);
  if (exact) return { key: exactKey, recording: exact, exact: true };
  const target = normalizeClipLookup(exactKey);
  if (!target) return null;
  for (const [key, recording] of bank.entries()) {
    if (normalizeClipLookup(key) === target) {
      return { key, recording, exact: false };
    }
  }
  return null;
}

export function getNextAvailableHotkey(meta: Map<string, VoiceClipMeta>): number | undefined {
  const used = new Set<number>();
  for (const entry of meta.values()) {
    if (entry.hotkey && entry.hotkey >= 1 && entry.hotkey <= 9) used.add(entry.hotkey);
  }
  for (let n = 1; n <= 9; n += 1) {
    if (!used.has(n)) return n;
  }
  return undefined;
}

export function readPersistPreference(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(PERSIST_PREF_KEY) === '1';
  } catch {
    return false;
  }
}

export function writePersistPreference(enabled: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (enabled) localStorage.setItem(PERSIST_PREF_KEY, '1');
    else localStorage.removeItem(PERSIST_PREF_KEY);
  } catch {
    // Storage may be disabled in private windows.
  }
}

export function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!isIndexedDbAvailable()) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Unable to open voice bank database'));
  });
}

interface StoredRow {
  key: string;
  category: VoiceBankCategory;
  hotkey?: number;
  createdAt: number;
  durationSec: number;
  tags?: string[];
  samples: ArrayBuffer;
  sampleRate: number;
}

export async function loadSavedClips(): Promise<VoiceClipRecord[]> {
  if (!isIndexedDbAvailable()) return [];
  let db: IDBDatabase | undefined;
  try {
    db = await openDb();
    const rows = await new Promise<StoredRow[]>((resolve, reject) => {
      const tx = db!.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as StoredRow[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    return rows
      .filter((r) => r && typeof r.key === 'string' && r.samples instanceof ArrayBuffer && Number.isFinite(r.sampleRate))
      .map((r) => ({
        key: r.key,
        category: r.category ?? inferCategory(r.key),
        ...(r.hotkey ? { hotkey: r.hotkey } : {}),
        createdAt: r.createdAt ?? Date.now(),
        durationSec: r.durationSec ?? r.samples.byteLength / (4 * r.sampleRate),
        ...(r.tags ? { tags: r.tags } : {}),
        recording: {
          samples: new Float32Array(r.samples),
          sampleRate: r.sampleRate,
        },
      }));
  } catch {
    return [];
  } finally {
    db?.close();
  }
}

export async function saveClipToDb(record: VoiceClipRecord): Promise<boolean> {
  if (!isIndexedDbAvailable()) return false;
  let db: IDBDatabase | undefined;
  try {
    db = await openDb();
    const copy = record.recording.samples.slice();
    const row: StoredRow = {
      key: record.key,
      category: record.category,
      ...(record.hotkey ? { hotkey: record.hotkey } : {}),
      createdAt: record.createdAt,
      durationSec: record.durationSec,
      ...(record.tags ? { tags: record.tags } : {}),
      samples: copy.buffer,
      sampleRate: record.recording.sampleRate,
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(row);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

export async function deleteClipFromDb(key: string): Promise<boolean> {
  if (!isIndexedDbAvailable()) return false;
  let db: IDBDatabase | undefined;
  try {
    db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

export async function clearClipsDb(): Promise<boolean> {
  if (!isIndexedDbAvailable()) return false;
  let db: IDBDatabase | undefined;
  try {
    db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch {
    return false;
  } finally {
    db?.close();
  }
}
