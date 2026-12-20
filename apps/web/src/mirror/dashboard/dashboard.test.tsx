import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AdjustmentPanel } from './AdjustmentPanel.js';
import { ObservationPanel } from './ObservationPanel.js';
import type { ObservationProps, Signal, Tuning } from './contract.js';

function makeSignals(count: number): Signal[] {
  return Array.from({ length: count }, (_, i) => ({
    label: i === 0 ? 'Very long observable facial expression label for wrap verification' : `Signal ${i + 1}`,
    value: ((i % 10) + 1) / 10,
  }));
}

function baseObservation(overrides: Partial<ObservationProps> = {}): ObservationProps {
  return {
    source: 'camera',
    paused: false,
    status: 'tracking',
    faceMap: <canvas aria-label="Synthetic face contour" />,
    closeup: <canvas aria-label="Synthetic closeup contour" />,
    focus: 'auto',
    activeRegion: 'brows',
    onFocus: vi.fn(),
    angles: { turn: 4, nod: -3, tilt: 1 },
    pointCount: 478,
    blinkRate: null,
    overview: makeSignals(8),
    signals: makeSignals(51),
    cues: [
      { id: 'brow-raise', category: 'brows', label: 'Brows raised', detail: '42%', strength: 0.42 },
    ],
    log: [
      { id: 1, category: 'brows', timeLabel: '0:04', label: 'Brows raised', detail: '42%' },
    ],
    onClearLog: vi.fn(),
    audio: { level: 0.35, pitchBand: 'mid', pauseMs: 0, speaking: true },
    history: [
      { motion: 0.2, audio: 0.1 },
      { motion: null, audio: null },
      { motion: 0.5, audio: 0.4 },
    ],
    ...overrides,
  };
}

describe('ObservationPanel', () => {
  it('supports all focus buttons, 8<->51 meter expansion, Show overview round-trip, history gaps, and Clear', async () => {
    const user = userEvent.setup();
    const onFocus = vi.fn();
    const onClearLog = vi.fn();

    render(<ObservationPanel {...baseObservation({ onFocus, onClearLog })} />);

    expect(screen.getByText('478 points')).toBeInTheDocument();
    expect(screen.getByText('Measuring blinks/min…')).toBeInTheDocument();
    expect(screen.getByTestId('vocal-cue-bar')).toHaveTextContent('mid tone');
    expect(screen.getByTestId('observable-cues-row')).toHaveTextContent('Brows raised');
    expect(screen.getByTestId('observable-cue-log')).toHaveTextContent('0:04');
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    expect(screen.getAllByRole('meter')).toHaveLength(8);
    expect(screen.getByText(/precede your adjustments/i)).toBeInTheDocument();

    const svg = screen.getByRole('img', { name: /Ten-second movement and audio history/i });
    const paths = svg.querySelectorAll('path[fill="none"]');
    expect(paths[0]?.getAttribute('d')).toContain('M0.0,');
    expect(paths[0]?.getAttribute('d')).toContain('M300.0,');
    expect(screen.getByText(/1 gap bins/)).toBeInTheDocument();

    for (const [label, value] of [
      ['Auto', 'auto'],
      ['Brows', 'brows'],
      ['Eyes', 'eyes'],
      ['Mouth', 'mouth'],
      ['Head', 'head'],
      ['Off', 'off'],
    ] as const) {
      await user.click(screen.getByRole('button', { name: new RegExp(`^${label}$`) }));
      expect(onFocus).toHaveBeenLastCalledWith(value);
    }

    await user.click(screen.getByRole('button', { name: /^Clear$/ }));
    expect(onClearLog).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'All 51 signals' }));
    expect(screen.getAllByRole('meter')).toHaveLength(51);

    await user.click(screen.getByRole('button', { name: 'Show overview' }));
    expect(screen.getAllByRole('meter')).toHaveLength(8);
  });

  it('handles off, starting, searching, multiple faces, paused clip, audio-only, and measured 0 blinks/min', () => {
    const { rerender } = render(
      <ObservationPanel
        {...baseObservation({
          source: 'off',
          status: 'off',
          faceMap: null,
          closeup: null,
          angles: null,
          pointCount: 0,
          overview: [],
          signals: [],
          cues: [],
          log: [],
          audio: null,
          history: [],
        })}
      />,
    );

    expect(screen.queryByTestId('vocal-cue-bar')).not.toBeInTheDocument();
    expect(screen.queryByTestId('observable-cues-row')).not.toBeInTheDocument();
    expect(screen.queryByTestId('observable-cue-log')).not.toBeInTheDocument();
    expect(screen.getByText(/Audio unavailable/)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/Start Camera or Load a local clip/);

    rerender(<ObservationPanel {...baseObservation({ status: 'starting', angles: null, closeup: null })} />);
    expect(screen.getByRole('status')).toHaveTextContent(/Preparing camera/);

    rerender(<ObservationPanel {...baseObservation({ status: 'searching', angles: null, closeup: null })} />);
    expect(screen.getByRole('status')).toHaveTextContent(/Looking for one clear face/);

    rerender(<ObservationPanel {...baseObservation({ status: 'multiple', angles: null, closeup: null })} />);
    expect(screen.getByRole('status')).toHaveTextContent(/Paused for privacy/);

    rerender(
      <ObservationPanel
        {...baseObservation({
          source: 'clip',
          paused: true,
          status: 'tracking',
          blinkRate: 0,
        })}
      />,
    );
    expect(screen.getByText('0 blinks/min')).toBeInTheDocument();
    expect(screen.getByText(/Recorded clip · Paused/)).toBeInTheDocument();

    rerender(
      <ObservationPanel
        {...baseObservation({
          source: 'off',
          status: 'off',
          angles: null,
          pointCount: 0,
          overview: [],
          signals: [],
          cues: [],
          log: [],
          audio: { level: 0.48, pitchBand: 'unclear', pauseMs: 1200, speaking: true },
        })}
      />,
    );
    expect(screen.getByTestId('vocal-cue-bar')).toHaveTextContent('unclear pitch');

    rerender(<ObservationPanel {...baseObservation({ focus: 'off', blinkRate: 14 })} />);
    expect(screen.getByText('14 blinks/min')).toBeInTheDocument();
    expect(screen.getAllByText('Closeup off').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByLabelText('Magnified region closeup')).not.toBeInTheDocument();
  });
});

