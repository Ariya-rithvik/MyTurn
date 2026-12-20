import LiveTrial from './LiveTrial.js';
import TavusStudio from './TavusStudio.js';
import { NeuralPortrait } from './NeuralPortrait.js';
import { VoiceReference } from './VoiceReference.js';
import {VoiceBank} from './VoiceBank.js';
import {
  clearClipsDb,
  loadSavedClips,
  readPersistPreference,
  writePersistPreference,
  type VoiceClipMeta,
} from './voiceBankStore.js';
import { VoiceBridgePanel } from './VoiceBridgePanel.js';
import { LocalInputLab } from './LocalInputLab.js';
import {
  createTurnId,
  resolveDelivery,
  type DeliveryDestination,
} from './deliveryContract.js';
import { encodeWavMono16, sendAudioToHub, stopHubAudio, type HubStatus } from './shorthandClient.js';
import {phraseKey,type AudioMotion,type MotionRef} from './speechMotion.js';
import type {Recording} from './offlineVoice.js';
import { PhotoAvatar,PhotoSetup,type Portrait } from './PhotoAvatar.js';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  Activity,
  Film,
  PanelsTopLeft,
  SlidersHorizontal,
  Square,
  MessageSquareText,
  Keyboard,
  Mic,
  MicOff,
  Radio,
  ScanFace,
  Sparkles,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  charToMouthPose,
  inferExpressionFromText,
  LIVE_EXPRESSIONS,
  type AvatarStyle,
  type LiveAvatarState,
  type LiveExpression,
  type Motion,
  type MouthPose,
  type MouthSignals,
  type Pose,
} from '@myturn/protocol';
import { AgentSwarmPanel } from './AgentSwarmPanel.js';
import {
  CueTracker,
  detectObservableCues,
  subtractBaselineSignals,
  type CueSnapshot,
  type VocalMetrics,
} from './cueAnalyzer.js';
import type { Focus } from './dashboard/contract.js';
import { Adjustments, Observation, type FaceFrame } from './FaceTools.js';
import {
  CalibrationSession,
  computeRegionComparison,
  defaultTuning,
  tunePose,
  type CalibrationProgress,
  type FaceRegion,
  type ReferenceFace,
} from './faceTuning.js';
import { useMeetingView } from './MeetingView.js';
import {
  AudioSampleBuffer,
  createAudioStreamAnalyzer,
  getLocalVoices,
  LiveTypingBuffer,
  speakWithVisemes,
  startMicListener,
  type MicController,
  type SpokenSegment,
} from './liveSpeech.js';
import { MouthPredictor, SUGGESTION_HOLD_MS, type MouthSuggestion } from './mouthPredictor.js';
import EyeBoard from './EyeBoard.js';
import { releaseVoice, speakOffline, unlockVoice } from './offlineVoice.js';
import PersonalSetup from './PersonalSetup.js';
import type { ExternalRigConfig } from './HumanAvatar.js';
import { VisionSchedule } from './visionSchedule.js';
import './mirror.css';
import './studio.css';
import './eyeBoard.css';

const HumanAvatar = lazy(() => import('./HumanAvatar.js'));

export function MirrorView({
  motion,
  photo=null,
  personal = null,
  onDraw,
  pose,
  live = null,
}: {
  motion?:MotionRef;
  photo?:Portrait|null;
  personal?: ExternalRigConfig | null;
  onDraw?: (()=>void) | undefined;
  pose: Pose | null;
  live?: LiveAvatarState | null;
}) {
  if(photo?.neural)return <NeuralPortrait motion={motion} photo={photo} pose={pose} live={live} onDraw={onDraw}/>;
  if(photo)return <PhotoAvatar motion={motion} photo={photo} pose={pose} live={live} onDraw={onDraw}/>;
  return (
    <Suspense fallback={<p role="status">Loading character…</p>}>
      <HumanAvatar key={personal?.url ?? 'standard'} externalRig={personal} pose={pose} live={live} onDraw={onDraw} />
    </Suspense>
  );
}

interface Props {
  turnId?: string | undefined;
  send?: ((frame: Motion) => boolean) | undefined;
  connected?: boolean;
  standalone?: boolean;
  reducedMotion?: boolean;
}

type Detection = {
  generation?: number;
  epoch?: number;
  frameTimeMs?: number;
  captureAtMs?: number;
  inferMs?: number;
  ready?: boolean;
  failed?: boolean;
  multiple?: boolean;
  pose: Pose | null;
  signals?: MouthSignals | null;
  points?: Float32Array;
};

const PHRASES = ['Yes', 'No', 'Thank you', 'One moment, please.', 'Could you repeat that?', 'I’d like to speak.'];
type Tool = 'Speak' | 'Bridge' | 'Face map' | 'Adjust';
const tools = [['Speak', MessageSquareText], ['Bridge', Radio], ['Face map', Activity], ['Adjust', SlidersHorizontal]] as const;
function clipClock(seconds: number) {
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2,'0');
}

const MOUTH_SIM_SAMPLES: Array<{ label: string; sequence: MouthPose[]; expression: LiveExpression }> = [
  { label: 'Mouth “hello”', sequence: ['open', 'wide', 'rounded', 'rest'], expression: 'smiling' },
  { label: 'Mouth “wow”', sequence: ['rounded', 'open', 'rounded', 'rest'], expression: 'surprised' },
  { label: 'Mouth “cheers”', sequence: ['rounded', 'wide', 'rounded', 'wide', 'rest'], expression: 'smiling' },
  { label: 'Mouth “thank you”', sequence: ['teeth', 'open', 'wide', 'rounded', 'rest'], expression: 'smiling' },
];

