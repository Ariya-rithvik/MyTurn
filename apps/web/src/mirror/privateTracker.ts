import { useEffect, useRef } from 'react';
import type { Pose, MouthSignals } from '@myturn/protocol';

type XY={x:number;y:number};
export type AslLandmarks={face:XY[];pose:XY[];hands:{points:XY[];label:string}[]};
export type Measurement = {
  asl?:AslLandmarks;
  pose?:Pose|null; multiple?:boolean; captureAtMs:number; signals?:MouthSignals|null; crop?:Uint8Array;
};
export type LipInput = {wantsCrop:()=>boolean; sample:(frame:Measurement)=>void};
type Options={
  hands:boolean;
  asl:boolean;
  lipInput:LipInput|null;
  measure:(data:Measurement)=>void;
  fail:(message:string)=>void;
};

// One capture stream regardless of which features are enabled. Only numerical
// measurements go to the renderer. The optional research reader has a separate,
// short-lived grayscale buffer, never passed to the avatar, meeting or API.
export function usePrivateTracker(enabled:boolean, options:Options) {
  const current=useRef(options);
  current.current=options;
  useEffect(()=>{
    if(!enabled) return;
    let stopped=false;
    const video=document.createElement('video');
    video.muted=true;video.playsInline=true;
    let media:MediaStream|undefined;
    let worker:Worker|undefined;
    let next=0, timeout=0;
    function close() {
      if(stopped) return;
      stopped=true;
      clearTimeout(next);clearTimeout(timeout);
      worker?.terminate();
      media?.getTracks().forEach(t=>{t.onended=null;t.onmute=null;t.stop();});
      video.pause();video.srcObject=null;
    }
    function fail(message:string) {
      if(stopped) return;
      close();current.current.fail(message);
    }
    function lost(){fail('Tracking interrupted. Start the camera again.');}
    function hide(){if(document.hidden) fail('Camera stopped because this tab was hidden.');}
    function leave(){fail('Camera stopped.');}
    async function capture() {
      if(stopped) return;
      try {
        const captureAtMs=performance.now();
        const frame=await createImageBitmap(video);
        if(stopped){frame.close();return;}
        worker!.postMessage({frame,captureAtMs,frameTimeMs:captureAtMs,asl:current.current.asl && current.current.hands,
          handMode:current.current.hands?'run':'skip',localMouth:current.current.lipInput?.wantsCrop()===true},[frame]);
      } catch {lost();}
    }
    async function start() {
      try {
        media=await navigator.mediaDevices.getUserMedia({audio:false,video:{
          width:{ideal:640},height:{ideal:480},frameRate:{ideal:30}
        }});
        if(stopped){media.getTracks().forEach(t=>t.stop());return;}
        const track=media.getVideoTracks()[0]!;
        track.onended=lost;track.onmute=lost;
        video.srcObject=media;
        await video.play();
        if(stopped) return;
      } catch {fail('Camera unavailable. Check permission and close other apps using the camera.');return;}
      try {
        worker=new Worker('/vision/tracker.js?face');
        worker.onerror=lost;
        timeout=window.setTimeout(lost,25000);
        worker.onmessage=({data}:MessageEvent<Measurement & {failed?:boolean;ready?:boolean}>)=>{
          if(stopped) return;
          clearTimeout(timeout);
          if(data.failed) return lost();
          if(!data.ready) {
            const {crop,pose,multiple,captureAtMs,signals}=data;
            const fresh=performance.now()-captureAtMs<450;
            // Never retain or forward the original mesh or the avatar's own measurements.
            const sample:Measurement={captureAtMs,pose:fresh?pose??null:null,
              ...(fresh && current.current.asl && data.asl ? {asl:data.asl}:{}),
              multiple:!!multiple,signals:fresh?signals??null:null};
            current.current.measure(sample);
            const reader=current.current.lipInput;
            if(reader) reader.sample(fresh && crop && reader.wantsCrop()?{...sample,crop}:sample);
          }
          timeout=window.setTimeout(lost,8000);
          const period=current.current.lipInput?33:45;
          next=window.setTimeout(()=>void capture(),data.ready?0:Math.max(0,period-performance.now()+data.captureAtMs));
        };
      } catch {lost();}
    }
    document.addEventListener('visibilitychange',hide);
    window.addEventListener('pagehide',leave);
    if(document.hidden) hide();else void start();
    return ()=>{
      document.removeEventListener('visibilitychange',hide);
      window.removeEventListener('pagehide',leave);
      close();
    };
  },[enabled]);
}
