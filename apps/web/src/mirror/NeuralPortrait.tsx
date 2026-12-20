import type { RenderSink } from './MotionReadout.js';
import { faceMotion, speechJaw } from './expressiveMotion.js';
import { blendPortrait, expressions, type Atlas } from './portraitBlend.js';
import { useEffect, useRef, useState } from 'react';
import { mouthPoseToControls, neutral, type Pose, type LiveAvatarState } from '@myturn/protocol';
import { PhotoAvatar, type Portrait } from './PhotoAvatar.js';
import type { MotionRef } from './speechMotion.js';
import { localRequest } from './localInference.js';

type Props = {
  sink?: RenderSink;
  photo: Portrait;
  pose: Pose | null;
  live: LiveAvatarState | null;
  motion?: MotionRef | undefined;
  onDraw?: (() => void) | undefined;
};

export async function encode(photo: Portrait) {
  const { image, points } = photo;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  const dist = (a: number, b: number) => Math.hypot(points[a]!.x - points[b]!.x, points[a]!.y - points[b]!.y);
  const edge = Math.min(image.width, image.height, Math.max(dist(10, 152) * 2, dist(234, 454) * 2.35));
  const x = Math.max(0, Math.min(image.width - edge, (points[234]!.x + points[454]!.x - edge) / 2));
  const y = Math.max(0, Math.min(image.height - edge, (points[10]!.y + points[152]!.y) / 2 - edge * 0.44));
  canvas.getContext('2d')!.drawImage(image, x, y, edge, edge, 0, 0, 512, 512);
  const jpeg = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(Error())), 'image/jpeg', 0.98));
  const res = await localRequest('portrait', jpeg, { 'X-Lip': String(dist(13, 14) / Math.max(1, dist(61, 291))) });
  return { token: await res.text(), points: points.map((p) => ({ x: (p.x - x) / edge, y: (p.y - y) / edge })) };
}

function controls({ pose, live, motion, photo }: Props, time: number) {
  const f = pose?.face ?? neutral;
  const d = pose?.details;
  const expression = live?.expression ?? 'neutral';
  const audio = live?.speaking && live.inputSource !== 'mic' ? motion?.current : null;
  const mouth = audio?.mouth ?? live?.mouthPose ?? 'rest';
  const speech = mouthPoseToControls(mouth, expression);
  const extra = expression === 'neutral' ? neutral : mouthPoseToControls('rest', expression);
  const gain = photo.gain ?? 1;
  // Boost small changes smoothly while retaining headroom on larger movements.
  const amplify = (v: number) => v * (1 + (gain - 1) * Math.exp(-Math.abs(v) * 3));
  const idle = pose || window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 1;
  const blink = idle * Math.max(0, 1 - Math.abs((time % 4750) - 3100) / 140);
  const r = faceMotion(pose, photo);
  const smile = (r.smileL + r.smileR) * 0.5;
  return {
    browIn: r.browIn,
    smileIn: r.smileIn,
    jawIn: r.jawIn,
    tracked: !!pose,
    pitch: f.pitch + idle * 0.018 * Math.sin(time * 0.0014),
    roll: f.roll + idle * 0.016 * Math.sin(time * 0.001),
    yaw: f.yaw,
    browL: r.browL + extra.brows,
    browR: r.browR + extra.brows,
    blinkL: Math.max(blink, f.blinkLeft),
    blinkR: Math.max(blink, f.blinkRight),
    lookX: f.lookX,
    lookY: f.lookY,
    squintL: amplify(d?.eyeSquintLeft ?? 0),
    squintR: amplify(d?.eyeSquintRight ?? 0),
    smile: smile + extra.smile - extra.frown,
    cornerL: r.smileL - smile,
    cornerR: r.smileR - smile,
    jaw: live?.speaking ? speechJaw(audio?.jaw ?? speech.jaw * 0.48, photo) : r.jaw,
    talk: !!live?.speaking,
    round: live?.speaking ? speech.round * 0.68 : Math.min(1, f.round),
    side: d ? d.mouthLeft - d.mouthRight : 0,
  };
}

export function NeuralPortrait(props: Props) {
  return props.photo.direct ? <Direct {...props} /> : <Meeting {...props} />;
}

const cache = new WeakMap<HTMLCanvasElement, Atlas>();

