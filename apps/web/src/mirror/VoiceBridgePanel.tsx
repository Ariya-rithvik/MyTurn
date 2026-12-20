import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Hand,
  Mic,
  Radio,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Square,
  Video,
  X,
} from 'lucide-react';
import { CalibrationWizard } from './CalibrationWizard.js';
import {
  buildLocalProposal,
  captureVsrStart,
  captureVsrStop,
  clearHubFloorHold,
  confirmPersonalVsrSample,
  DEFAULT_MEDIA_HUB_URL,
  expandShorthand,
  getHubStatus,
  glossToSentence,
  openHubSocket,
  pushHubGlossary,
  pushHubTranscript,
  recordHubSeatedPlate,
  setHubArmed,
  setHubState,
  smoothDisfluency,
  startHubSession,
  stopHubAudio,
  triggerHubFloorHold,
  wipeHubBiometrics,
  type BridgeMode,
  type DraftProposal,
  type HubStatus,
  type PlateMode,
} from './shorthandClient.js';
import type { DeliveryDestination } from './deliveryContract.js';
import { clearClipsDb, DEFAULT_FLOOR_HOLDERS } from './voiceBankStore.js';

interface Props {
  onSpeakText: (text: string, destination?: DeliveryDestination) => void;
  onStopSpeech: () => void;
  onUseDraft: (text: string) => void;
  onWipeAllLocal?: () => void;
  isSpeaking: boolean;
  callArmed?: boolean;
  presentationOpen?: boolean;
  onCallArmedChange?: (armed: boolean) => void;
  onHubStatusChange?: (status: HubStatus | null) => void;
}

const DEMO_GLOSSES = ['AGREE', 'TIMELINE', 'CONFIRM', 'FRIDAY', 'BUDGET', 'DEMO', 'WAIT', 'THANK_YOU'];

