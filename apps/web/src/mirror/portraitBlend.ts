import type { RenderLevels } from './MotionReadout.js';
import * as T from 'three';

export const expressions = [
  {},
  { jaw: 0, talk: true },
  { jaw: 0.11, talk: true },
  { jaw: 0.22, talk: true },
  { jaw: 0.33, talk: true },
  { jaw: 0.44, talk: true },
  { round: 0.78, jaw: 0.13, talk: true },
  { round: 0.78, jaw: 0.32, talk: true },
  { smile: 0.8 },
  { smile: -0.55 },
  { blinkL: 0.95, blinkR: 0.95 },
  { browL: 0.85, browR: 0.85 },
  { browL: -0.7, browR: -0.7 },
  { smile: 0.65, jaw: 0.29, talk: true },
  { squintL: 1, squintR: 1 },
  { jaw: 0.05, smile: 0.4, talk: true },
];

export type Atlas = { image: HTMLCanvasElement; points: { x: number; y: number }[] };

type Settings = Pick<RenderLevels, 'browIn' | 'smileIn' | 'jawIn' | 'tracked'> & {
  pitch: number;
  yaw: number;
  roll: number;
  blinkL: number;
  blinkR: number;
  browL: number;
  browR: number;
  lookX: number;
  lookY: number;
  smile: number;
  cornerL: number;
  cornerR: number;
  talk: boolean;
  jaw: number;
  round: number;
  squintL: number;
  squintR: number;
  side: number;
};

const fragment = `
uniform sampler2D atlas;
uniform vec2 eye1,eye2,brow1,brow2,lip1,lip2,mouth,center,blink,brow,gaze,squint,smile;
uniform float widthFace,widthLip,roll,jaw,roundLip,talking,shift;
uniform vec2 pan;
varying vec2 st;
vec3 layer(float n,vec2 p){
  vec2 offset=vec2(mod(n,4.),floor(n/4.));
  return texture2D(atlas,(offset+clamp(p,.001,.999))*.25).rgb;
}
float bell(vec2 v){return exp(-dot(v,v));}
void main(){
  vec2 p=vec2(st.x,1.-st.y);
  vec2 d=p-center;
  float weight=bell(d/(widthFace*vec2(.61,.81)));
  p-=(pan*widthFace+vec2(-d.y,d.x)*roll)*weight;
  float right=smoothstep(-.09,.09,d.x/widthFace);
  vec2 eye=mix(eye1,eye2,right);
  vec2 e=(p-eye)/widthFace;
  vec2 m=(p-mouth)/widthLip;
  float lid=mix(blink.x,blink.y,right);
  float eyeMask=bell(e/vec2(.22,.115));
  p-=gaze*widthFace*bell(e/vec2(.105,.055))*(1.-lid);
  p.x-=shift*.08*widthLip*bell(m/vec2(.65,.35));
  // Inverse sampling around the actual brows and corners keeps gentle
  // movements visible even when the two generated textures nearly match.
  float eyebrow=mix(brow.x,brow.y,right);
  vec2 b=(p-mix(brow1,brow2,right))/widthFace;
  float browMask=bell(b/vec2(.19,.075));
  p.y+=eyebrow*.044*widthFace*browMask;
  float grin=mix(smile.x,smile.y,right);
  vec2 corner=(p-mix(lip1,lip2,right))/widthLip;
  float cornerMask=bell(corner/vec2(.245,.215));
  p.y+=grin*widthLip*(.081*cornerMask+.026*bell(vec2((abs(m.x)-.58)/.43,(m.y+.20)/.33)));
  p.x-=grin*widthLip*.042*cornerMask*(2.*right-1.);
  vec3 base=layer(0.,p);
  vec3 color=base;
  color+=(layer(eyebrow>=0.?11.:12.,p)-base)*abs(eyebrow)*browMask*.75;
  color=mix(color,layer(10.,p),lid*min(1.,eyeMask*1.5));
  color+=(layer(14.,p)-base)*mix(squint.x,squint.y,right)*eyeMask*(1.-lid);
  float mask=1.-smoothstep(.34,.67,length(m*vec2(1.,1.34)));
  vec3 happy=layer(grin>=0.?8.:9.,p);
  color=mix(color,happy,abs(grin)*bell(m/vec2(1.15,.74)));
  float index=clamp(jaw/.11,0.,4.);
  vec3 lips=mix(layer(1.+floor(index),p),layer(1.+ceil(index),p),fract(index));
  vec3 rounded=mix(layer(6.,p),layer(7.,p),smoothstep(.13,.32,jaw));
  lips=mix(lips,rounded,roundLip*smoothstep(.02,.145,jaw));
  vec3 smiling=mix(layer(15.,p),layer(13.,p),smoothstep(.05,.30,jaw));
  float edges=smoothstep(.20,.48,abs(m.x));
  lips=mix(lips,smiling,max(grin,0.)*mix((1.-roundLip)*smoothstep(.0,.13,jaw),1.,edges));
  color=mix(color,lips,mask*max(talking,smoothstep(.045,.185,jaw)));
  gl_FragColor=vec4(color,1.);
}`;

