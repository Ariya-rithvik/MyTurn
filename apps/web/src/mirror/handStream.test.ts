// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { HandStream } from './handStream.js';

function setup() {
  const worker = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: (_e: unknown) => {} };
  const map = vi.fn((_value: unknown, ref: { time: number }) => ref.time);
  const hands = new HandStream(worker as unknown as Worker, map);
  const sample = (time: number) => hands.sample({} as ImageBitmap, { time, aspect: 1, x: 0, y: 0, scale: 1 });
  const reply = () => worker.onmessage({ data: { result: { landmarks: [], handedness: [] } } });
  return { worker, hands, map, sample, reply };
}

it('never queues multiple bitmaps, matches hands to their own face reference and expires old poses', () => {
  const { worker, hands, sample, reply } = setup();
  expect(sample(1)).toBeUndefined();
  expect(sample(60)).toBeUndefined();
  expect(worker.postMessage).toHaveBeenCalledTimes(1);
  reply();
  expect(sample(80)).toBe(1);
  expect(sample(199)).toBe(1);
  expect(sample(255)).toBeUndefined();
  expect(worker.postMessage).toHaveBeenCalledTimes(2);
  reply();
  expect(sample(270)).toBe(80);
  hands.stop();
});

it('discards in-flight results on tracking loss or hand opt-out before accepting new frames', () => {
  const { hands, sample, reply, map } = setup();
  sample(100);
  hands.reset();
  reply();
  expect(map).not.toHaveBeenCalled();
  expect(sample(140)).toBeUndefined();
  reply();
  expect(sample(170)).toBe(140);
  hands.stop();
});

it('waits for a fresh result when a long inference would make visible hands flicker', async () => {
  const { hands, reply, worker } = setup();
  const follow = (time: number) => hands.follow({} as ImageBitmap, { time, aspect: 1, x: 0, y: 0, scale: 1 });
  const initial = follow(1);
  reply();
  expect(await initial).toBe(1);
  expect(await follow(160)).toBe(1);
  const behind = follow(270);
  expect(worker.postMessage).toHaveBeenCalledTimes(2);
  reply();
  expect(await behind).toBe(160);
  expect(worker.postMessage).toHaveBeenCalledTimes(3);
  hands.stop();
});

it('releases a stalled worker for synchronous fallback', () => {
  vi.useFakeTimers();
  try {
    const { worker, hands, sample } = setup();
    sample(1);
    vi.advanceTimersByTime(2001);
    expect(hands.failed).toBe(true);
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(sample(2200)).toBeUndefined();
    expect(worker.postMessage).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});
