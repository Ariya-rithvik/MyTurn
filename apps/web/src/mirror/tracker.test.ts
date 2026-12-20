// @vitest-environment node
import { isMotion } from '@myturn/protocol';
import { Matrix4 } from 'three';
import { expect, it, vi } from 'vitest';

it('drops held hands and facial history on seek, source change, tracking loss and stale frames', async () => {
  const point = { x: 0.37, y: 0.5, z: 0 };
  const landmarks = Array(478).fill(point);
  const faces = {
    faceLandmarks: [landmarks],
    facialTransformationMatrixes: [{ data: new Matrix4().elements }],
    faceBlendshapes: [{ categories: [{ categoryName: 'eyeLookInLeft', score: 0.4118 }] }],
  };
  const hands = vi.fn(() => ({
    landmarks: [Array(21).fill(point)],
    handedness: [[{ categoryName: 'Right', score: 0.95 }]],
  }));
  vi.doMock('@mediapipe/tasks-vision', () => ({
    FilesetResolver: { forVisionTasks: async () => ({}) },
    FaceLandmarker: { createFromOptions: async () => ({ detectForVideo: () => faces }) },
    HandLandmarker: { createFromOptions: async () => ({ detectForVideo: hands }) },
  }));
  const worker = { postMessage: vi.fn(), onmessage: (_event: unknown) => {} };
  vi.stubGlobal('self', worker);
  try {
    await import('./tracker.js');
    await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledWith({ ready: true }));
    const capture = (frameTimeMs: number, epoch = 1, generation = 1) => {
      const frame = { close: vi.fn(), width: 640, height: 480 };
      worker.onmessage({ data: { frame, frameTimeMs, epoch, generation, handMode: 'hold' } });
      expect(frame.close).toHaveBeenCalledOnce();
      const result = worker.postMessage.mock.calls.at(-1)![0];
      expect(result).toMatchObject({ epoch, generation, frameTimeMs });
      return result;
    };
    const first = capture(100);
    expect(first.points).toHaveLength(956);
    expect(first.points[0]).toBeCloseTo(0.63);
    expect(first.pose.details.eyeLookInLeft).toBe(0.412);
    expect(first.pose.handSides).toEqual(['right']);
    expect(isMotion({ type: 'MOTION', seq: 1, pose: first.pose, turnId: 'turn' })).toBe(true);
    capture(133);
    expect(hands).toHaveBeenCalledOnce();
    faces.faceBlendshapes[0]!.categories.push(
      { categoryName: 'eyeBlinkLeft', score: 0.96 },
      { categoryName: 'eyeBlinkRight', score: 0.96 },
    );
    expect(capture(150, 2).pose.face.lookX).toBe(0);
    expect(hands).toHaveBeenCalledTimes(2);
    capture(160, 2, 2);
    capture(80, 2, 2);
    capture(480, 2, 2);
    expect(hands).toHaveBeenCalledTimes(5);
    faces.faceLandmarks = [landmarks, landmarks];
    expect(capture(510, 2, 2)).toMatchObject({ pose: null, multiple: true });
    faces.faceLandmarks = [];
    expect(capture(545, 2, 2)).not.toHaveProperty('points');
    faces.faceLandmarks = [landmarks];
    capture(580, 2, 2);
    expect(hands).toHaveBeenCalledTimes(6);
  } finally {
    vi.unstubAllGlobals();
    vi.doUnmock('@mediapipe/tasks-vision');
  }
});
