// Regression test for the staged handoff. Keep the public playback assertion at zero.
// The speech output is a synthetic buffer. All network requests are intercepted.
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import Mirror from '../../apps/web/src/mirror/Mirror.js';

const calls = vi.hoisted(() => ({ synthesized: 0 }));
vi.mock('../../apps/web/src/mirror/HumanAvatar.js', () => ({
  default: () => <div>Fixture portrait</div>,
}));
vi.mock('../../apps/web/src/mirror/VoiceBridgePanel.js', () => ({
  VoiceBridgePanel: ({ onHubStatusChange }: { onHubStatusChange: (status: unknown) => void }) =>
    <button onClick={() => onHubStatusChange({ ok: true, dryRun: false, virtualMicDevice: 'Mock cable' })}>Attach test output</button>,
}));
vi.mock('../../apps/web/src/mirror/offlineVoice.js', () => ({
  releaseVoice: vi.fn(), unlockVoice: vi.fn(), decodePhrase: vi.fn(),
  speakOffline: (_text: string, _lang: string, _rate: number, hooks: {
    start: () => void, onAudioChunk?: (samples: Float32Array, rate: number) => void,
    finish: (failed: boolean) => void,
  }) => {
    calls.synthesized++;
    hooks.start();
    hooks.onAudioChunk?.(new Float32Array(8000).fill(.12), 16000);
    hooks.finish(false);
    return () => {};
  },
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('Preview produces private speech and zero public WAV requests with a virtual mic connected', async () => {
  const publicRoutes: string[] = [];
  calls.synthesized = 0;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.stubGlobal('fetch', vi.fn(async (request: string | URL | Request) => {
    const url = new URL(request instanceof Request ? request.url : String(request), location.href);
    if (url.pathname === '/audio/play' && url.searchParams.get('preview') !== '1') {
      publicRoutes.push(url.pathname + url.search);
    }
    return new Response('{}', { status: 200 });
  }));
  render(<Mirror standalone />);
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  click('Bridge');
  click('Attach test output');
  click('Speak');
  fireEvent.change(screen.getByLabelText(/Live Type/i), { target: { value: 'Synthetic rehearsal line' } });
  click('Preview');
  await waitFor(() => expect(calls.synthesized).toBe(1));
  expect(publicRoutes).toEqual([]);
});
