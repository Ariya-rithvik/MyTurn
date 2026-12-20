import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { neutral } from '@myturn/protocol';
import { Observation, type FaceFrame } from './FaceTools.js';

function faceFrame(center: number, width: number): FaceFrame {
  const points = new Float32Array(956);
  for (let i = 0; i < points.length; i += 2) {
    points[i] = center + (i % 4 ? .5 : -.5) * width;
    points[i+1] = .5;
  }
  return { points, aspect: 1, pose: { face: neutral, hands: [] } };
}

function recordCloseup() {
  const projected: number[] = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    function (this: HTMLCanvasElement) {
      return {
        canvas: this,
        clearRect: () => { if (this.width === 280) projected.length = 0; },
        arc: (x: number) => { if (this.width === 280) projected.push(x); },
        beginPath: vi.fn(), fill: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(),
      };
    } as unknown as typeof HTMLCanvasElement.prototype.getContext,
  );
  return projected;
}

describe('face dashboard adapters', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('keeps a pinned region inside the canvas when distance and position change', () => {
    const projected = recordCloseup();
    const { rerender } = render(<Observation frame={faceFrame(.23,.09)} focus="mouth"/>);
    rerender(<Observation frame={faceFrame(.73,.44)} focus="mouth"/>);
    expect(screen.getByLabelText(/Magnified mouth/)).toBeVisible();
    expect(projected.length).toBeGreaterThan(0);
    expect(Math.min(...projected)).toBeGreaterThan(0);
    expect(Math.max(...projected)).toBeLessThan(280);
  });

  it('clears both canvases on multiple faces and on incomplete or nonfinite landmarks', () => {
    recordCloseup();
    const frame = faceFrame(.5,.25);
    const { rerender, container } = render(<Observation frame={frame} focus="eyes"/>);
    expect(container.querySelectorAll('canvas')).toHaveLength(2);
    rerender(<Observation frame={frame} focus="eyes" status="multiple"/>);
    expect(container.querySelectorAll('canvas')).toHaveLength(0);
    expect(screen.queryByText('478 points')).toBeNull();
    const invalid = faceFrame(.5,.25);
    invalid.points![44] = Number.NaN;
    rerender(<Observation frame={invalid} focus="eyes"/>);
    expect(container.querySelectorAll('canvas')).toHaveLength(0);
    rerender(<Observation frame={{...frame,points:new Float32Array(12)}} focus="eyes"/>);
    expect(container.querySelectorAll('canvas')).toHaveLength(0);
  });
});
