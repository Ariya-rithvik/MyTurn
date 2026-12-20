import {useEffect,useRef,useState} from 'react';
import {decodePhrase,type Recording} from './offlineVoice.js';
import {localRequest,prepareReference} from './localInference.js';

export function VoiceReference({bank,active,locked,set}:{
  bank:Map<string,Recording>;active:boolean;locked:boolean;set:(samples:Float32Array|null)=>void;
}){
  const [consent,allow]=useState(false);
  const [busy,working]=useState(false);
  const [message,note]=useState('');
  const serial=useRef(0);
  useEffect(()=>{
    const reset=()=>{if(locked||document.hidden){serial.current++;working(false);note('');allow(false);}};
    reset();document.addEventListener('visibilitychange',reset);
    return ()=>{serial.current++;document.removeEventListener('visibilitychange',reset);};
  },[locked]);
  async function load(source:File|Recording){
    const id=++serial.current;
    working(true);note('Checking reference and local service…');
    try{
      const clip=source instanceof File?await decodePhrase(source):source;
      const samples=await prepareReference(clip);
      await localRequest('ready','');
      if(serial.current===id){set(samples);note('');}
    }catch{
      if(serial.current===id)note('Check the local service and use a clear 3–20 second clip of one speaker.');
    }finally{if(serial.current===id)working(false);}
  }
  const disabled=locked||busy||!consent;
  return <details className="mic-options">
    <summary>Personal English voice · {active?'OpenVoice active':'OpenVoice'}</summary>
    <p>Convert new English lines using a voice sample on this computer. Exact saved phrases still play their recordings. Preview before sharing. The voice is synthetic and may sound different from you.</p>
    {active?<button className="chip-btn" onClick={()=>{set(null);allow(false);}}>Forget voice reference</button>:<>
      <label><input type="checkbox" disabled={locked||busy} checked={consent} onChange={e=>allow(e.target.checked)}/> I have permission to synthesize this voice.</label>
      <label>Voice reference file<input type="file" accept="audio/*" disabled={disabled} onChange={e=>{
        const file=e.target.files?.[0];e.target.value='';if(file)void load(file);
      }}/></label>
      {Array.from(bank.entries()).map(([line,clip])=><button key={line} className="chip-btn" disabled={disabled}
        onClick={()=>void load(clip)}>Use recording · {line}</button>)}
    </>}
    <p role="status">{message||(locked?'Close the avatar window before adding a reference.':'Use 3–20 seconds of clear speech. The reference stays in session memory until forgotten or reset.')}</p>
  </details>;
}
