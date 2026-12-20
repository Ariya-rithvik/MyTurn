import type { MotionSettings } from './expressiveMotion.js';
import { MovementControls } from './MovementControls.js';
import { faceMotion, speechJaw } from './expressiveMotion.js';
import type { MotionRef } from './speechMotion.js';
import { useEffect, useRef, useState } from 'react';
import * as T from 'three';
import { mouthPoseToControls, neutral, type Pose, type LiveAvatarState } from '@myturn/protocol';

type Point = { x: number; y: number };
export type Portrait = MotionSettings & {
  image: HTMLCanvasElement;
  points: Point[];
  neural?: boolean;
  direct?: boolean;
};

export function PhotoSetup({
  photo,
  set,
  locked,
  video,
}: {
  photo: Portrait | null;
  set: (p: Portrait | null) => void;
  locked: boolean;
  video: () => HTMLVideoElement | null;
}) {
  const [message, msg] = useState('');
  const [busy, working] = useState(false);
  const ticket = useRef(0);
  useEffect(() => () => { ticket.current += 1; }, []);
  useEffect(() => {
    if (locked) {
      ticket.current += 1;
      working(false);
      msg('');
    }
  }, [locked]);

  async function load(file?: File) {
    const id = ++ticket.current;
    working(true);
    msg('Finding facial landmarks locally…');
    let bitmap: ImageBitmap | undefined;
    try {
      if (file && (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 20e6)) {
        throw Error('Choose a JPEG, PNG or WebP under 20 MB.');
      }
      const src = file ? (bitmap = await createImageBitmap(file)) : video();
      if (!src) throw Error('Start the camera and face it first.');
      const w = src instanceof HTMLVideoElement ? src.videoWidth : src.width;
      const h = src instanceof HTMLVideoElement ? src.videoHeight : src.height;
      const img = document.createElement('canvas');
      const scale = Math.min(1, 1536 / Math.max(w, h));
      img.width = w * scale;
      img.height = h * scale;
      img.getContext('2d')!.drawImage(src, 0, 0, img.width, img.height);
      const { FaceLandmarker, FilesetResolver } = await import('@mediapipe/tasks-vision');
      const detector = await FaceLandmarker.createFromOptions(await FilesetResolver.forVisionTasks('/vision'), {
        baseOptions: { modelAssetPath: '/face_landmarker.task' },
        runningMode: 'IMAGE',
        numFaces: 2,
      });
      try {
        const faces = detector.detect(img).faceLandmarks;
        if (faces.length !== 1) throw Error('Use a well-lit photo with one face looking forward.');
        const points = faces[0]!.map(({ x, y }) => ({ x: x * img.width, y: y * img.height }));
        if (points[263]!.x - points[33]!.x < 40) throw Error('Move closer and try again.');
        if (ticket.current === id) {
          set({ image: img, points });
          msg('Portrait ready. Preview it before sharing.');
        }
      } finally {
        detector.close();
      }
    } catch (e) {
      if (ticket.current === id) msg(e instanceof Error ? e.message : 'Unable to read photo.');
    } finally {
      bitmap?.close();
      if (ticket.current === id) working(false);
    }
  }

  return (
    <details className="mic-options" open={!!photo || undefined}>
      <summary>My photo avatar</summary>
      <p>
        Use your own front-facing photo with relaxed lips. The portrait and visible background appear in the avatar
        window. Processed locally for this session.
      </p>
      <label>
        Portrait photo{' '}
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp"
          disabled={locked || busy}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void load(f);
          }}
        />
      </label>
      <button className="chip-btn" disabled={locked || busy} onClick={() => void load()}>
        Use camera snapshot
      </button>
      {photo && (
        <div>
          <label>
            <input
              type="checkbox"
              checked={!!photo.neural}
              disabled={locked}
              onChange={(e) => set({ ...photo, neural: e.target.checked })}
            />{' '}
            Use LivePortrait on this computer
          </label>
          {photo.neural && (
            <>
              <p>
                Local model on port 8798. The selected portrait and movement controls stay on this computer. For best
                results start with relaxed lips.
              </p>
              <label>
                Animation mode
                <select
                  disabled={locked}
                  value={photo.direct ? 'direct' : 'blend'}
                  onChange={(e) => set({ ...photo, direct: e.target.value === 'direct' })}
                >
                  <option value="blend">Meeting · blend prepared expressions</option>
                  <option value="direct">Direct · generate every frame (slower)</option>
                </select>
              </label>
            </>
          )}
          <MovementControls photo={photo} set={set} locked={locked} />
        </div>
      )}
      {photo && (
        <button
          className="chip-btn"
          disabled={locked || busy}
          onClick={() => {
            set(null);
            msg('');
          }}
        >
          Remove portrait
        </button>
      )}
      <p role="status">{locked ? 'Close the avatar window to change your portrait.' : message}</p>
    </details>
  );
}

