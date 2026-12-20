import { useEffect, useRef, useState } from 'react';
import { MonitorUp, ShieldCheck, Video } from 'lucide-react';
import { useMeetingView } from './MeetingView.js';
import { useHybrid } from './HybridControls.js';
import { SignToDraftPanel } from './SignToDraftPanel.js';
import { EchoSession, MAX_LINE, problem, tavus, type Face, type Phase } from './tavusClient.js';
import { LipToDraftPanel } from './LipToDraftPanel.js';
import { usePrivateTracker, type AslLandmarks, type LipInput } from './privateTracker.js';
import { useLocalRehearsal } from './useLocalRehearsal.js';
import './tavus.css';

function Feed({stream, audible}: {stream: MediaStream; audible: boolean}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    const el = ref.current!;
    let active = true;
    el.srcObject = stream;
    void el.play().catch(() => { if (active) setBlocked(true); });
    return () => { active = false; el.pause(); el.srcObject = null; };
  }, [stream]);
  useEffect(() => {
    const el = ref.current!;
    el.muted = !audible;
    if (audible) void el.play().catch(() => setBlocked(true));
  }, [audible]);
  return <>
    <video aria-label="Tavus AI avatar" ref={ref} playsInline autoPlay muted={!audible}
      style={{width:'100%',height:'100%',objectFit:'contain',position:'absolute',inset:0}} />
    {blocked && <button style={{position:'relative',zIndex:1,padding:14}} onClick={() => {
      void ref.current?.play().then(() => setBlocked(false)).catch(() => setBlocked(true));
    }}>Enable avatar playback</button>}
  </>;
}

