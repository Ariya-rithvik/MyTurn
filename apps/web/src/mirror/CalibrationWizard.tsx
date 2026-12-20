import { useEffect, useState } from 'react';
import { CheckCircle2, AlertCircle, Headphones, Mic, Video, ShieldAlert, Trash2 } from 'lucide-react';
import {
  DEFAULT_MEDIA_HUB_URL,
  getActiveHubSessionToken,
  playHubChime,
  type HubStatus,
} from './shorthandClient.js';

interface Props {
  status: HubStatus | null;
  hubUrl?: string;
  plateRecording: boolean;
  onRecordPlate: () => void;
  onRefresh: () => void;
  onWipeAll: () => void;
  onToggleAssistiveBadge: (enabled: boolean) => void;
}

export function CalibrationWizard({
  status,
  hubUrl = DEFAULT_MEDIA_HUB_URL,
  plateRecording,
  onRecordPlate,
  onRefresh,
  onWipeAll,
  onToggleAssistiveBadge,
}: Props) {
  const [step, setStep] = useState(0);
  const [chimeMsg, setChimeMsg] = useState('');
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [previewSrc, setPreviewSrc] = useState('');

  const hubOk = Boolean(status);

  useEffect(() => {
    if (step !== 1 || !hubOk) {
      setPreviewSrc('');
      return undefined;
    }
    let alive = true;
    let currentUrl = '';
    const loadFrame = async () => {
      try {
        const token = getActiveHubSessionToken();
        const res = await fetch(`${hubUrl.replace(/\/+$/, '')}/frame.jpg`, {
          cache: 'no-store',
          credentials: 'omit',
          headers: {
            'X-MyTurn': '1',
            ...(token ? { 'X-MyTurn-Session': token } : {}),
          },
        });
        if (!res.ok || !alive) return;
        const blob = await res.blob();
        if (!alive) return;
        const nextUrl = URL.createObjectURL(blob);
        if (currentUrl) URL.revokeObjectURL(currentUrl);
        currentUrl = nextUrl;
        setPreviewSrc(nextUrl);
      } catch {
        // Offline or frame unavailable
      }
    };
    void loadFrame();
    const timer = window.setInterval(() => { void loadFrame(); }, 1500);
    return () => {
      alive = false;
      window.clearInterval(timer);
      if (currentUrl) URL.revokeObjectURL(currentUrl);
    };
  }, [step, hubOk, hubUrl]);
  const micOk = Boolean(status?.virtualMicDevice);
  const camOk = Boolean(status?.virtualCamActive);
  const lightRating = status?.lighting?.rating ?? 'unknown';
  const lightOk = lightRating === 'good';

  const checks = [
    { label: 'Media Hub', ok: hubOk },
    { label: 'VB-Cable Mic', ok: micOk },
    { label: 'OBS Virtual Cam', ok: camOk },
    { label: 'Lighting', ok: lightOk },
    { label: 'Seated Plate', ok: Boolean(status?.plateReady) },
  ];

  return (
    <details className="mic-options calibration-wizard" aria-label="Pre-call calibration wizard">
      <summary>
        Pre-call check · {checks.filter((c) => c.ok).length}/{checks.length} ready
      </summary>

      <div className="wizard-steps" role="tablist" aria-label="Calibration steps">
        {['1. Audio', '2. Framing', '3. Plate', '4. Privacy'].map((label, idx) => (
          <button
            key={label}
            type="button"
            role="tab"
            aria-selected={step === idx}
            className={step === idx ? 'chip-btn chip-btn--active' : 'chip-btn'}
            onClick={() => setStep(idx)}
          >
            {label}
          </button>
        ))}
      </div>

      {step === 0 && (
        <div className="wizard-pane">
          <div className="wizard-row">
            {micOk ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />}
            <span>
              Virtual Mic: <strong>{status?.virtualMicDevice ?? 'Not found (install VB-Cable)'}</strong>
            </span>
          </div>
          <div className="wizard-row">
            <Headphones size={15} />
            <span>
              Monitor Headphones: <strong>{status?.monitorDevice ?? 'System default / dry-run'}</strong>
            </span>
          </div>
          {status?.sinkConflict && (
            <div className="bridge-warning" role="alert">
              <ShieldAlert size={14} /> Private monitor matches Virtual Mic. Private audio preview is blocked to prevent call leaks.
            </div>
          )}
          <div className="meeting-actions">
            <button
              type="button"
              className="chip-btn"
              disabled={!hubOk || Boolean(status?.sinkConflict)}
              onClick={async () => {
                const ok = await playHubChime('private', hubUrl);
                setChimeMsg(ok ? 'Played private chime to headphones only.' : 'Private chime blocked or Media Hub offline.');
              }}
            >
              <Headphones size={13} /> Test headphones
            </button>
            <button
              type="button"
              className="chip-btn"
              disabled={!hubOk || !status?.sessionArmed}
              onClick={async () => {
                const ok = await playHubChime('virtualMic', hubUrl);
                setChimeMsg(ok ? 'Sent test chime to VB-Cable (check Zoom/Meet input bar).' : 'Arm call output first (Virtual Mic blocked while disarmed).');
              }}
            >
              <Mic size={13} /> Test Virtual Mic
            </button>
            <button type="button" className="chip-btn" onClick={onRefresh}>
              Re-check devices
            </button>
          </div>
          {chimeMsg && <p className="face-note" role="status">{chimeMsg}</p>}
        </div>
      )}

      {step === 1 && (
        <div className="wizard-pane">
          <div className="wizard-row">
            {camOk ? <CheckCircle2 size={15} /> : <Video size={15} />}
            <span>
              OBS Virtual Camera: <strong>{camOk ? 'Active' : 'Standby (open OBS once to register)'}</strong>
            </span>
          </div>
          <div className="wizard-row">
            {lightOk ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />}
            <span>
              Lighting: <strong>{lightRating}</strong>
              {status?.lighting?.meanLuma ? ` (luma ${status.lighting.meanLuma})` : ''}
              {lightRating === 'dark' ? ' — add a soft front light.' : ''}
              {lightRating === 'bright' ? ' — reduce backlight/glare.' : ''}
            </span>
          </div>
          <p className="face-note">
            Sit far enough back so both hands stay visible at chest level privately while the Tier A crop frames only head and shoulders remotely.
          </p>
          {hubOk && previewSrc && (
            <img
              className="wizard-preview"
              src={previewSrc}
              alt="Live Media Hub Virtual Camera output preview"
            />
          )}
        </div>
      )}

      {step === 2 && (
        <div className="wizard-pane">
          <p className="face-note">
            Capture a fresh 5-second seated loop in today&apos;s lighting and shirt so switching to Tier B (when signing hands cross your face) looks seamless.
          </p>
          <div className="meeting-actions">
            <button
              type="button"
              className="btn btn-primary btn-compact"
              disabled={!hubOk || plateRecording}
              onClick={onRecordPlate}
            >
              {plateRecording ? 'Recording 5s…' : status?.plateReady ? 'Re-record 5s plate' : 'Record 5s seated plate'}
            </button>
          </div>
          <p className="face-note">
            Keep a <strong>Floor-Holder</strong> clip saved in Speak → My recorded voice (Alt+1) so interruptions never steal your turn.
          </p>
        </div>
      )}

      {step === 3 && (
        <div className="wizard-pane">
          <label className="inline-toggle">
            <input
              type="checkbox"
              checked={status?.assistiveBadge ?? true}
              disabled={!hubOk}
              onChange={(e) => onToggleAssistiveBadge(e.target.checked)}
            />
            <span>Show subtle “Assisted voice” badge during speech</span>
          </label>
          <p className="face-note">
            No probabilistic lip-reading or sign recognition speaks without confirmation. Hotkeys: <strong>Alt+1–9</strong> (Voice Bank), <strong>Right Ctrl / F9</strong> (Push-to-Mouth).
          </p>
          {!confirmWipe ? (
            <button type="button" className="chip-btn" onClick={() => setConfirmWipe(true)}>
              <Trash2 size={13} /> Wipe all local biometrics &amp; clips
            </button>
          ) : (
            <div className="bridge-warning" role="alert">
              <ShieldAlert size={14} /> Clear seated plate, context transcript, personal VSR data, and saved Voice Bank clips?
              <button
                type="button"
                className="btn btn-stop btn-compact"
                onClick={() => {
                  setConfirmWipe(false);
                  onWipeAll();
                }}
              >
                Confirm wipe
              </button>
              <button type="button" className="chip-btn" onClick={() => setConfirmWipe(false)}>
                Cancel
              </button>
            </div>
          )}
        </div>
      )}
    </details>
  );
}
