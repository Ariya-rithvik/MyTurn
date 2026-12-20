import { useEffect, useRef, useState } from 'react';
import type { FaceDetails } from '@myturn/protocol';
import { matchCue, mouthSample, readPersonalModel, trimCue, type Cue, type Trace } from './personalCues.js';

interface Props {
  visible: boolean;
  details?: FaceDetails | undefined;
  draft: string;
  append: (value:string)=>void;
  model: string | null;
  setModel: (url:string|null)=>void;
  locked: boolean;
  resetId: number;
}

export default function PersonalSetup({ visible, details, draft, append, model, setModel, locked, resetId }: Props) {
  const [library,setLibrary]=useState<Cue[]>([]);
  const [recording,setRecording]=useState<{label:string;start:number}|null>(null);
  const [message,setMessage]=useState('');
  const [guess,setGuess]=useState('');
  const [rights,setRights]=useState(false);
  const [fileStatus,setFileStatus]=useState('');
  const samples=useRef<Trace>([]);
  const request=useRef(0);
  useEffect(()=>()=>{
    request.current++;
    if(model) URL.revokeObjectURL(model);
  },[model]);
  useEffect(()=>{if(locked)request.current++;},[locked]);
  useEffect(()=>{
    setRecording(null); samples.current=[]; setGuess(''); setMessage('');
    setLibrary([]);
  },[resetId]);
  useEffect(()=>{
    if (!visible || !details) {
      if(recording) setMessage('Capture cancelled. Keep one face in view.');
      setRecording(null);setGuess('');samples.current=[];
    } else if (recording) samples.current.push(mouthSample(details));
  },[details,visible,recording]);
  useEffect(()=>{
    if(!recording)return;
    const timeout=window.setTimeout(()=>{
      samples.current=[];setRecording(null);setMessage('Capture timed out. Try a shorter movement.');
    },10000);
    return ()=>window.clearTimeout(timeout);
  },[recording]);
  function begin(label:string) {
    samples.current=[];
    setGuess('');setRecording({label,start:performance.now()});
    setMessage('Start at rest, mouth your cue, then select Finish.');
  }
  function finish() {
    if(!recording)return;
    const trace=trimCue(samples.current);
    samples.current=[];setRecording(null);
    if(!trace.length || performance.now()-recording.start<300){
      setMessage('Too little movement. Start at rest and try again.');return;
    }
    if(recording.label){
      setLibrary(old=>[...old.filter(c=>c.text!==recording.label),{text:recording.label,trace}]);
      setMessage('Saved for this camera session. Try matching it now.');
    }else{
      const result=matchCue(trace,library);
      setGuess(result??'');
      setMessage(result?'Review this possible match.':'No clear match. Try again or type your answer.');
    }
  }
  return <div hidden={!visible}>
    <details className="mic-options" onToggle={event=>{
      if(!event.currentTarget.open){setRecording(null);samples.current=[];setGuess('');}
    }}>
      <summary>My silent cues · {library.length} saved</summary>
      <p>Type your words above. Teach a short mouth movement for each phrase. Only movement values stay in memory until the camera stops. Nothing is spoken on a match.</p>
      {!details && <p>Start your camera and return to Speak to teach a cue.</p>}
      <div className="badge-row">
        {recording ? <button type="button" className="btn btn-primary btn-compact" onClick={finish}>Finish cue</button>
        : <>
          <button type="button" className="chip-btn" disabled={!details||!draft.trim()||(library.length>=12&&!library.some(c=>c.text===draft.trim()))} onClick={()=>begin(draft.trim())}>Teach draft</button>
          <button type="button" className="chip-btn" disabled={!details||!library.length} onClick={()=>begin('')}>Match a cue</button>
        </>}
        <button type="button" className="chip-btn" disabled={!library.length&&!recording} onClick={()=>{
          samples.current=[];setRecording(null);setLibrary([]);setMessage('');setGuess('');
        }}>Forget cues</button>
      </div>
      <p role="status">{message}</p>
      {guess && <button type="button" className="chip-btn" style={{whiteSpace:'normal',overflowWrap:'anywhere'}}
        disabled={draft.length+guess.length+(draft?1:0)>1200}
        onClick={()=>{append(guess);setGuess('');setMessage('Added privately. Review before speaking.');}}>Add to draft · {guess}</button>}
    </details>
    <details className="mic-options">
      <summary>My 3D likeness</summary>
      <p>Choose a self-contained GLB of yourself with ARKit facial shapes. The model stays on this device. Preview it before opening the avatar window.</p>
      {locked && <p>Close the avatar window to change models.</p>}
      {model ? <button className="chip-btn" type="button" disabled={locked} onClick={()=>{setModel(null);setFileStatus('');setRights(false);}}>Remove personal model</button>
      : <>
        <label><input type="checkbox" disabled={locked} checked={rights} onChange={e=>{request.current++;setRights(e.target.checked);}}/> I own this likeness and have the rights to modify, redistribute and show the model and textures in meetings.</label>
        <input aria-label="My GLB avatar" type="file" accept=".glb" disabled={!rights||locked}
          style={{maxWidth:'100%'}} onChange={async e=>{
            const file=e.currentTarget.files?.[0];e.currentTarget.value='';
            if(!file)return;
            const id=++request.current;
            try{
              const url=await readPersonalModel(file);
              if(request.current!==id){URL.revokeObjectURL(url);return;}
              setModel(url);setFileStatus('');
            }catch(err){if(request.current===id)setFileStatus(err instanceof Error?err.message:'Model unavailable.');}
          }}/>
      </>}
      {fileStatus&&<p role="alert">{fileStatus}</p>}
    </details>
  </div>;
}