export default function Mirror({
  turnId,
  send,
  connected = true,
  standalone = false,
  reducedMotion = false,
}: Props) {
  const effectiveReducedMotion = reducedMotion
    || (typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches));
  const [trial,setTrial]=useState(()=>standalone&&new URLSearchParams(window.location.search).get('trial')==='1');
  const [tavusOpen,setTavusOpen]=useState(()=>standalone && new URLSearchParams(window.location.search).get('tavus')==='1');
  const [expanded, setExpanded] = useState(standalone);
  const [status, setStatus] = useState<'idle' | 'starting' | 'searching' | 'multiple' | 'tracking'>('idle');
  const [error, setError] = useState('');
  const [style, setStyle] = useState<AvatarStyle>('studio');
  const [reference,setReference]=useState<Float32Array|null>(null);
  const [bank,setBank]=useState(new Map<string,Recording>());
  const [bankMeta,setBankMeta]=useState(new Map<string,VoiceClipMeta>());
  const [persistClips,setPersistClips]=useState<boolean>(()=>standalone&&readPersistPreference());
  const [hubStatus,setHubStatus]=useState<HubStatus|null>(null);
  const [callArmed,setCallArmed]=useState(false);
  const activeCallTurnId=useRef<string|null>(null);
  const privateMotion=useRef<AudioMotion|null>(null);
  const publicMotion=useRef<AudioMotion|null>(null);
  const [photo,setPhoto]=useState<Portrait|null>(null);
  const [model, setModel] = useState<string|null>(null);
  const personal = useMemo<ExternalRigConfig|null>(()=>model && style==='studio' ? {
    url:model, license:{ modification:true, redistribution:true, meetingUse:true,
      textureRightsVerified:true, attribution:'Personal model confirmed by speaker' }
  } : null,[model,style]);
  const [access,setAccess]=useState(false);
  const [tamil,setTamil]=useState(()=>new URLSearchParams(window.location.search).get('lang')==='ta');
  const [voiceError,setVoiceError]=useState('');
  const [tool, setTool] = useState<Tool>('Speak');
  const [focus, setFocus] = useState<Focus>('auto');
  const focusRef = useRef<Focus>('auto');
  focusRef.current = focus;
  const [frame, setFrame] = useState<(FaceFrame & { captureAtMs: number | undefined; epoch: number }) | null>(null);
  const frameRef = useRef<FaceFrame | null>(null);
  frameRef.current = frame;
  const [tuning, setTuning] = useState(defaultTuning);
  const tuningRef = useRef(tuning);
  tuningRef.current = tuning;
  const [rest, setRest] = useState<ReferenceFace | null>(null);
  const restRef = useRef<ReferenceFace | null>(null);
  restRef.current = rest;
  const [noiseByRegion, setNoiseByRegion] = useState<Partial<Record<FaceRegion, number>> | null>(null);
  const [calibrating, setCalibrating] = useState(false);
  const calibrationRef = useRef(new CalibrationSession());
  const [calibrationProgress, setCalibrationProgress] = useState<CalibrationProgress>(() =>
    calibrationRef.current.status(),
  );
  const meeting = useMeetingView(style);
  const [voiceURI, setVoiceURI] = useState(standalone?'neural':'');
  const [rate, setRate] = useState(1);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  useEffect(() => {
    const refresh = () => setVoices(getLocalVoices());
    const synth = window.speechSynthesis;
    synth?.addEventListener?.('voiceschanged', refresh);
    // Subscribe first. Chrome can deliver its initial list before the first paint,
    // and some devices populate it asynchronously without a change event.
    refresh();
    const pending = [350, 1500, 4000].map(ms => window.setTimeout(refresh, ms));
    return () => {
      pending.forEach(id => window.clearTimeout(id));
      synth?.removeEventListener?.('voiceschanged', refresh);
    };
  }, [expanded]);
  const [sharing, setSharing] = useState(false);
  const [showCamera, setShowCamera] = useState(false);

  // Unified Keyboard Type & Speak + Mic Listen + Mouth Prediction state
  const [liveText, setLiveText] = useState('');
  const draftRef = useRef(liveText);
  draftRef.current = liveText;
  const [autoSpeakTyped, setAutoSpeakTyped] = useState(false);
  const [localVoiceOn, setLocalVoiceOn] = useState(true);
  const [selectedExpression, setSelectedExpression] = useState<LiveExpression | 'auto'>('auto');
  const pose = useMemo(
    () => (frame ? tunePose(frame.pose, tuning, rest, selectedExpression === 'neutral', noiseByRegion) : null),
    [frame, tuning, rest, selectedExpression, noiseByRegion],
  );
  const comparison = useMemo(
    () => computeRegionComparison(frame?.pose ?? null, rest, tuning, selectedExpression === 'neutral', noiseByRegion),
    [frame, rest, tuning, selectedExpression, noiseByRegion],
  );
  const [speechMouthPose, setSpeechMouthPose] = useState<MouthPose>('rest');
  const [typingPreviewPose, setTypingPreviewPose] = useState<MouthPose>('rest');
  const [isSpeaking, setIsSpeaking] = useState(false);
  const spokenExpression = useRef<LiveExpression>('neutral');
  const sharedCaption = useRef('');

  // Microphone listening state
  const [listening, setListening] = useState(false);
  const [micPending, setMicPending] = useState(false);
  const [transcribe, setTranscribe] = useState(false);
  const micRequest = useRef<AbortController | null>(null);
  const [micSupportedStt, setMicSupportedStt] = useState(true);
  const [micPose, setMicPose] = useState<MouthPose>('rest');
  const [micLevel, setMicLevel] = useState(0);
  const [micInterim, setMicInterim] = useState('');
  const [vocalMetrics, setVocalMetrics] = useState<VocalMetrics | null>(null);
  const vocalRef = useRef<VocalMetrics | null>(null);
  vocalRef.current = vocalMetrics;

  // Observable cues & local video clip state
  const cueTrackerRef = useRef(new CueTracker());
  const [cueSnapshot, setCueSnapshot] = useState<CueSnapshot>({
    activeCues: [],
    blinkRatePerMin: 0,
    log: [],
    activeRegion: null,
    motionLevel: null,
    history: [],
  });
  const [clipActive, setClipActive] = useState(false);
  const [clipMuted, setClipMuted] = useState(true);
  const [clipPlaying, setClipPlaying] = useState(false);
  const [clipTime, setClipTime] = useState(0);
  const [clipDuration, setClipDuration] = useState(0);
  const [clipRate, setClipRate] = useState(1);
  const clipCapture = useRef<MediaStream | null>(null);
  const clipUrlRef = useRef<string | null>(null);
  const clipInputRef = useRef<HTMLInputElement>(null);
  const clipVideoRef = useRef<HTMLVideoElement>(null);
  const clipAudioStopRef = useRef<(() => void) | null>(null);
  const clipAudioCtxRef = useRef<AudioContext | null>(null);
  const audioBufferRef = useRef(new AudioSampleBuffer());
  const loopEpoch = useRef(0);
  const lastClipTimeRef = useRef(-1);
  const mirrorRootRef = useRef<HTMLElement>(null);
  const perfRef = useRef<{ lastFrameMs: number; intervals: number[]; latencies: number[] }>({
    lastFrameMs: 0,
    intervals: [],
    latencies: [],
  });

  // Count each captured frame only after its pose has reached WebGL.
  // This measures submission, not the physical display's scan-out time.
  const lastCapture = useRef(-1);
  function measuredDraw() {
    const captureAtMs = frame?.captureAtMs;
    // A newer result may be waiting for React while this pose reaches WebGL.
    // Exclude stale streams and seeks without dropping this rendered frame.
    if (captureAtMs === undefined || captureAtMs <= lastCapture.current || frame?.epoch !== loopEpoch.current) return;
    lastCapture.current = captureAtMs;
    const renderedAt = performance.now();
    const perf = perfRef.current;
    const latency = Math.max(0, renderedAt - captureAtMs);
    if (perf.lastFrameMs > 0) {
      const dt = renderedAt - perf.lastFrameMs;
      if (dt > 0 && dt < 2000) perf.intervals.push(dt);
      if (perf.intervals.length > 120) perf.intervals.shift();
    }
    perf.lastFrameMs = renderedAt;
    perf.latencies.push(latency);
    if (perf.latencies.length > 120) perf.latencies.shift();
    const root = mirrorRootRef.current;
    if (root && perf.intervals.length >= 5) {
      const avgDt = perf.intervals.reduce((a, b) => a + b, 0) / perf.intervals.length;
      const sortedLat = [...perf.latencies].sort((a, b) => a - b);
      const medLat = sortedLat[Math.floor(sortedLat.length / 2)] ?? latency;
      root.dataset.perfFps = (1000 / Math.max(1, avgDt)).toFixed(1);
      root.dataset.perfMedianLatencyMs = Math.round(medLat).toString();
    }
  }

  // Mouth-movement prediction state
  const [camMouthPose, setCamMouthPose] = useState<MouthPose>('rest');
  const [camExpression, setCamExpression] = useState<LiveExpression>('neutral');
  const [mouthSequence, setMouthSequence] = useState<MouthPose[]>([]);
  const [predictions, setPredictions] = useState<MouthSuggestion[]>([]);
  const [showAgents200, setShowAgents200] = useState(false);

  const video = useRef<HTMLVideoElement>(null);
  const generation = useRef(0);
  const worker = useRef<Worker | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const deadline = useRef<number | undefined>(undefined);
  const micRef = useRef<MicController | null>(null);
  const stopSpeechRef = useRef<(() => void) | null>(null);
  // Closing the popup from its own title bar should also end a playing line.
  const windowWasOpen = useRef(false);
  useEffect(() => {
    if (windowWasOpen.current && !meeting.active) stopSpeechRef.current?.();
    windowWasOpen.current = meeting.active;
  }, [meeting.active]);
  const previewTimerRef = useRef<number | undefined>(undefined);
  const simTimersRef = useRef<number[]>([]);
  const [predictor] = useState(() => new MouthPredictor());
  const typingBufferRef = useRef(new LiveTypingBuffer());

  const sender = useRef(send);
  sender.current = send;
  const broadcast = useRef<string | null>(null);
  const counter = useRef(Date.now());
  const lastSent = useRef(0);

  // The camera provides continuous facial controls. A guessed word, keyboard
  // draft or microphone estimate must not replace those with discrete poses.
  const speakingLine = isSpeaking;
  const micActive = !pose && listening && micPose !== 'rest';
  const currentMouthPose: MouthPose = speakingLine ? speechMouthPose
    : pose ? 'rest'
    : typingPreviewPose !== 'rest' ? typingPreviewPose
    : micActive ? micPose : camMouthPose;
  const currentExpression: LiveExpression = selectedExpression !== 'auto' ? selectedExpression
    : speakingLine ? (pose?.details ? 'neutral' : spokenExpression.current)
    : pose ? 'neutral'
    : inferExpressionFromText(liveText || micInterim, micActive ? 'speaking' : camExpression);

  const liveState: LiveAvatarState = {
    style,
    mouthPose: currentMouthPose,
    expression: currentExpression,
    inputSource: pose ? (speakingLine ? 'hybrid' : 'camera') : micActive && !speakingLine ? 'mic' : 'keyboard',
    speaking: speakingLine || currentMouthPose !== 'rest',
  };

  // Build outgoing frames from motion only. Drafts, transcripts, preview speech
  // and mouth guesses must never hitch a ride on a camera frame or heartbeat.
  const sharedState = useRef<LiveAvatarState>({ mouthPose: 'rest', expression: 'neutral' });
  sharedState.current = {
    style,
    mouthPose: micActive ? micPose : 'rest',
    expression: selectedExpression !== 'auto' ? selectedExpression
      : !pose && sharedCaption.current ? inferExpressionFromText(sharedCaption.current, 'neutral') : 'neutral',
    inputSource: micActive ? 'mic' : pose ? 'camera' : 'keyboard',
    speaking: micActive,
  };

  const transmit = useCallback(
    (value: Pose | null, livePayload?: LiveAvatarState) => {
      const turn = broadcast.current;
      if (!turn) return;
      const frame: Motion = livePayload
        ? { type: 'MOTION', turnId: turn, seq: ++counter.current, pose: value, live: {
            ...livePayload,
            ...(sharedCaption.current ? { text: sharedCaption.current } : {}),
          } }
        : { type: 'MOTION', turnId: turn, seq: ++counter.current, pose: value };
      const ok = sender.current?.(frame);
      if (!ok) {
        broadcast.current = null;
        sharedCaption.current = '';
        setSharing(false);
        setError('Stage connection unavailable. Preview stays private.');
      }
    },
    [],
  );

  const speakSegment = useCallback(
    (segment: SpokenSegment, requestedDestination: DeliveryDestination | boolean = 'private') => {
      // Map legacy boolean (toMeeting) cleanly without ever promoting to virtualMic.
      const desired: DeliveryDestination =
        typeof requestedDestination === 'boolean'
          ? (requestedDestination ? 'presentation' : 'private')
          : requestedDestination;
      const decision = resolveDelivery(
        desired === 'virtualMic' ? 'call-send' : desired === 'presentation' ? 'present' : 'preview',
        {
          callArmed,
          confirmed: desired !== 'private',
          presentationOpen: meeting.active,
        },
      );
      const destination = decision.destination;
      const isPresentation = destination === 'presentation';
      const isVirtualMic = destination === 'virtualMic' && Boolean(hubStatus?.virtualMicDevice);

      stopSpeechRef.current?.();
      window.clearTimeout(previewTimerRef.current);
      setTypingPreviewPose('rest');
      spokenExpression.current = inferExpressionFromText(segment.spokenWord, 'neutral');
      meeting.setSpeaking(false);
      // Never leak private drafts or rehearsals into the presentation caption or public motion ref.
      if (isPresentation) meeting.setLine(segment.spokenWord);
      setIsSpeaking(true);
      setVoiceError('');
      const turnId = isVirtualMic ? createTurnId() : '';
      activeCallTurnId.current = turnId || null;
      const targetMotion = destination === 'private' ? privateMotion : publicMotion;
      if (destination === 'private') publicMotion.current = null;
      const recording = bank.get(phraseKey(segment.spokenWord));
      const useTamil = /[\u0B80-\u0BFF]/.test(segment.spokenWord) || (access && tamil && !/[A-Za-z]/.test(segment.spokenWord));
      if (standalone && localVoiceOn && (recording || voiceURI === 'neural' || useTamil || (access && !voices.length))) {
        stopSpeechRef.current = speakOffline(segment.spokenWord, useTamil ? 'ta' : voiceURI === 'neural' ? 'neural' : 'en-us', rate, {
          recording,
          motion: targetMotion,
          reference: useTamil || recording ? null : reference,
          // Strictly forbid sending private previews or presentation rehearsals to virtualMic.
          onAudioChunk: isVirtualMic
            ? (samples, sampleRate, clauseIndex, isFinal) => {
                void sendAudioToHub(encodeWavMono16(samples, sampleRate), {
                  destination: 'virtualMic',
                  confirmed: true,
                  turnId,
                  clauseIndex,
                  isFinal,
                });
              }
            : undefined,
          suppressLocalAudio: isVirtualMic,
          start: () => meeting.setSpeaking(isPresentation),
          pose: setSpeechMouthPose,
          finish: (failed) => {
            if (activeCallTurnId.current === turnId) activeCallTurnId.current = null;
            setIsSpeaking(false);
            meeting.setSpeaking(false);
            setSpeechMouthPose('rest');
            if (failed) setVoiceError(tamil ? 'ஒலி இயங்கவில்லை. மீண்டும் முயலவும்.' : 'Speech unavailable. Check device audio and try again.');
          },
        });
        return;
      }
      stopSpeechRef.current = speakWithVisemes(segment.spokenWord, {
        voiceURI,
        rate,
        muteAudio: !localVoiceOn || (isPresentation && !voices.length),
        onStart: () => meeting.setSpeaking(isPresentation),
        onPose: (p, active) => {
          setSpeechMouthPose(p);
          setIsSpeaking(active);
        },
        onEnd: () => {
          meeting.setSpeaking(false);
          setIsSpeaking(false);
          setSpeechMouthPose('rest');
        },
      });
    },
    [reference, bank, access, tamil, standalone, localVoiceOn, voices.length, rate, voiceURI, meeting.setLine, meeting.setSpeaking, meeting.active, callArmed, hubStatus?.virtualMicDevice],
  );

  function stopPreview() {
    const prevTurn = activeCallTurnId.current;
    activeCallTurnId.current = null;
    stopSpeechRef.current?.();
    stopSpeechRef.current = null;
    window.clearTimeout(previewTimerRef.current);
    privateMotion.current = null;
    publicMotion.current = null;
    setTypingPreviewPose('rest');
    meeting.setSpeaking(false);
    setSpeechMouthPose('rest');
    setIsSpeaking(false);
    if (prevTurn) void stopHubAudio(undefined, prevTurn);
  }

  function choosePhrase(phrase: string) {
    stopPreview();
    typingBufferRef.current.reset();
    typingBufferRef.current.flush(phrase, selectedExpression);
    setLiveText(phrase);
  }

  const clearSuggestions = useCallback(() => {
    simTimersRef.current.forEach((id) => window.clearTimeout(id));
    simTimersRef.current = [];
    predictor.reset();
    setCamMouthPose('rest');
    setCamExpression('neutral');
    setMouthSequence([]);
    setPredictions([]);
  }, [predictor]);

  const clearCalibration = useCallback(() => {
    calibrationRef.current.reset();
    restRef.current = null;
    setCalibrationProgress(calibrationRef.current.status());
    setCalibrating(false);
    setRest(null);
    setNoiseByRegion(null);
  }, []);

  const resetStreamSyncState = useCallback((clearAudio = true) => {
    loopEpoch.current += 1;
    lastClipTimeRef.current = -1;
    frameRef.current = null;
    setFrame(null);
    perfRef.current = { lastFrameMs: 0, intervals: [], latencies: [] };
    if (mirrorRootRef.current) {
      delete mirrorRootRef.current.dataset.perfFps;
      delete mirrorRootRef.current.dataset.perfMedianLatencyMs;
    }
    if (clearAudio) {
      audioBufferRef.current.clear();
      if (clipUrlRef.current || !micRef.current) {
        vocalRef.current = null;
        setVocalMetrics(null);
      }
    }
    cueTrackerRef.current.reset();
    clearSuggestions();
    setCueSnapshot({
      activeCues: [],
      blinkRatePerMin: 0,
      log: [],
      activeRegion: null,
      motionLevel: null,
      history: [],
    });
  }, [clearSuggestions]);

  const handleFocusChange = useCallback((nextFocus: Focus) => {
    setFocus(nextFocus);
    focusRef.current = nextFocus;
    setCueSnapshot((prev) => ({
      ...prev,
      activeRegion: nextFocus === 'off'
        ? null
        : nextFocus === 'auto'
          ? (frameRef.current ? prev.activeRegion ?? null : null)
          : (frameRef.current ? nextFocus : null),
    }));
  }, []);

  function sendLineToStage() {
    if (!sharing || broadcast.current !== turnId || !connected) return;
    const line = typingBufferRef.current.flush(liveText, selectedExpression, true);
    if (!line) return;
    stopSpeechRef.current?.();
    sharedCaption.current = line.spokenWord;
    if (!pose) sharedState.current.expression = line.expression;
    transmit(pose, {
      ...sharedState.current,
      mouthPose: charToMouthPose(line.spokenWord[0] ?? 'a'),
      expression: line.expression,
      inputSource: pose ? 'hybrid' : 'keyboard',
      spokenWord: line.spokenWord,
      utteranceId: line.utteranceId,
      speaking: true,
    });
    lastSent.current = performance.now();
  }

  const stopMic = useCallback(() => {
    micRequest.current?.abort();
    micRequest.current = null;
    setMicPending(false);
    micRef.current?.stop();
    micRef.current = null;
    setListening(false);
    setMicPose('rest');
    setMicLevel(0);
    setMicInterim('');
    if (!clipUrlRef.current) {
      audioBufferRef.current.clear();
      vocalRef.current = null;
      setVocalMetrics(null);
      // The camera owns the dashboard clock while tracking. An extra audio
      // update here could postdate the next in-flight frame and erase history.
      if (!worker.current && !stream.current) resetStreamSyncState(false);
    }
  }, [resetStreamSyncState]);

  const stopClipAudio = useCallback(() => {
    clipAudioStopRef.current?.();
    clipAudioStopRef.current = null;
    clipCapture.current?.getTracks().forEach(track => track.stop());
    clipCapture.current = null;
    if (clipAudioCtxRef.current) {
      void clipAudioCtxRef.current.close().catch(() => {});
      clipAudioCtxRef.current = null;
    }
  }, []);

  const stopClipVideo = useCallback(() => {
    stopClipAudio();
    const el = clipVideoRef.current;
    if (el && clipUrlRef.current) {
      try { el.pause(); } catch { /* ignore */ }
      el.removeAttribute('src');
      el.load();
    }
    if (clipUrlRef.current) {
      URL.revokeObjectURL(clipUrlRef.current);
      clipUrlRef.current = null;
    }
    setClipActive(false);
    setClipPlaying(false);
    setClipMuted(true);
    setClipTime(0);
    setClipDuration(0);
    setClipRate(1);
  }, [stopClipAudio]);

  const stopSharing = useCallback(() => {
    transmit(null);
    broadcast.current = null;
    sharedCaption.current = '';
    setSharing(false);
  }, [transmit]);

  const stopCamera = useCallback(() => {
    generation.current++;
    window.clearTimeout(timer.current);
    window.clearTimeout(deadline.current);
    worker.current?.terminate();
    worker.current = null;
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    if (video.current) video.current.srcObject = null;
    stopClipVideo();
    setStatus('idle');
    resetStreamSyncState();
    clearCalibration();
    setShowCamera(false);
  }, [clearCalibration, resetStreamSyncState, stopClipVideo]);

  const stopAll = useCallback(() => {
    meeting.close();
    stopSharing();
    stopCamera();
    stopMic();
    stopSpeechRef.current?.();
    stopSpeechRef.current = null;
    typingBufferRef.current.reset();
    setLiveText('');
    setPhoto(null);
    setReference(null);
    setBank(new Map());
    setBankMeta(new Map());
    setModel(null);
    setAccess(false);
    if(standalone)releaseVoice();
    setAutoSpeakTyped(false);
    setSelectedExpression('auto');
    setShowAgents200(false);
    setTranscribe(false);
    window.clearTimeout(previewTimerRef.current);
    setIsSpeaking(false);
    setSpeechMouthPose('rest');
    setTypingPreviewPose('rest');
  }, [stopCamera, stopMic, stopSharing, meeting.close, standalone]);

  const stopCameraAndShare = useCallback(() => {
    stopCamera();
    stopSharing();
  }, [stopCamera, stopSharing]);

  const previousTurn = useRef(turnId);
  useEffect(() => {
    if ((previousTurn.current && turnId !== previousTurn.current) || !connected) {
      stopAll();
    }
    previousTurn.current = turnId;
  }, [turnId, connected, stopAll]);

  useEffect(() => {
    const onHide = () => {
      if (!document.hidden) return;
      // In standalone Studio / Call Bridge mode, switching to Zoom/Meet/Teams
      // MUST NOT wipe drafts, recordings, portrait, or the avatar window.
      if (standalone) return;
      stopSharing();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', stopAll);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', stopAll);
      stopAll();
    };
  }, [standalone, stopAll, stopSharing]);

  // Restore opt-in persisted Voice Bank clips from IndexedDB on load.
  useEffect(() => {
    if (!standalone || !persistClips) return;
    let active = true;
    void loadSavedClips().then((rows) => {
      if (!active || !rows.length) return;
      const nextBank = new Map<string, Recording>();
      const nextMeta = new Map<string, VoiceClipMeta>();
      for (const row of rows) {
        nextBank.set(row.key, row.recording);
        const { recording: _rec, ...meta } = row;
        nextMeta.set(row.key, meta);
      }
      setBank(nextBank);
      setBankMeta(nextMeta);
    });
    return () => { active = false; };
  }, [standalone, persistClips]);

  // Instant Alt+1..Alt+9 Voice Bank playback + Electron global IPC hotkeys (deduplicated).
  const lastHotkeyAt = useRef<{ slot: number; ts: number }>({ slot: 0, ts: 0 });
  const triggerVoiceBankSlot = useCallback(
    (slot: number) => {
      const now = performance.now();
      if (lastHotkeyAt.current.slot === slot && now - lastHotkeyAt.current.ts < 180) return;
      lastHotkeyAt.current = { slot, ts: now };
      const match = Array.from(bankMeta.values()).find((m) => m.hotkey === slot);
      if (!match || !bank.has(match.key)) return;
      choosePhrase(match.key);
      const seg = typingBufferRef.current.flush(match.key, selectedExpression, true);
      if (!seg) return;
      // Only send to virtualMic when explicitly armed; otherwise rehearse privately.
      const destination: DeliveryDestination = callArmed ? 'virtualMic' : meeting.active ? 'presentation' : 'private';
      speakSegment(seg, destination);
    },
    [bank, bankMeta, callArmed, meeting.active, selectedExpression, speakSegment],
  );

  useEffect(() => {
    if (!standalone || tavusOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat) return;
      const digit = Number(e.key);
      if (!Number.isInteger(digit) || digit < 1 || digit > 9) return;
      e.preventDefault();
      triggerVoiceBankSlot(digit);
    };
    window.addEventListener('keydown', onKeyDown);
    const desktop = (window as unknown as {
      myturnDesktop?: {
        onHotkey?: (cb: (payload: { type: string; slot?: number }) => void) => () => void;
      };
    }).myturnDesktop;
    const unsubDesktop = desktop?.onHotkey?.((payload) => {
      if (payload.type === 'voice-bank' && payload.slot) {
        triggerVoiceBankSlot(payload.slot);
      } else if (payload.type === 'vsr-toggle') {
        setTool('Bridge');
      }
    });
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      unsubDesktop?.();
    };
  }, [standalone, triggerVoiceBankSlot, tavusOpen]);

  // Stream live updates & keepalive heartbeat while sharing on stage
  const poseRef = useRef(pose);
  poseRef.current = pose;

  useEffect(() => {
    if (!sharing || !broadcast.current) return;
    const sendLatest = () => {
      if (!broadcast.current) return;
      transmit(poseRef.current, sharedState.current);
      lastSent.current = performance.now();
    };
    // Also send the last update of a burst, e.g. closing the mouth after
    // a syllable. Otherwise it could be stranded until the heartbeat.
    const remaining = 60 - (performance.now() - lastSent.current);
    if (remaining <= 0) {
      sendLatest();
      return;
    }
    const id = window.setTimeout(sendLatest, remaining);
    return () => window.clearTimeout(id);
  }, [pose, selectedExpression, micPose, style, sharing, transmit]);

  useEffect(() => {
    if (!sharing) return;
    const heartbeat = window.setInterval(() => {
      if (!broadcast.current || performance.now() - lastSent.current < 360) return;
      transmit(poseRef.current, sharedState.current);
      lastSent.current = performance.now();
    }, 510);
    return () => window.clearInterval(heartbeat);
  }, [sharing, transmit]);

  function runVisionLoop(target: HTMLVideoElement, id: number, fail: (reason: string) => void) {
    if (id !== generation.current) return;
    const fromFile = target === clipVideoRef.current;
    const engine = new Worker(fromFile ? '/vision/tracker.js' : '/vision/tracker.js?camera');
    worker.current = engine;
    const failedModel = () => fail('Tracking could not start. Check your connection and try again.');
    deadline.current = window.setTimeout(failedModel, 30000);
    engine.onerror = failedModel;
    lastClipTimeRef.current = -1;
    let started = 0;
    const schedule = new VisionSchedule();

    const capture = async () => {
      if (id !== generation.current) return;
      // Never mark a seek position as processed before the decoder has a
      // frame. A paused clip gets exactly one fresh inference after seeking.
      if (fromFile && target.seeking) {
        schedule.invalidateHands();
        window.clearTimeout(deadline.current);
        timer.current = window.setTimeout(capture, 16);
        return;
      }
      if (fromFile && target.currentTime < lastClipTimeRef.current) {
        resetStreamSyncState(true);
      }
      if (fromFile && target.paused && lastClipTimeRef.current === target.currentTime) {
        schedule.invalidateHands();
        window.clearTimeout(deadline.current);
        timer.current = window.setTimeout(capture, 60);
        return;
      }
      if (target.readyState < 2 || lastClipTimeRef.current === target.currentTime) {
        timer.current = window.setTimeout(capture, target.readyState < 2 ? 24 : 8);
        return;
      }
      const sourceTime = target.currentTime;
      const frameEpoch = loopEpoch.current;
      const captureAtMs = performance.now();
      const frameTimeMs = fromFile ? sourceTime * 1000 : captureAtMs;
      const handMode = schedule.selectHands(tuningRef.current.hands, fromFile && target.paused,
        { epoch: frameEpoch, frameTimeMs, captureAtMs });
      window.clearTimeout(deadline.current);
      deadline.current = window.setTimeout(() => fail('Tracking stopped. Restart tracking.'), 6000);
      started = captureAtMs;
      try {
        const vw = Math.max(2, target.videoWidth || 640);
        const vh = Math.max(2, target.videoHeight || 480);
        const scale = Math.min(1, schedule.maxEdge / Math.max(vw, vh));
        const inferW = Math.max(2, Math.round(vw * scale));
        const inferH = Math.max(2, Math.round(vh * scale));
        let bitmap: ImageBitmap;
        if (scale === 1) bitmap = await createImageBitmap(target);
        else {
          try {
            bitmap = await createImageBitmap(target, { resizeWidth: inferW, resizeHeight: inferH, resizeQuality: 'medium' });
          } catch {
            if (id !== generation.current) return;
            bitmap = await createImageBitmap(target);
          }
        }
        if (id !== generation.current || frameEpoch !== loopEpoch.current || (fromFile && target.seeking)) {
          bitmap.close();
          if (id === generation.current) timer.current = window.setTimeout(capture, 16);
          return;
        }
        lastClipTimeRef.current = sourceTime;
        engine.postMessage(
          { frame: bitmap, generation: id, epoch: frameEpoch, frameTimeMs, captureAtMs, handMode },
          [bitmap],
        );
      } catch {
        if (id !== generation.current) return;
        if (frameEpoch !== loopEpoch.current || (fromFile && target.seeking)) {
          timer.current = window.setTimeout(capture, 16);
        } else fail('Video frame unavailable. Restart tracking.');
      }
    };

    engine.onmessage = ({ data }: MessageEvent<Detection>) => {
      if (id !== generation.current) return;
      if (data.generation !== undefined && data.generation !== generation.current) return;
      window.clearTimeout(deadline.current);
      if (data.epoch !== undefined && (data.epoch !== loopEpoch.current || (fromFile && target.seeking))) {
        timer.current = window.setTimeout(capture, 16);
        return;
      }
      if (data.failed) return failedModel();
      deadline.current = window.setTimeout(() => fail('Tracking stopped. Restart tracking.'), 6000);
      if (data.ready) {
        setStatus('searching');
        if (fromFile) {
          void target.play().catch(() => fail('Unable to play this clip. Try a different video.'));
        }
        void capture();
        return;
      }
      const captureAtMs = data.captureAtMs;
      if (typeof captureAtMs === 'number') {
        if (fromFile && target.paused) schedule.invalidateHands();
        else schedule.complete(performance.now() - captureAtMs, data.inferMs, !!data.pose && tuningRef.current.hands);
      }

      const pausedStill = fromFile && target.paused && !frameRef.current;
      const nextFrame = data.pose ? {
        captureAtMs,
        epoch: loopEpoch.current,
        pose: data.pose,
        points: data.points,
        aspect: target.videoWidth / Math.max(1, target.videoHeight),
      } : null;
      frameRef.current = nextFrame;
      setFrame(nextFrame);
      setStatus(data.multiple ? 'multiple' : data.pose ? 'tracking' : 'searching');

      if (pausedStill) {
        // Inspect a scrubbed frame without adding events, elapsed time or
        // predictions to the new timeline until playback resumes.
        const pinned = focusRef.current;
        setCueSnapshot((previous) => ({
          ...previous,
          activeCues: detectObservableCues(data.pose, restRef.current),
          activeRegion: data.pose && pinned !== 'auto' && pinned !== 'off' ? pinned : null,
        }));
        window.clearTimeout(deadline.current);
        timer.current = window.setTimeout(capture, 60);
        return;
      }

      const frameClockMs = data.frameTimeMs ?? (fromFile ? target.currentTime * 1000 : performance.now());
      const clockOriginMs = fromFile ? 0 : undefined;
      const hasAudioSource = Boolean(clipAudioStopRef.current || micRef.current);
      const pairedAudio = hasAudioSource ? audioBufferRef.current.nearest(frameClockMs, 100) : null;
      const frameVocal = pairedAudio?.vocal ?? null;
      if (fromFile || micRef.current) {
        vocalRef.current = frameVocal;
        setVocalMetrics(frameVocal);
      } else if (vocalRef.current !== null) {
        vocalRef.current = null;
        setVocalMetrics(null);
      }

      const calPhase = calibrationRef.current.status().phase;
      if (calPhase === 'rest' || calPhase === 'express') {
        const nextCal = data.pose
          ? calibrationRef.current.push(
              data.pose.details
                ? { face: data.pose.face, details: data.pose.details }
                : { face: data.pose.face },
              frameClockMs,
            )
          : calibrationRef.current.push(null, frameClockMs);
        setCalibrationProgress(nextCal);
        if (nextCal.phase === 'done' && nextCal.result) {
          setRest(nextCal.result.rest);
          setNoiseByRegion(nextCal.result.noiseByRegion);
          setTuning(nextCal.result.tuning);
          setCalibrating(false);
        } else if (nextCal.phase === 'failed') {
          setCalibrating(false);
        }
      }

      if (data.pose) {
        const activeRest = restRef.current;
        const tunedSignals = data.signals ? subtractBaselineSignals(data.signals, activeRest) : null;
        const pred = predictor.updateFromSignals(tunedSignals, data.pose.face, frameClockMs);
        setCamMouthPose(pred.mouthPose);
        setCamExpression(pred.expression);
        setMouthSequence(pred.sequence);
        setPredictions(pred.predictions);
        setCueSnapshot(
          cueTrackerRef.current.update(data.pose, activeRest, frameVocal, frameClockMs, focusRef.current, clockOriginMs),
        );

      } else {
        stopSharing();
        if (data.multiple) {
          clearCalibration();
          cueTrackerRef.current.reset();
          meeting.close();
        }
        setCueSnapshot(
          cueTrackerRef.current.update(null, null, frameVocal, frameClockMs, focusRef.current, clockOriginMs),
        );
        clearSuggestions();
      }
      const delay = Math.max(0, 33 - (performance.now() - started));
      if (delay <= 4) {
        queueMicrotask(() => {
          if (id === generation.current) void capture();
        });
      } else {
        timer.current = window.setTimeout(capture, delay);
      }
    };
  }

  async function startCamera() {
    if (!navigator.mediaDevices?.getUserMedia || !window.isSecureContext) {
      setError('Camera access needs HTTPS or localhost. On a phone, open a secure invite.');
      return;
    }
    stopCamera();
    stopSharing();
    if (standalone && !meeting.active&&!trial) setTool('Face map');
    const id = ++generation.current;
    setError('');
    setStatus('starting');
    const fail = (reason: string) => {
      if (id !== generation.current) return;
      stopCameraAndShare();
      setError(reason);
    };
    try {
      const media = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: 'user', width: { ideal: trial?1280:640 }, height: { ideal: trial?720:480 }, frameRate: { ideal: 24 } },
      });
      if (id !== generation.current || !video.current) {
        media.getTracks().forEach((track) => track.stop());
        return;
      }
      stream.current = media;
      const target = video.current;
      target.srcObject = media;
      media.getVideoTracks()[0]!.onended = () => fail('Camera disconnected. Check your camera and try again.');
      await target.play();
      if (id !== generation.current) return;
      runVisionLoop(target, id, fail);
    } catch (reason) {
      fail(
        reason instanceof DOMException && reason.name === 'NotAllowedError'
          ? 'Camera permission was denied. You can still use every toast control.'
          : 'Could not open the camera. Check that it is connected and available.',
      );
    }
  }

  async function startVideoFile(file: File) {
    if (!standalone || meeting.active) return;
    stopMic();
    stopPreview();
    stopCamera();
    stopSharing();
    if (standalone && !meeting.active) setTool('Face map');
    const id = ++generation.current;
    setError('');
    setStatus('starting');
    setClipActive(true);
    const fail = (reason: string) => {
      if (id !== generation.current) return;
      stopCamera();
      setError(reason);
    };
    try {
      const url = URL.createObjectURL(file);
      clipUrlRef.current = url;
      const target = clipVideoRef.current;
      if (!target) throw new Error('Video element unavailable.');
      target.src = url;
      target.muted = true;
      target.playbackRate = clipRate;
      await target.play();
      if (id !== generation.current) return;
      target.pause();
      target.currentTime = 0;
      resetStreamSyncState(true);
      runVisionLoop(target, id, fail);

      // Analyze embedded clip audio locally when browser supports captureStream
      const withCapture = target as HTMLVideoElement & { captureStream?: () => MediaStream };
      if (typeof withCapture.captureStream === 'function') {
        try {
          const captured = withCapture.captureStream();
          clipCapture.current = captured;
          captured.getVideoTracks().forEach(track => track.stop());
          if (captured.getAudioTracks().length > 0) {
            const AudioCtx =
              window.AudioContext ||
              (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
            if (AudioCtx) {
              const ctx = new AudioCtx();
              clipAudioCtxRef.current = ctx;
              if (ctx.state === 'suspended') await ctx.resume();
              if (id !== generation.current) return;
              const src = ctx.createMediaStreamSource(captured);
              clipAudioStopRef.current = createAudioStreamAnalyzer(
                ctx,
                src,
                (level, estPose, metrics, clockMs) => {
                  if (id !== generation.current || target.paused || target.seeking || clockMs === undefined) return;
                  audioBufferRef.current.push({ timeMs: clockMs, level, pose: estPose, vocal: metrics });
                },
                {
                  readClockMs: () => (clipUrlRef.current && clipVideoRef.current ? clipVideoRef.current.currentTime * 1000 : null),
                  readEpoch: () => loopEpoch.current,
                  isPaused: () => Boolean(clipVideoRef.current?.paused || clipVideoRef.current?.seeking),
                },
              );
            } else stopClipAudio();
          } else stopClipAudio();
        } catch {
          if (id === generation.current) stopClipAudio();
        }
      }

    } catch {
      fail('Could not play that video clip in this browser.');
    }
  }

  async function toggleMic() {
    if (clipUrlRef.current) return;
    if (micRequest.current) {
      stopMic();
      stopSharing();
      return;
    }
    const request = new AbortController();
    micRequest.current = request;
    setMicPending(true);
    setError('');
    try {
      const ctrl = await startMicListener({
        onStatus: (supported) => {
          if (!request.signal.aborted) setMicSupportedStt(supported);
        },
        onAudioFrame: (level, estimatedPose, metrics, clockMs) => {
          if (request.signal.aborted) return;
          setMicLevel(level);
          setMicPose(estimatedPose);
          if (metrics) {
            const sampleClock = clockMs ?? performance.now();
            audioBufferRef.current.push({ timeMs: sampleClock, level, pose: estimatedPose, vocal: metrics });
            if (!worker.current) {
              vocalRef.current = metrics;
              setVocalMetrics(metrics);
              setCueSnapshot(
                cueTrackerRef.current.update(null, restRef.current, metrics, sampleClock, focusRef.current),
              );
            }
          }
        },
        onTranscript: (interim, finalSegment) => {
          if (request.signal.aborted) return;
          setMicInterim(interim);
          if (finalSegment) {
            const next = [draftRef.current.trim(), finalSegment.spokenWord].filter(Boolean).join(' ').slice(0,standalone ? 1200 : 200);
            draftRef.current = next;
            // A transcript is a draft. The next typed space must not read
            // the captured speech back through the microphone.
            typingBufferRef.current.flush(next);
            setLiveText(next);
          }
        },
        onError: (msg) => {
          if (request.signal.aborted) return;
          stopMic();
          stopSharing();
          setError(msg);
        },
      }, { signal: request.signal, transcribe });
      if (request.signal.aborted) {
        ctrl.stop();
        return;
      }
      micRef.current = ctrl;
      setMicPending(false);
      setListening(true);
    } catch (err) {
      if (request.signal.aborted) return;
      stopMic();
      setError(
        err instanceof DOMException && err.name === 'NotAllowedError'
          ? 'Microphone permission was denied. You can still type or use camera tracking.'
          : err instanceof Error
            ? err.message
            : 'Could not start microphone listening.',
      );
    }
  }

  function handleLiveTypingChange(nextText: string) {
    setLiveText(nextText);
    if (!nextText.trim()) {
      typingBufferRef.current.reset();
      setTypingPreviewPose('rest');
      return;
    }
    const { previewPose, segment } = typingBufferRef.current.onTextChange(
      nextText,
      selectedExpression,
      autoSpeakTyped,
    );
    if (previewPose !== 'rest') {
      setTypingPreviewPose(previewPose);
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = window.setTimeout(() => setTypingPreviewPose('rest'), 260);
    }
    if (segment) speakSegment(segment);
  }

  function handleSpeakNow(toMeeting = false) {
    const target = liveText.trim();
    if (!target) return;
    const segment = typingBufferRef.current.flush(target, selectedExpression, true);
    if (segment) speakSegment(segment, toMeeting);
  }

  function runMouthSimulation(sample: (typeof MOUTH_SIM_SAMPLES)[number]) {
    clearSuggestions();
    sample.sequence.forEach((stepPose, index) => {
      const t = window.setTimeout(() => {
        const result = predictor.pushViseme(stepPose, sample.expression);
        setCamMouthPose(result.mouthPose);
        setCamExpression(result.expression);
        setMouthSequence(result.sequence);
        setPredictions(result.predictions);
      }, index * 190);
      simTimersRef.current.push(t);
    });
    simTimersRef.current.push(window.setTimeout(clearSuggestions, sample.sequence.length * 190 + SUGGESTION_HOLD_MS));
  }

  const summary =
    status === 'tracking'
      ? `${clipActive ? 'Video tracked' : 'Face tracked'} · ${pose?.hands.length} ${pose?.hands.length === 1 ? 'hand' : 'hands'}`
      : status === 'starting'
        ? clipActive ? 'Starting video analysis…' : 'Starting camera and models…'
        : status === 'multiple'
          ? 'Paused · keep one face in view'
          : status === 'searching'
            ? 'Bring your face into view'
            : listening
              ? transcribe && micSupportedStt
                ? 'Listening (voice + mouth sync)'
                : 'Listening (audio sync)'
              : liveText.trim() || isSpeaking
                ? 'Keyboard live speech ready'
                : 'Camera off';

  const canShareNow = sharing || (connected && (status === 'tracking' ||
    (status === 'idle' && (listening || liveText.trim().length > 0 || isSpeaking))));

  if(tavusOpen)return <TavusStudio draft={liveText} edit={setLiveText} back={()=>{typingBufferRef.current.reset();setTavusOpen(false);setTool('Speak');}}/>;
  if(trial)return <LiveTrial video={video} frame={frame} status={status} error={error}
    start={()=>void startCamera()} stop={()=>{stopCameraAndShare();setError('');releaseVoice();}}
    exit={(portrait,voice,baseline)=>{
      stopCameraAndShare();setError('');setTrial(false);setTool('Speak');
      if(portrait){
        setPhoto(portrait);setStyle('studio');setReference(voice);setVoiceURI('neural');setLocalVoiceOn(true);
        if(baseline){setRest(baseline);restRef.current=baseline;}
      }
    }}/>;
  if (!expanded) {
    return (
      <button type="button" className="btn mirror-open" onClick={() => setExpanded(true)}>
        <ScanFace size={21} /> Mirror my face and hands
      </button>
    );
  }

  return (
    <section
      ref={mirrorRootRef}
      className={'mirror card style-' + style + (access?' eye-active':'')}
      aria-label="Live 3D avatar"
    >
      <div className="row-between mirror-header">
        <strong>
          <ScanFace size={20} /> {standalone ? 'MyTurn Studio' : 'Live avatar'}
        </strong>
        <div className="badge-row">
          {standalone&&<button type="button" className="btn btn-ghost btn-compact"
            disabled={clipActive||meeting.active||callArmed||isSpeaking}
            title="Disarm call output and close other previews before starting Tavus"
            onClick={()=>{stopPreview();stopMic();stopCameraAndShare();setAutoSpeakTyped(false);setAccess(false);setTavusOpen(true);}}>Tavus avatar</button>}
          {standalone&&<button type="button" className="btn btn-ghost btn-compact" disabled={clipActive||meeting.active}
            onClick={()=>{stopPreview();stopMic();stopCameraAndShare();setAutoSpeakTyped(false);setError('');setTrial(true);}}>Live check</button>}
          {standalone&&<button type="button" className="btn btn-ghost btn-compact"
            onClick={()=>{stopAll();setError('');}}>End &amp; Clear</button>}
          {standalone && <button type="button" className="btn btn-primary btn-compact" disabled={clipActive}
            onClick={()=>{
              stopPreview();stopMic();setAutoSpeakTyped(false);setLocalVoiceOn(true);setVoiceError('');
              unlockVoice();setAccess(true);
            }}>Eye typing · தமிழ்</button>}
          {standalone && (
            <button
              type="button"
              className={meeting.active ? 'btn btn-stop btn-compact' : 'btn btn-ghost btn-compact'}
              disabled={clipActive}
              onClick={() => {
                if (meeting.active) {
                  stopPreview();
                  meeting.close();
                } else {
                  stopPreview();
                  setVoices(getLocalVoices());
                  setAutoSpeakTyped(false);
                  meeting.open();
                }
              }}
            >
              <PanelsTopLeft size={16} /> {meeting.active ? 'Close avatar window' : 'Open avatar window'}
            </button>
          )}
          {!standalone && (
            <button
              type="button"
              className="btn btn-compact btn-ghost"
              aria-label="Close avatar"
              onClick={() => {
                stopAll();
                setExpanded(false);
              }}
            >
              <X size={17} />
            </button>
          )}
        </div>
      </div>

      {access&&<EyeBoard recordings={Array.from(bank.keys())} frame={frame} draft={liveText} tamil={tamil} language={setTamil}
        busy={isSpeaking} camera={status!=='idle'} meeting={meeting.active} error={error||voiceError}
        start={()=>void startCamera()} stopCamera={stopCameraAndShare}
        exit={()=>{stopPreview();setAccess(false);setTool('Speak');}}
        open={()=>{stopPreview();if(meeting.active)meeting.close();else meeting.open();}}
        speak={()=>handleSpeakNow(meeting.active)} stop={()=>{stopPreview();meeting.clear();}} edit={choosePhrase}/>}
      <div className="mirror-main">
      <div className="mirror-scene">
        <MirrorView motion={privateMotion} photo={style==='studio'?photo:null} personal={personal} pose={pose} live={liveState} onDraw={measuredDraw} />
        <video
          ref={video}
          className={showCamera && !clipActive ? 'self-view' : 'sr-only'}
          autoPlay
          muted
          playsInline
          aria-label="Private camera preview"
        />
        {standalone && (
          <video
            ref={clipVideoRef}
            className={showCamera && clipActive ? 'self-view' : 'sr-only'}
            playsInline
            muted={clipMuted}
            onPlaying={() => setClipPlaying(true)}
            onPause={() => setClipPlaying(false)}
            onTimeUpdate={e => setClipTime(e.currentTarget.currentTime)}
            onDurationChange={e => setClipDuration(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0)}
            onSeeking={() => {
              if (!clipUrlRef.current) return;
              resetStreamSyncState(true);
              setStatus((previous) => previous === 'starting' ? previous : 'searching');
              if (calibrationRef.current.status().phase === 'rest' || calibrationRef.current.status().phase === 'express') {
                clearCalibration();
              }
            }}
            aria-label="Local video clip preview"
          />
        )}
        <span className={sharing || meeting.active ? 'mirror-state on-air' : 'mirror-state'}>
          {sharing ? 'Sharing on stage' : meeting.active ? 'Avatar window open' : 'Private preview'}
        </span>
        <span className="mirror-telemetry-badge" data-testid="mirror-live-telemetry">
          {status === 'tracking' && selectedExpression === 'auto' && !speakingLine
            ? 'Mirroring' : currentMouthPose + ' · ' + currentExpression}
        </span>
      </div>

      <div className="row-between studio-strip">
      <span className="mirror-readout" role="status">
        {summary}
      </span>
      <div className="character-choice" role="group" aria-label="Avatar style">
        {(['studio','winter'] as const).map(option =>
          <button key={option} type="button" aria-pressed={style === option} onClick={() => setStyle(option)}>
            {option === 'studio' ? 'Studio' : 'Winter'}
          </button>)}
      </div>
      </div>

      {!standalone && turnId && send && canShareNow && (
        <button
          type="button"
          className={sharing ? 'btn btn-stop' : 'btn btn-primary'}
          disabled={!canShareNow && !sharing}
          onClick={() => {
            if (sharing) stopSharing();
            else if (canShareNow) {
              setError('');
              broadcast.current = turnId;
              setSharing(true);
              transmit(pose, sharedState.current);
              lastSent.current = performance.now();
            }
          }}
        >
          <Radio size={18} />
          {sharing ? 'Stop sharing' : 'Share avatar on stage'}
        </button>
      )}

      {/* Camera & Mic Controls */}
      {isSpeaking && tool !== 'Speak' && <button type="button" className="btn btn-stop btn-compact"
        onClick={stopPreview}><Square size={14}/> Stop speaking</button>}
      <div className="mirror-control-row">
        {status === 'idle' ? (
          <>
            <button
              type="button"
              className="btn btn-primary btn-compact"
              onClick={() => void startCamera()}
              disabled={!connected}
            >
              <Camera size={17} /> Start camera
            </button>
            {standalone && (
              <>
                <input
                  ref={clipInputRef}
                  type="file"
                  accept="video/*"
                  hidden
                  aria-label="Choose local video clip"
                  onChange={(e) => {
                    const file = e.currentTarget.files?.[0];
                    e.currentTarget.value = '';
                    if (file) void startVideoFile(file);
                  }}
                />
                <button
                  type="button"
                  className="btn btn-ghost btn-compact"
                  disabled={meeting.active}
                  onClick={() => clipInputRef.current?.click()}
                >
                  <Film size={17} /> Analyze video
                </button>
              </>
            )}
          </>
        ) : (
          <>
            <button type="button" className="btn btn-stop btn-compact" onClick={stopCameraAndShare}>
              <CameraOff size={17} /> {clipActive ? 'Stop video' : 'Stop camera'}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-compact"
              onClick={() => setShowCamera((v) => !v)}
            >
              {showCamera ? (clipActive ? 'Hide video view' : 'Hide camera view') : (clipActive ? 'Show video view' : 'Show camera view')}
            </button>
          </>
        )}

        {clipActive ? <>
          <button type="button" className="btn btn-compact" disabled={status === 'starting'}
            onClick={() => {
              const el = clipVideoRef.current;
              if (!el) return;
              if (el.ended) {
                el.currentTime = 0;
                resetStreamSyncState(true);
              }
              if (el.paused) void el.play().catch(() => setError('Video playback is unavailable.'));
              else el.pause();
            }}>
            {clipPlaying ? 'Pause clip' : clipVideoRef.current?.ended ? 'Replay clip' : 'Play clip'}
          </button>
          <button type="button" className="btn btn-ghost btn-compact" aria-pressed={!clipMuted}
            onClick={() => setClipMuted(v => !v)}>
            {clipMuted ? 'Unmute clip' : 'Mute clip'}
          </button>
          <select
            aria-label="Playback speed"
            value={clipRate}
            disabled={status === 'starting'}
            onChange={(e) => {
              const nextRate = Number(e.target.value);
              setClipRate(nextRate);
              if (clipVideoRef.current) clipVideoRef.current.playbackRate = nextRate;
            }}
            style={{
              minHeight: '44px',
              borderRadius: '10px',
              border: '1px solid #8dc9eb44',
              background: '#08263a',
              color: '#e5f3f9',
              padding: '0 0.45rem',
              fontSize: '0.84rem',
            }}
          >
            <option value={0.5}>0.5×</option>
            <option value={1}>1×</option>
            <option value={1.5}>1.5×</option>
            <option value={2}>2×</option>
          </select>
        </> : <>
        <button
          type="button"
          className={listening || micPending ? 'btn btn-stop btn-compact' : 'btn btn-compact'}
          onClick={() => void toggleMic()}
          disabled={!connected}
        >
          {listening ? <MicOff size={17} /> : <Mic size={17} />}
          {micPending ? 'Cancel mic' : listening ? 'Stop listening' : 'Listen (mic)'}
        </button>

        <button
          type="button"
          className="btn btn-ghost btn-compact"
          aria-pressed={localVoiceOn}
          onClick={() => {
            if (localVoiceOn) stopPreview();
            else setVoices(getLocalVoices());
            setLocalVoiceOn((v) => !v);
          }}
          title="Toggle voice audio on this device"
        >
          {localVoiceOn ? <Volume2 size={16} /> : <VolumeX size={16} />}
          {localVoiceOn ? 'Voice: On' : 'Voice: Muted'}
        </button>
        </>}
      </div>

      {clipActive && <div className="clip-time" role="group" aria-label="Local playback">
        <span>{clipClock(clipTime)}</span>
        {clipDuration > 0 && <>
          <input type="range" min={0} max={clipDuration} step={.05} value={clipTime}
            disabled={status === 'starting'} aria-label="Video position"
            onChange={e => { if (clipVideoRef.current) clipVideoRef.current.currentTime = e.currentTarget.valueAsNumber; }}/>
          <span>{clipClock(clipDuration)}</span>
        </>}
      </div>}

      {listening && (
        <div className="mic-meter" aria-label="Microphone voice level">
          <div className="mic-meter-fill" style={{ width: `${Math.round(micLevel * 100)}%` }} />
          {micInterim && <span className="muted">Hearing: “{micInterim}”</span>}
        </div>
      )}

      <p className="muted mirror-privacy">
        {meeting.active ? 'Share the MyTurn avatar window in your meeting app. Your microphone and audio sharing are separate. Keep this tab visible.'
          : clipActive ? 'This clip and its movement history stay on your device. Stop video to clear them.'
          : standalone ? 'Video stays on this device. Use your own clip or one you have permission to analyze.'
          : 'Share movement during your turn. Send each line to the stage separately.'}
      </p>
      {meeting.blocked && <p className="alert-box" role="alert">Your browser blocked the avatar window. Allow pop-ups for this site to open it.</p>}
      {voiceError && <p role="alert">{voiceError}</p>}
      {error && <p className="alert-box" role="alert">{error}</p>}
      {standalone && !meeting.active && !clipActive && <p className="face-note">For interviews, open Speak to type or teach a silent cue. Share only the avatar window when you’re ready.</p>}
      </div>

      <div className="mirror-tools">
      <div className="studio-tools" role="group" aria-label="Avatar tools">
        {tools.filter(([name]) => standalone || name !== 'Bridge').map(([name, Icon]) => <button type="button" key={name} aria-pressed={tool === name}
          onClick={() => setTool(name)}><Icon size={16} aria-hidden="true" />{name}</button>)}
      </div>
      {tool === 'Bridge' && standalone && (
        <>
          <VoiceBridgePanel
            isSpeaking={isSpeaking}
            callArmed={callArmed}
            presentationOpen={meeting.active}
            onCallArmedChange={setCallArmed}
            onHubStatusChange={setHubStatus}
            onUseDraft={(text) => choosePhrase(text)}
            onStopSpeech={stopPreview}
            onWipeAllLocal={() => { setCallArmed(false); stopAll(); }}
            onSpeakText={(text, destination = 'private') => {
              choosePhrase(text);
              const seg = typingBufferRef.current.flush(text, selectedExpression, true);
              if (seg) speakSegment(seg, destination);
            }}
          />
          <LocalInputLab
            mirrorCameraActive={status !== 'idle' && !clipActive}
            onStopMirrorCamera={stopCameraAndShare}
            onAppendDraft={(text) => {
              setAutoSpeakTyped(false);
              choosePhrase([liveText.trimEnd(), text.trim()].filter(Boolean).join(' '));
            }}
          />
        </>
      )}
      {tool === 'Face map' && (
        <Observation
          frame={frame}
          source={clipActive ? 'clip' : status === 'idle' ? 'off' : 'camera'}
          paused={clipActive ? !clipPlaying : false}
          status={status === 'idle' ? 'off' : status}
          focus={focus}
          activeRegion={cueSnapshot.activeRegion ?? null}
          onFocus={handleFocusChange}
          cues={cueSnapshot.activeCues}
          cueLog={cueSnapshot.log}
          blinkRate={cueSnapshot.blinkRatePerMin}
          blinkReady={cueSnapshot.blinkReady ?? false}
          clip={clipActive}
          vocal={vocalMetrics}
          history={cueSnapshot.history ?? []}
          reducedMotion={effectiveReducedMotion}
          onClearLog={() => {
            cueTrackerRef.current.clearLog();
            setCueSnapshot((prev) => ({ ...prev, log: [] }));
          }}
        />
      )}
      {tool === 'Adjust' && (
        <Adjustments
          tuning={tuning}
          update={setTuning}
          tracking={!!frame && (!clipActive || clipPlaying)}
          calibrated={!!rest}
          calibrating={calibrating}
          calibrate={() => {
            const started = calibrationRef.current.start(tuningRef.current);
            setCalibrationProgress(started);
            setCalibrating(true);
          }}
          reset={() => {
            clearCalibration();
            setTuning(defaultTuning);
          }}
          comparison={comparison}
          calibrationPhase={calibrationProgress.phase}
          calibrationMessage={calibrationProgress.message}
        />
      )}
      {tool === 'Speak' && <>
      {/* Live Type & Speak (explicit, separate from private cue cards) */}
      <div className="live-type-panel" aria-label="Live speech controls">
        <div className="row-between">
          <label className="field-label" htmlFor="live-type-input">
            <Keyboard size={15} /> Live Type &amp; Speak
          </label>
          <label className="inline-toggle">
            <input
              type="checkbox"
              disabled={meeting.active}
              checked={autoSpeakTyped}
              onChange={(e) => {
                typingBufferRef.current.flush(liveText, selectedExpression);
                setAutoSpeakTyped(e.target.checked);
              }}
            />
            <span>Read completed words</span>
          </label>
        </div>

        <div className="live-type-row">
          <textarea
            rows={standalone ? 3 : 1}
            style={{resize:'vertical',lineHeight:1.4}}
            id="live-type-input"
            className="input"
            placeholder={standalone ? 'Write your answer privately…' : 'Type a line to preview'}
            value={liveText}
            maxLength={standalone ? 1200 : 200}
            onChange={(e) => handleLiveTypingChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                handleSpeakNow();
              }
            }}
          />
          <button
            type="button"
            className="btn btn-primary btn-compact"
            disabled={!liveText.trim() && !isSpeaking}
            onClick={() => isSpeaking ? stopPreview() : handleSpeakNow()}
          >
            {isSpeaking ? <><Square size={14}/> Stop</> : 'Preview'}
          </button>
        </div>

        {standalone && <div className="row-between"><small>{liveText.length} / 1200 · Shift + Enter for a new line</small>
          {bank.has(phraseKey(liveText))&&<strong>My recorded voice</strong>}
          <button type="button" className="chip-btn" disabled={!liveText} onClick={()=>choosePhrase('')}>Clear draft</button>
        </div>}
        {meeting.active && <div className="meeting-actions">
          <button type="button" className="btn btn-primary btn-compact" disabled={!liveText.trim()}
            onClick={() => handleSpeakNow(true)}>
            {localVoiceOn && (bank.has(phraseKey(liveText))||voiceURI==='neural'||voices.length || /[\u0B80-\u0BFF]/.test(liveText)) ? 'Speak and caption' : 'Show caption'}
          </button>
          <button type="button" className="btn btn-ghost btn-compact" disabled={!meeting.line}
            onClick={() => { stopPreview(); meeting.clear(); }}>Clear caption</button>
        </div>}
        {sharing && (
          <button type="button" className="btn btn-primary btn-compact"
            disabled={!liveText.trim()} onClick={sendLineToStage}>
            Send line to stage
          </button>
        )}
        <div className="quick-phrases" role="group" aria-label="Choose a phrase">
          {PHRASES.map(text => <button key={text} type="button" className="chip-btn" onClick={() => choosePhrase(text)}>{text}</button>)}
        </div>
        <h3>Expression</h3>
        <div className="expression-pills" role="group" aria-label="Avatar expression">
          <button
            type="button"
            className={selectedExpression === 'auto' ? 'chip-btn chip-btn--active' : 'chip-btn'}
            aria-pressed={selectedExpression === 'auto'}
            onClick={() => setSelectedExpression('auto')}
          >
            Auto
          </button>
          {LIVE_EXPRESSIONS.map((exp) => (
            <button
              key={exp}
              aria-pressed={selectedExpression === exp}
              type="button"
              className={selectedExpression === exp ? 'chip-btn chip-btn--active' : 'chip-btn'}
              onClick={() => setSelectedExpression(exp)}
            >
              {exp}
            </button>
          ))}
        </div>
      </div>

      </>}
      {standalone&&tool==='Speak'&&!access&&<VoiceReference bank={bank} active={!!reference} locked={meeting.active}
        set={clip=>{stopPreview();setReference(clip);if(clip){setVoiceURI('neural');setLocalVoiceOn(true);}}}/>}
      {standalone&&tool==='Speak'&&!access&&<VoiceBank bank={bank} meta={bankMeta} persist={persistClips}
        onTogglePersist={enabled=>{setPersistClips(enabled);writePersistPreference(enabled);if(!enabled)void clearClipsDb();}}
        draft={liveText} update={(next,nextMeta)=>{setBank(next);if(nextMeta)setBankMeta(nextMeta);}}
        choose={choosePhrase}
        playClip={line=>{choosePhrase(line);const seg=typingBufferRef.current.flush(line,selectedExpression,true);if(seg)speakSegment(seg,meeting.active);}}
        stop={()=>{stopPreview();stopMic();}}/>}
      {standalone&&tool==='Speak'&&<PhotoSetup key={generation.current} photo={photo} locked={meeting.active}
        video={()=>status==='tracking'&&!clipActive?video.current:null}
        set={p=>{setStyle('studio');setPhoto(p);}}/>}
      {standalone && <PersonalSetup visible={tool==='Speak'} details={!clipActive && !isSpeaking ? frame?.pose.details : undefined}
        draft={liveText} append={text=>{setAutoSpeakTyped(false);choosePhrase([liveText.trimEnd(),text].filter(Boolean).join(' '));}}
        model={model} locked={meeting.active} setModel={url=>{setStyle('studio');if(url)setPhoto(null);setModel(url);}} resetId={generation.current}/>}
      {tool === 'Speak' && <>
      <details className="mic-options">
        <summary>Voice and microphone settings</summary>
        <label className="voice-select">Local voice
          <select disabled={!!reference} value={voiceURI} onChange={e => { stopPreview(); setVoiceURI(e.target.value); }}>
            {standalone&&<option value="neural">English · Neural (local)</option>}
            <option value="">Automatic</option>
            {voices.map((voice, i) => <option key={i} value={voice.voiceURI}>{voice.name} · {voice.lang}</option>)}
          </select>
        </label>
        <label className="voice-speed">Speed
          <input aria-label="Speaking speed" type="range" min={0.65} max={1.3} step={.05}
            value={rate} onChange={e => setRate(e.currentTarget.valueAsNumber)}/>
          <span>{rate.toFixed(2)}×</span>
        </label>
        {!voices.length && !standalone && <p>No local voice detected. You can still use captions and mouth animation.</p>}
        <p>Listen uses sound levels to animate your mouth.</p>
        <label className="inline-toggle">
          <input type="checkbox" disabled={listening || micPending} checked={transcribe}
            onChange={(e) => setTranscribe(e.target.checked)} />
          Transcribe speech into the text box
        </label>
        <p>Your browser may send audio to its speech service when transcription is on.</p>
        {listening && transcribe && !micSupportedStt && <p>Transcription unavailable. Mouth movement is active.</p>}
      </details>

      {/* Mouth-Movement Prediction Readout */}
      <details className="mic-options mouth-options">
      <summary>Try mouth patterns</summary>
      <div className="mouth-predict-panel" aria-label="Mouth pattern suggestions">
        <div className="row-between">
          <span className="field-label">
            <Sparkles size={15} /> Phrase suggestions
          </span>
        </div>
        <p className="muted">Similar mouth movements can mean different words. Tap a suggestion to add it to your private draft.</p>
        <div className="muted" data-testid="mouth-sequence-readout">
          {mouthSequence.length > 0
            ? `Mouth pattern: ${mouthSequence.join(' → ')}`
            : 'Try a sample or mouth a word. Guesses match a small phrase list and can be wrong.'}
        </div>

        {predictions.length > 0 && (
          <div className="prediction-chips" data-testid="mouth-prediction-chips">
            {predictions.map(({ word }) => {
              const draft = [liveText.trimEnd(), word].filter(Boolean).join(' ');
              return (
                <button
                  key={word}
                  type="button"
                  className="chip-btn chip-btn--predict"
                  aria-label={`Add “${word}” to private draft`}
                  disabled={draft.length > (standalone ? 1200 : 200)}
                  onClick={() => {
                    choosePhrase(draft);
                    clearSuggestions();
                  }}
                >
                  + {word}
                </button>
              );
            })}
          </div>
        )}

        <div className="prediction-chips">
          {status === 'idle' && MOUTH_SIM_SAMPLES.map((sample) => (
            <button
              key={sample.label}
              type="button"
              className="chip-btn"
              onClick={() => runMouthSimulation(sample)}
            >
              {sample.label}
            </button>
          ))}
        </div>
      </div>
      </details>
      </>}

      {tool === 'Adjust' && standalone && <button type="button" className="btn btn-ghost btn-compact observers-toggle"
        aria-pressed={showAgents200} onClick={() => setShowAgents200(v=>!v)}>
        <Users size={15}/>{showAgents200 ? 'Hide observer grid' : 'Preview 200 observers'}
      </button>}
      </div>
      {standalone && showAgents200 && tool === 'Adjust' && <AgentSwarmPanel pose={pose} live={liveState} />}
      {meeting.render(<MirrorView motion={publicMotion} photo={style==='studio'?photo:null} personal={personal} pose={pose} live={meeting.speaking
        ? { ...sharedState.current, mouthPose: speechMouthPose, speaking: true, inputSource: pose ? 'hybrid' : 'keyboard',
            expression: selectedExpression === 'auto' ? (pose ? 'neutral' : spokenExpression.current) : selectedExpression }
        : sharedState.current} />, localVoiceOn && (bank.has(phraseKey(meeting.line))||voiceURI==='neural'||access || voices.length > 0 || /[\u0B80-\u0BFF]/.test(meeting.line)))}

    </section>
  );
}