const fragmentShader = `
uniform sampler2D photo;
uniform vec2 size,view,center,mouth,eye1,eye2,motion,blink,gaze;
uniform float widthFace,widthLip,opening,spread,smile,brow,roll,teeth;
varying vec2 st;
float bell(vec2 d){return exp(-dot(d,d));}
vec2 lid(vec2 p,vec2 eye,float b){
  vec2 d=(p-eye)/widthFace;
  float mask=bell(d/vec2(.115,.055));
  p-=gaze*widthFace*mask*(1.-b);
  p.y+=d.y*widthFace*b*mask*3.5;
  p.y+=brow*widthFace*.037*bell((d+vec2(0.,.115))/vec2(.14,.055));
  return p;
}
void main(){
  float scale=max(max(view.x/size.x,view.y/size.y),min(view.x*.54,view.y*.55)/widthFace);
  vec2 halfView=view*.5/scale;
  vec2 origin=clamp(center,halfView,size-halfView);
  vec2 p=origin+(vec2(st.x,1.-st.y)-.5)*view/scale;
  vec2 d=p-center;
  float weight=bell(d/(widthFace*vec2(.61,.81)));
  p-=(motion*widthFace+vec2(-d.y,d.x)*roll)*weight;
  p=lid(lid(p,eye1,blink.x),eye2,blink.y);
  p.y+=smile*.024*widthFace*bell(vec2(abs(d.x)/widthFace-.26,d.y/widthFace-.09)/vec2(.15,.17));
  vec2 m=(p-mouth)/widthLip;
  p.x-=m.x*spread*widthLip*bell(m/vec2(.66,.32));
  p.y+=smile*.088*widthLip*bell(vec2(abs(m.x)-.48,m.y)/vec2(.22,.24));
  m=(p-mouth)/widthLip;
  float h=opening*.17*max(0.,1.-pow(min(abs(m.x)*2.25,1.),2.));
  float gap=m.y-h*.6;
  p.y-=widthLip*(clamp(gap,-h,h)+.6*h)*bell(vec2(0.,m.y/.62));
  vec3 col=texture2D(photo,vec2(p.x/size.x,1.-p.y/size.y)).rgb;
  if(h>.002){
    float inside=smoothstep(0.,.014,h-abs(gap));
    vec3 cavity=mix(vec3(.12,.035,.043),vec3(.49,.18,.2),smoothstep(0.,.18,gap));
    float enamel=(1.-smoothstep(.012,.042,gap+h))*teeth;
    col=mix(col,mix(cavity,vec3(.82,.76,.69),enamel),inside);
  }
  gl_FragColor=vec4(col,1.);
}`;

