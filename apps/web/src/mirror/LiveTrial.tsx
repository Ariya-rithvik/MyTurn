import { useEffect, useRef, useState, type RefObject } from 'react';
import type { MouthPose, Pose } from '@myturn/protocol';
import { Camera, Mic, Video, Volume2, ShieldCheck, Square } from 'lucide-react';
import type { FaceFrame } from './FaceTools.js';
import { NeuralPortrait } from './NeuralPortrait.js';
import type { Portrait } from './PhotoAvatar.js';
import { defaultTuning, referenceFace, tunePose } from './faceTuning.js';
import { decodePhrase, speakOffline, unlockVoice } from './offlineVoice.js';
import { prepareReference } from './localInference.js';
import { summarizeTrial, type TrialSample } from './trialMetrics.js';
import type { AudioMotion } from './speechMotion.js';
import { MotionReadout, type RenderSink } from './MotionReadout.js';
import { MovementControls } from './MovementControls.js';
import { calibrateRegion, defaults } from './expressiveMotion.js';
import './liveTrial.css';

type Props = {
  video: RefObject<HTMLVideoElement>;
  frame: (FaceFrame & { captureAtMs: number | undefined }) | null;
  status: 'idle' | 'starting' | 'tracking' | 'searching' | 'multiple';
  error: string;
  start: () => void;
  stop: () => void;
  exit: (
    photo: Portrait | null,
    voice: Float32Array | null,
    rest: ReturnType<typeof referenceFace> | null,
  ) => void;
};

type Sample = TrialSample & { pose: Pose };
type RecordingKind = 'expressions' | 'voice' | 'calibration';
const prompts = ['Rest your face', 'Gently raise your eyebrows', 'Make a small smile', 'Blink once, then relax'];
const seconds = { expressions: 12, voice: 10, calibration: 12 };