export function blendPortrait(
  canvas: HTMLCanvasElement,
  atlas: Atlas,
  get: () => Settings,
  onDraw: () => void,
  measure?: (levels: RenderLevels) => void,
) {
  const renderer = new T.WebGLRenderer({ canvas, alpha: false });
  const map = new T.CanvasTexture(atlas.image);
  map.flipY = false;
  map.generateMipmaps = false;
  map.minFilter = T.LinearFilter;
  const point = (i: number) => new T.Vector2(atlas.points[i]!.x, atlas.points[i]!.y);
  const mid = (i: number, j: number) => point(i).lerp(point(j), 0.5);
  const pair = () => ({ value: new T.Vector2() });
  const u = {
    atlas: { value: map },
    center: { value: mid(10, 152) },
    eye1: { value: mid(159, 145) },
    eye2: { value: mid(386, 374) },
    brow1: { value: mid(105, 66) },
    brow2: { value: mid(334, 296) },
    lip1: { value: point(61) },
    lip2: { value: point(291) },
    mouth: { value: mid(13, 14) },
    widthFace: { value: point(234).distanceTo(point(454)) },
    widthLip: { value: point(61).distanceTo(point(291)) },
    pan: pair(),
    blink: pair(),
    brow: pair(),
    gaze: pair(),
    squint: pair(),
    smile: pair(),
    jaw: { value: 0 },
    roundLip: { value: 0 },
    talking: { value: 0 },
    shift: { value: 0 },
    roll: { value: 0 },
  };
  const material = new T.ShaderMaterial({
    uniforms: u,
    fragmentShader: fragment,
    vertexShader: 'varying vec2 st;void main(){st=uv;gl_Position=vec4(position.xy,0.,1.);}',
  });
  const geometry = new T.PlaneGeometry(2, 2);
  const scene = new T.Scene();
  const camera = new T.Camera();
  scene.add(new T.Mesh(geometry, material));
  let last = -100;
  let count = 0;
  let since = performance.now();
  let raf = 0;
  const clamp = (x: number) => Math.min(1, Math.max(-1, x));
  function draw(time: number) {
    raf = requestAnimationFrame(draw);
    const dt = time - last;
    if (dt < 15) return;
    last = time;
    const s = get();
    function pairTo(targetPair: { value: T.Vector2 }, a: number, b: number, decay = 42) {
      targetPair.value.lerp(new T.Vector2(clamp(a), clamp(b)), 1 - Math.exp(-dt / decay));
    }
    pairTo(u.pan, s.yaw * 0.19, s.pitch * 0.14);
    pairTo(u.gaze, s.lookX * 0.024, s.lookY * 0.017);
    pairTo(u.blink, s.blinkR, s.blinkL, 20);
    pairTo(u.brow, s.browR, s.browL, 60);
    pairTo(u.smile, s.smile + s.cornerR, s.smile + s.cornerL, 63);
    pairTo(u.squint, s.squintR, s.squintL);
    const to = (v: { value: number }, target: number, tau = 30) => {
      v.value += (target - v.value) * (1 - Math.exp(-dt / tau));
    };
    to(u.roll, s.roll * 0.55);
    to(u.shift, s.side);
    to(u.jaw, s.jaw, s.jaw === 0 ? 22 : 36);
    to(u.roundLip, s.round, 48);
    to(u.talking, Number(s.talk), 50);
    renderer.render(scene, camera);
    measure?.({
      browIn: s.browIn,
      smileIn: s.smileIn,
      jawIn: s.jawIn,
      tracked: s.tracked,
      talk: s.talk,
      browOut: Math.max(Math.abs(u.brow.value.x), Math.abs(u.brow.value.y)),
      smileOut: Math.max(Math.abs(u.smile.value.x), Math.abs(u.smile.value.y)),
      jawOut: u.jaw.value,
    });
    onDraw();
    count += 1;
    if (time - since >= 1000) {
      canvas.dataset.blendFps = ((count * 1000) / (time - since)).toFixed(1);
      since = time;
      count = 0;
    }
  }
  raf = requestAnimationFrame(draw);
  return () => {
    cancelAnimationFrame(raf);
    map.dispose();
    geometry.dispose();
    material.dispose();
    renderer.dispose();
  };
}
