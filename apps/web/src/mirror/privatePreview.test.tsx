import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Mirror from './Mirror.js';
import { encodeWavMono16, sendAudioToHub } from './shorthandClient.js';

const calls = vi.hoisted(() => ({ synthesized: 0 }));

vi.mock('./HumanAvatar.js', () => ({
  default: () => <div>Fixture portrait</div>,
}));

vi.mock('./VoiceBridgePanel.js', () => ({
  VoiceBridgePanel: ({
    onHubStatusChange,
    onCallArmedChange,
    onSpeakText,
  }: {
    onHubStatusChange?: (status: unknown) => void;
    onCallArmedChange?: (armed: boolean) => void;
    onSpeakText: (text: string, destination?: 'private' | 'presentation' | 'virtualMic') => void;
  }) => (
    <div>
      <button
        type="button"
        onClick={() => {
          onHubStatusChange?.({
            ok: true,
            dryRun: true,
            cameraOpen: false,
            virtualCamActive: false,
            virtualMicDevice: 'Mock cable',
            monitorDevice: 'Mock headphones',
            sinkConflict: false,
            mode: 'live',
            plateMode: 'tier-a',
            plateReady: false,
            assistiveBadge: true,
            signModelLoaded: false,
            signLabels: [],
            cloudConfigured: false,
            cloudHealthy: false,
            cloudRttMs: null,
            llmProvider: null,
            floorHoldActive: false,
          });
          onCallArmedChange?.(true);
        }}
      >
        Attach and arm mock output
      </button>
      <button
        type="button"
        onClick={() => onSpeakText('Please give me a moment. I can deliver the Q3 proposal for $45,000 by October 15.', 'virtualMic')}
      >
        Send confirmed mock turn
      </button>
    </div>
  ),
}));

vi.mock('./offlineVoice.js', () => ({
  releaseVoice: vi.fn(),
  unlockVoice: vi.fn(),
  decodePhrase: vi.fn(),
  speakOffline: (
    _text: string,
    _lang: string,
    _rate: number,
    hooks: {
      start: () => void;
      onAudioChunk?: (samples: Float32Array, rate: number, clauseIndex?: number, isFinal?: boolean) => void;
      finish: (failed: boolean) => void;
    },
  ) => {
    calls.synthesized += 1;
    hooks.start();
    hooks.onAudioChunk?.(new Float32Array(4000).fill(0.1), 16000, 0, true);
    hooks.finish(false);
    return () => {};
  },
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('private preview & explicit virtualMic gate', () => {
  it('refuses unconfirmed virtualMic send inside sendAudioToHub', async () => {
    const wav = encodeWavMono16(new Float32Array(256), 22050);
    await expect(
      sendAudioToHub(wav, { destination: 'virtualMic', confirmed: false, turnId: 'turn_unconfirmed' }),
    ).rejects.toThrow(/unconfirmed/i);
  });

  it('sends zero public requests on Preview even when armed, and 1 confirmed request on explicit virtualMic send', async () => {
    const publicRequests: URL[] = [];
    calls.synthesized = 0;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.pathname === '/audio/play' && url.searchParams.get('destination') === 'virtualMic') {
        publicRequests.push(url);
      }
      return new Response(JSON.stringify({ playing: true, durationSec: 0.25 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }));

    render(<Mirror standalone />);
    fireEvent.click(screen.getByRole('button', { name: 'Bridge' }));
    fireEvent.click(screen.getByRole('button', { name: 'Attach and arm mock output' }));
    fireEvent.click(screen.getByRole('button', { name: 'Speak' }));
    fireEvent.change(screen.getByLabelText(/Live Type/i), { target: { value: 'Secret draft leak detector 999' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));

    await waitFor(() => expect(calls.synthesized).toBe(1));
    expect(publicRequests).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Bridge' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send confirmed mock turn' }));

    await waitFor(() => expect(publicRequests).toHaveLength(1));
    const sent = publicRequests[0]!;
    expect(sent.searchParams.get('destination')).toBe('virtualMic');
    expect(sent.searchParams.get('confirmed')).toBe('1');
    expect(sent.searchParams.get('turnId')).toBeTruthy();
  });
});
