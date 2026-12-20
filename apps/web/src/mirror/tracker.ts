import { FaceLandmarker, FilesetResolver, HandLandmarker, PoseLandmarker, type HandLandmarkerResult } from '@mediapipe/tasks-vision';
import type { AslLandmarks } from './privateTracker.js';
import { FACE_DETAIL_KEYS, type FaceDetails, type MouthSignals, type Pose } from '@myturn/protocol';
import { startHandStream } from './handStream.js';
import { mirroredHead, TrackingFilter } from './trackingFilter.js';
import { MouthCrop } from './visualCrop.js';

const scaled = (n: number, limit = 1) => Math.round(Math.max(-limit, Math.min(limit, n)) * 100) / 100;
const unit = (n: number) => Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
const FACE_POINT_COUNT = 478;
const lipIndices=[0,13,14,17,37,39,40,61,78,80,81,82,84,87,88,91,95,146,178,181,185,191,267,269,270,291,308,310,311,312,314,317,318,321,324,375,402,405,409,415];
const xy=({x,y}:{x:number;y:number})=>({x,y});

type Side = 'left' | 'right';

// Keep an arm attached to its own wrist through crossed hands, brief occlusion
// and an occasional flipped label. All matching happens on this device.
function trackHands() {
  const previous = new Map<Side, { x: number; y: number; time: number }>();
  return {
    reset: () => previous.clear(),
    update(result: Pick<HandLandmarkerResult, 'landmarks' | 'handedness'>, time: number, midX: number, midY: number, aspect: number, factor: number) {
      const hands = result.landmarks.map((points, i) => {
        const wrist = points[0]!;
        const base = points[9]!;
        const label = result.handedness[i]?.[0];
        // The bitmap is unflipped. Our mirrored x coordinate already puts
        // the person's anatomical left hand on the left of the canvas.
        const side = label?.categoryName === 'Left' ? 'left' : 'right';
        const confidence = Math.max(0, (label?.score ?? 0) * 2 - 1);
        const x = Math.max(-1.66, Math.min(1.66, (midX - wrist.x) * factor));
        const y = Math.max(-1.38, Math.min(.45, (midY - wrist.y) * aspect * factor));
        // Normalized y is measured in image heights. Both x and z use widths.
        // Include depth so a hand pointing at the lens doesn't balloon in size.
        const palmLength = Math.hypot(wrist.x - base.x, (wrist.y - base.y) * aspect, wrist.z - base.z);
        const scale = Math.min(factor, .565 / Math.max(.035, palmLength));
        const rig = points.flatMap(point => [
          scaled(x + (wrist.x - point.x) * scale, 3),
          scaled(y + (wrist.y - point.y) * aspect * scale, 3),
          scaled((wrist.z - point.z) * scale, 1),
        ]);
        function cost(candidate: Side) {
          const last = previous.get(candidate);
          const continuity = last && time - last.time < 350
            ? Math.min(1.25, Math.hypot(last.x - x, last.y - y))
            : .62 + (candidate === 'left' ? x : -x) * .13;
          return continuity + (candidate === side ? 0 : confidence * .78);
        }
        return { x, y, rig, cost };
      });
      const [a,b] = hands;
      const leftFirst = !a || a.cost('left') + (b?.cost('right') ?? 0)
        <= a.cost('right') + (b?.cost('left') ?? 0);
      const handSides: Side[] = hands.map(({ x, y }, i) => {
        const side = (i === 0) === leftFirst ? 'left' : 'right';
        previous.set(side, { x, y, time });
        return side;
      });
      return { hands: hands.map(hand => hand.rig), handSides };
    },
  };
}

function loadHands(runtime: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>) {
  return HandLandmarker.createFromOptions(runtime, {
    baseOptions: { modelAssetPath: '/hand_landmarker.task', delegate: 'CPU' },
    runningMode: 'VIDEO', numHands: 2,
  });
}

async function handWorker() {
  const hands = await loadHands(await FilesetResolver.forVisionTasks('/vision'));
  self.onmessage = ({ data: frame }: MessageEvent<ImageBitmap>) => {
    try {
      const { landmarks, handedness } = hands.detectForVideo(frame, performance.now());
      self.postMessage({ result: { landmarks, handedness } });
    } catch {
      self.postMessage({ failed: true });
    } finally { frame.close(); }
  };
  self.postMessage({ ready: true });
}