function Meeting(props: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const current = useRef(props);
  current.current = props;
  const [progress, setProgress] = useState(0);
  const [failed, fail] = useState(false);
  const image = props.photo.image;
  useEffect(() => {
    let closed = false;
    let dispose: (() => void) | undefined;
    const controller = new AbortController();
    async function start() {
      let atlas = cache.get(image);
      if (!atlas) {
        const { token, points } = await encode(current.current.photo);
        try {
          const sheet = document.createElement('canvas');
          sheet.width = sheet.height = 2048;
          const ctx = sheet.getContext('2d')!;
          for (const [i, expression] of expressions.entries()) {
            if (closed) return;
            const response = await localRequest('frame', JSON.stringify({ token, ...expression }), {}, controller.signal);
            const bitmap = await createImageBitmap(await response.blob());
            ctx.drawImage(bitmap, (i % 4) * 512, Math.floor(i / 4) * 512);
            bitmap.close();
            if (closed) return;
            setProgress(i + 1);
          }
          atlas = { image: sheet, points };
          cache.set(image, atlas);
        } finally {
          void localRequest('release', JSON.stringify({ token })).catch(() => {});
        }
      }
      if (closed) return;
      dispose = blendPortrait(
        canvas.current!,
        atlas,
        () => controls(current.current, performance.now()),
        () => current.current.onDraw?.(),
        (level) => current.current.sink?.current?.(level),
      );
      setProgress(expressions.length);
    }
    setProgress(0);
    fail(false);
    void start().catch(() => {
      if (!closed) fail(true);
    });
    return () => {
      closed = true;
      controller.abort();
      dispose?.();
    };
  }, [image]);
  if (failed)
    return (
      <>
        <PhotoAvatar {...props} />
        <small role="status">LivePortrait unavailable · standard animation</small>
      </>
    );
  const ready = progress === expressions.length;
  return (
    <>
      {!ready && (
        <small role="status" style={{ position: 'absolute', top: '25%', zIndex: 3 }}>
          Preparing expressions {progress} / {expressions.length}
        </small>
      )}
      <canvas
        className="human-avatar"
        ref={canvas}
        width={512}
        height={512}
        style={{ objectFit: 'contain' }}
        data-neural={ready ? 'ready' : 'loading'}
        data-mouth-pose={props.live?.mouthPose}
        role="img"
        aria-label="LivePortrait avatar"
      />
    </>
  );
}

function Direct(props: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const current = useRef(props);
  current.current = props;
  const [failed, fail] = useState(false);
  const [ready, show] = useState(false);
  const image = props.photo.image;
  useEffect(() => {
    let stopped = false;
    let token = '';
    let timer = 0;
    const controller = new AbortController();
    const release = () => {
      if (token) void localRequest('release', JSON.stringify({ token })).catch(() => {});
      token = '';
    };
    async function frame() {
      if (stopped) return;
      const start = performance.now();
      try {
        const request = JSON.stringify({ token, ...controls(current.current, start) });
        const response = await localRequest('frame', request, {}, controller.signal);
        const bitmap = await createImageBitmap(await response.blob());
        if (!stopped) {
          ref.current?.getContext('2d')?.drawImage(bitmap, 0, 0);
          show(true);
          current.current.onDraw?.();
          // One frame in flight. Skip intermediate samples during slow inference.
          timer = window.setTimeout(frame, Math.max(0, 40 - (performance.now() - start)));
        }
        bitmap.close();
      } catch {
        if (!stopped) {
          release();
          fail(true);
        }
      }
    }
    show(false);
    fail(false);
    void encode(current.current.photo)
      .then((key) => {
        token = key.token;
        if (stopped) release();
        else void frame();
      })
      .catch(() => {
        if (!stopped) fail(true);
      });
    return () => {
      stopped = true;
      controller.abort();
      clearTimeout(timer);
      release();
    };
  }, [image]);
  if (failed)
    return (
      <>
        <PhotoAvatar {...props} />
        <small role="status">LivePortrait unavailable · standard animation</small>
      </>
    );
  return (
    <>
      {!ready && <small role="status">Preparing LivePortrait…</small>}
      <canvas
        className="human-avatar"
        ref={ref}
        width={512}
        height={512}
        style={{ objectFit: 'contain' }}
        data-neural={ready ? 'ready' : 'loading'}
        data-mouth-pose={props.live?.mouthPose}
        role="img"
        aria-label="LivePortrait avatar"
      />
    </>
  );
}