type Props = {draft: string; edit: (line: string) => void; back: () => void};
export default function TavusStudio({draft,edit,back}: Props) {
  const meeting = useMeetingView();
  const current = useRef<EchoSession | null>(null);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [faces, setFaces] = useState<Face[]>([]);
  const [kind,setKind] = useState('system');
  const [faceId, setFace] = useState('');
  const selected = faces.find(f => f.id === faceId);
  const [busy, setBusy] = useState(false);
  const [consent, setConsent] = useState(false);
  const [phase, setPhase] = useState<Phase | 'off'>('off');
  const [stream,setStream] = useState<MediaStream | null>(null);
  const [trial,setTrial] = useState(true);
  const [signHands,setSignHands] = useState(false);
  const [asl,setAsl] = useState(false);
  const active = phase !== 'off';
  const talking = phase === 'speaking' || phase === 'waiting';
  const rehearsal = useLocalRehearsal();
  const [reader,setReader] = useState<LipInput|null>(null);
  const [epoch,resetSession] = useState(0);
  const [handsTick,setHandsTick] = useState<{hands:number[][];ts:number;asl?:AslLandmarks}|null>(null);
  const hybrid = useHybrid(stream, talking, rehearsal.motion, shutdownCamera);
  const cameraOn = hybrid.active || signHands || !!reader;
  function shutdownCamera(reason='') {
    hybrid.stop(reason);
    rehearsal.stop();
    setReader(null);setSignHands(false);setAsl(false);setHandsTick(null);resetSession(n=>n+1);
    setReview(null);
  }
  usePrivateTracker(cameraOn,{
    hands:signHands,asl,lipInput:reader,fail:shutdownCamera,
    measure:data=>{
      hybrid.measure(data);
      if(signHands) setHandsTick({hands:data.pose?.hands??[],ts:data.captureAtMs,...(data.asl?{asl:data.asl}:{})});
    },
  });
  const [message,setMessage] = useState('');
  const [review, setReview] = useState<{text:string;local:boolean}|null>(null);
  const local = !active && hybrid.rehearsing && !!hybrid.display;
  const canSpeak = local || phase==='ready';
  useEffect(()=>{
    if(!local) rehearsal.stop();
    setReview(null);
  },[local,active,rehearsal.stop]);
  useEffect(()=>{if(!signHands)setHandsTick(null);},[signHands]);
  const [expires, setExpires] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const { close, clear, setLine } = meeting;
  useEffect(()=>{
    if(!active && !local) close();
    if(local && !rehearsal.active) clear();
  },[local,active,rehearsal.active,clear,close]);

  useEffect(() => {
    let live = true;
    void tavus<{configured: boolean}>('status').then(result => {
      if (live) setConfigured(result.configured);
    }).catch(() => {
      if (live) { setConfigured(false); setMessage('Start the local MyTurn server to connect.'); }
    });
    function cleanup() {
      const session = current.current;
      current.current = null;
      if (session) void session.close().catch(() => {});
      close();
    }
    function leave() {
      cleanup();
      setPhase('off'); setStream(null); setExpires(0); setConsent(false); setReview(null);
    }
    window.addEventListener('pagehide',leave);
    return () => { live = false; window.removeEventListener('pagehide',leave); cleanup(); };
  }, [close]);

  useEffect(() => {
    if (!expires) return;
    const tick = () => setSeconds(Math.max(0, Math.ceil((expires - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick,500);
    return () => clearInterval(timer);
  }, [expires]);

  async function listFaces() {
    setBusy(true); setMessage(''); setFaces([]); setConsent(false); setFace('');
    try {
      const r = await tavus<{faces: Face[]}>('faces', {kind});
      setFaces(r.faces);
      if (!r.faces.length) setMessage('No ready faces in this category. Try stock faces.');
    } catch (err) { setMessage(problem(err)); }
    finally { setBusy(false); }
  }

  function end(reason: string) {
    shutdownCamera();
    const session = current.current;
    current.current = null;
    close(); clear(); setStream(null); setPhase('off'); setConsent(false); setReview(null); setExpires(0);
    setMessage(reason);
    if (session) {
      setBusy(true);
      void session.close().catch(() => setMessage('Disconnected locally. Check that the room has ended in Tavus.'))
        .finally(() => setBusy(false));
    }
  }

  function start() {
    if (current.current || !consent || !faceId || busy || hybrid.rehearsing) return;
    setPhase('joining'); setMessage(''); setReview(null);
    const session = new EchoSession({
      phase: next => {
        if (current.current !== session) return;
        setPhase(next);
        if (next === 'ready') clear();
      },
      stream: value => { if (current.current === session) setStream(value); },
      expires: time => { if (current.current === session) setExpires(time); },
      ended: reason => { if (current.current === session) end(reason); },
    });
    current.current = session;
    void session.start(faceId,trial);
  }

  function change(value: string) { setReview(null); edit(value); }
  function append(text:string) {
    const combined=[draft.trimEnd(),text.trim()].filter(Boolean).join(' ');
    change(combined);
    setMessage(combined.length>MAX_LINE?'Shorten the draft before reviewing.':'');
  }
  function stop() { rehearsal.stop(); current.current?.stop(); clear(); setReview(null); }
  const summary = phase === 'joining' ? 'Connecting…' : phase === 'ready' ? 'Ready' :
    phase === 'waiting' ? 'Waiting for speech…' : phase === 'speaking' ? 'Speaking' : 'Disconnected';
  return <section className="tavus-studio" aria-label="Tavus avatar studio">
    <header>
      <div><span className="tv-kicker"><ShieldCheck size={16}/> {cameraOn?'Camera active on device':'Camera off'} · Microphone off</span>
        <h2>{hybrid.rehearsing?'Local avatar rehearsal':'Tavus avatar'}</h2></div>
      <button className="btn btn-ghost" onClick={() => { end(''); back(); }}>Back to Studio</button>
    </header>
    <div className="tv-layout">
      <div className="tv-preview">
        {hybrid.display ? <Feed stream={hybrid.display} audible={talking && !meeting.active}/> :
          !active && selected?.sample ?
          <video key={selected.id} aria-label="Stock face sample" controls playsInline muted preload="none"
            style={{width:'100%',height:'100%',position:'absolute',inset:0,objectFit:'contain'}} src={selected.sample}/> :
          <div className="tv-idle"><Video size={42}/><b>{active ? 'Connecting your avatar…' : 'Your video will appear here'}</b>
          <span>Choose a face to speak your approved English words or rehearse expressions locally.</span></div>}
        <div className="tv-tag">{hybrid.rehearsing ? 'Local rehearsal · Free' : !active && selected?.sample ? 'Stock sample · Press play' : summary}{!!expires && ' · ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2,'0')}</div>
      </div>
      <div className="tv-options">
        {!active && configured === null && <p>Checking local setup…</p>}
        {hybrid.rehearsing && <>
          <h3>Private rehearsal</h3>
          <p>Relax your face for two seconds. Sign, mouth a phrase or type below. Choose Review words to hear it or record a clip.</p>
          <p>Only the avatar and approved synthetic speech go into the clip. Your camera, microphone and draft stay out.</p>
          <button className="btn btn-ghost" disabled={!local || rehearsal.active} onClick={meeting.active?close:meeting.open}>
            <MonitorUp size={17}/>{meeting.active?'Close avatar window':'Open avatar window'}</button>
          {meeting.active && <p>Sound plays in Studio. The separate window shows the avatar and confirmed captions.</p>}
          {meeting.blocked && <p>Allow popups for this local site to open the avatar window.</p>}
        </>}
        {!hybrid.rehearsing && !active && configured === false && <>
          <h3>Connect your account</h3>
          <p>Get your key in <a href="https://maker.tavus.io/dev" rel="noreferrer" target="_blank">Tavus</a>. Open <b>Start-MyTurn-Tavus.cmd</b> in the project folder and enter the key in its hidden prompt. Use the new Studio address it shows.</p>
          <p>Keep the key out of chat. Local Studio still works without it.</p>
        </>}
        {!hybrid.rehearsing && !active && configured && <>
          <h3>Choose a face</h3>
          <label>Library<select disabled={busy} value={kind} onChange={e => {
            setKind(e.target.value); setFace(''); setFaces([]); setConsent(false); setMessage('');
          }}>
            <option value="system">Stock faces</option><option value="user">My existing Tavus faces</option>
          </select></label>
          <button className="btn btn-ghost" disabled={busy} onClick={()=>void listFaces()}>Load faces</button>
          {!!faces.length && <label>Avatar<select value={faceId} disabled={busy} onChange={e=>{setFace(e.target.value);setConsent(false);}}>
            <option value="">Select an avatar…</option>
            {faces.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}
          </select></label>}
          <p>The first start creates a MyTurn Echo profile. Tavus and Daily host the room. Check your free minutes first. Silence counts and MyTurn cannot check your balance.</p>
          <label>Session limit<select value={trial?'60':'120'} disabled={busy} onChange={e=>{setTrial(e.target.value==='60');setConsent(false);}}>
            <option value="60">1 minute · short test</option><option value="120">2 minutes</option>
          </select></label>
          <label className="tv-check"><input type="checkbox" disabled={!faceId || busy} checked={consent} onChange={e=>setConsent(e.target.checked)}/>
            I have permission to use this face and accept <a href="https://www.tavus.io/pricing" target="_blank" rel="noreferrer">Tavus usage charges</a> if applicable.</label>
          <button className="btn btn-primary" disabled={!consent || !faceId || busy} onClick={start}>Start video · {trial?'1':'2'} min max</button>
        </>}
        {active && <>
          <h3>{selected?.name}</h3>
          <p>Share only the avatar window with sound. Your draft and controls stay in this tab. Ending the session disconnects Tavus.</p>
          <button className="btn btn-ghost" disabled={!stream || talking} onClick={meeting.active ? close : meeting.open}>
            <MonitorUp size={17}/>{meeting.active ? 'Close avatar window' : 'Open avatar window'}</button>
          {meeting.blocked && <p>Allow popups for this local site to show the separate window.</p>}
          <button className="btn btn-stop" onClick={()=>end('Video disconnected.')}>End video</button>
        </>}
        <span role="status">{message}</span>
      </div>
    </div>
    {(!active || stream) && hybrid.controls}
    {cameraOn && !hybrid.active && <button className="btn btn-stop" onClick={()=>shutdownCamera()}>Turn off camera</button>}
    <LipToDraftPanel connect={setReader} append={append} resetSession={epoch}/>
    <SignToDraftPanel
      onUseDraft={append}
      sharedOnly
      sharedCameraActive
      resetSession={epoch}
      onSharedHandsToggle={setSignHands}
      onAslToggle={setAsl}
      sharedHandsTick={handsTick}
    />
    <div className="tv-draft">
      <label htmlFor="tv-text">Private draft · English</label>
      <textarea id="tv-text" value={draft} onChange={e=>change(e.target.value)} rows={3}
        placeholder="Type what you want the avatar to say…"/>
      <div className="tv-commands">
        <small>{draft.length} / {MAX_LINE} · {local?'Local voice only. No Tavus minutes.':'Only confirmed words go to Tavus for speech.'}</small>
        {talking || rehearsal.active ? <button className="btn btn-stop" onClick={stop}>Stop speech</button> :
        <button className="btn btn-primary" disabled={!canSpeak || !draft.trim() || draft.length > MAX_LINE || !!review}
          onClick={()=>setReview({text:draft.trim(),local})}>Review words</button>}
      </div>
      {local && <span role="status">{rehearsal.message}</span>}
      {review && review.local===local && <div className="tv-review">
        <strong>{local?'Speak these words on this device?':'Send these words to Tavus?'}</strong><p>{review.text}</p>
        <button className="btn btn-ghost" onClick={()=>setReview(null)}>Cancel</button>
        <button className="btn btn-primary" disabled={!canSpeak || review.text !== draft.trim() || rehearsal.active}
          onClick={()=>{
            if(local){setLine(review.text);rehearsal.speak(review.text);setReview(null);}
            else if(current.current?.speak(review.text)){setLine(review.text);setReview(null);}
          }}>{local?'Confirm and speak locally':'Confirm and speak'}</button>
        {local && !rehearsal.download && <button className="btn btn-ghost" disabled={rehearsal.active || review.text!==draft.trim() || !hybrid.display?.getVideoTracks().length || typeof MediaRecorder==='undefined'}
          onClick={()=>{
            const video=hybrid.display?.getVideoTracks()[0];
            if(video && video.readyState==='live'){
              setLine(review.text);rehearsal.speak(review.text,video);setReview(null);
            }
          }}>Confirm and record avatar</button>}
      </div>}
      {rehearsal.saving && <p role="status">Preparing your avatar clip. Keep Studio visible until the download appears.</p>}
      {rehearsal.clipError && <p role="alert">Recording failed. Try Chrome with WebM support.</p>}
      {rehearsal.download && <div className="tv-review">
        <strong>Avatar clip ready</strong>
        <p>Save this clip before closing Studio. Discard it here to record another.</p>
        <a className="btn btn-ghost" download="MyTurn-avatar.webm" href={rehearsal.download}>Download avatar video</a>
        <button className="btn btn-ghost" onClick={rehearsal.discard}>Discard clip</button>
      </div>}
    </div>
    {hybrid.display && meeting.render(<Feed stream={hybrid.display} audible={talking}/>, true)}
  </section>;
}
