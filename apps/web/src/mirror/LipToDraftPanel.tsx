import { useEffect, useRef, useState } from 'react';
import { Speech } from 'lucide-react';
import { suggestPhrases } from './visualPhrases.js';
import { MAX_VISUAL_MS, readArticulation, teachVisualWord, type VisualExample, type VisualFrame } from './visualWords.js';
import type { LipInput, Measurement } from './privateTracker.js';
import type { MouthImage } from './ctc.js';

type Capture={start:number;label:string;frames:VisualFrame[];images:MouthImage[];neural:boolean};
type Props={
  connect:(input:LipInput|null)=>void;
  append:(text:string)=>void;
  resetSession:number;
};
export function LipToDraftPanel({connect,append,resetSession}:Props) {
  const [active,setActive]=useState(false);
  const [face,setFace]=useState(false);
  const [label,setLabel]=useState('');
  const [hints,setHints]=useState('');
  const [message,setMessage]=useState('');
  const [examples,setExamples]=useState<VisualExample[]>([]);
  const [choices,setChoices]=useState<ReturnType<typeof suggestPhrases>>([]);
  const [phrase,setPhrase]=useState('');
  const [recording,record]=useState(false);
  const [elapsed,setElapsed]=useState(0);
  const [reader,readerState]=useState<'off'|'loading'|'ready'|'reading'>('off');
  const [modelNote,note]=useState('');
  const worker=useRef<Worker|null>(null);
  const timeout=useRef(0);
  const timer=useRef(0);
  const sequence=useRef(0);
  const capture=useRef<Capture|null>(null);
  const lastFace=useRef(-Infinity);
  const finishRef=useRef(()=>{});
  finishRef.current=finish;

  function discard() {
    clearInterval(timer.current);
    capture.current?.images.forEach(frame=>frame.crop.fill(0));
    capture.current=null;
  }
  function unload() {
    clearTimeout(timeout.current);
    sequence.current++;
    worker.current?.terminate();
    worker.current=null;
  }
  function stopReader(reason='') {
    unload();readerState('off');note(reason);setPhrase('');
  }
  function stop() {
    discard();record(false);connect(null);setActive(false);setFace(false);
    lastFace.current=-Infinity;
    stopReader();setChoices([]);setMessage('');
  }
  useEffect(()=>{
    stop();
    return ()=>{discard();unload();};
  },[resetSession]);

  function load() {
    unload();
    const id=++sequence.current;
    const fail=()=>stopReader('English model unavailable. Try the movement reader or check the local installation.');
    readerState('loading');note('Loading the English model from this laptop…');
    try {
      const engine=new Worker(new URL('./visualReader.worker.ts',import.meta.url),{type:'module'});
      worker.current=engine;
      engine.onerror=()=>{if(worker.current===engine) fail();};
      engine.onmessage=({data})=>{
        if(data.id!==sequence.current || worker.current!==engine) return;
        clearTimeout(timeout.current);
        if(data.error && readerLoading.current) return fail();
        readerLoading.current=false;
        readerState('ready');
        if(data.ready){note('English model ready on this device');return;}
        const text=String(data.text??'').trim();
        setPhrase(text);
        note(data.error?'The camera missed part of the phrase. Try again.':text?'Check the English suggestion carefully.':'No clear words. Try a slower, shorter phrase.');
      };
      readerLoading.current=true;
      timeout.current=window.setTimeout(fail,60000);
      engine.postMessage({id});
    } catch { fail(); }
  }
  const readerLoading=useRef(false);

  function sample(data:Measurement) {
    const c=capture.current;
    const visible=!!data.pose && !!data.signals && !data.multiple;
    setFace(visible);
    if(!visible) {
      if(c && (data.multiple || data.captureAtMs-lastFace.current>350)){
        discard();record(false);setMessage('Capture cancelled. Keep one face in view.');
      }
      return;
    }
    lastFace.current=data.captureAtMs;
    if(!c || data.captureAtMs<c.start || data.captureAtMs-c.start>MAX_VISUAL_MS) return;
    c.frames.push({atMs:data.captureAtMs,signals:data.signals!});
    if(c.neural && data.crop) c.images.push({atMs:data.captureAtMs,crop:data.crop});
  }

  function begin(text='') {
    if(!active || !face || capture.current || reader==='reading' || reader==='loading')return;
    const start=performance.now();
    capture.current={start,label:text.trim(),frames:[],images:[],neural:reader==='ready' && !text};
    setChoices([]);setPhrase('');record(true);setElapsed(0);
    setMessage(text?'Teaching “'+text+'”. Relax, then mouth it once.':'Relax briefly, mouth your words, then press Finish.');
    timer.current=window.setInterval(()=>{
      const ms=performance.now()-start;
      setElapsed(Math.min(10,Math.floor(ms/1000)));
      if(ms>=MAX_VISUAL_MS) finishRef.current();
    },125);
  }
  function finish() {
    const c=capture.current;
    if(!c) return;
    clearInterval(timer.current);capture.current=null;record(false);
    try {
      if(performance.now()-lastFace.current>450) throw Error('Face lost. Please try again.');
      if(c.label) {
        setExamples(teachVisualWord(examples,c.label,c.frames));
        setMessage('Saved a movement example for “'+c.label+'”. Try it again with Read lips.');
        return;
      }
      const {levels}=readArticulation(c.frames);
      if(levels.filter(v=>v>.037).length<3) throw Error('No clear mouth movement. Try again.');
      const groups=suggestPhrases(examples,c.frames,hints.split(',').slice(0,40).map(x=>x.trim()).filter(Boolean));
      setChoices(groups);
      setMessage(groups.some(g=>g.choices.length)?'Choose words to add to your draft. You can edit them there.':'No close movement match. Try teaching a phrase.');
      if(!c.neural || !worker.current) return;
      if(c.images.length<8 || c.images.length<c.frames.length*.8) {
        note('Too few clear mouth images. Move closer to the camera.');return;
      }
      const id=++sequence.current;
      worker.current.postMessage({id,frames:c.images},c.images.map(f=>f.crop.buffer));
      c.images=[];
      readerState('reading');note('Reading locally…');
      timeout.current=window.setTimeout(()=>stopReader('Reading timed out. The temporary images were discarded.'),45000);
    } catch(error) {
      setMessage(error instanceof Error?error.message:'Try a clearer phrase.');
    } finally {c.images.forEach(frame=>frame.crop.fill(0));}
  }
  const labels=Array.from(new Set(examples.map(e=>e.text)));
  const busy=reader==='reading'||reader==='loading';
  return <section className="tv-motion tv-lips" aria-label="Lip reading">
    <div>
      <h3><Speech size={19}/> Read my lips <small>Experimental</small></h3>
      <p>Face the camera. Mouth one short English phrase or pause between words. Similar lip shapes can mean different things.</p>
      <p>Movement mode uses numbers only. Nothing here speaks automatically.</p>
      <div className="tv-lip-actions">
        {!active?<button className="btn btn-ghost" onClick={()=>{
          setActive(true);connect({sample,wantsCrop:()=>capture.current?.neural===true});
        }}>Start lip reading</button>:<>
          <button className="btn btn-primary" disabled={(!recording && !face)||busy} onClick={()=>recording?finish():begin()}>
            {recording?'Finish mouth movement':'Read lips'}</button>
          {recording && <button className="btn btn-ghost" onClick={()=>{discard();record(false);setMessage('Cancelled.');}}>Cancel capture</button>}
          <button className="btn btn-ghost" onClick={stop}>Stop lip reading</button>
        </>}
      </div>
      {active && <p>{face?'Face in view':'Looking for one face…'}{recording?' · '+elapsed+' / 10 seconds':''}</p>}
      <p role="status">{message}</p>
      {phrase && <div className="tv-lip-result"><strong>English model suggestion</strong>
        <p>{phrase}</p><button className="btn btn-ghost" onClick={()=>{append(phrase);setPhrase('');}}>Add phrase to draft</button></div>}
      {choices.map(({choices:words,source},i)=><div key={i} className="tv-lip-actions">
        <small>{i+1} · {source==='personal'?'Taught movement':source==='shapes'?'Possible words':'Unclear'}</small>
        {words.map(word=><button key={word} className="btn btn-ghost" onClick={()=>append(word)}>{word}</button>)}
      </div>)}
    </div>
    <div className="tv-lip-options">
      <strong>English sentence reader</strong>
      <p>Optional Auto-AVSR research model. Uses temporary mouth images in browser memory only during Read lips. No upload or recording saved. Noncommercial research only.</p>
      <button className="btn btn-ghost" disabled={!active || recording} onClick={()=>reader==='off'?load():stopReader()}>
        {reader==='off'?'Enable local English model':'Turn off English model'}</button>
      <p role="status">{modelNote}</p>
      <details>
        <summary>Teach words and phrases · {labels.length} saved</summary>
        <label>Word or phrase<input type="text" maxLength={120} disabled={recording} value={label} onChange={e=>setLabel(e.target.value)}/></label>
        <button className="btn btn-ghost" disabled={!active||busy||recording||!face||!label.trim()} onClick={()=>begin(label)}>Teach mouth movement</button>
        <p>Repeat twice for better matching. Only movement measurements stay in this tab until you leave Studio or forget them.</p>
        {labels.map(text=><button key={text} className="tv-link-btn" disabled={recording}
          onClick={()=>{setExamples(old=>old.filter(e=>e.text!==text));setChoices([]);}}>Forget {text} ({examples.filter(e=>e.text===text).length})</button>)}
        <label>More words to try, separated by commas<input type="text" maxLength={400} value={hints} onChange={e=>setHints(e.target.value)} placeholder="project, interview, tomorrow"/></label>
      </details>
    </div>
  </section>;
}
