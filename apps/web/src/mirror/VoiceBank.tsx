import { useEffect, useMemo, useRef, useState } from 'react';
import { decodePhrase, unlockVoice, type Recording } from './offlineVoice.js';
import { phraseKey } from './speechMotion.js';
import {
  clearClipsDb,
  deleteClipFromDb,
  estimateClipBytes,
  getNextAvailableHotkey,
  inferCategory,
  isIndexedDbAvailable,
  MAX_TOTAL_STORAGE_BYTES,
  MAX_VOICE_CLIPS,
  saveClipToDb,
  VOICE_BANK_CATEGORIES,
  type VoiceBankCategory,
  type VoiceClipMeta,
} from './voiceBankStore.js';

interface Props {
  draft: string;
  bank: Map<string, Recording>;
  meta?: Map<string, VoiceClipMeta>;
  persist?: boolean;
  onTogglePersist?: (enabled: boolean) => void;
  update: (next: Map<string, Recording>, nextMeta?: Map<string, VoiceClipMeta>) => void;
  choose: (line: string) => void;
  playClip?: (line: string) => void;
  stop: () => void;
}

export function VoiceBank({
  draft,
  bank,
  meta,
  persist = false,
  onTogglePersist,
  update,
  choose,
  playClip,
  stop,
}: Props) {
  const [message, notify] = useState('');
  const [capturing, setCapturing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [activeCategory, setActiveCategory] = useState<VoiceBankCategory | 'all'>('all');
  const [newCategory, setNewCategory] = useState<VoiceBankCategory>(() => inferCategory(draft));
  const [search, setSearch] = useState('');
  const active = useRef<MediaRecorder | null>(null);
  const timer = useRef(0);
  const serial = useRef(0);
  const key = phraseKey(draft);

  useEffect(() => {
    if (key) setNewCategory(inferCategory(key));
  }, [key]);

  function discard() {
    serial.current += 1;
    clearTimeout(timer.current);
    const recorder = active.current;
    active.current = null;
    if (recorder) {
      recorder.onstop = null;
      if (recorder.state !== 'inactive') recorder.stop();
      recorder.stream.getTracks().forEach((track) => track.stop());
    }
  }

  useEffect(() => {
    function hidden() {
      // Only cancel an active recording when switching windows so saved clips stay alive for calls.
      if (document.hidden && active.current) {
        discard();
        setCapturing(false);
        setBusy(false);
        notify('In-progress recording stopped when you switched windows. Saved clips remain available.');
      }
    }
    document.addEventListener('visibilitychange', hidden);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      discard();
    };
  }, []);

  const currentMeta = useMemo(() => {
    const out = new Map<string, VoiceClipMeta>();
    for (const [clipKey, recording] of bank.entries()) {
      const existing = meta?.get(clipKey);
      out.set(clipKey, existing ?? {
        key: clipKey,
        category: inferCategory(clipKey),
        createdAt: 0,
        durationSec: recording.samples.length / Math.max(1, recording.sampleRate),
      });
    }
    return out;
  }, [bank, meta]);

  async function save(blob: Blob, id: number) {
    try {
      const clip = await decodePhrase(blob);
      if (serial.current !== id) return;
      let totalBytes = estimateClipBytes(clip);
      for (const existing of bank.values()) totalBytes += estimateClipBytes(existing);
      if (totalBytes > MAX_TOTAL_STORAGE_BYTES) {
        notify('Voice bank storage limit reached. Remove an older clip first.');
        return;
      }
      const nextBank = new Map(bank).set(key, clip);
      const nextMeta = new Map(currentMeta);
      const hotkey = nextMeta.get(key)?.hotkey ?? getNextAvailableHotkey(nextMeta);
      const entry: VoiceClipMeta = {
        key,
        category: newCategory,
        ...(hotkey ? { hotkey } : {}),
        createdAt: Date.now(),
        durationSec: clip.samples.length / Math.max(1, clip.sampleRate),
      };
      nextMeta.set(key, entry);
      if (persist) {
        await saveClipToDb({ ...entry, recording: clip });
      }
      update(nextBank, nextMeta);
      notify(
        persist
          ? `Saved on this device${hotkey ? ` (Alt+${hotkey})` : ''}. Check with Preview before sharing.`
          : `Saved for this session${hotkey ? ` (Alt+${hotkey})` : ''}. Check the words with Preview before sharing.`,
      );
    } catch {
      if (serial.current === id) {
        notify('Use a playable recording with audible speech under 60 seconds and 16 MB.');
      }
    } finally {
      if (serial.current === id) setBusy(false);
    }
  }

  async function record() {
    stop();
    unlockVoice();
    setBusy(true);
    notify('Waiting for microphone permission…');
    const id = ++serial.current;
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (id !== serial.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const recorder = new MediaRecorder(stream);
      const parts: Blob[] = [];
      active.current = recorder;
      recorder.ondataavailable = (e) => parts.push(e.data);
      recorder.onstop = () => {
        clearTimeout(timer.current);
        recorder.stream.getTracks().forEach((t) => t.stop());
        active.current = null;
        if (id !== serial.current) return;
        setCapturing(false);
        notify('Checking audio…');
        void save(new Blob(parts, { type: recorder.mimeType }), id);
      };
      recorder.onerror = () => {
        discard();
        setBusy(false);
        setCapturing(false);
        notify('Recording failed. Try an audio file.');
      };
      recorder.start();
      setCapturing(true);
      notify(`Recording your voice for “${key}”`);
      timer.current = window.setTimeout(() => {
        if (recorder.state === 'recording') recorder.stop();
      }, 58000);
    } catch {
      stream?.getTracks().forEach((t) => t.stop());
      if (serial.current === id) {
        setBusy(false);
        notify('Microphone unavailable. You can import your own recording.');
      }
    }
  }

  async function removeClip(line: string) {
    stop();
    const nextBank = new Map(bank);
    nextBank.delete(line);
    const nextMeta = new Map(currentMeta);
    nextMeta.delete(line);
    if (persist) await deleteClipFromDb(line);
    update(nextBank, nextMeta);
    notify('Recording removed.');
  }

  async function setClipHotkey(line: string, value: string) {
    const num = value ? Number(value) : undefined;
    const nextMeta = new Map(currentMeta);
    if (num) {
      for (const [otherKey, otherMeta] of nextMeta.entries()) {
        if (otherKey !== line && otherMeta.hotkey === num) {
          const { hotkey: _removed, ...rest } = otherMeta;
          nextMeta.set(otherKey, rest);
          const rec = bank.get(otherKey);
          if (persist && rec) void saveClipToDb({ ...rest, recording: rec });
        }
      }
    }
    const existing = nextMeta.get(line);
    if (!existing) return;
    const { hotkey: _old, ...rest } = existing;
    const updated: VoiceClipMeta = num ? { ...rest, hotkey: num } : rest;
    nextMeta.set(line, updated);
    const rec = bank.get(line);
    if (persist && rec) await saveClipToDb({ ...updated, recording: rec });
    update(new Map(bank), nextMeta);
  }

  const filteredLines = useMemo(() => {
    const query = search.trim().toLowerCase();
    return Array.from(bank.keys())
      .filter((line) => {
        const entry = currentMeta.get(line);
        if (activeCategory !== 'all' && entry?.category !== activeCategory) return false;
        if (query && !line.toLowerCase().includes(query)) return false;
        return true;
      })
      .sort((a, b) => {
        const ha = currentMeta.get(a)?.hotkey ?? 99;
        const hb = currentMeta.get(b)?.hotkey ?? 99;
        if (ha !== hb) return ha - hb;
        return a.localeCompare(b);
      });
  }, [activeCategory, bank, currentMeta, search]);

  const disabled = busy || !key || bank.has(key) || bank.size >= MAX_VOICE_CLIPS;

  return (
    <details
      className="mic-options voice-bank-panel"
      onToggle={(e) => {
        if (!e.currentTarget.open && busy) {
          discard();
          setBusy(false);
          setCapturing(false);
          notify('');
        }
      }}
    >
      <summary>My recorded voice · {bank.size}/{MAX_VOICE_CLIPS}</summary>
      <p>
        Type the exact words in your draft first, choose a category, and record or import your own voice.
        Tap any clip or press <strong>Alt+1–9</strong> to load/play it instantly during a call.
      </p>

      {onTogglePersist && isIndexedDbAvailable() && (
        <div className="row-between voice-bank-persist">
          <label className="inline-toggle">
            <input
              type="checkbox"
              checked={persist}
              onChange={(e) => onTogglePersist(e.target.checked)}
            />
            <span>Save clips on this device (IndexedDB)</span>
          </label>
          {bank.size > 0 && (
            <button
              type="button"
              className="chip-btn"
              disabled={busy}
              onClick={async () => {
                stop();
                await clearClipsDb();
                update(new Map(), new Map());
                notify('All saved recordings deleted.');
              }}
            >
              Delete all clips
            </button>
          )}
        </div>
      )}

      <div className="voice-bank-add-row">
        <label>
          Category
          <select
            aria-label="Clip category"
            value={newCategory}
            disabled={busy}
            onChange={(e) => setNewCategory(e.target.value as VoiceBankCategory)}
          >
            {VOICE_BANK_CATEGORIES.map((cat) => (
              <option key={cat.id} value={cat.id}>{cat.label}</option>
            ))}
          </select>
        </label>
        {capturing ? (
          <button type="button" className="btn btn-stop" onClick={() => active.current?.stop()}>
            Finish recording
          </button>
        ) : (
          <button type="button" className="chip-btn" disabled={disabled} onClick={() => void record()}>
            Record my phrase
          </button>
        )}
        {busy && (
          <button
            type="button"
            className="chip-btn"
            onClick={() => {
              discard();
              setBusy(false);
              setCapturing(false);
              notify('Cancelled.');
            }}
          >
            Discard
          </button>
        )}
      </div>

      <label>
        Import my recording
        <input
          type="file"
          accept="audio/*"
          disabled={disabled}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) {
              stop();
              setBusy(true);
              notify('Checking audio…');
              void save(file, ++serial.current);
            }
          }}
        />
      </label>

      {bank.size > 0 && (
        <div className="voice-bank-filters">
          <div className="quick-phrases" role="tablist" aria-label="Voice clip categories">
            <button
              type="button"
              role="tab"
              aria-selected={activeCategory === 'all'}
              className={activeCategory === 'all' ? 'chip-btn chip-btn--active' : 'chip-btn'}
              onClick={() => setActiveCategory('all')}
            >
              All ({bank.size})
            </button>
            {VOICE_BANK_CATEGORIES.map((cat) => {
              const count = Array.from(currentMeta.values()).filter((m) => m.category === cat.id).length;
              return (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={activeCategory === cat.id}
                  className={activeCategory === cat.id ? 'chip-btn chip-btn--active' : 'chip-btn'}
                  onClick={() => setActiveCategory(cat.id)}
                >
                  {cat.label} ({count})
                </button>
              );
            })}
          </div>
          {bank.size >= 4 && (
            <input
              type="search"
              className="input"
              aria-label="Filter recorded clips"
              placeholder="Search clips…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          )}
        </div>
      )}

      <p role="status">{message}</p>

      {filteredLines.map((line) => {
        const entry = currentMeta.get(line);
        return (
          <div key={line} className="voice-bank-item">
            <button type="button" className="chip-btn" disabled={busy} onClick={() => choose(line)}>
              {entry?.hotkey ? `Alt+${entry.hotkey} · ` : ''}{line}
            </button>
            <div className="voice-bank-item-actions">
              {playClip && (
                <button
                  type="button"
                  className="chip-btn"
                  disabled={busy}
                  aria-label={`Play “${line}”`}
                  onClick={() => playClip(line)}
                >
                  Play
                </button>
              )}
              <select
                aria-label={`Hotkey for “${line}”`}
                value={entry?.hotkey ? String(entry.hotkey) : ''}
                disabled={busy}
                onChange={(e) => void setClipHotkey(line, e.target.value)}
              >
                <option value="">No key</option>
                {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
                  <option key={n} value={String(n)}>Alt+{n}</option>
                ))}
              </select>
              <button
                type="button"
                className="chip-btn"
                disabled={busy}
                onClick={() => void removeClip(line)}
              >
                Remove recording
              </button>
            </div>
          </div>
        );
      })}
    </details>
  );
}