describe('AdjustmentPanel', () => {
  it('preserves 0% zero gain, steps by 5%, keeps independent switches, and handles calibration states', async () => {
    const user = userEvent.setup();
    const update = vi.fn();
    const calibrate = vi.fn();
    const reset = vi.fn();
    const tuning: Tuning = { head: 100, eyes: 100, brows: 120, cheeks: 0, mouth: 90, gaze: true, hands: true };

    const { rerender } = render(
      <AdjustmentPanel
        tuning={tuning}
        update={update}
        tracking
        calibrated={false}
        calibrating={false}
        calibrate={calibrate}
        reset={reset}
        comparison={{
          head: { input: 0.1, output: 0.1 },
          eyes: { input: 0.2, output: 0.2 },
          brows: { input: 0.25, output: 0.3 },
          cheeks: { input: 0.15, output: 0 },
          mouth: { input: 0.3, output: 0.27 },
        }}
      />,
    );

    expect(screen.getByLabelText('Adjusted range 25% to 30%')).toBeInTheDocument();
    expect(screen.getByText(/avatar when shared/i)).toBeInTheDocument();

    const mouthSlider = screen.getByLabelText('Lips and jaw') as HTMLInputElement;
    expect(mouthSlider.min).toBe('0');
    expect(mouthSlider.max).toBe('200');
    expect(mouthSlider.step).toBe('5');
    fireEvent.change(mouthSlider, { target: { value: '0' } });
    expect(update).toHaveBeenLastCalledWith({ ...tuning, mouth: 0 });

    await user.click(screen.getByLabelText('Eye direction'));
    expect(update).toHaveBeenLastCalledWith({ ...tuning, gaze: false, hands: true });

    await user.click(screen.getByLabelText('Hands'));
    expect(update).toHaveBeenLastCalledWith({ ...tuning, hands: false, gaze: true });

    await user.click(screen.getByRole('button', { name: 'Set resting face' }));
    expect(calibrate).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Reset' }));
    expect(reset).toHaveBeenCalledTimes(1);

    rerender(
      <AdjustmentPanel
        tuning={tuning}
        update={update}
        tracking
        calibrated={false}
        calibrating
        calibrate={calibrate}
        reset={reset}
        comparison={null}
      />,
    );
    expect(screen.getByRole('button', { name: 'Calibrating…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reset' })).toBeEnabled();

    rerender(
      <AdjustmentPanel
        tuning={tuning}
        update={update}
        tracking={false}
        calibrated
        calibrating={false}
        calibrate={calibrate}
        reset={reset}
        comparison={null}
      />,
    );
    expect(screen.getByRole('button', { name: 'Recalibrate' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reset' })).toBeEnabled();
    expect(screen.getByText(/Start Camera or play a clip/)).toBeInTheDocument();
  });
});
