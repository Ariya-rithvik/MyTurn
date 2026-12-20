import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { speakOffline } from './offlineVoice.js';
import { useLocalRehearsal } from './useLocalRehearsal.js';

vi.mock('./offlineVoice.js', () => ({ speakOffline: vi.fn() }));
const voice = vi.mocked(speakOffline);
afterEach(() => {
  cleanup();
  voice.mockReset();
  vi.restoreAllMocks();
});

it('uses only the local approved line, exposes its motion and ignores repeat clicks', () => {
  voice.mockReturnValue(vi.fn());
  const {result} = renderHook(useLocalRehearsal);
  act(() => {
    result.current.speak(' ');
    result.current.speak('x'.repeat(501));
  });
  expect(voice).not.toHaveBeenCalled();
  act(() => {
    result.current.speak('  Good morning.  ');
    result.current.speak('Duplicate');
  });
  expect(voice).toHaveBeenCalledTimes(1);
  const [text, language, , hooks] = voice.mock.calls[0]!;
  expect(text).toBe('Good morning.');
  expect(language).toBe('neural');
  expect(hooks.onAudioChunk).toBeUndefined();
  expect(hooks.reference).toBeUndefined();
  expect(hooks.motion).toBe(result.current.motion);
  act(() => {
    hooks.start();
    hooks.motion!.current = { mouth:'wide', jaw:.1 };
  });
  expect(result.current.active).toBe(true);
  expect(result.current.motion.current?.jaw).toBe(.1);
  act(() => hooks.finish(false));
  expect(result.current.active).toBe(false);
  expect(result.current.motion.current).toBeNull();
});

it('falls back to the bundled basic voice only before any speech has played', async () => {
  voice.mockReturnValue(vi.fn());
  const {result} = renderHook(useLocalRehearsal);
  act(() => result.current.speak('One'));
  await act(async () => voice.mock.calls[0]![3].finish(true));
  expect(voice.mock.calls[1]?.slice(0,2)).toEqual(['One','en-us']);
  act(() => voice.mock.calls[1]![3].finish(false));
  act(() => result.current.speak('Two'));
  const playing = voice.mock.calls[2]![3];
  await act(async () => { playing.start(); playing.finish(true); });
  expect(voice).toHaveBeenCalledTimes(3);
  expect(result.current.message).toContain('failed');
});

it('cancels on Stop, page hide and unmount, including a queued voice fallback', async () => {
  const abort = vi.fn();
  voice.mockReturnValue(abort);
  const {result, unmount} = renderHook(useLocalRehearsal);
  act(() => result.current.speak('Ready'));
  await act(async () => {
    voice.mock.calls[0]![3].finish(true);
    result.current.stop();
  });
  expect(voice).toHaveBeenCalledTimes(1);
  act(() => result.current.speak('Try again'));
  act(() => { window.dispatchEvent(new Event('pagehide')); });
  expect(result.current.active).toBe(false);
  expect(abort).toHaveBeenCalledTimes(2);
  act(() => result.current.speak('Last line'));
  unmount();
  expect(abort).toHaveBeenCalledTimes(3);
});
