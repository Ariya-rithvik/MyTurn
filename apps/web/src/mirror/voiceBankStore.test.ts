import { describe, expect, it } from 'vitest';
import type { Recording } from './offlineVoice.js';
import {
  getNextAvailableHotkey,
  inferCategory,
  lookupVoiceClip,
  normalizeClipLookup,
  type VoiceClipMeta,
} from './voiceBankStore.js';

const dummyRec = (len = 22050): Recording => ({
  samples: new Float32Array(len),
  sampleRate: 22050,
});

describe('voiceBankStore helpers', () => {
  it('normalizes lookup ignoring punctuation/case while preserving exact matches', () => {
    expect(normalizeClipLookup("One moment, I'm responding!")).toBe('one moment im responding');
    const bank = new Map<string, Recording>([['One moment, please.', dummyRec()]]);
    expect(lookupVoiceClip(bank, 'One moment, please.')?.exact).toBe(true);
    const fuzzy = lookupVoiceClip(bank, 'one moment please');
    expect(fuzzy?.exact).toBe(false);
    expect(fuzzy?.key).toBe('One moment, please.');
  });

  it('infers useful call categories and allocates unused hotkeys 1..9', () => {
    expect(inferCategory('One moment, please.')).toBe('floor-holders');
    expect(inferCategory('Q3 budget is $45k, shipping Friday')).toBe('numbers-specs');
    expect(inferCategory('Hi, I am happy to be here')).toBe('intros');

    const meta = new Map<string, VoiceClipMeta>([
      ['a', { key: 'a', category: 'floor-holders', hotkey: 1, createdAt: 1, durationSec: 1 }],
      ['b', { key: 'b', category: 'intros', hotkey: 2, createdAt: 2, durationSec: 1 }],
    ]);
    expect(getNextAvailableHotkey(meta)).toBe(3);
  });
});