async function init() {
  const runtime = await FilesetResolver.forVisionTasks('/vision');
  const faces = await FaceLandmarker.createFromOptions(runtime, {
    baseOptions: { modelAssetPath: '/face_landmarker.task', delegate: 'CPU' },
    runningMode: 'VIDEO', numFaces: 2, outputFaceBlendshapes: true,
    outputFacialTransformationMatrixes: true,
  });
  const wrists = trackHands();
  const mouthCrop = new MouthCrop();
  let body:PoseLandmarker|null=null;
  // Recorded video needs frame-exact wrists for pause and seek. Only a
  // live camera on a multicore browser can use asynchronous hand updates.
  const stream = self.location?.search === '?camera' && navigator.hardwareConcurrency >= 4
    ? await startHandStream((data, ref) => wrists.update(data, ref.time, ref.x, ref.y, ref.aspect, ref.scale))
    : null;
  let hands = stream || self.location?.search === '?face' ? null : await loadHands(runtime);
  const filter = new TrackingFilter();
  let lastHandSample: { time: number; result: { hands: number[][]; handSides: Side[] } } | null = null;
  let lastFrameTime = -Infinity;
  let lastGeneration: number | undefined;
  let lastEpoch: number | undefined;
  function resetTracking() {
    mouthCrop.reset();
    stream?.reset();
    filter.reset();
    wrists.reset();
    lastHandSample = null;
  }
  interface TrackerRequest {
    frame: ImageBitmap;
    generation?: number;
    epoch?: number;
    frameTimeMs?: number;
    captureAtMs?: number;
    handMode?: 'run' | 'hold' | 'skip';
    localMouth?: boolean;
    asl?: boolean;
  }

  self.onmessage = async (event: MessageEvent<ImageBitmap | TrackerRequest>) => {
    const payload = event.data;
    const isWrapped = typeof ImageBitmap === 'undefined' || !(payload instanceof ImageBitmap);
    const frame = isWrapped ? (payload as TrackerRequest).frame : payload;
    const handMode = isWrapped ? ((payload as TrackerRequest).handMode ?? 'run') : 'run';
    const localMouth = isWrapped && (payload as TrackerRequest).localMouth === true;
    const aslEnabled = isWrapped && (payload as TrackerRequest).asl===true && handMode==='run';
    if (!localMouth) mouthCrop.reset();
    const meta = isWrapped
      ? {
          generation: (payload as TrackerRequest).generation,
          epoch: (payload as TrackerRequest).epoch,
          frameTimeMs: (payload as TrackerRequest).frameTimeMs,
          captureAtMs: (payload as TrackerRequest).captureAtMs,
        }
      : {};
    try {
      const time = performance.now();
      // Detector timestamps must be monotonic. Use the separate source clock
      // for motion and never carry a pose or held wrist across a clip seek.
      const frameTime = typeof meta.frameTimeMs === 'number' && Number.isFinite(meta.frameTimeMs)
        ? meta.frameTimeMs : time;
      if (meta.generation !== lastGeneration || meta.epoch !== lastEpoch ||
          frameTime <= lastFrameTime || frameTime - lastFrameTime > 320) resetTracking();
      lastFrameTime = frameTime;
      lastGeneration = meta.generation;
      lastEpoch = meta.epoch;
      const result = faces.detectForVideo(frame, time);
      const landmarks = result.faceLandmarks[0];
      const rotation = result.facialTransformationMatrixes[0]?.data;
      const head = rotation && mirroredHead(rotation);
      if (landmarks?.length !== FACE_POINT_COUNT || !head || result.faceLandmarks.length !== 1) {
        resetTracking();
        self.postMessage({
          ...meta,
          pose: null,
          signals: null,
          multiple: result.faceLandmarks.length > 1,
          inferMs: Math.round(performance.now() - time),
        });
        return;
      }
      const scores: Record<string, number> = Object.create(null);
      for (const { categoryName, score } of result.faceBlendshapes[0]?.categories ?? []) {
        scores[categoryName] = unit(score);
      }
      const value = (key: string) => scores[key] ?? 0;
      const details = {} as FaceDetails;
      for (const key of FACE_DETAIL_KEYS) details[key] = Math.round(value(key) * 1000) / 1000;
      const both = (key: string) => (value(key + 'Left') + value(key + 'Right')) / 2;
      const midX = (landmarks[234]!.x + landmarks[454]!.x) / 2;
      const midY = (landmarks[10]!.y + landmarks[152]!.y) / 2;
      const aspect = frame.height / frame.width;
      const forehead = landmarks[10]!;
      const chin = landmarks[152]!;
      const factor = 1.48 / Math.max(.16, Math.hypot(
        forehead.x - chin.x, (forehead.y - chin.y) * aspect, forehead.z - chin.z));
      let asl:AslLandmarks|undefined;
      let handOutput: { hands: number[][]; handSides?: Side[] };
      if (handMode === 'skip') {
        stream?.reset();
        wrists.reset();
        lastHandSample = null;
        handOutput = { hands: [] };
      } else if (stream && !stream.failed) {
        handOutput = await stream.follow(frame, { time: frameTime, x: midX, y: midY, aspect, scale: factor }) ?? { hands: [] };
      } else if (handMode === 'hold' && lastHandSample && frameTime - lastHandSample.time <= 320) {
        handOutput = lastHandSample.result;
      } else {
        // Recover if a browser refuses nested workers or a hand worker fails.
        hands ??= await loadHands(runtime);
        const detected = hands.detectForVideo(frame, time);
        if(aslEnabled) {
          body??=await PoseLandmarker.createFromOptions(runtime,{
            baseOptions:{modelAssetPath:'/pose_landmarker_lite.task',delegate:'CPU'},
            runningMode:'VIDEO',numPoses:1,outputSegmentationMasks:false,
          });
          const skeleton=body.detectForVideo(frame,time).landmarks[0];
          asl={
            pose:skeleton?.map(xy)??[],
            hands:detected.landmarks.map((points,i)=>({points:points.map(xy),label:detected.handedness[i]?.[0]?.categoryName??''})),
            face:lipIndices.map(index=>xy(landmarks[index]!)),
          };
        }
        const updated = wrists.update(detected, frameTime, midX, midY, aspect, factor);
        lastHandSample = { time: frameTime, result: updated };
        handOutput = updated;
      }

      // Mirror the x axis as in a selfie. Only rig controls belong in the shared pose.
      const pose: Pose = {
        details,
        face: filter.update(head, details, landmarks, aspect, frameTime),
        ...handOutput,
      };

      const signals: MouthSignals = {
        jawOpen: scaled(value('jawOpen')),
        mouthClose: scaled(value('mouthClose')),
        mouthFunnel: scaled(value('mouthFunnel')),
        mouthPucker: scaled(value('mouthPucker')),
        mouthSmile: scaled(both('mouthSmile')),
        mouthFrown: scaled(both('mouthFrown')),
        mouthStretch: scaled(both('mouthStretch')),
        mouthPress: scaled(both('mouthPress')),
        mouthUpperUp: scaled(both('mouthUpperUp')),
        mouthLowerDown: scaled(both('mouthLowerDown')),
        browUp: scaled(value('browInnerUp') + both('browOuterUp') * 0.5),
        eyeWide: scaled(both('eyeWide')),
        cheekSquint: scaled(both('cheekSquint')),
      };

      // Transfer the mirrored overlay to this device's UI separately from the pose.
      const points = new Float32Array(FACE_POINT_COUNT * 2);
      for (let i = 0; i < FACE_POINT_COUNT; i++) {
        const point = landmarks[i]!;
        points[2 * i] = unit(1 - point.x);
        points[2 * i + 1] = unit(point.y);
      }
      const crop = localMouth ? mouthCrop.get(frame, landmarks) : null;
      self.postMessage(
        { ...meta, pose, signals, points, ...(asl?{asl}:{}), ...(crop ? {crop} : {}), inferMs: Math.round(performance.now() - time) },
        { transfer: crop ? [points.buffer, crop.buffer] : [points.buffer] },
      );
    } catch {
      resetTracking();
      self.postMessage({ ...meta, failed: true });
    } finally {
      frame.close();
    }
  };
  self.postMessage({ ready: true });
}

void (self.location?.search === '?hands' ? handWorker() : init()).catch(() => self.postMessage({ failed: true }));
