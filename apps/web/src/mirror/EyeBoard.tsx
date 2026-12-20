import { useEffect, useRef, useState } from 'react';
import type { FaceFrame } from './FaceTools.js';
import { calibrate, consonants, erase, EyeControl, irisPosition, letters, phrases, syllables, vowels,
  type Calibration } from './eyeAccess.js';


type Mode='touch'|'gaze'|'blink'|'switch';
type Props={
  recordings:string[];
  frame:(FaceFrame & {captureAtMs:number|undefined})|null;
  draft:string; tamil:boolean; busy:boolean; camera:boolean; meeting:boolean; error:string;
  edit:(text:string)=>void; speak:()=>void; stop:()=>void; exit:()=>void; open:()=>void;
  language:(ta:boolean)=>void; start:()=>void; stopCamera:()=>void;
};

export default function EyeBoard(p:Props){
  const [mode,setMode]=useState<Mode>('touch');
  const [path,setPath]=useState<number[]>([]);
  const [review,setReview]=useState<string|null>(null);
  const [pause,setPause]=useState(false);
  const [speed,setSpeed]=useState(1000);
  const [scan,setScan]=useState(0);
  const [cal,setCal]=useState<Calibration|null>(null);
  const [step,setStep]=useState(0);
  const [failed,setFailed]=useState(false);
  const [focus,setFocus]=useState({side:0,progress:0,armed:false});
  const [stale,setStale]=useState(false);
  const control=useRef(new EyeControl());
  const data=useRef<number[][]>([[],[],[],[]]);
  const started=useRef(0), last=useRef(0);
  const ta=p.tamil;
  const tr=(en:string,tm:string)=>ta?tm:en;
  const eyes=mode==='gaze'||mode==='blink';
  const reviewValid=review!==null&&p.draft===review;
  function release(){
    control.current.reset();setFocus({side:0,progress:0,armed:false});
  }
  function trackingGap(){
    // Keep the keyboard position through camera stalls, but never keep a
    // pending confirmation or dwell. Require a fresh return to center.
    release();setReview(null);
  }
  function home(){setPath([]);setReview(null);release();setScan(0);}
  function change(next:Mode){
    home();setMode(next);setStep(0);setCal(null);setFailed(false);setPause(false);
    started.current=last.current=0;data.current=[[],[],[],[]];setStale(false);
    if((next==='gaze'||next==='blink')&&!p.camera)p.start();
  }
  function insert(text:string){
    if(p.draft.length+text.length<=1200)p.edit(p.draft+text);
    home();
  }
  type Item={name:string;run?:()=>void;items?:Item[]};
  const action=(name:string,run:()=>void):Item=>({name,run});
  function group(name:string,items:Item[]):Item{
    if(items.length<=2)return {name,items};
    const mid=Math.ceil(items.length/2);
    const half=(part:Item[])=>part.length===1?part[0]!:group(part.length>3?part[0]!.name+' … '+part.at(-1)!.name:part.map(v=>v.name).join('  '),part);
    return {name,items:[half(items.slice(0,mid)),half(items.slice(mid))]};
  }
  const keys=(values:string[])=>values.map(c=>action(c,()=>insert(c)));
  const alphabet=ta?[
    group('அ ஆ … ஔ ஃ',keys(vowels)),
    group('க ங … ன ஹ',consonants.map(c=>group(c,keys(syllables(c)))))
  ]:[group('a – m',keys(letters.slice(0,13))),group('n – z',keys(letters.slice(13)))];
  const speak=tr('Review','சரிபார்'), space=tr('Space','இடைவெளி'), back=tr('Delete','அழி');
  const stop=()=>{p.stop();home();};
  const tools:Item[]=[
    group(space+' / '+back,[action(space,()=>insert(' ')),action(back,()=>{p.edit(erase(p.draft));home();})]),
    group(tr('More','மேலும்'),[
      group(tr('Pictures','படங்கள்'),phrases.map(([icon,en,tm])=>action(icon+' '+tr(en,tm),()=>{
        const value=tr(en,tm);
        insert((p.draft&&!/\s$/.test(p.draft)?' ':'')+value);
      }))),
      group(tr('123 / Settings','123 / அமைப்புகள்'),[
        group('123  .  ?  !',keys(Array.from('1234567890.,?!-@'))),
        group(tr('Controls','கட்டுப்பாடு'),[
          group(tr('Language / Pause','மொழி / இடைநிறுத்து'),[
            action(ta?'English':'தமிழ்',()=>{home();p.language(!ta);}),
            action(tr('Pause','இடைநிறுத்து'),()=>{home();setPause(true);setScan(1);})
          ]),
          group(tr('Clear','அகற்று'),[
            group(tr('Clear draft','வரைவை நீக்கு'),[
              action(tr('Cancel','ரத்து'),home),
              action(tr('Erase entire draft','முழு வரைவையும் நீக்கு'),()=>{home();p.edit('');})
            ]),
            action(tr('Clear caption','திரை உரையை நீக்கு'),stop)
          ])
        ])
      ])
    ])
  ];
  const recorded=p.recordings.map(line=>action(line,()=>{p.edit(line);home();}));
  if(recorded.length&& !p.draft.trim()){
    if(recorded.length===1)recorded.push(action(tr('Cancel','ரத்து'),home));
    tools[1]=group(tr('More / My voice','மேலும் / என் குரல்'),[tools[1]!,group(tr('My voice','என் குரல்'),recorded)]);
  }
  let choices:Item[]=[
    group(tr('Type','எழுது'),alphabet),
    group(tr('Tools / Speak','கருவிகள் / பேசு'),[
      group(tr('Edit / Pictures','திருத்து / படங்கள்'),tools),
      action(speak,()=>{home();if(p.draft.trim()){setReview(p.draft);setScan(1);}})
    ])
  ];
  for(const i of path)choices=choices[i]?.items??choices;
  if(reviewValid)choices=[
    action(tr('Confirm speech','பேச உறுதிசெய்'),()=>{home();if(p.draft===review&&review.trim())p.speak();}),
    action(tr('Cancel','ரத்து'),home)
  ];
  if(pause)choices=[action(tr('Resume','தொடர்'),()=>{home();setPause(false);}),action(tr('Stay paused','காத்திரு'),home)];
  if(p.busy)choices=[action(tr('Stop','நிறுத்து'),stop),action(tr('Stop','நிறுத்து'),stop)];
  const selections=useRef(0);
  const choose=(index:number)=>{
    selections.current++;
    release();
    const item=choices[index]!;
    if(item.run)item.run();else {setPath([...path,index]);setScan(0);}
  };
  const pick=useRef(choose);pick.current=choose;
  const scanRef=useRef(scan);scanRef.current=scan;
  useEffect(()=>{
    if(mode!=='switch')return;
    const start=performance.now();
    const timer=setInterval(()=>setScan(i=>1-i),speed*1.6);
    function key(event:KeyboardEvent){
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();change('touch');return;}
      if(event.code!=='Space'&&event.code!=='Enter')return;
      event.preventDefault();
      if(!event.repeat&&performance.now()-start>380)pick.current(scanRef.current);
    }
    window.addEventListener('keydown',key,true);
    return ()=>{clearInterval(timer);window.removeEventListener('keydown',key,true);};
  },[mode,speed,path,review,p.busy,pause]);
  useEffect(()=>{
    if(!eyes)return;
    const timer=setInterval(()=>{
      if(last.current&&performance.now()-last.current>350){
        last.current=0;setStale(true);trackingGap();started.current=0;
        if(!cal)data.current[step]=[];
      }
    },150);
    return ()=>clearInterval(timer);
  },[eyes,step,cal]);
  useEffect(()=>{
    if(!eyes||!failed||!p.camera)return;
    const retry=setTimeout(()=>change(mode),3000);
    return ()=>clearTimeout(retry);
  },[eyes,mode,failed,p.camera]);
  useEffect(()=>{
    if(!eyes||failed)return;
    const frame=p.frame;
    if(!frame?.points||frame.captureAtMs===undefined){
      trackingGap();started.current=0;last.current=0;
      if(!cal)data.current[step]=[];
      return;
    }
    const time=frame.captureAtMs;
    if(time===last.current)return;
    const x=irisPosition(frame.points,frame.aspect);
    const {blinkLeft:l,blinkRight:r}=frame.pose.face;
    const closed=l>.66&&r>.66;
    const uncertain=!closed&&(x===null||l>.48||r>.48);
    if(performance.now()-time>350||(last.current&&time-last.current>300)){
      trackingGap();started.current=0;data.current[step]=[];last.current=time;return;
    }
    last.current=time;setStale(false);
    if(!cal){
      if(!started.current)started.current=time;
      const elapsed=time-started.current;
      if(elapsed>750&&!uncertain&&!closed&&x!==null)data.current[step]!.push(x);
      if(elapsed<2000)return;
      started.current=0;
      if(step<3){setStep(step+1);return;}
      const learned=calibrate(data.current);
      if(learned){setCal(learned);release();}
      else setFailed(true);
      return;
    }
    const engine=control.current;
    const hit=engine.update({time,x:x??cal.center,closed,uncertain},cal,p.busy?450:speed,mode==='blink'&&!p.busy);
    if(hit){pick.current(hit===-1?0:1);return;}
    setFocus({side:engine.side,progress:engine.progress,armed:engine.armed});
  },[p.frame,mode,step,cal,eyes,failed,p.busy,speed]);
  const target=[0,-1,1,0][step];
  const waiting=eyes&&(!p.frame||stale||!cal);
  const dir=target===-1?tr('Left','இடது'):target===1?tr('Right','வலது'):tr('Center','நடுவில்');
  const message=failed?tr('Gaze unclear. Retrying in 3 seconds.','கண் அசைவு தெளிவாக இல்லை. 3 நொடிகளில் மீண்டும் தொடங்கும்.'):
    eyes&&(!p.frame||stale)?tr('Tracking paused. Keep one face visible.','ஒரு முகம் மட்டும் தெரிய வேண்டும்.'):
    eyes&&!cal?tr('Follow the gold dot','மஞ்சள் புள்ளியைப் பாருங்கள்')+' · '+dir+' '+(step+1)+'/4':
    mode==='switch'?tr('Press Space or Enter for the highlighted choice.','ஒளிரும் தேர்வுக்கு Space அல்லது Enter அழுத்தவும்.'):
    eyes&&!focus.armed?tr('Look at the center dot to start','நடுப்புள்ளியைப் பாருங்கள்'):
    mode==='blink'&&!p.busy?tr('Look to one side, then close both eyes for half a second.','ஒரு பக்கம் பார்த்து அரை நொடி கண்களை மூடவும்.'):
    eyes?tr('Hold your gaze on a side. Return to center between choices.','ஒரு பக்கம் பார்த்து மீண்டும் நடுவில் பார்க்கவும்.'):
    tr('Choose a side to narrow the keyboard.','எழுத்துகளைத் தேர்ந்தெடுக்க ஒரு பக்கத்தை அழுத்தவும்.');
  return <section data-selections={selections.current} lang={ta?'ta':'en'} className="eye-board" aria-label={tr('Accessible keyboard','அணுகல் விசைப்பலகை')}>
    <div className="eye-options">
      {(['touch','gaze','blink','switch'] as const).map((v,i)=><button key={v} aria-pressed={mode===v} onClick={()=>change(v)}>
        {[tr('Touch','தொடு'),tr('Eye control','கண் கட்டுப்பாடு'),tr('Blink','கண் சிமிட்டு'),tr('Switch','சுவிட்ச்')][i]}
      </button>)}
      <button onClick={()=>{home();p.language(!ta);}}>{ta?'English':'தமிழ்'}</button>
      <select aria-label={tr('Selection time','தேர்வு நேரம்')} value={speed} onChange={e=>{home();setSpeed(Number(e.target.value));}}>
        {[700,1000,1500,2200].map(n=><option key={n} value={n}>{n/1000} s</option>)}
      </select>
      {eyes&&<button onClick={()=>change(mode)}>{tr('Recalibrate','மீண்டும் அமை')}</button>}
      {p.camera&&<button onClick={()=>{change('touch');p.stopCamera();}}>{tr('Stop camera','கேமராவை நிறுத்து')}</button>}
      <button onClick={p.open}>{p.meeting?tr('Close avatar','சாளரத்தை மூடு'):tr('Open avatar','அவதாரத்தைத் திற')}</button>
      <button onClick={p.exit}>{tr('Back to Studio','திரும்பு')}</button>
    </div>
    <div className="eye-draft" aria-live="polite">
      <strong>{reviewValid?tr('Review before speaking','பேசும் முன் சரிபார்க்கவும்'):tr('Private draft','தனிப்பட்ட வரைவு')}</strong>
      <div ref={node=>{if(node&&!reviewValid)node.scrollTop=node.scrollHeight;}}>{p.draft||tr('Choose letters or pictures','எழுத்து அல்லது படம் தேர்வு செய்யவும்')}</div>
    </div>
    <div className="eye-note" role="status">{p.error||message}</div>
    <div className="eye-sides">
      {waiting?<div className="eye-target" style={{left:target===-1?'12%':target===1?'88%':'50%'}}>{failed?'!':'●'}</div>:
      choices.map((item,i)=>{
        const active=mode==='switch'?scan===i:focus.side===(i===0?-1:1);
        return <button key={i} data-active={active} className="eye-key" onClick={()=>choose(i)}>
          <b>{item.name}</b>
          {item.items&&<small>{item.items.map(v=>v.name).join('  ·  ')}</small>}
          <i style={{width:active?focus.progress*100+'%':'0%'}}/>
        </button>;
      })}
      {!waiting&&<span className="eye-center" aria-hidden="true">●</span>}
    </div>
    <div className="eye-shortcuts">
      {p.busy?<button onClick={stop}>{tr('Stop speech','பேச்சை நிறுத்து')}</button>:<>
        <button onClick={home}>{tr('Home','முகப்பு')}</button>
        <button onClick={()=>{home();setPath(recorded.length&&!p.draft.trim()?[1,0,1,0,0]:[1,0,1,0]);}}>{tr('Pictures','படங்கள்')}</button>
        <button onClick={()=>insert(' ')}>{space}</button>
        <button onClick={()=>{home();p.edit(erase(p.draft));}}>{back}</button>
        <button disabled={!p.draft.trim()} onClick={()=>{home();setReview(p.draft);setScan(1);}}>{speak}</button>
      </>}
    </div>
  </section>;
}
