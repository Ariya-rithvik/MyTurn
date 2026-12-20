import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveAvatarState } from '@myturn/protocol';
import Mirror from './Mirror.js';
import { VoiceBridgePanel } from './VoiceBridgePanel.js';

vi.mock('./HumanAvatar.js', () => ({
  default: ({ live }: { live?: LiveAvatarState }) => (
    <canvas aria-label="3D winter avatar" data-speaking={String(live?.speaking)} />
  ),
}));

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Voice Bridge call reliability', () => {
  it('keeps drafts alive when hiding the Studio tab and clears only on End & Clear', async () => {
    render(<Mirror standalone />);
    await screen.findByLabelText('3D winter avatar');
    const draft = screen.getByLabelText(/Live Type/i);
    fireEvent.change(draft, { target: { value: 'Keep this sentence during Zoom' } });

    const originalHidden = Object.getOwnPropertyDescriptor(document, 'hidden');
    try {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(draft).toHaveValue('Keep this sentence during Zoom');
    } finally {
      if (originalHidden) Object.defineProperty(document, 'hidden', originalHidden);
      else delete (document as { hidden?: boolean }).hidden;
    }

    fireEvent.click(screen.getByRole('button', { name: 'End & Clear' }));
    expect(draft).toHaveValue('');
  });

  it('expands shorthand via offline fallback with diff confirm gate and never auto-speaks', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
    const onSpeakText = vi.fn();
    const onUseDraft = vi.fn();

    render(
      <VoiceBridgePanel
        isSpeaking={false}
        onSpeakText={onSpeakText}
        onStopSpeech={vi.fn()}
        onUseDraft={onUseDraft}
      />,
    );

    const input = screen.getByLabelText(/Shorthand/i);
    await user.type(input, 'q3 budget 45k, ships fri');
    await user.click(screen.getByRole('button', { name: 'Expand' }));

    await waitFor(() => {
      expect(screen.getByTestId('bridge-confirm-box')).toBeVisible();
    });
    expect(screen.getByTestId('bridge-confirm-box')).toHaveTextContent('45k');
    expect(screen.getByTestId('bridge-confirm-box')).toHaveTextContent('Friday');
    expect(onSpeakText).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /Confirm & Speak/i }));
    expect(onSpeakText).toHaveBeenCalledWith('Q3 budget 45k, ships Friday.', 'private');
    expect(onUseDraft).toHaveBeenCalledWith('Q3 budget 45k, ships Friday.');
  });

  it('warns loudly when an LLM response changes a number', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (String(url).endsWith('/shorthand')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ proposed: 'The quote is 50k Friday.', provider: 'mock-llm' }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        return Promise.reject(new Error('offline'));
      }),
    );

    render(
      <VoiceBridgePanel
        isSpeaking={false}
        onSpeakText={vi.fn()}
        onStopSpeech={vi.fn()}
        onUseDraft={vi.fn()}
      />,
    );

    await user.type(screen.getByLabelText(/Shorthand/i), 'quote 15k fri');
    await user.click(screen.getByRole('button', { name: 'Expand' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/15k/);
    expect(alert).toHaveTextContent(/50k/);
  });

  it('cleans disfluencies offline while preserving numbers and opens pre-call wizard', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));

    render(
      <VoiceBridgePanel
        isSpeaking={false}
        onSpeakText={vi.fn()}
        onStopSpeech={vi.fn()}
        onUseDraft={vi.fn()}
      />,
    );

    await user.click(screen.getByText(/Pre-call check/i));
    expect(screen.getByRole('button', { name: /Test headphones/i })).toBeDisabled();

    await user.type(screen.getByLabelText(/Voice Smooth/i), 'b-b-budget is uh $45,000 sss-soon');
    await user.click(screen.getByRole('button', { name: 'Clean draft' }));
    const box = await screen.findByTestId('bridge-confirm-box');
    expect(box).toHaveTextContent('Budget');
    expect(box).toHaveTextContent('$45,000');
  });
});