export function PhotoAvatar({
  photo,
  pose,
  live,
  onDraw,
  motion,
}: {
  motion?: MotionRef | undefined;
  photo: Portrait;
  pose: Pose | null;
  live: LiveAvatarState | null;
  onDraw?: (() => void) | undefined;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const state = useRef({ pose, live, onDraw, photo });
  state.current = { pose, live, onDraw, photo };
  useEffect(() => {
    const canvas = ref.current!;
    const img = photo.image;
    const renderer = new T.WebGLRenderer({ canvas, alpha: false });
    const texture = new T.CanvasTexture(img);
    const point = (i: number) => new T.Vector2(photo.points[i]!.x, photo.points[i]!.y);
    const mid = (i: number, j: number) => point(i).lerp(point(j), 0.5);
    const u = {
      photo: { value: texture },
      size: { value: new T.Vector2(img.width, img.height) },
      view: { value: new T.Vector2() },
      center: { value: mid(10, 152) },
      mouth: { value: mid(13, 14) },
      eye1: { value: mid(159, 145) },
      eye2: { value: mid(386, 374) },
      gaze: { value: new T.Vector2() },
      motion: { value: new T.Vector2() },
      blink: { value: new T.Vector2() },
      widthFace: { value: point(234).distanceTo(point(454)) },
      widthLip: { value: point(61).distanceTo(point(291)) },
      opening: { value: 0 },
      spread: { value: 0 },
      smile: { value: 0 },
      brow: { value: 0 },
      roll: { value: 0 },
      teeth: { value: 0 },
    };
    const mat = new T.ShaderMaterial({
      uniforms: u,
      vertexShader: 'varying vec2 st;void main(){st=uv;gl_Position=vec4(position.xy,0.,1.);}',
      fragmentShader,
    });
    const plane = new T.PlaneGeometry(2, 2);
    const scene = new T.Scene();
    const cam = new T.Camera();
    scene.add(new T.Mesh(plane, mat));
    let raf = 0;
    let last = -100;
    function draw(t: number) {
      raf = requestAnimationFrame(draw);
      if (t - last < 15 || !canvas.clientWidth || !canvas.clientHeight) return;
      const dt = Math.min(90, t - last);
      last = t;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w !== u.view.value.x || h !== u.view.value.y) {
        renderer.setSize(w, h, false);
        u.view.value.set(w, h);
      }
      const { pose: curPose, live: curLive, onDraw: drawCb } = state.current;
      const f = curPose?.face ?? neutral;
      const audio = curLive?.speaking && curLive.inputSource !== 'mic' ? motion?.current : null;
      const mouth = audio?.mouth ?? curLive?.mouthPose ?? 'rest';
      const v = curLive?.speaking || (!curPose && mouth !== 'rest') ? mouthPoseToControls(mouth, curLive?.expression ?? 'neutral') : f;
      const ease = (a: { value: number }, b: number) => {
        a.value += (1 - Math.exp(-dt / 39)) * (b - a.value);
      };
      const settings = state.current.photo;
      const regions = faceMotion(curPose, settings);
      const target = curLive?.speaking ? speechJaw(audio?.jaw ?? v.jaw * 0.48, settings) : regions.jaw;
      u.opening.value += (1 - Math.exp(-dt / (target === 0 ? 14 : 28))) * (target - u.opening.value);
      ease(u.spread, (mouth === 'wide' ? 0.22 : 0) - v.round * 0.36);
      const expression = mouthPoseToControls('rest', curLive?.expression ?? 'neutral', curPose?.face);
      const idle = curPose ? 0 : 1;
      const breath = Math.sin(t * 0.00138);
      const blink = idle * Math.max(0, 1 - Math.abs((t % 4370) - 3170) / 105);
      ease(u.smile, curPose && curLive?.expression === 'neutral' ? (regions.smileL + regions.smileR) * 0.5 : expression.smile - expression.frown);
      ease(u.brow, (curPose ? (regions.browL + regions.browR) * 0.5 : expression.brows) + idle * (audio?.jaw ?? 0) * 0.16);
      ease(u.roll, f.roll * 0.55 + idle * Math.sin(t * 0.0011) * 0.012);
      u.gaze.value.lerp(new T.Vector2(f.lookX * 0.029 + idle * 0.003 * Math.sin(t * 0.002), f.lookY * 0.018), 0.46);
      ease(u.teeth, mouth === 'teeth' ? 0.95 : mouth === 'wide' ? 0.7 : 0.23);
      u.motion.value.lerp(new T.Vector2(f.yaw * 0.16, f.pitch * 0.15 + idle * (breath * 0.005 + (audio?.jaw ?? 0) * 0.009)), 0.4);
      u.blink.value.lerp(new T.Vector2(Math.max(blink, f.blinkRight), Math.max(blink, f.blinkLeft)), 0.64);
      renderer.render(scene, cam);
      drawCb?.();
    }
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      texture.dispose();
      mat.dispose();
      plane.dispose();
      renderer.dispose();
    };
  }, [photo.image, motion]);
  return <canvas className="human-avatar" aria-label="Animated photo avatar" role="img" data-mouth-pose={live?.mouthPose} ref={ref} />;
}
