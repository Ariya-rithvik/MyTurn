import * as T from 'three';
import { encode } from './NeuralPortrait.js';
import { localRequest } from './localInference.js';
import type { AudioMotion } from './speechMotion.js';

export type Movement = { browL:number; browR:number; smileL:number; smileR:number; blinkL:number; blinkR:number };
export const still: Movement = {browL:0,browR:0,smileL:0,smileR:0,blinkL:0,blinkR:0};
type Point = {x:number;y:number};
type Source = HTMLVideoElement | HTMLCanvasElement;

// Use the *avatar* for the appearance atlas. A webcam is never a texture here.
// Each feature has a live anchor and a corresponding anchor on the reference crop.
function anchors(p: Point[]) {
  const mid = (i:number,j=i) => new T.Vector2((p[i]!.x+p[j]!.x)/2,(p[i]!.y+p[j]!.y)/2);
  const eyeA=mid(159,145), eyeB=mid(386,374);
  const axis=eyeB.clone().sub(eyeA);
  const scale=axis.length();
  axis.normalize();
  return {
    features:[mid(105,66),mid(334,296),mid(61),mid(291),eyeA,eyeB],
    metrics:new T.Vector3(axis.x,axis.y,scale)
  };
}

const fragmentShader = `
uniform sampler2D source, atlas;
uniform vec2 size;
uniform vec3 live, refFace;
uniform vec2 pin[6], refPin[6];
uniform float strength[6], neural, talking;
uniform float sheetScale;
uniform vec4 voice;
varying vec2 st;
vec3 expressionAt(vec2 coord) {
  return texture2D(atlas,coord*vec2(1.,sheetScale)).rgb;
}
vec3 mouthAt(vec2 coord,vec2 tile) {
  return texture2D(atlas,(clamp(coord,vec2(.002),vec2(.998))+tile)*vec2(.5,.25)+vec2(0.,.5)).rgb;
}
void main() {
  vec2 pos = st*size;
  vec2 up = vec2(-live.y,live.x);
  mat2 basis = mat2(live.xy,up);
  mat2 reference = mat2(refFace.xy,vec2(-refFace.y,refFace.x));
  vec2 offset = vec2(0.);
  vec3 detail = vec3(0.);
  float span = max(1.,live.z);
  float mouth = max(1.,length(pin[2]-pin[3]));
  vec2 lips = ((pos-.5*(pin[2]+pin[3]))*basis)/mouth;
  // Protect the articulating center, teeth and vertical jaw movement while speaking.
  // When silent (ready/rehearsal), allow LivePortrait's smile tile to open into a fuller smile.
  float safe = max(smoothstep(.28,.49,abs(lips.x)),smoothstep(.35,.6,abs(lips.y)));
  float allowMouth = 1. - clamp(talking, 0., 1.);
  float centerMask = 1. - smoothstep(.32, .85, length(lips / vec2(.68, .58)));
  float smileMix = 0.;
  vec3 smileTile = vec3(0.);
  for (int i=0;i<6;i++) {
    float power = strength[i];
    if(abs(power)<.001) continue;
    vec2 local = ((pos-pin[i])*basis)/span;
    float side = (i==0 || i==2 || i==4) ? -1. : 1.;
    vec2 radius = i<2 ? vec2(.56,.26) : i<4 ? vec2(.42,.39) : vec2(.30,.14);
    vec2 relative = local/radius;
    float mask = 1.-smoothstep(.15,1.,length(relative));
    if(mask<=0.) continue;
    float weight = mask*power;
    if(i<2) offset.y += .128*weight;
    else if(i<4) offset += vec2(-side*.048,.082)*weight;
    else offset.y += clamp(local.y+.019,-.05,.055)*weight*1.25;
    if(neural>0. && power>0.) {
      vec2 coord = refPin[i]+reference*local*refFace.z;
      if(all(greaterThan(coord,vec2(.002))) && all(lessThan(coord,vec2(.998)))) {
        vec2 base = coord*.5;
        vec2 shift = i<2 ? vec2(.5,0.) : i<4 ? vec2(0.,.5) : vec2(.5,.5);
        vec3 delta = expressionAt(base+shift) - expressionAt(base);
        detail += clamp(delta,vec3(-.32),vec3(.32))*weight*(i>=4 ? .85 : (i<2 ? .88 : .78));
      }
    }
  }
  if(neural>0. && allowMouth>0.01 && centerMask>0.001) {
    float avgSmile = max(0., max(strength[2], strength[3]));
    float smileAmt = smoothstep(.16, .85, avgSmile) * allowMouth * centerMask;
    if(smileAmt>0.001) {
      vec2 mouthRef = .5*(refPin[2]+refPin[3]);
      vec2 mouthLive = .5*(pin[2]+pin[3]);
      vec2 mLocal = ((pos-mouthLive)*basis)/span;
      vec2 mCoord = mouthRef + reference*mLocal*refFace.z;
      if(all(greaterThan(mCoord,vec2(.002))) && all(lessThan(mCoord,vec2(.998)))) {
        vec2 mBase = mCoord*.5;
        smileTile = expressionAt(mBase + vec2(0.,.5));
        smileMix = clamp(smileAmt * .88, 0., .88);
      }
    }
  }
  vec2 uv = clamp(st+basis*offset*span*safe/size,0.,1.);
  vec3 color = texture2D(source,uv).rgb + detail*safe;
  if(smileMix>0.001) color = mix(color, smileTile, smileMix);
  // Local stills only. The provider's speech always uses its original pixels.
  if(voice.w>0. && live.z>1. && centerMask>0.001) {
    vec2 center=.5*(pin[2]+pin[3]);
    vec2 m=((pos-center)*basis)/span;
    m.x *= 1. - .09*voice.z;
    if(neural>0.) {
      vec2 samplePos=.5*(refPin[2]+refPin[3])+reference*m*refFace.z;
      vec3 shut=mouthAt(samplePos,vec2(0.,0.));
      vec3 middle=mouthAt(samplePos,vec2(1.,0.));
      vec3 opened=mouthAt(samplePos,vec2(0.,1.));
      vec3 rounded=mouthAt(samplePos,vec2(1.,1.));
      vec3 moving=mix(shut,middle,smoothstep(0.,.16,voice.x));
      moving=mix(moving,opened,smoothstep(.16,.34,voice.x));
      moving=mix(moving,rounded,voice.y*smoothstep(.015,.16,voice.x));
      color=mix(color,moving,centerMask);
    } else {
      // If the local model is offline, bend only the photographed lip pixels.
      m.y=(m.y+.018)/(1.+1.45*voice.x)-.018;
      m.x*=1.+.13*voice.y;
      vec2 samplePos=(center+basis*m*span)/size;
      color=mix(color,texture2D(source,samplePos).rgb,centerMask);
    }
  }
  gl_FragColor = vec4(color,1.);
}`;

