import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SignToDraftPanel } from './SignToDraftPanel.js';

function makeYesHand(): number[] {
  const pts: Array<[number, number, number]> = Array.from({ length: 21 }, () => [0, 0, 0]);
  pts[0] = [0, 0, 0];
  pts[1] = [-0.25, 0.25, 0];
  pts[2] = [-0.45, 0.45, 0];
  pts[3] = [-0.72, 0.65, 0];
  pts[4] = [-1.05, 0.78, 0];
  const xs = [-0.55, -0.15, 0.22, 0.58];
  [[5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]].forEach(([mcp, pip, dip, tip], i) => {
    const x = xs[i]!;
    pts[mcp!] = [x, 1.0, 0];
    pts[pip!] = [x, 1.15, 0];
    pts[dip!] = [x, 0.85, 0.12];
    pts[tip!] = [x, 0.68, 0.2];
  });
  return pts.flatMap((p) => p);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('SignToDraftPanel', () => {
  it('stays off by default, debounces shared hand frames, tracks accuracy, and never auto-speaks', async () => {
    const onUseDraft = vi.fn();
    const onSharedHandsToggle = vi.fn();
    const yes = makeYesHand();

    const { rerender } = render(
      <SignToDraftPanel
        onUseDraft={onUseDraft}
        sharedCameraActive
        onSharedHandsToggle={onSharedHandsToggle}
        sharedHandsTick={null}
      />,
    );

    expect(screen.getByText(/No labeled trials yet/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Start signing (hands stay hidden)' }));
    expect(onSharedHandsToggle).toHaveBeenCalledWith(true);

    for (let i = 1; i <= 4; i += 1) {
      rerender(
        <SignToDraftPanel
          onUseDraft={onUseDraft}
          sharedCameraActive
          onSharedHandsToggle={onSharedHandsToggle}
          sharedHandsTick={{ hands: [yes], ts: i * 100 }}
        />,
      );
    }

    await waitFor(() => expect(screen.getByText(/Was/)).toBeVisible());
    expect(onUseDraft).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Mark YES correct' }));
    expect(screen.getByText('1 / 1 correct (100%)')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Use draft' }));
    expect(onUseDraft).toHaveBeenCalledWith('Yes.');
  });

  it('keeps personal phrases through session reset, rejects stale frames and requires a click after corrections', () => {
    const onUseDraft = vi.fn();
    const onSharedHandsToggle = vi.fn();
    let reset = 0, time = 0;
    const panel = (hands:number[][]) => <SignToDraftPanel
      onUseDraft={onUseDraft} sharedOnly sharedCameraActive
      onSharedHandsToggle={onSharedHandsToggle} resetSession={reset}
      sharedHandsTick={{hands,ts:time}}/>;
    const {rerender}=render(panel([]));
    const button=(name:string)=>screen.getByRole('button',{name});
    function perform() {
      for(let i=0;i<9;i++) {
        time+=90;
        const hand=makeYesHand().map((v,j)=>j%3===0 ? v+i*.15 : v);
        rerender(panel([hand]));
      }
      for(let i=0;i<5;i++) {
        time+=90;
        rerender(panel([]));
      }
    }
    fireEvent.click(button('Start signing (hands stay hidden)'));
    const phrase='I need a moment, please.';
    fireEvent.change(screen.getByLabelText('Teach a word or phrase'),{target:{value:phrase}});
    fireEvent.click(button('Teach movement'));
    perform();
    expect(screen.queryByLabelText('Edit sign draft')).toBeNull();
    expect(button('My signs (1)')).toHaveAttribute('aria-pressed','true');
    perform();
    expect(screen.getByLabelText('Edit sign draft')).toHaveValue(phrase);
    fireEvent.click(button('Mark '+phrase+' wrong'));
    expect(screen.queryByLabelText('Edit sign draft')).toBeNull();
    perform();
    reset++;
    rerender(panel([]));
    expect(onSharedHandsToggle).toHaveBeenLastCalledWith(false);
    expect(screen.queryByLabelText('Edit sign draft')).toBeNull();
    fireEvent.click(button('Start signing (hands stay hidden)'));
    perform();
    expect(screen.getByLabelText('Edit sign draft')).toHaveValue(phrase);
    fireEvent.change(screen.getByLabelText('Edit sign draft'),{target:{value:'Just one moment.'}});
    perform();
    expect(onUseDraft).not.toHaveBeenCalled();
    fireEvent.click(button('Use draft'));
    expect(onUseDraft).toHaveBeenCalledTimes(1);
    expect(onUseDraft).toHaveBeenCalledWith('Just one moment.');
  });

  it('requests only the shared camera, reporting a closed feed and clearing the tracker', () => {
    const onSharedHandsToggle = vi.fn();
    const panel = (enabled:boolean) => <SignToDraftPanel
      sharedOnly onUseDraft={vi.fn()} sharedCameraActive={enabled} onSharedHandsToggle={onSharedHandsToggle}/>;
    const {rerender}=render(panel(false));
    fireEvent.click(screen.getByRole('button',{name:'Start signing (hands stay hidden)'}));
    expect(onSharedHandsToggle).toHaveBeenLastCalledWith(true);
    rerender(panel(true));
    rerender(panel(false));
    expect(onSharedHandsToggle).toHaveBeenLastCalledWith(false);
    expect(screen.getByText(/Shared camera closed/)).toBeVisible();
  });

  it('loads ASL 250 lazily, shows uncertain top-3 choices without auto-adding, and cleans up on Stop', async () => {
    const onUseDraft = vi.fn();
    const onAslToggle = vi.fn();
    const onSharedHandsToggle = vi.fn();
    const instances: Array<{ postMessage: ReturnType<typeof vi.fn>; terminate: ReturnType<typeof vi.fn>; onmessage: ((e: MessageEvent) => void) | null }> = [];
    vi.stubGlobal('Worker', class {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      terminate = vi.fn();
      postMessage = vi.fn((payload: { samples?: unknown[] }) => {
        if (!payload.samples) {
          queueMicrotask(() => this.onmessage?.({ data: { labels: Array(250).fill('hello') } } as MessageEvent));
        } else {
          queueMicrotask(() => this.onmessage?.({ data: { uncertain: true, words: ['shh', 'police', 'jeans'] } } as MessageEvent));
        }
      });
      constructor() {
        instances.push(this);
      }
    });

    const aslFrame = (handPresent: boolean) => ({
      face: Array.from({ length: 40 }, () => ({ x: 0.5, y: 0.4 })),
      pose: Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5 })),
      hands: handPresent ? [{ points: Array.from({ length: 21 }, (_, i) => ({ x: 0.4 + i * 0.004, y: 0.5 })), label: 'Right' }] : [],
    });

    const { rerender } = render(
      <SignToDraftPanel
        sharedOnly
        sharedCameraActive
        onUseDraft={onUseDraft}
        onSharedHandsToggle={onSharedHandsToggle}
        onAslToggle={onAslToggle}
        sharedHandsTick={null}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Start signing (hands stay hidden)' }));
    fireEvent.click(screen.getByRole('button', { name: 'ASL 250' }));
    expect(onAslToggle).toHaveBeenCalledWith(true);
    await waitFor(() => expect(screen.getByText(/ASL 250 ready/)).toBeVisible());

    // Stream 6 hand frames over 500ms, then drop hands for >=450ms to trigger inference.
    for (let i = 1; i <= 6; i += 1) {
      rerender(
        <SignToDraftPanel
          sharedOnly
          sharedCameraActive
          onUseDraft={onUseDraft}
          onSharedHandsToggle={onSharedHandsToggle}
          onAslToggle={onAslToggle}
          sharedHandsTick={{ hands: [], ts: i * 100, asl: aslFrame(true) }}
        />,
      );
    }
    rerender(
      <SignToDraftPanel
        sharedOnly
        sharedCameraActive
        onUseDraft={onUseDraft}
        onSharedHandsToggle={onSharedHandsToggle}
        onAslToggle={onAslToggle}
        sharedHandsTick={{ hands: [], ts: 1150, asl: aslFrame(false) }}
      />,
    );

    await waitFor(() => expect(screen.getByLabelText('ASL top choices')).toBeVisible());
    expect(screen.getByText(/Uncertain/)).toBeVisible();
    // Must NEVER auto-add or auto-speak
    expect(screen.queryByLabelText('Edit sign draft')).toBeNull();
    expect(onUseDraft).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'police' }));
    expect(screen.getByLabelText('Edit sign draft')).toHaveValue('police');
    fireEvent.click(screen.getByRole('button', { name: 'Use draft' }));
    expect(onUseDraft).toHaveBeenCalledWith('police');

    fireEvent.click(screen.getByRole('button', { name: 'Stop signing' }));
    expect(onAslToggle).toHaveBeenLastCalledWith(false);
    expect(instances[0]!.terminate).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});