export function VoiceBridgePanel({
  onSpeakText,
  onStopSpeech,
  onUseDraft,
  onWipeAllLocal,
  isSpeaking,
  callArmed = false,
  presentationOpen = false,
  onCallArmedChange,
  onHubStatusChange,
}: Props) {
  const [hubUrl] = useState(DEFAULT_MEDIA_HUB_URL);
  const [status, setStatus] = useState<HubStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [destination, setDestination] = useState<DeliveryDestination>('private');
  const [glossary, setGlossary] = useState('');
  const [shorthand, setShorthand] = useState('');
  const [smoothInput, setSmoothInput] = useState('');
  const [lastQuestion, setLastQuestion] = useState('');
  const [glossQueue, setGlossQueue] = useState<string[]>([]);
  const [proposal, setProposal] = useState<DraftProposal | null>(null);
  const [busy, setBusy] = useState(false);
  const [vsrHolding, setVsrHolding] = useState(false);
  const [plateRecording, setPlateRecording] = useState(false);
  const [notice, setNotice] = useState('');
  const [floorHoldText, setFloorHoldText] = useState('');
  const vsrActiveRef = useRef(false);

  const refreshStatus = useCallback(async () => {
    setChecking(true);
    const next = await getHubStatus(hubUrl);
    setStatus(next);
    onHubStatusChange?.(next);
    setChecking(false);
  }, [hubUrl, onHubStatusChange]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    if (!status) return;
    return openHubSocket((event) => {
      if (event.type === 'status' && event.status) {
        setStatus(event.status);
        onHubStatusChange?.(event.status);
      } else if (event.type === 'sign_gloss' && event.glosses) {
        setGlossQueue(event.glosses);
        setNotice(`Detected sign: ${event.gloss ?? ''}${event.confidence ? ` (${Math.round(event.confidence * 100)}%)` : ''}`);
      } else if (event.type === 'floor_hold' && event.status) {
        setStatus(event.status);
      }
    }, hubUrl);
  }, [hubUrl, onHubStatusChange, Boolean(status)]);

  const beginVsr = useCallback(async () => {
    if (vsrActiveRef.current) return;
    vsrActiveRef.current = true;
    setVsrHolding(true);
    setNotice('Capturing silent mouth movement… release Right Ctrl / F9 to decode.');
    try {
      await captureVsrStart(hubUrl);
    } catch {
      vsrActiveRef.current = false;
      setVsrHolding(false);
      setNotice('Start the local Media Hub (scripts/media_hub/server.py) to enable Push-to-Mouth capture.');
    }
  }, [hubUrl]);

  const endVsr = useCallback(async () => {
    if (!vsrActiveRef.current) return;
    vsrActiveRef.current = false;
    setVsrHolding(false);
    setBusy(true);
    setNotice('Decoding mouth clip with meeting context…');
    try {
      const result = await captureVsrStop({ lastQuestion, glossary }, hubUrl);
      setProposal(result);
      setNotice('Review the proposed sentence before pressing Enter to speak.');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Lip-reading endpoint unavailable.');
    } finally {
      setBusy(false);
    }
  }, [glossary, hubUrl, lastQuestion]);

  // Safe Push-to-Mouth hotkey: Right Ctrl or F9 (never Space or bare Alt).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.code === 'ControlRight' || e.code === 'F9') && !e.repeat) {
        e.preventDefault();
        void beginVsr();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'ControlRight' || e.code === 'F9') {
        e.preventDefault();
        void endVsr();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [beginVsr, endVsr]);

  async function handleExpandShorthand() {
    const raw = shorthand.trim();
    if (!raw) return;
    setBusy(true);
    setNotice('Expanding shorthand…');
    const result = await expandShorthand(raw, glossary, hubUrl);
    setProposal(result);
    setBusy(false);
    setNotice(
      result.changedNumbers
        ? 'Warning: a number or date changed. Review carefully before speaking.'
        : 'Review draft, then press Enter to speak expanded or Shift+Enter for verbatim text.',
    );
  }

  async function handleSmoothVoice() {
    const raw = smoothInput.trim();
    if (!raw) return;
    setBusy(true);
    const result = await smoothDisfluency(raw, true, hubUrl);
    setProposal(result);
    setBusy(false);
    setNotice('Review smoothed text before speaking (numbers/dates preserved).');
  }

  async function handleDraftFromGlosses() {
    if (!glossQueue.length) return;
    setBusy(true);
    const result = await glossToSentence(glossQueue, glossary, hubUrl);
    setProposal(result);
    setBusy(false);
    setNotice('Review the translated sign sentence before speaking.');
  }

  async function toggleCallArm() {
    const nextArmed = !callArmed;
    if (status) {
      if (nextArmed) await startHubSession(hubUrl);
      const serverArmed = await setHubArmed(nextArmed, hubUrl);
      onCallArmedChange?.(nextArmed ? serverArmed : false);
      if (nextArmed && !serverArmed) {
        setNotice('Could not arm call output. Check Media Hub audio devices.');
        return;
      }
    } else {
      onCallArmedChange?.(nextArmed);
    }
    if (!nextArmed && destination === 'virtualMic') setDestination('private');
    setNotice(nextArmed ? 'Call output armed. Explicit Confirm & Speak can route to Virtual Mic.' : 'Call output disarmed. Previews stay private.');
  }

  async function handleFloorHold(phrase: string) {
    setFloorHoldText(phrase);
    const dest: DeliveryDestination = callArmed ? destination : 'private';
    if (dest === 'virtualMic') void triggerHubFloorHold(phrase, hubUrl);
    onSpeakText(phrase, dest);
  }

  async function handleClearFloorHold() {
    setFloorHoldText('');
    onStopSpeech();
    await clearHubFloorHold(hubUrl);
    await stopHubAudio(hubUrl);
  }

  async function updateHub(
    patch: Partial<{
      mode: BridgeMode;
      plateMode: PlateMode;
      assistiveBadge: boolean;
      transparentSigning: boolean;
      personalVsrEnabled: boolean;
    }>,
  ) {
    const next = await setHubState(patch, hubUrl);
    if (next) {
      setStatus(next);
      onHubStatusChange?.(next);
    }
  }

  async function handleRecordPlate() {
    setPlateRecording(true);
    setNotice('Look calmly at the camera for 5 seconds to record your seated reference plate.');
    const ok = await recordHubSeatedPlate(5, hubUrl);
    setTimeout(() => {
      setPlateRecording(false);
      void refreshStatus();
      setNotice(ok ? '5-second seated plate updated for Tier B.' : 'Media Hub offline — start it first.');
    }, 5200);
  }

  async function handleWipeAll() {
    const errors: string[] = [];
    const hubOk = status ? await wipeHubBiometrics(hubUrl) : true;
    if (!hubOk) errors.push('Media Hub wipe failed');
    const dbOk = await clearClipsDb();
    if (!dbOk) errors.push('Browser clip database wipe failed');
    setGlossary('');
    setLastQuestion('');
    setShorthand('');
    setSmoothInput('');
    setGlossQueue([]);
    setProposal(null);
    onCallArmedChange?.(false);
    setDestination('private');
    onWipeAllLocal?.();
    await refreshStatus();
    if (errors.length) {
      setNotice(`Partial wipe failure: ${errors.join(', ')}. Retry after resolving the error.`);
    } else {
      setNotice('All local biometrics, context history, seated plate, and saved clips wiped.');
    }
  }

  function confirmProposal(text: string, overrideDest?: DeliveryDestination) {
    const clean = text.trim();
    if (!clean) return;
    const requested = overrideDest ?? destination;
    const effectiveDest: DeliveryDestination =
      requested === 'virtualMic' && !callArmed
        ? 'private'
        : requested === 'presentation' && !presentationOpen
          ? 'private'
          : requested;
    if (proposal?.source === 'vsr' && status?.personalVsrEnabled) {
      void confirmPersonalVsrSample(clean, proposal.original, hubUrl);
    }
    onUseDraft(clean);
    onSpeakText(clean, effectiveDest);
    setProposal(null);
    setShorthand('');
    setSmoothInput('');
    setGlossQueue([]);
    setNotice(
      effectiveDest === 'virtualMic'
        ? 'Confirmed and sent to Virtual Mic.'
        : effectiveDest === 'presentation'
          ? 'Confirmed and shown on avatar window.'
          : 'Playing privately (disarmed rehearsal).',
    );
  }

  return (
    <section className="voice-bridge" aria-label="Real-You Call Bridge">
      <div className="row-between bridge-status-row">
        <div className="badge-row">
          <span className={status ? 'status-pill bridge-pill-ok' : 'status-pill'}>
            <Radio size={13} />
            {status ? (status.dryRun ? 'Media Hub (Dry Run)' : 'Media Hub Ready') : 'Media Hub Offline'}
          </span>
          {status && (
            <span className="status-pill">
              <Video size={13} />
              {status.virtualCamActive ? 'OBS Virtual Cam' : 'Virtual Cam Standby'}
            </span>
          )}
          {status && (
            <span className="status-pill">
              <Mic size={13} />
              {status.virtualMicDevice ? 'VB-Cable Mic' : 'Local Speakers Only'}
            </span>
          )}
          {status?.cloudConfigured && (
            <span className="status-pill">
              {status.cloudHealthy ? `Cloud ${status.cloudRttMs ?? 0} ms` : 'Lite Fallback'}
            </span>
          )}
        </div>
        <button
          type="button"
          className={callArmed ? 'btn btn-stop btn-compact' : 'chip-btn'}
          aria-pressed={callArmed}
          onClick={() => void toggleCallArm()}
        >
          {callArmed ? 'Disarm call' : 'Arm call output'}
        </button>
        <button
          type="button"
          className="chip-btn"
          disabled={checking}
          onClick={() => void refreshStatus()}
        >
          <RefreshCw size={13} /> {checking ? 'Checking…' : 'Refresh'}
        </button>
      </div>
      <div className="bridge-card">
        <div className="row-between">
          <h3>Output destination</h3>
          <div className="character-choice" role="group" aria-label="Speech destination">
            <button type="button" aria-pressed={destination === 'private'} onClick={() => setDestination('private')}>
              Private
            </button>
            <button
              type="button"
              disabled={!presentationOpen}
              aria-pressed={destination === 'presentation'}
              onClick={() => setDestination('presentation')}
            >
              Window
            </button>
            <button
              type="button"
              disabled={!callArmed}
              aria-pressed={destination === 'virtualMic'}
              onClick={() => setDestination('virtualMic')}
            >
              Virtual Mic
            </button>
          </div>
        </div>
        <small className="face-note">
          {callArmed
            ? 'Call output is armed. Private Preview in Speak always stays private.'
            : 'Disarmed by default. Nothing reaches Virtual Mic until you arm call output and confirm.'}
        </small>
      </div>

      {/* Pre-Call Guided Calibration & Audio/Lighting Check */}
      <CalibrationWizard
        status={status}
        hubUrl={hubUrl}
        plateRecording={plateRecording}
        onRecordPlate={() => void handleRecordPlate()}
        onRefresh={() => void refreshStatus()}
        onWipeAll={() => void handleWipeAll()}
        onToggleAssistiveBadge={(enabled) => void updateHub({ assistiveBadge: enabled })}
      />

      {/* Floor-Holders */}
      <div className="bridge-card">
        <div className="row-between">
          <h3><ShieldCheck size={15} /> Instant floor-holders</h3>
          {(floorHoldText || isSpeaking) && (
            <button type="button" className="chip-btn" onClick={() => void handleClearFloorHold()}>
              <Square size={12} /> Clear / Stop
            </button>
          )}
        </div>
        <div className="quick-phrases">
          {DEFAULT_FLOOR_HOLDERS.map((phrase) => (
            <button
              key={phrase}
              type="button"
              className="chip-btn"
              onClick={() => void handleFloorHold(phrase)}
            >
              {phrase}
            </button>
          ))}
        </div>
      </div>

      {/* Session Glossary */}
      <div className="bridge-card">
        <label className="field-label" htmlFor="bridge-glossary">Session glossary (names, acronyms, prices)</label>
        <input
          id="bridge-glossary"
          className="input"
          placeholder="e.g., Acme Corp, $45k, Oct 15, Q3 launch"
          value={glossary}
          onChange={(e) => setGlossary(e.target.value)}
          onBlur={() => { if (status) void pushHubGlossary(glossary, hubUrl); }}
        />
      </div>

      {/* Shorthand -> Fluent Draft */}
      <div className="bridge-card">
        <label className="field-label" htmlFor="bridge-shorthand">
          <Sparkles size={14} /> Shorthand → Fluent reply (never auto-speaks)
        </label>
        <div className="bridge-input-row">
          <input
            id="bridge-shorthand"
            className="input"
            placeholder="q3 budget 45k, ships oct 15"
            value={shorthand}
            onChange={(e) => setShorthand(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.repeat) return;
              if (e.key === 'Enter' && e.shiftKey) {
                e.preventDefault();
                e.stopPropagation();
                confirmProposal(shorthand);
              } else if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                void handleExpandShorthand();
              }
            }}
          />
          <button
            type="button"
            className="btn btn-primary btn-compact"
            disabled={!shorthand.trim() || busy}
            onClick={() => void handleExpandShorthand()}
          >
            Expand
          </button>
          <button
            type="button"
            className="chip-btn"
            disabled={!shorthand.trim()}
            onClick={() => confirmProposal(shorthand)}
          >
            Speak exact
          </button>
        </div>
      </div>

      {/* Beta Disfluency Cleaner */}
      <div className="bridge-card">
        <label className="field-label" htmlFor="bridge-smooth">
          Voice Smooth (Beta · strip repeats &amp; prolongations)
        </label>
        <div className="bridge-input-row">
          <input
            id="bridge-smooth"
            className="input"
            placeholder="b-b-budget is uh $45,000 on sss-sunday"
            value={smoothInput}
            onChange={(e) => setSmoothInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handleSmoothVoice();
              }
            }}
          />
          <button
            type="button"
            className="chip-btn"
            disabled={!smoothInput.trim() || busy}
            onClick={() => void handleSmoothVoice()}
          >
            Clean draft
          </button>
        </div>
      </div>

      {/* Hidden-Hand Sign Gloss Queue */}
      <div className="bridge-card">
        <div className="row-between">
          <h3><Hand size={15} /> Sign gloss queue</h3>
          <div className="badge-row">
            <button
              type="button"
              className="chip-btn"
              disabled={!glossQueue.length || busy}
              onClick={() => void handleDraftFromGlosses()}
            >
              Draft sentence
            </button>
            <button
              type="button"
              className="chip-btn"
              disabled={!glossQueue.length}
              onClick={() => setGlossQueue([])}
            >
              Clear
            </button>
          </div>
        </div>
        <div className="bridge-gloss-readout" data-testid="bridge-gloss-readout">
          {glossQueue.length ? glossQueue.join(' → ') : 'Waiting for sign gestures (or tap sample glosses below).'}
        </div>
        <div className="quick-phrases">
          {DEMO_GLOSSES.map((g) => (
            <button
              key={g}
              type="button"
              className="chip-btn"
              onClick={() => setGlossQueue((prev) => [...prev.slice(-11), g])}
            >
              + {g}
            </button>
          ))}
        </div>
      </div>

      {/* Push-to-Mouth VSR */}
      <div className="bridge-card">
        <div className="row-between">
          <h3>Push-to-Mouth lip reading (USR 2.0)</h3>
          <button
            type="button"
            className={vsrHolding ? 'btn btn-stop btn-compact' : 'chip-btn'}
            onMouseDown={() => void beginVsr()}
            onMouseUp={() => void endVsr()}
            onMouseLeave={() => { if (vsrHolding) void endVsr(); }}
          >
            {vsrHolding ? 'Release to decode…' : 'Hold to mouth (Right Ctrl / F9)'}
          </button>
        </div>
        <input
          className="input"
          aria-label="Last client question"
          placeholder="Recent client question for homophene context (e.g., When is the app ready?)"
          value={lastQuestion}
          onChange={(e) => setLastQuestion(e.target.value)}
          onBlur={() => { if (status && lastQuestion.trim()) void pushHubTranscript(lastQuestion, 'client', hubUrl); }}
        />
        <label className="inline-toggle">
          <input
            type="checkbox"
            checked={Boolean(status?.personalVsrEnabled)}
            disabled={!status}
            onChange={(e) => void updateHub({ personalVsrEnabled: e.target.checked })}
          />
          <span>Opt-in: save confirmed mouth clips locally for future LoRA ({status?.personalVsrCount ?? 0} saved)</span>
        </label>
      </div>

      {/* Diff-highlighted Confirm Gate */}
      {proposal && (
        <div className="bridge-confirm" role="region" aria-label="Confirm before speaking" data-testid="bridge-confirm-box">
          <div className="row-between">
            <strong>Confirm before speaking · {proposal.source} ({proposal.provider})</strong>
            <button type="button" className="chip-btn" aria-label="Discard proposal" onClick={() => setProposal(null)}>
              <X size={13} />
            </button>
          </div>
          {proposal.changedNumbers && (
            <div className="bridge-warning" role="alert">
              <AlertTriangle size={14} /> {proposal.warnings.join(' · ')}
            </div>
          )}
          <div className="bridge-diff" aria-label="Word differences">
            {proposal.diff.map((part, idx) => (
              <span
                key={idx}
                className={`diff-${part.kind}${part.isNumeric ? ' diff-num' : ''}`}
              >
                {part.text}{' '}
              </span>
            ))}
          </div>
          {proposal.hypotheses && proposal.hypotheses.length > 1 && (
            <div className="quick-phrases">
              {proposal.hypotheses.map((h) => (
                <button
                  key={h}
                  type="button"
                  className="chip-btn"
                  onClick={() =>
                    setProposal(
                      buildLocalProposal(proposal.source, proposal.original, h, proposal.provider, {
                        ...(proposal.hypotheses ? { hypotheses: proposal.hypotheses } : {}),
                        ...(proposal.latencyMs !== undefined ? { latencyMs: proposal.latencyMs } : {}),
                      }),
                    )
                  }
                >
                  {h}
                </button>
              ))}
            </div>
          )}
          <div className="meeting-actions">
            <button
              type="button"
              className="btn btn-primary btn-compact"
              onClick={() => confirmProposal(proposal.proposed)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.repeat) return;
                if (e.key === 'Enter' && e.shiftKey) {
                  e.preventDefault();
                  e.stopPropagation();
                  confirmProposal(proposal.original);
                }
              }}
            >
              <Check size={14} /> Confirm &amp; Speak ({destination === 'virtualMic' && callArmed ? 'Virtual Mic' : destination === 'presentation' && presentationOpen ? 'Window' : 'Private'})
            </button>
            <button type="button" className="chip-btn" onClick={() => confirmProposal(proposal.original)}>
              Speak verbatim
            </button>
            <button type="button" className="chip-btn" onClick={() => { onUseDraft(proposal.proposed); setProposal(null); }}>
              Edit in draft
            </button>
          </div>
        </div>
      )}

      {/* Tier A / Tier B / Transparent Signing & Disclosure */}
      <div className="bridge-card">
        <div className="row-between">
          <h3>Camera view &amp; visibility</h3>
          <div className="character-choice" role="group" aria-label="Output plate mode">
            <button
              type="button"
              aria-pressed={!status?.transparentSigning && (status?.plateMode ?? 'tier-a') === 'tier-a'}
              onClick={() => void updateHub({ transparentSigning: false, plateMode: 'tier-a' })}
            >
              Tier A · Headshot
            </button>
            <button
              type="button"
              aria-pressed={!status?.transparentSigning && status?.plateMode === 'tier-b'}
              onClick={() => void updateHub({ transparentSigning: false, plateMode: 'tier-b' })}
            >
              Tier B · Plate
            </button>
            <button
              type="button"
              aria-pressed={Boolean(status?.transparentSigning)}
              onClick={() => void updateHub({ transparentSigning: true })}
            >
              Wide · Show Hands
            </button>
          </div>
        </div>
        <div className="meeting-actions">
          <button type="button" className="chip-btn" disabled={plateRecording || !status} onClick={() => void handleRecordPlate()}>
            {plateRecording ? 'Recording 5s plate…' : status?.plateReady ? 'Re-record 5s seated plate' : 'Record 5s seated plate'}
          </button>
          <label className="inline-toggle">
            <input
              type="checkbox"
              checked={status?.assistiveBadge ?? true}
              disabled={!status}
              onChange={(e) => void updateHub({ assistiveBadge: e.target.checked })}
            />
            <span>Show “Assisted voice” badge</span>
          </label>
        </div>
      </div>

      {notice && <p className="face-note" role="status">{notice}</p>}
    </section>
  );
}