export function makeRenderer(source: Source, width:number,height:number) {
  const renderer = new T.WebGLRenderer({antialias:false,alpha:false});
  renderer.setSize(width,height,false);
  const texture = source instanceof HTMLVideoElement ? new T.VideoTexture(source) : new T.CanvasTexture(source);
  texture.flipY = false;
  texture.generateMipmaps = false;
  texture.minFilter = T.LinearFilter;
  const sheet = document.createElement('canvas');
  const portrait=source instanceof HTMLCanvasElement;
  sheet.width=1024;
  sheet.height=portrait?2048:1024;
  const atlas = new T.CanvasTexture(sheet);
  atlas.flipY=false;
  atlas.generateMipmaps=false;
  atlas.minFilter=T.LinearFilter;
  const init = () => Array.from({length:6},()=>new T.Vector2());
  const u = {
    source:{value:texture},atlas:{value:atlas},size:{value:new T.Vector2(width,height)},
    sheetScale:{value:portrait ? .5 : 1},voice:{value:new T.Vector4(0,0,0,0)},
    live:{value:new T.Vector3(1,0,1)},refFace:{value:new T.Vector3(1,0,1)},
    pin:{value:init()},refPin:{value:init()},strength:{value:new Float32Array(6)},neural:{value:0},talking:{value:0}
  };
  const material = new T.ShaderMaterial({
    uniforms:u,fragmentShader,
    vertexShader:`varying vec2 st; void main(){st=vec2(uv.x,1.-uv.y);gl_Position=vec4(position.xy,0.,1.);}`
  });
  const plane = new T.PlaneGeometry(2,2);
  const scene = new T.Scene();
  scene.add(new T.Mesh(plane,material));
  const camera = new T.Camera();
  const abort = new AbortController();
  let previous=0;
  return {
    canvas:renderer.domElement,
    locate(points:Point[]) {
      const a=anchors(points);
      u.live.value=a.metrics;
      u.pin.value=a.features;
    },
    async prepare(points:Point[]) {
      const image=document.createElement('canvas');
      image.width=width; image.height=height;
      image.getContext('2d')!.drawImage(source,0,0,width,height);
      const ref=await encode({image,points});
      try {
        const a=anchors(ref.points);
        const styles:Record<string,number|boolean>[]=[{}, {browL:.85,browR:.85}, {smile:.8}, {blinkL:.95,blinkR:.95}];
        if (portrait) styles.push(
          {talk:true,jaw:0}, {talk:true,jaw:.16}, {talk:true,jaw:.34}, {talk:true,jaw:.19,round:.7},
        );
        for (const [i,style] of styles.entries()) {
          abort.signal.throwIfAborted();
          const response=await localRequest('frame',JSON.stringify({token:ref.token,...style}),{},
            AbortSignal.any([abort.signal,AbortSignal.timeout(30000)]));
          const bitmap=await createImageBitmap(await response.blob());
          try {
            abort.signal.throwIfAborted();
            sheet.getContext('2d')!.drawImage(bitmap,(i%2)*512,Math.floor(i/2)*512,512,512);
          } finally { bitmap.close(); }
        }
        u.refPin.value=a.features;
        u.refFace.value=a.metrics;
        atlas.needsUpdate=true;
        u.neural.value=1;
      } finally {
        void localRequest('release',JSON.stringify({token:ref.token})).catch(()=>{});
      }
    },
    draw(m:Movement,time:number,isTalking=false,localAudio:AudioMotion|null=null) {
      const values=[m.browL,m.browR,m.smileL,m.smileR,m.blinkL,m.blinkR];
      const elapsed=Math.max(1,time-previous);
      previous=time;
      const out=u.strength.value;
      for (let i=0;i<6;i++) {
        const tau=i<4 ? 52 : (values[i]!>out[i]! ? 75 : 115);
        const alpha=1-Math.exp(-elapsed/tau);
        out[i]=m===still ? 0 : out[i]!+(values[i]!-out[i]!)*alpha;
      }
      const voice=u.voice.value;
      if(portrait && localAudio) {
        const closed=localAudio.mouth==='closed' || localAudio.mouth==='rest';
        const blend=closed ? 1 : 1-Math.exp(-elapsed/28);
        const jaw=closed ? 0 : Math.min(.34,Math.max(0,localAudio.jaw));
        voice.x+=(jaw-voice.x)*blend;
        voice.y+=((localAudio.mouth==='rounded'?1:0)-voice.y)*blend;
        voice.z+=((localAudio.mouth==='wide'||localAudio.mouth==='teeth'?1:0)-voice.z)*blend;
        voice.w=1;
      } else voice.set(0,0,0,0);
      // Snap immediately to protected mode when speech starts; ease back when silent.
      u.talking.value=isTalking || voice.w ? 1 : u.talking.value*Math.exp(-elapsed/90);
      if (renderer.getContext().isContextLost()) throw Error('Graphics unavailable');
      renderer.render(scene,camera);
    },
    dispose() {
      abort.abort();
      texture.dispose();atlas.dispose();plane.dispose();material.dispose();renderer.dispose();
      renderer.forceContextLoss();
    }
  };
}
