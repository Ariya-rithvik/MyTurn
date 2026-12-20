import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Hand, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import type { Pose } from '@myturn/protocol';
import {
  BUILTIN_SIGNS, SignDebounce, SignEvalTracker, classifyBuiltinHand, glossesToSentence,
  type CustomSign,
} from './signRecognizer.js';
import {
  SignCapture, MAX_SIGNS, MAX_EXAMPLES, addExample, joinPersonalSigns, recognizeSequence, type SignSegment,
} from './signMotion.js';
import { packAsl, type AslSample } from './aslFeatures.js';
import type { AslLandmarks } from './privateTracker.js';
import './signPanel.css';

interface SignToDraftPanelProps {
  /** Called only when the user explicitly clicks "Use draft". Never auto-speaks. */
  onUseDraft: (sentence: string) => void;
  sharedCameraActive?: boolean;
  onSharedHandsToggle?: (enabled: boolean) => void;
  onAslToggle?: (enabled: boolean) => void;
  sharedHandsTick?: { hands: number[][]; ts: number; asl?: AslLandmarks } | null;
  sharedOnly?: boolean;
  resetSession?: number;
}

const off = 'Off · Hand movements stay on this device';
const limit = 36;

export function SignToDraftPanel({
  onUseDraft, sharedCameraActive = false, onSharedHandsToggle, onAslToggle, sharedHandsTick = null,
  sharedOnly = false, resetSession = 0,
}: SignToDraftPanelProps) {
  const [active, setActive] = useState(false);
  const [ownStream, setOwnStream] = useState(false);
  const [status, setStatus] = useState(off);
  const [current, setCurrent] = useState('');
  const [glosses, setGlosses] = useState<string[]>([]);
  const [lastEmitted, setLastEmitted] = useState<string | null>(null);
  const [customSigns, setCustomSigns] = useState<CustomSign[]>([]);
  const [customName, setCustomName] = useState('');
  const [teaching, setTeaching] = useState<string | null>(null);
  const [mode, setMode] = useState<'shortcuts' | 'personal' | 'asl'>('shortcuts');
  const [aslState, setAslState] = useState<'off' | 'loading' | 'ready' | 'running'>('off');
  const [aslChoices, setAslChoices] = useState<{ words: string[]; uncertain: boolean } | null>(null);
  const [aslCapturing, setAslCapturing] = useState(false);
  const [vocabulary,setVocabulary] = useState<string[]>([]);
  const [edited, setEdited] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);
  const evalRef = useRef(new SignEvalTracker());
  const [evalSummary, setEvalSummary] = useState(() => evalRef.current.summary());
  const debounce = useRef(new SignDebounce(.75, 4, 950, limit));
  const capture = useRef(new SignCapture());
  const cleanupRef = useRef<(() => void) | null>(null);
  const aslWorker = useRef<Worker | null>(null);
  const aslTimeout = useRef(0);
  const aslSamples = useRef<AslSample[]>([]);
  const aslLastHand = useRef(-Infinity);
  const aslBusy = useRef(false);
  const toggle = useRef(onSharedHandsToggle);
  toggle.current = onSharedHandsToggle;
  const aslToggle = useRef(onAslToggle);
  aslToggle.current = onAslToggle;
  const seen = useRef<number>(-Infinity);
  const lastReset = useRef(resetSession);
  const lastActive = useRef(sharedCameraActive);
  const personal = mode === 'personal';
  const aslMode = mode === 'asl';

  const draft = edited ?? (personal || aslMode ? joinPersonalSigns(glosses) : glossesToSentence(glosses));
  const full = glosses.length >= limit;
  const reviewing = edited !== null;
  const pending = !!glosses.length || reviewing;

  const clearAslBuffer = useCallback(() => {
    aslSamples.current.forEach(s => s.data.fill(0));
    aslSamples.current = [];
    aslLastHand.current = -Infinity;
    setAslCapturing(false);
  }, []);

  const unloadAsl = useCallback(() => {
    window.clearTimeout(aslTimeout.current);
    clearAslBuffer();
    aslBusy.current = false;
    aslWorker.current?.terminate();
    aslWorker.current = null;
    setAslState('off');
    setAslChoices(null);
    aslToggle.current?.(false);
  }, [clearAslBuffer]);

  const clearQueue = useCallback(() => {
    debounce.current.glosses = [];
    setGlosses([]);
    setEdited(null);
    setLastEmitted(null);
    setCurrent('');
    setAslChoices(null);
    capture.current.reset();
    clearAslBuffer();
    setCapturing(false);
  }, [clearAslBuffer]);

  function undo() {
    debounce.current.glosses = debounce.current.glosses.slice(0,-1);
    setGlosses(previous => previous.slice(0,-1));
    setLastEmitted(null);
  }

  function consume(segment: SignSegment) {
    if (segment.type === 'waiting') return;
    if (segment.type === 'capturing') {
      setCapturing(true);
      setStatus(teaching ? 'Learning your movement. Lower hands to finish.' : 'Tracking. Lower hands to match this sign.');
      return;
    }
    setCapturing(false);
    if (segment.type !== 'complete') {
      setStatus(segment.type === 'tooLong' ? 'Over five seconds. Lower your hands and try a shorter motion.'
        : 'Unclear movement. Show the same number of hands throughout and try again.');
      return;
    }
    if (teaching) {
      setCustomSigns(prev => addExample(prev, teaching, segment.trace));
      setTeaching(null);
      setCustomName('');
      setStatus('Saved in memory. Repeat your movement, then lower your hands.');
      return;
    }
    const match = recognizeSequence(segment.trace, customSigns);
    if (!match) {
      setStatus('No clear match. Try again or teach another example.');
      setCurrent('');
      return;
    }
    setCurrent(match);
    setGlosses(prev => [...prev, match]);
    setLastEmitted(match);
    setStatus('Check the match below. Show the next sign when ready.');
  }

  function runAslMatch() {
    const samples = aslSamples.current;
    // Drop the quiet tail but retain brief gaps inside a sign. The model
    // expects missing-hand flags for occluded frames.
    while(samples.length && samples.at(-1)!.time>aslLastHand.current) samples.pop()!.data.fill(0);
    aslSamples.current = [];
    aslLastHand.current = -Infinity;
    setAslCapturing(false);
    if (!aslWorker.current || aslState !== 'ready' || aslBusy.current) {
      samples.forEach(s => s.data.fill(0));
      return;
    }
    const duration = samples.length >= 2 ? samples.at(-1)!.time - samples[0]!.time : 0;
    if (samples.length < 4 || duration < 240 || duration > 5400) {
      samples.forEach(s => s.data.fill(0));
      setStatus('Sign for about 0.5–4 seconds, then lower your hands.');
      return;
    }
    aslBusy.current = true;
    setAslState('running');
    setAslChoices(null);
    setStatus('Matching ASL sign locally…');
    window.clearTimeout(aslTimeout.current);
    aslTimeout.current = window.setTimeout(() => {
      unloadAsl();
      setMode('shortcuts');
      setStatus('ASL model timed out. Switched back to Shortcuts.');
    }, 15000);
    aslWorker.current.postMessage({ samples }, samples.map(s => s.data.buffer));
  }

  function loadAsl() {
    unloadAsl();
    setAslState('loading');
    setStatus('Loading local 250-sign ASL model (MIT)…');
    try {
      const worker = new Worker(new URL('./aslInference.worker.ts', import.meta.url), { type: 'module' });
      aslWorker.current = worker;
      aslToggle.current?.(true);
      const fail = () => {
        if (aslWorker.current !== worker) return;
        unloadAsl();
        setMode('shortcuts');
        setStatus('ASL 250 model unavailable — use Shortcuts or My signs.');
      };
      worker.onerror = fail;
      aslTimeout.current = window.setTimeout(fail, 45000);
      worker.onmessage = ({ data }: MessageEvent<{ labels?: string[]; words?: string[]; uncertain?: boolean; error?: boolean }>) => {
        if (aslWorker.current !== worker) return;
        window.clearTimeout(aslTimeout.current);
        aslBusy.current = false;
        if (data.error) {
          fail();
          return;
        }
        if (data.labels) {
          setAslState('ready');
          setVocabulary(data.labels);
          setStatus('ASL 250 ready. Sign one word in view, then lower your hands out of frame.');
          return;
        }
        setAslState('ready');
        const words = Array.isArray(data.words) ? data.words.slice(0, 3) : [];
        const uncertain = Boolean(data.uncertain);
        setAslChoices({ words, uncertain });
        setCurrent(words[0] ?? '');
        setStatus(
          uncertain
            ? 'Not sure — pick the right word below or sign again.'
            : words.length
              ? 'Top ASL guesses ready. Pick one below to add to your draft.'
              : 'No clear ASL match. Try again.',
        );
      };
      worker.postMessage({});
    } catch {
      unloadAsl();
      setMode('shortcuts');
      setStatus('ASL 250 model unavailable — use Shortcuts or My signs.');
    }
  }

  function processHands(hands: number[][], nowMs: number, asl?: AslLandmarks) {
    if (!Number.isFinite(nowMs) || nowMs <= seen.current) return;
    seen.current = nowMs;
    if (reviewing || full) return;
    if (aslMode) {
      if (aslState !== 'ready' || aslBusy.current || aslChoices) return;
      if (!asl) {
        if(aslSamples.current.length) clearAslBuffer();
        setStatus('Waiting for one face and shoulders in view…');
        return;
      }
      if (asl.hands.length > 0) {
        const last = aslSamples.current.at(-1);
        if (last && nowMs - last.time > 480) {
          clearAslBuffer();
        }
        if (!aslSamples.current.length || nowMs - aslSamples.current.at(-1)!.time >= 28) {
          aslSamples.current.push({ time: nowMs, data: packAsl(asl) });
          aslLastHand.current = nowMs;
          setAslCapturing(true);
          const span = nowMs - aslSamples.current[0]!.time;
          setStatus('Tracking ASL sign… lower hands to match.');
          if (span >= 4900 || aslSamples.current.length >= 64) runAslMatch();
        }
      } else if (aslSamples.current.length && nowMs - aslLastHand.current >= 450) {
        runAslMatch();
      } else if (aslSamples.current.length && nowMs-aslSamples.current.at(-1)!.time>=28) {
        aslSamples.current.push({time:nowMs,data:packAsl(asl)});
      } else if (!aslSamples.current.length) {
        setStatus('ASL 250 ready. Sign one word in view, then lower your hands out of frame.');
      }
      return;
    }
    if (personal) {
      if (teaching || customSigns.length) consume(capture.current.push(hands, nowMs));
      return;
    }
    const primary = hands.length === 1 ? hands[0] : null;
    const pred = primary ? classifyBuiltinHand(primary) : null;
    setCurrent(pred?.label ?? '');
    setStatus(pred ? 'Hold briefly to add. Lower your hand before repeating.'
      : 'Face the camera and show one hand for a shortcut.');
    const emitted = debounce.current.push(pred, nowMs);
    if (emitted) {
      setGlosses([...debounce.current.glosses]);
      setLastEmitted(emitted);
    }
  }
  // The camera worker can outlive a render. Always use the latest editing and learning state.
  const receive = useRef(processHands);
  receive.current = processHands;

  useEffect(() => {
    if (active && !ownStream && sharedCameraActive && sharedHandsTick) {
      receive.current(sharedHandsTick.hands, sharedHandsTick.ts, sharedHandsTick.asl);
    }
  }, [active, ownStream, sharedCameraActive, sharedHandsTick]);

  const stop = useCallback((reason = off) => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    unloadAsl();
    capture.current.reset();
    debounce.current.resetDetection();
    setCapturing(false);
    setTeaching(null);
    // Keep the same interpretation for words waiting in the private draft.
    setMode(prev => (prev === 'asl' && !pending ? 'shortcuts' : prev));
    setActive(false);
    setOwnStream(false);
    setCurrent('');
    toggle.current?.(false);
    setStatus(reason);
  }, [unloadAsl,pending]);

  useEffect(() => {
    if (lastReset.current !== resetSession) {
      lastReset.current = resetSession;
      stop();
      clearQueue();
      setCustomName('');
    }
  }, [resetSession, stop, clearQueue]);

  useEffect(() => {
    const closed = lastActive.current && !sharedCameraActive;
    lastActive.current = sharedCameraActive;
    if (!active) return;
    if (!ownStream && closed) stop('Shared camera closed. Check camera access and restart signing.');
    if (ownStream && sharedCameraActive) {
      cleanupRef.current?.();
      cleanupRef.current = null;
      capture.current.reset();
      setCapturing(false);
      debounce.current.resetDetection();
      setOwnStream(false);
      toggle.current?.(true);
      setStatus('Waiting for the shared camera…');
    }
  }, [active, ownStream, sharedCameraActive, stop]);

  useEffect(() => {
    if (!active) return;
    const onHide = () => { if (document.hidden) stop('Signing stopped when the tab was hidden.'); };
    const onLeave = () => stop();
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onLeave);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onLeave);
    };
  }, [active, stop]);

  useEffect(() => () => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    window.clearTimeout(aslTimeout.current);
    aslWorker.current?.terminate();
    aslWorker.current = null;
    aslToggle.current?.(false);
    toggle.current?.(false);
  }, []);

  async function startSigning() {
    if (active) return;
    setActive(true);
    seen.current = sharedHandsTick?.ts ?? -Infinity;
    if (sharedOnly || sharedCameraActive) {
      setOwnStream(false);
      toggle.current?.(true);
      setStatus('Waiting for the shared camera…');
      if(aslMode) loadAsl();
      return;
    }

    // Own private local webcam + HandLandmarker worker (never uploaded, zero audio).
    setOwnStream(true);
    setStatus('Starting local hand tracker (no microphone)…');
    let closed = false;
    let stream: MediaStream | null = null;
    let worker: Worker | null = null;
    let video: HTMLVideoElement | null = null;
    let timer = 0;
    let watchdog = 0;

    const teardown = () => {
      if (closed) return;
      closed = true;
      window.clearTimeout(timer);
      window.clearTimeout(watchdog);
      if (worker) {
        worker.terminate();
        worker = null;
      }
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
        stream = null;
      }
      if (video) {
        video.pause();
        video.srcObject = null;
        video = null;
      }
    };
    cleanupRef.current = teardown;

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      if (closed) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (!closed) stop('Camera disconnected. Restart signing to try again.');
      }, {once:true});
      const watch = () => {
        window.clearTimeout(watchdog);
        watchdog = window.setTimeout(() => {
          if (!closed) stop('No hand tracker response. Restart signing to try again.');
        }, 20000);
      };
      watch();
      video = document.createElement('video');
      video.playsInline = true;
      video.muted = true;
      video.srcObject = stream;
      await video.play();
      if (closed) {
        teardown();
        return;
      }

      worker = new Worker('/vision/tracker.js');
      const capture = async () => {
        if (closed || !video || !worker) return;
        try {
          const ts = performance.now();
          const bitmap = await createImageBitmap(video);
          if (closed) {
            bitmap.close();
            return;
          }
          worker.postMessage({ frame: bitmap, captureAtMs: ts, frameTimeMs: ts, handMode: 'run' }, [bitmap]);
        } catch {
          if (!closed) stop('Hand tracker frame failed. Try again.');
        }
      };

      worker.onerror = () => { if (!closed) stop('Local hand tracker stopped. Try again.'); };
      worker.onmessage = ({ data }: MessageEvent<{ ready?: boolean; failed?: boolean; pose?: Pose; captureAtMs?: number }>) => {
        if (closed) return;
        watch();
        if (data.failed) {
          stop('Local hand tracking failed. Try again.');
          return;
        }
        if (data.ready) {
          void capture();
          return;
        }
        receive.current(data.pose?.hands ?? [], data.captureAtMs ?? performance.now());
        timer = window.setTimeout(() => void capture(), 75);
      };
    } catch {
      if (closed) return;
      teardown();
      setActive(false);
      setOwnStream(false);
      setStatus('Camera unavailable. Check permission or close other apps using it.');
    }
  }

  function changeMode(next: 'shortcuts' | 'personal' | 'asl') {
    if (pending || teaching) return;
    debounce.current.clear();
    capture.current.reset();
    setCapturing(false);
    setCurrent('');
    setAslChoices(null);
    if (next === 'asl') {
      setMode('asl');
      loadAsl();
      return;
    }
    unloadAsl();
    setMode(next);
    setStatus(next === 'personal' ? 'Teach or repeat one of your own signs.' : 'Show a shortcut with one hand.');
  }

  function startTeaching() {
    const label = customName.trim();
    if (!active || !label || pending || teaching) return;
    if (customSigns.length >= MAX_SIGNS && !customSigns.some(s => s.label === label)) {
      setStatus('The library is full. Remove a sign or add an example to an existing one.');
      return;
    }
    changeMode('personal');
    setTeaching(label);
    setStatus('Show one movement, then lower your hands out of view for half a second.');
  }

  return (
    <section className="tv-motion tv-sign" aria-label="Hidden-hand sign to draft">
      <div>
        <h3><Hand size={17}/> Sign to draft <small>Private · On this device</small></h3>
        <p>Use gesture shortcuts, your own taught signs, or the local 250-sign ASL model. Each match stays private until you add it to the draft, review and confirm speech.</p>
        <p role="status">{reviewing ? 'Matching paused while you edit.' : full ? 'Draft full. Use or clear it to continue.' : status}</p>
        {active && <div className="tv-sign-actions">
          <button type="button" className="btn btn-ghost" disabled={pending || !!teaching}
            aria-pressed={mode === 'shortcuts'} onClick={()=>changeMode('shortcuts')}>Shortcuts</button>
          <button type="button" className="btn btn-ghost" disabled={pending || !!teaching}
            aria-pressed={mode === 'personal'} onClick={()=>changeMode('personal')}>My signs ({customSigns.length})</button>
          {onAslToggle && <button type="button" className="btn btn-ghost" disabled={pending || !!teaching || aslState === 'loading'}
            aria-pressed={mode === 'asl'} onClick={()=>changeMode('asl')}>ASL 250</button>}
        </div>}
        {personal && active && <p>Show one sign with one or both hands for up to 5 seconds. Lower your hands for half a second between signs. Taught letters join to spell words.</p>}
        {aslMode && active && <><p>GestureSign recognizes individual American Sign Language words on this device. Choose a suggestion or retry. Edit the English sentence before speaking.</p>
          {!!vocabulary.length && <details className="tv-sign-guide"><summary>Browse supported ASL words</summary>
            <p style={{maxHeight:160,overflow:'auto'}}>{vocabulary.join(' · ')}</p>
          </details>}</>}
        {aslMode && aslChoices && aslChoices.words.length > 0 && <div className="tv-sign-actions" aria-label="ASL top choices">
          <small>{aslChoices.uncertain ? 'Uncertain · choose carefully:' : 'Add word:'}</small>
          {aslChoices.words.map(word => <button key={word} type="button" className="btn btn-ghost"
            onClick={() => {
              setGlosses(prev => [...prev.slice(-(limit - 1)), word]);
              setLastEmitted(word);
              setAslChoices(null);
              setStatus('Word added. Sign the next word or edit the sentence.');
            }}>{word}</button>)}
          <button className="btn btn-ghost" type="button" onClick={()=>{setAslChoices(null);setCurrent('');setStatus('Try signing again.');}}>Retry sign</button>
        </div>}
        {(active || pending) && <div className="tv-sign-readout">
          {active && <div>Last match · <b>{current || '—'}</b></div>}
          <div>Sequence · {glosses.length ? glosses.map(g=>g===' '?'Space':g).join(' → ') : 'Empty'}</div>
          {pending && <label>Edit sign draft
            <textarea rows={2} maxLength={500} value={draft}
              onChange={e=>{capture.current.reset();setCapturing(false);setEdited(e.target.value);setLastEmitted(null);}}/>
          </label>}
        </div>}
        <details className="tv-sign-guide">
          <summary>{BUILTIN_SIGNS.length} gesture shortcuts and their meanings</summary>
          <p>These are MyTurn shortcuts. For your own vocabulary, teach one movement per word or phrase.</p>
          <ul>{BUILTIN_SIGNS.map(s=><li key={s.label}>
            <b>{s.label}</b> · {s.cue} → {s.defaultPhrase}
          </li>)}</ul>
        </details>
        {!!customSigns.length && <details className="tv-sign-guide"><summary>Manage my signs · {customSigns.length} in this session</summary>
          <p>Examples stay in memory while this panel is open. Up to {MAX_SIGNS} entries with the last {MAX_EXAMPLES} examples each.</p>
          <ul>{customSigns.map(s=><li key={s.label}>
            {s.label} ({s.samples.length}){' '}
            <button className="tv-link-btn" type="button" disabled={!!teaching || !active || pending}
              aria-label={'Select '+s.label+' for another example'} onClick={()=>setCustomName(s.label)}>Select to teach again</button>{' '}
            <button className="tv-link-btn" type="button" disabled={!!teaching} aria-label={'Forget '+s.label}
              onClick={()=>{capture.current.reset();setCapturing(false);setCustomSigns(prev=>prev.filter(x=>x!==s));}}>Forget</button>
          </li>)}</ul>
          <button type="button" className="btn btn-ghost" disabled={!!teaching}
            onClick={()=>{capture.current.reset();setCapturing(false);setCurrent('');setCustomSigns([]);setCustomName('');}}>
            <Trash2 size={15}/> Clear custom signs
          </button>
        </details>}
      </div>
      <div className="tv-sign-controls">
        <div className="tv-sign-actions">
          {!active ?
            <button type="button" className="btn btn-primary" onClick={()=>void startSigning()}>Start signing (hands stay hidden)</button> :
            <button type="button" className="btn btn-stop" onClick={()=>stop()}>Stop signing</button>}
          {pending && <>
            <button type="button" className="btn btn-primary" disabled={!draft.trim() || draft.length > 500}
              onClick={()=>{if (draft.trim()) {onUseDraft(draft.trim());clearQueue();}}}>Use draft</button>
            {reviewing ? <button type="button" className="btn btn-ghost" onClick={()=>setEdited(null)}>Restore matches</button> :
              <button type="button" className="btn btn-ghost" onClick={undo}>Undo last sign</button>}
            {personal && !reviewing && !full && glosses.at(-1)!==' ' && <button type="button" className="btn btn-ghost"
              onClick={()=>{setGlosses(prev=>[...prev,' ']);setLastEmitted(null);}}>Space</button>}
            <button type="button" className="btn btn-ghost" onClick={clearQueue}><RotateCcw size={15}/> Clear</button>
          </>}
        </div>
        {draft.length>500 && <p>Please shorten your draft to 500 characters.</p>}
        {lastEmitted && !reviewing && <div className="tv-sign-eval" aria-label="Session sign accuracy tracker">
          <span>Was <b>{lastEmitted}</b> right?</span>
          <button type="button" className="btn btn-ghost" aria-label={'Mark '+lastEmitted+' correct'}
            onClick={()=>{setEvalSummary(evalRef.current.record(lastEmitted,true));setLastEmitted(null);}}>
            <Check size={15}/> Correct
          </button>
          <button type="button" className="btn btn-ghost" aria-label={'Mark '+lastEmitted+' wrong'}
            onClick={()=>{setEvalSummary(evalRef.current.record(lastEmitted,false));undo();}}>
            <X size={15}/> Wrong · Remove
          </button>
        </div>}
        <div className="tv-sign-score"><small>
          Your ratings · <b>{evalSummary.display}</b>{' '}
          {evalSummary.total>0 && <button type="button" className="tv-link-btn"
            onClick={()=>{evalRef.current.reset();setEvalSummary(evalRef.current.summary());}}>Reset</button>}
        </small></div>
        {active && !pending && <div className="tv-sign-teach">
          <label htmlFor="custom-sign-name">Teach a word or phrase</label>
          <div className="tv-sign-teach-row">
            <input id="custom-sign-name" type="text" placeholder="e.g. I need a moment" maxLength={120}
              value={customName} disabled={!!teaching} onChange={e=>setCustomName(e.target.value)}/>
            {teaching ? <button type="button" className="btn btn-ghost" onClick={()=>{
              capture.current.reset();setCapturing(false);setTeaching(null);setStatus('Example discarded.');
            }}>Cancel example</button> :
              <button type="button" className="btn btn-ghost" disabled={!customName.trim()}
                onClick={startTeaching}><Plus size={15}/> Teach movement</button>}
          </div>
          <small>Only hand measurements are kept in memory. Use the same text to teach a variation.</small>
        </div>}
        {personal && capturing && <button type="button" className="btn btn-primary"
          onClick={()=>consume(capture.current.finish())}>{teaching ? 'Finish example' : 'Match movement'}</button>}
        {aslMode && aslCapturing && <button type="button" className="btn btn-primary"
          onClick={runAslMatch}>Match ASL sign</button>}
      </div>
    </section>
  );
}