function useMediaURL(blob: Blob | null) {
  const [src, set] = useState<string>();
  useEffect(() => {
    if (!blob) {
      set(undefined);
      return;
    }
    const url = URL.createObjectURL(blob);
    set(url);
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return blob ? src : undefined;
}

function readSample(pose: Pose, ms: number): Sample {
  const { face: f, details: d } = pose;
  return {
    ms,
    pose: { ...pose, hands: [] },
    brow: Math.max(0, f.brows, d?.browOuterUpLeft ?? 0, d?.browOuterUpRight ?? 0),
    smile: Math.max(f.smile, d?.mouthSmileLeft ?? 0, d?.mouthSmileRight ?? 0),
    blink: Math.max(f.blinkLeft, f.blinkRight),
  };
}

export default function LiveTrial(p: Props) {
  const [photo, setPhoto] = useState<Portrait | null>(null);
  const [clip, setClip] = useState<Blob | null>(null);
  const [voice, setVoice] = useState<Blob | null>(null);
  const [reference, setReference] = useState<Float32Array | null>(null);
  const [useVoice, selectVoice] = useState(false);
  const [kind, setKind] = useState<RecordingKind | null>(null);
  const [ms, setMs] = useState(-1);
  const [error, setError] = useState('');
  const [report, setReport] = useState<ReturnType<typeof summarizeTrial> | null>(null);
  const [baseline, setBaseline] = useState<ReturnType<typeof referenceFace> | null>(null);
  const [replay, setReplay] = useState(false);
  const [replayPose, setReplayPose] = useState<Pose | null>(null);
  const [draft, setDraft] = useState('Hello, I’m testing my avatar. Can you see my smile?');
  const [mouth, setMouth] = useState<MouthPose>('rest');
  const [playback, setPlayback] = useState<'idle' | 'preparing' | 'speaking'>('idle');
  const [model, setModel] = useState('');
  const [fps, setFps] = useState('');
  const avatar = useRef<HTMLDivElement>(null);
  const replayVideo = useRef<HTMLVideoElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const sink = useRef<RenderSink['current']>(null);
  const motion = useRef<AudioMotion | null>(null);
  const stopVoice = useRef<(() => void) | null>(null);
  const elapsed = useRef(0);
  const id = useRef(0);
  const recorded = useRef<Sample[]>([]);
  const collecting = useRef<Sample[] | null>(null);
  const cleanup = useRef<(() => void) | null>(null);
  const mounted = useRef(true);
  const stopParentRef = useRef(p.stop);
  stopParentRef.current = p.stop;
  const videoURL = useMediaURL(clip);
  const audioURL = useMediaURL(voice);
  const live = p.status === 'tracking' && !!p.frame?.points;
  const fresh = live && p.frame?.captureAtMs !== undefined && performance.now() - p.frame.captureAtMs <= 350;
  const camera = p.status !== 'idle';
  const busy = kind !== null || playback !== 'idle';
  const ready = model === 'LivePortrait' || model === 'Standard animation';
  const active = kind !== null && ms >= 0;
  const remaining = kind ? Math.ceil(seconds[kind] - Math.max(ms, 0) / 1000) : 0;
  const rearm = useRef(false);

  function cancel() {
    id.current += 1;
    cleanup.current?.();
    cleanup.current = null;
    collecting.current = null;
    if (mounted.current) {
      setKind(null);
      setMs(-1);
    }
  }

  function stopAudio() {
    stopVoice.current?.();
    stopVoice.current = null;
    audio.current?.pause();
    if (mounted.current) {
      setPlayback('idle');
      setMouth('rest');
    }
  }

  function clear() {
    cancel();
    stopAudio();
    replayVideo.current?.pause();
    recorded.current = [];
    if (mounted.current) {
      setReplay(false);
      setReplayPose(null);
      setVoice(null);
      setReference(null);
      selectVoice(false);
      setClip(null);
      setPhoto(null);
      setBaseline(null);
      setReport(null);
      setModel('');
      setFps('');
      setError('');
      setDraft('');
    }
  }

  useEffect(() => {
    mounted.current = true;
    // Privacy fix: hiding or closing the private trial MUST also stop the parent-owned camera stream
    // and invalidate any pending getUserMedia camera/mic grant.
    function teardown() {
      clear();
      stopParentRef.current();
    }
    function hidden() {
      if (document.hidden) teardown();
    }
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', teardown);
    return () => {
      mounted.current = false;
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', teardown);
      id.current += 1;
      cleanup.current?.();
      cleanup.current = null;
      stopVoice.current?.();
      stopVoice.current = null;
    };
  }, []);

  useEffect(() => {
    if (camera) rearm.current = true;
    else if (rearm.current) {
      rearm.current = false;
      clear();
    }
    if (p.status === 'multiple' && kind) {
      cancel();
      setError('Recording discarded. Keep only one person in view.');
    }
  }, [p.status, kind]);

  useEffect(() => {
    const frame = p.frame;
    if (!frame || frame.captureAtMs === undefined || !collecting.current || p.status !== 'tracking') return;
    const time = frame.captureAtMs - elapsed.current;
    if (time >= 0 && time < 12000) collecting.current.push(readSample(frame.pose, time));
  }, [p.frame, p.status]);

  useEffect(() => {
    if (!photo) return;
    function update() {
      const el = avatar.current?.querySelector('canvas');
      setModel(el?.dataset.neural === 'ready' ? 'LivePortrait' : el && !el.dataset.neural ? 'Standard animation' : 'Preparing');
      setFps(el?.dataset.blendFps ?? '');
    }
    const interval = setInterval(update, 300);
    update();
    return () => clearInterval(interval);
  }, [photo?.image]);

  useEffect(() => {
    if (!replay || !videoURL) return;
    const el = replayVideo.current!;
    let raf = 0;
    function tick() {
      const t = el.currentTime * 1000;
      const sample = recorded.current.find((s) => s.ms >= t);
      setReplayPose(sample && sample.ms - t < 250 ? sample.pose : null);
      raf = requestAnimationFrame(tick);
    }
    el.currentTime = 0;
    void el.play().catch(() => setReplay(false));
    tick();
    return () => {
      cancelAnimationFrame(raf);
      el.pause();
    };
  }, [replay, videoURL]);

  function snapshot() {
    const v = p.video.current;
    const points = p.frame?.points;
    if (!live || !v || !points || !v.videoWidth || p.frame?.captureAtMs === undefined || performance.now() - p.frame.captureAtMs > 350) {
      setError('Hold still for a clear frame and try again.');
      return;
    }
    const image = document.createElement('canvas');
    image.width = v.videoWidth;
    image.height = v.videoHeight;
    image.getContext('2d')!.drawImage(v, 0, 0);
    // The live worker returns mirrored normalized points. Portrait crops use the original camera coordinates.
    const landmarks = Array.from({ length: points.length / 2 }, (_, i) => ({
      x: (1 - points[i * 2]!) * image.width,
      y: points[i * 2 + 1]! * image.height,
    }));
    if (landmarks[263]!.x - landmarks[33]!.x < 40) {
      setError('Move a little closer to the camera.');
      return;
    }
    setModel('Preparing');
    setFps('');
    setPhoto({ image, points: landmarks, neural: true, gain: 1.5 });
    setReport(null);
    setBaseline(null);
    setClip(null);
    recorded.current = [];
    setError('');
  }

  function applyCalibration(samples: Sample[]) {
    const summary = summarizeTrial(samples);
    setReport(summary);
    const rest = samples.filter((s) => s.ms < 3000).map((s) => s.pose);
    if (rest.length < 6 || (!summary.brow && !summary.smile)) {
      setError('Too few clear frames. Keep one face in view and try again.');
      return;
    }
    setBaseline(referenceFace(rest));
    setPhoto((previous) => {
      if (!previous) return null;
      const boost = previous.gain ?? defaults.gain;
      return {
        ...previous,
        browGain: calibrateRegion(summary.brow, boost, previous.browGain ?? defaults.browGain),
        smileGain: calibrateRegion(summary.smile, boost, previous.smileGain ?? defaults.smileGain),
        browNoise: summary.brow?.noise ?? previous.browNoise ?? 0.003,
        smileNoise: summary.smile?.noise ?? previous.smileNoise ?? 0.003,
      };
    });
  }

  function calibrate() {
    if (busy || !live || !ready || replay) return;
    // Use only the current tracking stream. Never create a recorder or request audio.
    const samples: Sample[] = [];
    collecting.current = samples;
    elapsed.current = performance.now();
    setError('');
    setMs(0);
    setKind('calibration');
    setReport(null);
    const timer = window.setInterval(() => setMs(performance.now() - elapsed.current), 100);
    const end = window.setTimeout(() => {
      applyCalibration(samples);
      cancel();
    }, seconds.calibration * 1000);
    cleanup.current = () => {
      clearInterval(timer);
      clearTimeout(end);
    };
  }

  async function record(which: 'expressions' | 'voice') {
    if (busy || !live || replay) return;
    const serial = ++id.current;
    const voiceOnly = which === 'voice';
    setError('');
    setMs(-1);
    setKind(which);
    stopAudio();
    unlockVoice();
    let media: MediaStream | undefined;
    let rec: MediaRecorder | undefined;
    let timer = 0;
    let end = 0;
    function release() {
      clearInterval(timer);
      clearTimeout(end);
      if (rec) {
        rec.onstop = null;
        rec.ondataavailable = null;
        rec.onerror = null;
        if (rec.state !== 'inactive') rec.stop();
      }
      media?.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
    }
    cleanup.current = release;
    function fail(message: string) {
      if (serial === id.current && mounted.current) {
        cancel();
        setError(message);
      }
    }
    try {
      if (voiceOnly) {
        media = await navigator.mediaDevices.getUserMedia({ video: false, audio: { echoCancellation: true, noiseSuppression: true } });
      } else {
        const track = (p.video.current?.srcObject as MediaStream | null)?.getVideoTracks()[0];
        if (!track || track.readyState !== 'live') throw Error();
        media = new MediaStream([track.clone()]);
      }
      if (serial !== id.current || document.hidden || !mounted.current) {
        release();
        return;
      }
      const parts: Blob[] = [];
      rec = new MediaRecorder(media, voiceOnly ? {} : { videoBitsPerSecond: 1800000 });
      const recorder = rec;
      media.getTracks().forEach((t) => (t.onended = () => fail('Device disconnected. Please try again.')));
      recorder.onerror = () => fail('Recording failed. Try another input.');
      recorder.ondataavailable = (e) => {
        if (e.data.size) parts.push(e.data);
      };
      const samples: Sample[] = [];
      recorder.onstop = async () => {
        release();
        if (serial !== id.current || !mounted.current) return;
        collecting.current = null;
        setMs(-2);
        const blob = new Blob(parts, { type: recorder.mimeType });
        if (!blob.size) {
          fail('The recording was empty. Please try again.');
          return;
        }
        if (voiceOnly) {
          try {
            const ref = await prepareReference(await decodePhrase(blob));
            if (serial !== id.current || !mounted.current) return;
            setVoice(blob);
            setReference(ref);
            selectVoice(false);
          } catch {
            fail('No clear voice recorded. Check your microphone and speak for at least three seconds.');
            return;
          }
        } else {
          applyCalibration(samples);
          recorded.current = samples;
          setClip(blob);
        }
        cancel();
      };
      recorder.start();
      if (voiceOnly) {
        setVoice(null);
        setReference(null);
        selectVoice(false);
      }
      elapsed.current = performance.now();
      if (!voiceOnly) collecting.current = samples;
      setMs(0);
      timer = window.setInterval(() => setMs(performance.now() - elapsed.current), 100);
      end = window.setTimeout(() => {
        clearInterval(timer);
        if (recorder.state === 'recording') recorder.stop();
        media?.getTracks().forEach((t) => t.stop());
      }, seconds[which] * 1000);
    } catch (reason) {
      release();
      fail(
        reason instanceof DOMException && reason.name === 'NotAllowedError'
          ? 'Microphone permission denied. You can still try the standard voice.'
          : 'Recording is unavailable. Check the device and try again.',
      );
    }
  }

  function speak() {
    if (!draft.trim() || busy || replay || !ready) return;
    setError('');
    stopAudio();
    unlockVoice();
    setPlayback('preparing');
    stopVoice.current = speakOffline(draft.trim(), 'neural', 1, {
      motion,
      reference: useVoice ? reference : null,
      start: () => {
        if (mounted.current) setPlayback('speaking');
      },
      pose: (pose) => {
        if (mounted.current) setMouth(pose);
      },
      finish: (failed) => {
        if (!mounted.current) return;
        setPlayback('idle');
        setMouth('rest');
        if (failed) setError(useVoice ? 'Conversion failed. Try the standard voice or record again.' : 'Unable to play audio. Check the output device.');
      },
    });
  }

  const raw = replay ? replayPose : live ? p.frame?.pose : null;
  const pose = raw ? tunePose(raw, defaultTuning, baseline, false) : null;
  const step = kind && kind !== 'voice' ? prompts[Math.min(3, Math.floor(Math.max(0, ms) / 3000))] : null;

  return (
    <section className="trial" aria-label="Private avatar trial">
      <header>
        <div>
          <span className="trial-kicker">
            <ShieldCheck size={16} /> Private · On this laptop
          </span>
          <h2>Live avatar check</h2>
        </div>
        {camera ? (
          <button
            className="btn btn-stop"
            onClick={() => {
              clear();
              p.stop();
            }}
          >
            End and clear
          </button>
        ) : (
          <button className="btn btn-ghost" onClick={() => p.exit(null, null, null)}>
            Back to Studio
          </button>
        )}
      </header>
      <div className="trial-pair">
        <div className="trial-screen">
          <video className={replay ? 'trial-hidden' : 'trial-live'} ref={p.video} autoPlay muted playsInline aria-label="Live camera" />
          {videoURL && (
            <video
              className={replay ? 'trial-live' : 'trial-hidden'}
              src={videoURL}
              muted
              playsInline
              ref={replayVideo}
              aria-label="Expression replay"
              onEnded={() => setReplay(false)}
            />
          )}
          {!camera && (
            <div className="trial-empty">
              <Camera size={32} />
              <b>Camera off</b>
              <span>Face the light and relax your lips.</span>
            </div>
          )}
          <span className="trial-tag">
            {replay ? 'Recorded video' : live ? 'Face tracked' : p.status === 'multiple' ? 'One face only' : camera ? 'Looking for a face' : 'Camera'}
          </span>
        </div>
        <div className="trial-screen" ref={avatar}>
          {photo ? (
            <NeuralPortrait
              sink={sink}
              key={photo.image.width}
              photo={photo}
              pose={pose}
              motion={motion}
              live={{ expression: 'neutral', speaking: playback === 'speaking', mouthPose: mouth, inputSource: 'hybrid' }}
            />
          ) : (
            <div className="trial-empty">
              <span className="trial-silhouette">◌</span>
              <b>Your avatar</b>
              <span>Take a photo to build your preview.</span>
            </div>
          )}
          <span className="trial-tag">
            {model || 'Preview'}
            {fps ? ' · ' + fps + ' FPS' : ''}
          </span>
          {playback !== 'idle' && <span className="trial-playing">{playback === 'speaking' ? 'Speaking' : 'Generating speech…'}</span>}
        </div>
      </div>
      <div className="trial-notice" role="status">
        {kind ? (
          <>
            <strong>
              {!active
                ? ms === -2
                  ? 'Checking sample…'
                  : 'Waiting for device…'
                : kind === 'voice'
                  ? 'Recording voice'
                  : kind === 'calibration'
                    ? 'Measuring movement only'
                    : 'Recording video · muted'}{' '}
              {active && remaining + 's'}
            </strong>
            <span>
              {kind === 'voice'
                ? 'Read aloud at your own pace. “Hello, this is my voice. I’m trying my new avatar today and sharing an idea in my own words.”'
                : step}
            </span>
            <button className="chip-btn" onClick={cancel}>
              Discard
            </button>
          </>
        ) : (
          <span>
            {p.error ||
              error ||
              (replay
                ? 'Replaying your video and its tracked movements. Camera is still on.'
                : !camera
                  ? 'Start with a private preview. Switching tabs clears this check and stops the camera. The microphone only runs when you record your voice.'
                  : !live
                    ? 'Keep one face in view.'
                    : !photo
                      ? 'Hold still, then take a photo. Your selected portrait goes to LivePortrait on this laptop.'
                      : !ready
                        ? 'Preparing your portrait. Keep this tab visible.'
                        : model === 'Standard animation'
                          ? 'LivePortrait unavailable. Showing standard animation.'
                          : 'Calibrate for 12 seconds to tune small movements. Type a line to try speech.')}
          </span>
        )}
      </div>
      <div className="trial-actions">
        {!camera ? (
          <button className="btn btn-primary" onClick={p.start}>
            <Camera size={18} />
            Start camera
          </button>
        ) : (
          <>
            <button className={'btn ' + (!photo ? 'btn-primary' : 'btn-ghost')} disabled={!fresh || busy || replay} onClick={snapshot}>
              <Camera size={17} />
              {photo ? 'Retake photo' : 'Take photo'}
            </button>
            {photo && (
              <button className="btn btn-ghost" disabled={!live || !ready || busy || replay} onClick={calibrate}>
                Calibrate without video
              </button>
            )}
            <button className="btn btn-ghost" disabled={!live || !ready || busy || replay} onClick={() => void record('expressions')}>
              <Video size={17} />
              Record expressions
            </button>
            <button className="btn btn-ghost" disabled={!live || !photo || busy || replay} onClick={() => void record('voice')}>
              <Mic size={17} />
              Record voice
            </button>
            {videoURL && (
              <button
                className="btn btn-ghost"
                disabled={busy}
                onClick={() => {
                  stopAudio();
                  setReplay(!replay);
                }}
              >
                {replay ? 'Return to live' : 'Replay side by side'}
              </button>
            )}
          </>
        )}
      </div>
      {camera && photo && (
        <div className="trial-compose">
          {audioURL && (
            <div className="trial-voice">
              <audio
                controls
                src={audioURL}
                aria-label="Voice replay"
                ref={audio}
                controlsList="nodownload"
                onPlay={(e) => {
                  if (busy) e.currentTarget.pause();
                }}
              />
              <label>
                <input type="checkbox" disabled={busy} checked={useVoice} onChange={(e) => selectVoice(e.target.checked)} /> Use my voice for new sentences
              </label>
            </div>
          )}
          <div className="trial-row">
            <textarea
              aria-label="Test sentence"
              rows={2}
              maxLength={500}
              value={draft}
              placeholder="Type what you want the avatar to say"
              onChange={(e) => setDraft(e.target.value)}
            />
            {playback === 'idle' ? (
              <button className="btn btn-primary" disabled={!draft.trim() || !ready || busy || replay} onClick={speak}>
                <Volume2 size={18} />
                Speak preview
              </button>
            ) : (
              <button className="btn btn-stop" onClick={stopAudio}>
                <Square size={16} />
                Stop speech
              </button>
            )}
          </div>
          <small>
            {useVoice ? 'Personal voice · OpenVoice converts your sample locally.' : 'Standard English voice · only changes if you opt in.'} Typing stays silent until you press Speak preview.
          </small>
          {model === 'LivePortrait' && !replay && <MotionReadout sink={sink} />}
          <MovementControls photo={photo} set={setPhoto} />
        </div>
      )}
      {report && (
        <details className="trial-results" open>
          <summary>
            Expression check · {report.count} frames · {Math.round(report.coverage * 100)}% tracking coverage
          </summary>
          <div>
            {(['brow', 'smile', 'blink'] as const).map((name) => {
              const r = report[name];
              return (
                <span key={name}>
                  <b>{name}</b>
                  {r ? 'Change ' + r.change.toFixed(3) + ' · noise ' + r.noise.toFixed(3) : 'Insufficient tracking'}
                </span>
              );
            })}
          </div>
          <small>
            Changes from rest in tracker units. Coverage counts 250 ms intervals with a face. Longest gap {Math.round(report.maxGapMs)} ms. Sensitivity adjusts when the change is clear enough.
          </small>
        </details>
      )}
      <footer>
        <span>Calibration uses movement only. Optional recordings last 12s for video and 10s for voice. Hiding or closing the trial stops the camera and clears samples.</span>
        {photo && (
          <button className="chip-btn" disabled={busy || replay} onClick={() => p.exit(photo, useVoice ? reference : null, baseline)}>
            Use in Studio
          </button>
        )}
      </footer>
    </section>
  );
}
