import type { Measurement } from './privateTracker.js';
import type { MotionRef } from './speechMotion.js';
import { defaultTuning, referenceFace, tunePose, type ReferenceFace } from './faceTuning.js';
import { faceMotion } from './expressiveMotion.js';
import { makeRenderer, still, type Movement } from './hybridRenderer.js';

type Sample = Measurement & {ready?:boolean;failed?:boolean;points?:Float32Array};
type Hooks = {
  tracking:(text:string)=>void;
  model:(text:string)=>void;
  levels:(motion:Movement)=>void;
  output:(stream:MediaStream)=>void;
  fail:(reason:string)=>void;
  gain:()=>number;
  isTalking?:()=>boolean;
  localMotion:MotionRef;
  vertical:boolean;
};

function player() {
  const el=document.createElement('video');
  el.playsInline=true;
  el.muted=true;
  return el;
}

export function hybridSession(input:MediaStream|File, hooks:Hooks) {
  const remote=player();
  const cleanup: Array<()=>void>=[];
  let stopped=false;
  let motion=still;
  let lastSeen=-Infinity;
  let lastFace=-Infinity;
  let samples:ReferenceFace[]=[];
  let rest:ReferenceFace|null=null;
  let start=0;
  let lastUpdate=0;
  function close() {
    if(stopped) return;
    stopped=true;
    cleanup.reverse().forEach(fn=>fn());
    remote.pause();remote.srcObject=null;
  }
  function fail(text:string) {
    if(stopped) return;
    close();
    hooks.fail(text);
  }
  function reset() {
    motion=still; rest=null; samples=[]; start=0;
    hooks.levels(still);
  }
  function track(
    src:HTMLCanvasElement|HTMLVideoElement,
    period:number,
    receive:(s:Sample)=>void,
  ) {
    const worker=new Worker('/vision/tracker.js?face');
    const error=()=>fail('Face tracking stopped. Try turning mirroring on again.');
    let timer=0;
    let timeout=window.setTimeout(error,25000);
    cleanup.push(()=>{worker.terminate();clearTimeout(timer);clearTimeout(timeout);});
    worker.onerror=error;
    async function capture() {
      try {
        if(stopped) return;
        const captureAtMs=performance.now();
        const bitmap=await createImageBitmap(src);
        if(stopped) {bitmap.close();return;}
        worker.postMessage({frame:bitmap,captureAtMs,frameTimeMs:captureAtMs,handMode:'skip'},[bitmap]);
      } catch { error(); }
    }
    worker.onmessage=({data}:MessageEvent<Sample>)=>{
      if(stopped) return;
      clearTimeout(timeout);
      if(data.failed) return error();
      if(!data.ready) {
        try {receive(data);} catch {return error();}
        if(stopped || src instanceof HTMLCanvasElement) {worker.terminate();return;}
      }
      timeout=window.setTimeout(error,7000);
      timer=window.setTimeout(()=>void capture(),data.ready?0:Math.max(0,period-performance.now()+data.captureAtMs));
    };
  }
  function measure(s:Sample) {
    if(!s.pose || performance.now()-s.captureAtMs>450) {
      if(!rest || s.multiple) reset();
      motion=still;
      hooks.levels(still);
      hooks.tracking(s.multiple?'Several people visible. Face the camera alone.':'Waiting for one clear face');
      return;
    }
    if(s.captureAtMs-lastSeen>1200) reset();
    lastSeen=s.captureAtMs;
    if(!rest) {
      if(!samples.length) start=lastSeen;
      samples.push({face:s.pose.face,...(s.pose.details?{details:s.pose.details}:{})});
      hooks.tracking('Relax your face for two seconds…');
      if(lastSeen-start<1800 || samples.length<8) return;
      rest=referenceFace(samples);
      samples=[];
    }
    const tuned=tunePose(s.pose,defaultTuning,rest,false);
    const {browL,browR,smileL,smileR}=faceMotion(tuned,{gain:hooks.gain()});
    const smoothBlink=(v:number)=>Math.max(0,Math.min(1,(v-0.22)/0.60));
    motion={browL,browR,smileL,smileR,blinkL:smoothBlink(tuned.face.blinkLeft),blinkR:smoothBlink(tuned.face.blinkRight)};
    hooks.tracking('Mirroring locally');
    if(lastSeen-lastUpdate>=110) {hooks.levels(motion);lastUpdate=lastSeen;}
  }

  async function startLocal() {
    // The only video supplied to the renderer is an approved portrait or the incoming avatar.
    let target:HTMLCanvasElement|HTMLVideoElement;
    let w:number,h:number;
    if(input instanceof File) {
      if(!/^image\/(jpeg|png|webp)$/.test(input.type) || input.size>20e6) throw Error();
      const photo=await createImageBitmap(input);
      try {
        if(stopped) return;
        const sw=hooks.vertical?Math.min(photo.width,photo.height*9/16):photo.width;
        const sh=hooks.vertical?sw*16/9:photo.height;
        const ratio=Math.min(1,960/Math.max(sw,sh));
        target=document.createElement('canvas');
        w=target.width=2*Math.round(sw*ratio/2);
        h=target.height=2*Math.round(sh*ratio/2);
        target.getContext('2d')!.drawImage(photo,(photo.width-sw)/2,(photo.height-sh)/2,sw,sh,0,0,w,h);
      } finally {photo.close();}
    } else {
      remote.srcObject=new MediaStream(input.getVideoTracks());
      await remote.play();
      if(stopped) return;
      target=remote;
      const scale=Math.min(1,1280/Math.max(remote.videoWidth,remote.videoHeight));
      w=Math.round(remote.videoWidth*scale);
      h=Math.round(remote.videoHeight*scale);
    }
    if(!w || !h) throw Error();
    const renderer=makeRenderer(target,w,h);
    cleanup.push(()=>renderer.dispose());
    let prepared=false;
    let mode='Locating the avatar…';
    hooks.model(mode);
    track(target,97,s=>{
      if(!s.points || !s.pose) {
        lastFace=-Infinity;
        if(input instanceof File) return fail('Choose a clear, front-facing portrait with just one face.');
        hooks.model('Waiting for one avatar face');
        return;
      }
      const points=Array.from({length:s.points.length/2},(_,i)=>({
        x:(1-s.points![i*2]!)*w,y:s.points![i*2+1]!*h
      }));
      renderer.locate(points);
      lastFace=s.captureAtMs;
      if(!prepared) {
        prepared=true;
        mode='Preparing LivePortrait…';
        void renderer.prepare(points).then(()=>{
          mode='LivePortrait detail active';
        }).catch(()=>{
          mode='Lightweight motion · LivePortrait unavailable';
        }).finally(()=>{if(!stopped) hooks.model(mode);});
      }
      hooks.model(mode);
    });
    const out=renderer.canvas.captureStream(30);
    const trackOut=out.getVideoTracks()[0]!;
    cleanup.push(()=>trackOut.stop());
    if(input instanceof MediaStream) for(const audio of input.getAudioTracks()) out.addTrack(audio);
    let raf=0;
    let drawn=-Infinity;
    function draw(time:number) {
      if(stopped) return;
      if(time-drawn>=30) {
        const valid=Number.isFinite(lastFace) && (input instanceof File || time-lastFace<375);
        try {renderer.draw(valid && time-lastSeen<375 ? motion : still,time,hooks.isTalking?.()??false,input instanceof File ? hooks.localMotion.current : null);}
        catch {return fail('Graphics unavailable. Mirroring is off.');}
        drawn=time;
      }
      raf=requestAnimationFrame(draw);
    }
    cleanup.push(()=>cancelAnimationFrame(raf));
    draw(performance.now());
    if(stopped) return;
    hooks.output(out);
    clearTimeout(deadline);
  }
  const deadline=window.setTimeout(()=>fail('Avatar video unavailable. Mirroring is off.'),15000);
  cleanup.push(()=>clearTimeout(deadline));
  void startLocal().catch(()=>fail('Cannot start mirroring. Check the image, video and WebGL support.'))
    .finally(()=>clearTimeout(deadline));
  return {close,reset,measure};
}
