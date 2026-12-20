import { useCallback, useEffect, useRef, useState } from 'react';
import type { Movement } from './hybridRenderer.js';
import type { hybridSession } from './hybridSession.js';
import { localRequest } from './localInference.js';

import type { Measurement } from './privateTracker.js';
import type { MotionRef } from './speechMotion.js';

type Pipeline=ReturnType<typeof hybridSession>;
export function useHybrid(remote:MediaStream|null, talking:boolean, localMotion:MotionRef, stopAll:()=>void) {
  const [photo,setPhoto]=useState<File|null>(null);
  const [vertical,setVertical]=useState(false);
  const [enabled,enable]=useState(false);
  const [model,setModel]=useState('');
  const [status,setStatus]=useState('');
  const [levels,setLevels]=useState<Movement|null>(null);
  const [gain,setGain]=useState(2.2);
  const [warming,setWarming]=useState(false);
  const [readiness,setReadiness]=useState('');
  const talkingRef=useRef(talking);
  talkingRef.current=talking;
  async function prepare() {
    setWarming(true);
    setReadiness('Loading LivePortrait on this device…');
    try {
      const response=await localRequest('warm','',{},AbortSignal.timeout(90000));
      const device=await response.text();
      if(device!=='cuda' && device!=='cpu') throw Error();
      setReadiness('LivePortrait ready · '+(device==='cuda'?'GPU':'CPU'));
    } catch {
      setReadiness('LivePortrait unavailable. Wait for the launcher to finish starting and try again. Lightweight motion still works.');
    } finally {setWarming(false);}
  }
  const sensitivity=useRef(gain);
  const pipeline=useRef<Pipeline|null>(null);
  const [result,setResult]=useState<{input:MediaStream|File;stream:MediaStream}|null>(null);
  const input=remote??photo;
  const stop=useCallback((reason='')=>{
    pipeline.current?.close();
    pipeline.current=null;
    enable(false);setResult(null);setLevels(null);setStatus(reason);setModel('');setPhoto(null);
  },[]);
  useEffect(()=>{
    if(!enabled || !input) return;
    let alive=true;
    const hide=()=>{if(document.hidden) stop('Mirroring stopped when the tab was hidden.');};
    const leave=()=>stop();
    document.addEventListener('visibilitychange',hide);
    window.addEventListener('pagehide',leave);
    setStatus('Starting private tracking…');
    void import('./hybridSession.js').then(({hybridSession})=>{
      if(!alive) return;
      pipeline.current=hybridSession(input,{
        tracking:setStatus,model:setModel,levels:setLevels,output:stream=>setResult({input,stream}),
        fail:stop,gain:()=>sensitivity.current,isTalking:()=>talkingRef.current,
        localMotion,vertical,
      });
    }).catch(()=>{if(alive)stop('Unable to load the local tracker.');});
    return ()=>{
      alive=false;
      document.removeEventListener('visibilitychange',hide);
      window.removeEventListener('pagehide',leave);
      pipeline.current?.close();
      pipeline.current=null;
    };
  },[input,enabled,stop,localMotion,vertical]);
  const meters=levels && [
    ['Brows',Math.max(Math.abs(levels.browL),Math.abs(levels.browR))],
    ['Smile',Math.max(Math.abs(levels.smileL),Math.abs(levels.smileR))],
    ['Blink',Math.max(levels.blinkL,levels.blinkR)]
  ] as const;
  return {
    stop,
    active:enabled && !!input,
    measure:(measurement:Measurement)=>pipeline.current?.measure(measurement),
    rehearsing:!!photo,
    display:enabled && result?.input===input ? result.stream : remote,
    controls:<section className="tv-motion" aria-label="Expression mirroring">
      <div>
        <h3>Mirror my expressions <small>Experimental</small></h3>
        <p>Use your camera on this device for brows, blinks and smiles. No microphone. Fuller smiles appear while silent. Tavus controls the speaking lips in a live room.</p>
        {!remote && !enabled && <p>Use your portrait to rehearse with an offline English voice. No Tavus minutes needed.</p>}
        <p role="status">{[status,model].filter(Boolean).join(' · ')}</p>
      </div>
      <div>
        {enabled ? <>
          <label>Movement sensitivity · {gain.toFixed(1)}×
            <input type="range" min=".6" max="4.5" step=".1" value={gain}
              onChange={e=>{sensitivity.current=Number(e.target.value);setGain(sensitivity.current);}}/>
          </label>
          {meters && <div className="tv-levels">{meters.map(([label,value])=>
            <label key={label}>{label}<meter aria-label={label} min={0} max={1} value={value}/></label>)}</div>}
          <button className="btn btn-ghost" onClick={()=>pipeline.current?.reset()}>Reset resting face</button>
          <button className="btn btn-stop" onClick={stopAll}>Turn off camera</button>
        </> : remote ? <button className="btn btn-ghost" onClick={()=>enable(true)}>Mirror with camera</button> :
        <div><button className="btn btn-ghost" onClick={()=>void prepare()} disabled={warming}>Prepare LivePortrait</button>
          <p role="status">{readiness}</p>
          <label className="tv-check"><input style={{display:'inline'}} type="checkbox" checked={vertical}
            onChange={event=>setVertical(event.target.checked)}/>Vertical video · center crop (9:16)</label>
          <label>Choose a portrait to start camera rehearsal
          <input type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>{
            const file=e.target.files?.[0];
            if(file){setPhoto(file);enable(true);}
          }}/>
        </label></div>}
      </div>
    </section>
  };
}
