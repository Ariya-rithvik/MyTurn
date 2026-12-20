import Mirror, { MirrorView } from '../mirror/Mirror.js';
import { AgentSwarmPanel } from '../mirror/AgentSwarmPanel.js';
import { speakWithVisemes } from '../mirror/liveSpeech.js';
import { ScanFace, Users, X } from 'lucide-react';
import type { LiveAvatarState, Motion, MouthPose } from '@myturn/protocol';
import { ToastTree } from '../components/ToastTree.js';
import { ArrowRight, ArrowUpRight, Dices, Expand, Minimize2, MoonStar, Snowflake, Sparkles, UsersRound, MessageCircleHeart, LockKeyhole } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  buildJoinUrl,
  DEFAULT_PROMPT,
  DEFAULT_ROOM_NAME,
  PROTOCOL_VERSION,
  type ClientSession,
  type ConnectionStatus,
  type CreateRoomResult,
  type PublicPlaybackSummary,
  type PublicRoomState,
  type Transport,
} from '../transport/index.js';
import { Garland } from '../components/Garland.js';
import { StarCharacter } from '../components/StarCharacter.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { useStageAudio } from '../hooks/useStageAudio.js';

function createReqId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export interface HostStageViewProps {
  transport: Transport;
  reducedMotion: boolean;
  onToggleReducedMotion: () => void;
  onNavigateJoin: () => void;
}

type ConfirmAction = 'clear_turn' | 'close_room' | null;

export function HostStageView({
  transport,
  reducedMotion,
  onToggleReducedMotion,
  onNavigateJoin,
}: HostStageViewProps) {
  const [roomNameInput, setRoomNameInput] = useState(DEFAULT_ROOM_NAME);
  const [promptInput, setPromptInput] = useState(DEFAULT_PROMPT);
  const [mirrorOpen,setMirrorOpen] = useState(() => new URLSearchParams(location.search).has('mirror'));
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    if (mirrorOpen && dialog.current && !dialog.current.open) dialog.current.showModal();
  },[mirrorOpen]);
  const [motion,setMotion] = useState<Motion|null>(null);
  const [stageLiveMouth, setStageLiveMouth] = useState<MouthPose>('rest');
  const [showAgentSwarm, setShowAgentSwarm] = useState(false);
  const seenUtterancesRef = useRef<Set<string>>(new Set());
  const stopStageLiveSpeechRef = useRef<(() => void) | null>(null);
  const [presenting, setPresenting] = useState(false);
  const [questionIndex, setQuestionIndex] = useState(0);
  const questions = [
    DEFAULT_PROMPT, 'What small kindness will you remember this year?',
    'Which moment would you wrap up and give to everyone here?',
    'What made you laugh the hardest this year?',
    'What tradition should we start together?',
    'Who deserves a little extra cheer tonight?',
  ];
  // Focus management for confirmation modal
  useEffect(() => {
    if (!presenting) return;
    const exit = (event: KeyboardEvent) => { if (event.key === 'Escape') setPresenting(false); };
    window.addEventListener('keydown', exit);
    return () => window.removeEventListener('keydown', exit);
  }, [presenting]);
  const [creating, setCreating] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);

  const [createdRoom, setCreatedRoom] = useState<CreateRoomResult | null>(null);
  const [roomState, setRoomState] = useState<PublicRoomState | null>(null);
  const [displayedPlayback, setDisplayedPlayback] = useState<PublicPlaybackSummary | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('disconnected');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [showQr, setShowQr] = useState(true);
  const [copiedNotice, setCopiedNotice] = useState(false);
  const revision = useRef(0);
  const [hostError, setHostError] = useState<string | null>(null);

  // Independent stage preferences
  const [staticCharacter, setStaticCharacter] = useState(false);
  const [showCaptions, setShowCaptions] = useState(true);
  const [muted, setMuted] = useState(false);

  // Modal confirmation with predictable focus restoration
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const lastTriggerRef = useRef<HTMLButtonElement | null>(null);

  const stageSession = useMemo<ClientSession | null>(
    () =>
      createdRoom
        ? {
            roomId: createdRoom.roomId,
            role: 'stage',
            credential: createdRoom.displayCredential,
          }
        : null,
    [createdRoom],
  );

  const hostSession = useMemo<ClientSession | null>(
    () =>
      createdRoom
        ? {
            roomId: createdRoom.roomId,
            role: 'host',
            credential: createdRoom.hostCredential,
          }
        : null,
    [createdRoom],
  );

  const handleWatchdogClear = useCallback(() => {
    setDisplayedPlayback(null);
  }, []);

  const audio = useStageAudio({
    transport,
    stageSession,
    activePlayback: displayedPlayback,
    connectionStatus,
    muted,
    onClearedByWatchdog: handleWatchdogClear,
  });

  const joinUrl = useMemo(() => {
    if (!createdRoom || typeof window === 'undefined') return '';
    return buildJoinUrl(window.location.origin, createdRoom.roomId, createdRoom.guestInviteSecret);
  }, [createdRoom]);

  // Generate QR locally whenever joinUrl changes
  // Focus management for confirmation modal
  useEffect(() => {
    if (!joinUrl) {
      setQrDataUrl('');
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(joinUrl, {
      width: 200,
      margin: 1,
      color: { dark: '#091815', light: '#f8f4e8' },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [joinUrl]);

  // Subscribe stage session to room events
  // Focus management for confirmation modal
  useEffect(() => {
    if (!stageSession) return;
    revision.current = 0;
    let motionTimer: ReturnType<typeof setTimeout> | undefined;
    let latestMotion = -1;
    let speakerTurn: string | null = null;

    const unsubscribe = transport.connect(
      stageSession,
      (event) => {
        if (event.type !== 'CLOSED' && event.revision < revision.current) {
          return;
        }
        if (event.revision > revision.current) {
          revision.current = event.revision;
        }

        if (event.type === 'STATE') {
          if (event.state.turnId !== speakerTurn) {
            latestMotion=-1;
            speakerTurn=event.state.turnId;
            setMotion(null);
            stopStageLiveSpeechRef.current?.();
            setStageLiveMouth('rest');
          }
          setRoomState(event.state);
          setDisplayedPlayback(event.state.activePlayback);
          if (event.state.status === 'CLOSED') {
            audio.stopImmediately();
            stopStageLiveSpeechRef.current?.();
          }
        } else if (event.type === 'PLAYBACK') {
          setDisplayedPlayback({
            playbackId: event.playbackId,
            mode: event.mode,
            turnId: event.turnId,
            caption: event.caption,
            expression: event.expression,
            expiry: event.expiry,
            leaseExpiresAt: event.leaseExpiresAt,
          });
        } else if (event.type === 'STOPPED') {
          audio.stopImmediately();
          stopStageLiveSpeechRef.current?.();
          setMotion(null);
          setStageLiveMouth('rest');
          setDisplayedPlayback(null);
        } else if (event.type === 'CLOSED') {
          audio.stopImmediately();
          stopStageLiveSpeechRef.current?.();
          setMotion(null);
          setStageLiveMouth('rest');
          setDisplayedPlayback(null);
          setRoomState((prev) => (prev ? { ...prev, status: 'CLOSED', activePlayback: null, activeAlias: null, turnId: null } : prev));
        }
      },
      status => {
        if (status !== 'connected') {
          setMotion(null);
          stopStageLiveSpeechRef.current?.();
        }
        setConnectionStatus(status);
      },
      frame => {
        if (frame.turnId !== speakerTurn || frame.seq <= latestMotion) return;
        latestMotion = frame.seq;
        clearTimeout(motionTimer);
        const active = frame.pose || frame.live;
        setMotion(active ? frame : null);
        if (active) {
          motionTimer = setTimeout(() => {
            setMotion(null);
            setStageLiveMouth('rest');
          }, frame.pose ? 1250 : 4000);
        }
      },
    );

    return () => {
      clearTimeout(motionTimer);
      stopStageLiveSpeechRef.current?.();
      unsubscribe();
    };
  }, [audio.stopImmediately, stageSession, transport]);

  // End a live line on stop, timeout, mute, or when regular card playback takes over.
  const hasMotion = !!motion;
  useEffect(() => {
    if (!hasMotion || muted || !audio.audioEnabled || displayedPlayback) {
      stopStageLiveSpeechRef.current?.();
      stopStageLiveSpeechRef.current = null;
      setStageLiveMouth('rest');
    }
  }, [audio.audioEnabled, displayedPlayback, hasMotion, muted]);

  // Only an explicitly sent line contains an utterance ID. Heartbeats carry captions only.
  useEffect(() => {
    const live = motion?.live;
    if (!live?.utteranceId || !live.spokenWord) return;
    if (seenUtterancesRef.current.has(live.utteranceId)) return;
    seenUtterancesRef.current.add(live.utteranceId);
    if (seenUtterancesRef.current.size > 200) {
      const first = seenUtterancesRef.current.values().next().value;
      if (first) seenUtterancesRef.current.delete(first);
    }
    if (displayedPlayback) return;
    stopStageLiveSpeechRef.current?.();
    stopStageLiveSpeechRef.current = speakWithVisemes(live.spokenWord, {
      muteAudio: muted || !audio.audioEnabled,
      onPose: (p) => setStageLiveMouth(p),
      onEnd: () => setStageLiveMouth('rest'),
    });
  }, [audio.audioEnabled, displayedPlayback, motion?.live?.spokenWord, motion?.live?.utteranceId, muted]);
  // Focus management for confirmation modal
  useEffect(() => {
    if (confirmAction) {
      cancelBtnRef.current?.focus();
    } else if (lastTriggerRef.current) {
      lastTriggerRef.current.focus();
      lastTriggerRef.current = null;
    }
  }, [confirmAction]);

  const handleStartRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating) return;
    setCreating(true);
    setSetupError(null);
    try {
      const created = await transport.createRoom({
        roomName: roomNameInput,
        prompt: promptInput,
      });
      setPresenting(false);
      setMuted(false);
      setCreatedRoom(created);
      setRoomState(created.state);
      setDisplayedPlayback(null);
      setShowQr(true);
    } catch (err) {
      setSetupError(err instanceof Error ? err.message : 'Could not start the room.');
    } finally {
      setCreating(false);
    }
  };

  const handleCopyInvite = async () => {
    if (!joinUrl) return;
    try {
      await navigator.clipboard.writeText(joinUrl);
      setCopiedNotice(true);
      setTimeout(() => setCopiedNotice(false), 2400);
    } catch {
      setHostError('Could not copy automatically. Select and copy the link text shown.');
    }
  };

  const sendHostCommand = async (
    kind: 'LOCK' | 'STOP' | 'PASS' | 'CLOSE',
    payload: Record<string, unknown>,
  ) => {
    if (!hostSession) return;
    setHostError(null);
    try {
      if (kind === 'STOP') {
        audio.stopImmediately();
        stopStageLiveSpeechRef.current?.();
        setMotion(null);
        setStageLiveMouth('rest');
      }
      const res = await transport.send(hostSession, {
        v: PROTOCOL_VERSION,
        requestId: createReqId(),
        roomId: hostSession.roomId,
        ...(roomState?.turnId ? { turnId: roomState.turnId } : {}),
        kind,
        payload: payload as never,
      });
      if (res.revision < revision.current) return;
      revision.current = res.revision;
      setRoomState(res.state);
      if (res.ok && (kind === 'STOP' || kind === 'PASS' || kind === 'CLOSE')) {
        audio.stopImmediately();
        setDisplayedPlayback(null);
      }
      if (!res.ok && res.error) {
        setHostError(res.error.message);
      }
    } catch (err) {
      setHostError(err instanceof Error ? err.message : 'Host action failed.');
    }
  };

  if (!createdRoom || !roomState) {
    return (
      <div className="app-shell welcome">
        <header className="top-bar">
          <div className="brand-mark"><img src="/star.svg" alt="" />MyTurn</div>
          <div className="badge-row">
            <StatusBadge mode={transport.mode} />
            <button className="btn btn-ghost mirror-launch" type="button" onClick={()=>setMirrorOpen(true)}>
              <ScanFace size={18}/> Try live avatar
            </button>
            <button className="btn btn-ghost" type="button" onClick={onNavigateJoin}>
              Join a toast <ArrowUpRight size={17} />
            </button>
          </div>
        </header>

        {mirrorOpen && <dialog className="mirror-dialog" aria-label="Try live avatar" ref={dialog}
          onClose={()=>setMirrorOpen(false)}>
          <button className="btn btn-ghost close-mirror" type="button" aria-label="Close preview"
            onClick={()=>dialog.current?.close()}><X size={19}/></button>
          <Mirror standalone reducedMotion={reducedMotion} />
        </dialog>}
        <main className="welcome-main">
          <div className="sky-star" aria-hidden="true">
            <StarCharacter expression="smiling" mouthPose="rest" isTalking={false}
              hasTimedVisemes={false} reducedMotion={reducedMotion} staticMode={false} />
          </div>
          <section className="setup-shell" aria-labelledby="setup-heading">
            <div className="eyebrow"><Snowflake size={18} /> The Christmas toast</div>
            <h1 id="setup-heading" className="setup-title">
              One toast,<br/><em>many voices.</em>
            </h1>
            <p className="setup-subtitle">
              Gather around this screen. Friends join by phone to say a line, let the star speak, or share a caption.
            </p>
            <form onSubmit={handleStartRoom} className="host-panel">
              <div className="field-group">
                <label className="field-label" htmlFor="room-name-input">
                  Gathering name
                </label>
                <div className="icon-input"><UsersRound size={19} />
                <input
                  id="room-name-input"
                  className="input"
                  value={roomNameInput}
                  onChange={(e) => setRoomNameInput(e.target.value)}
                  maxLength={48}
                  required
                /></div>
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor="room-prompt-input">
                  Toast question
                </label>
                <div className="icon-input question-field"><MessageCircleHeart size={19}/>
                <textarea
                  rows={1}
                  id="room-prompt-input"
                  className="input"
                  value={promptInput}
                  onChange={(e) => setPromptInput(e.target.value.replace(/[\r\n]+/g, ' '))}
                  maxLength={140}
                  required
                />
                <button className="shuffle" type="button" aria-label="Try another question" title="Try another question" onClick={() => {
                  const next = (questionIndex + 1) % questions.length;
                  setQuestionIndex(next);
                  setPromptInput(questions[next]!);
                }}><Dices size={21}/></button></div>
                <span className="sr-only" aria-live="polite">{questions[questionIndex]}</span>
              </div>

              {setupError && (
                <div className="alert-box" role="alert">
                  <span>{setupError}</span>
                </div>
              )}

              <button type="submit" className="btn btn-primary" disabled={creating}>
                {creating ? 'Starting toast...' : 'Start a Christmas toast'} <ArrowRight size={21}/>
              </button>
            </form>

            <div className="privacy-note"><LockKeyhole size={14} /> Private drafts <span>·</span> No mic or camera needed</div>
          </section>
        </main>
      </div>
    );
  }

  const isClosed = roomState.status === 'CLOSED';
  const activityLabel =
    roomState.turnActivity === 'PLAYING'
      ? 'Character speaking'
      : roomState.turnActivity === 'PREPARING'
        ? 'Preparing line...'
        : roomState.turnActivity === 'SPEAKING_SELF'
          ? 'Speaking in the room'
          : roomState.turnActivity === 'SHOWING_TEXT'
            ? 'Sharing caption'
            : motion?.turnId === roomState.turnId
              ? 'Sharing live avatar'
              : roomState.takingMoreTime
              ? 'Taking a moment'
              : roomState.activeAlias
                ? 'Composing privately'
                : 'Waiting for next guest';

  return (
    <div className={presenting && !isClosed ? 'app-shell live presenting' : 'app-shell live'}>
      <header className="top-bar">
        <div className="brand-mark">
          <img src="/star.svg" alt=""/>
          <span>{roomState.roomName}</span>
        </div>
        <StatusBadge
          mode={transport.mode}
          connectionStatus={isClosed ? 'closed' : connectionStatus}
          audioSource={audio.audioSource}
        />
        {!isClosed && <div className="badge-row">
          {!presenting && <button
            type="button"
            className={showAgentSwarm ? 'btn btn-primary' : 'btn btn-ghost'}
            aria-pressed={showAgentSwarm}
            onClick={() => setShowAgentSwarm((v) => !v)}
          >
            <Users size={17} /> 200 Agents
          </button>}
          {presenting && <button className="btn btn-stop" disabled={!roomState.turnId}
            onClick={() => void sendHostCommand('STOP', { reason: 'HOST_CLEAR' })}>Silence stage</button>}
          <button className="btn btn-ghost" aria-pressed={presenting} onClick={() => {
            setShowAgentSwarm(false);
            setPresenting(!presenting);
          }}>
            {presenting ? <Minimize2 size={17}/> : <Expand size={17}/>}
            {presenting ? 'Show controls' : 'Present'}
          </button>
        </div>}
      </header>

      {presenting && hostError && <div className="alert-box" role="alert">{hostError}</div>}
      <main className={displayedPlayback && displayedPlayback.caption.length > 115
        ? 'stage-main stage-main--active long-line' : 'stage-main stage-main--active'}>
        <section className="stage-theater" aria-label="Shared toast stage">
          <Garland lightCount={roomState.lightCount} reducedMotion={reducedMotion} />

          <h1 className="stage-prompt">{isClosed ? 'Here’s to all of us!' : roomState.prompt}</h1>

          {!isClosed && <div className="stage-meta-row" aria-live="polite">
            <span data-testid="stage-active-alias">
              {roomState.activeAlias ? `Now: ${roomState.activeAlias}` : 'Open floor'}
            </span>
            <span aria-hidden="true">•</span>
            <span data-testid="stage-activity">{activityLabel}</span>
            <span aria-hidden="true">•</span>
            <span data-testid="stage-queue-count">
              {roomState.queueCount} {roomState.queueCount === 1 ? 'person waiting' : 'people waiting'}
            </span>
            {roomState.treeLights > 0 && (
              <>
                <span aria-hidden="true">•</span>
                <span className="status-pill" data-testid="tree-lights-count">
                  ★ Tree lit by {roomState.treeLights}
                </span>
              </>
            )}
          </div>}

          {!isClosed && !audio.audioEnabled && !muted && (
            <div className="confirm-box" role="region" aria-label="Stage sound setup">
              <div className="row-between">
                <div>
                  <strong>
                    {audio.chimeStatus === 'confirming'
                      ? 'Did you hear the chime?'
                      : 'Enable stage sound'}
                  </strong>
                  <p className="muted" style={{ margin: '0.2rem 0 0' }}>
                    {audio.chimeStatus === 'confirming'
                      ? 'Choose captions only if you didn’t hear it.'
                      : 'Play a short chime to check your speakers.'}
                  </p>
                </div>
                <div className="badge-row">
                  {audio.chimeStatus === 'confirming' ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => {
                          setMuted(false);
                          void audio.confirmSound();
                        }}
                      >
                        Yes, sound works
                      </button>
                      <button
                        type="button"
                        className="btn btn-compact"
                        onClick={() => void audio.enableSound()}
                      >
                        Play chime again
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => {
                        setMuted(false);
                        void audio.enableSound();
                      }}
                    >
                      Enable sound
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost btn-compact"
                    onClick={() => {
                      setMuted(true);
                      void audio.disableSound();
                    }}
                  >
                    Captions only
                  </button>
                </div>
              </div>
            </div>
          )}

          {audio.audioWarning && (
            <div className="alert-box" role="alert">
              <span>{audio.audioWarning}</span>
            </div>
          )}

          <div className="performers">
            <ToastTree lights={roomState.treeLights} />
            {!isClosed && !staticCharacter && motion?.turnId === roomState.turnId && (motion?.pose || motion?.live) ? (() => {
              const effectiveLive: LiveAvatarState | null = audio.isPlaying || stageLiveMouth !== 'rest'
                ? {
                    ...motion.live,
                    expression: displayedPlayback?.expression ?? motion.live?.expression ?? 'neutral',
                    mouthPose: audio.isPlaying ? audio.mouthPose : stageLiveMouth,
                    inputSource: 'hybrid',
                    speaking: true,
                  }
                : motion.live ?? null;
              return (
                <div className="stage-human">
                  <MirrorView pose={motion.pose} live={effectiveLive} />
                </div>
              );
            })() :
            <StarCharacter
              expression={displayedPlayback?.expression ?? 'smiling'}
              mouthPose={audio.mouthPose}
              isTalking={audio.isPlaying}
              hasTimedVisemes={audio.hasTimedVisemes}
              staticMode={staticCharacter}
              reducedMotion={reducedMotion}
            />}
          </div>

          {!presenting && !isClosed && motion?.turnId === roomState.turnId && motion.live && (
            <div className="stage-live-telemetry" data-testid="stage-live-telemetry">
              <span className="status-pill">Mouth: {stageLiveMouth !== 'rest' ? stageLiveMouth : motion.live.mouthPose}</span>
              <span className="status-pill">Expression: {motion.live.inputSource === 'camera' && motion.live.expression === 'neutral'
                ? 'mirroring' : motion.live.expression}</span>
              {motion.live.predictedWord && (
                <span className="status-pill status-pill--warn">
                  Predicted: “{motion.live.predictedWord}”
                </span>
              )}
            </div>
          )}

          {!isClosed && showAgentSwarm && (
            <AgentSwarmPanel
              pose={motion?.turnId === roomState.turnId ? motion.pose : null}
              live={
                motion?.turnId === roomState.turnId && motion.live
                  ? {
                      ...motion.live,
                      mouthPose: stageLiveMouth !== 'rest' ? stageLiveMouth : motion.live.mouthPose,
                    }
                  : null
              }
              transport={transport}
              roomId={createdRoom.roomId}
              credential={createdRoom.displayCredential}
              speakerAlias={roomState.activeAlias}
            />
          )}

          {(showCaptions || displayedPlayback?.mode === 'CAPTION' || Boolean(motion?.live?.text) || isClosed) && (
            <div className="stage-caption-box" aria-live="polite" data-testid="stage-caption-box">
              {isClosed ? (
                <p className="stage-caption-text">
                  The toast has ended. Thank you for celebrating together.
                </p>
              ) : displayedPlayback ? (
                <>
                  <p className="stage-caption-text" data-testid="stage-caption-text">
                    {displayedPlayback.caption}
                  </p>
                  <p className="stage-caption-speaker">
                    Shared by {roomState.activeAlias ?? 'Guest'}
                  </p>
                </>
              ) : motion?.turnId === roomState.turnId && motion.live?.text ? (
                <>
                  <p className="stage-caption-text" data-testid="stage-live-caption">
                    {motion.live.text}
                  </p>
                  <p className="stage-caption-speaker">
                    Live from {roomState.activeAlias ?? 'Guest'} · {motion.live.expression}
                  </p>
                </>
              ) : roomState.turnActivity === 'SPEAKING_SELF' && roomState.activeAlias ? (
                <p className="stage-caption-text">
                  {roomState.activeAlias} is sharing in their own voice
                </p>
              ) : (
                <p className="stage-caption-speaker">
                  {motion ? 'Live avatar' : roomState.activeAlias ? 'Take your time. The floor is yours.' : 'Save your place on your phone to take a turn.'}
                </p>
              )}
            </div>
          )}
        </section>

        <aside className="host-panel" aria-label="Host controls">
          {!isClosed && <section className="card host-panel">
            <div className="row-between">
              <h2 style={{ margin: 0, fontSize: '1.05rem' }}><Sparkles size={18}/> Invite guests</h2>
              <button
                type="button"
                className="btn btn-ghost btn-compact"
                onClick={() => setShowQr((prev) => !prev)}
                aria-expanded={showQr}
              >
                {showQr ? 'Hide QR' : 'Show QR'}
              </button>
            </div>

            {showQr && !isClosed && (
              <>
                {qrDataUrl && (
                  <div className="qr-frame">
                    <img src={qrDataUrl} alt="QR code for guests to join this toast" />
                  </div>
                )}
                <p className="muted" style={{ margin: 0 }}>
                  {transport.mode === 'local' && ['localhost','127.0.0.1'].includes(location.hostname)
                    ? 'This link works on this computer. For phones, start dev:lan and open its Wi-Fi address.'
                    : 'Scan this code with your phone camera to join.'}
                </p>
                <div className="control-grid">
                  <input aria-label="Private invite link" className="input" readOnly value={joinUrl}
                    onFocus={event => event.currentTarget.select()} />
                  <button type="button" className="btn btn-primary" onClick={() => void handleCopyInvite()}>
                    Copy invite link
                  </button>
                </div>
                <span className="sr-only" aria-live="polite">
                  {copiedNotice ? 'Invite link copied to clipboard' : ''}
                </span>
                {copiedNotice && (
                  <span className="status-pill" aria-hidden="true">
                    Invite link copied
                  </span>
                )}
              </>
            )}
          </section>}

          <section className="card host-panel">
            <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Room controls</h2>
            {hostError && (
              <div className="alert-box" role="alert">
                <span>{hostError}</span>
              </div>
            )}
            <div className="control-grid">
              <button
                type="button"
                className="btn"
                disabled={isClosed}
                onClick={() => void sendHostCommand('LOCK', { locked: !roomState.locked })}
              >
                {roomState.locked ? 'Unlock joins' : 'Lock joins'}
              </button>
              <button
                type="button"
                className="btn btn-stop"
                disabled={isClosed || !roomState.turnId}
                onClick={() => void sendHostCommand('STOP', { reason: 'HOST_CLEAR' })}
              >
                Silence stage
              </button>
              <button
                type="button"
                className="btn"
                disabled={isClosed || !roomState.activeAlias}
                onClick={(e) => {
                  lastTriggerRef.current = e.currentTarget;
                  setConfirmAction('clear_turn');
                }}
              >
                Clear stuck turn
              </button>
              <button
                type="button"
                className="btn"
                disabled={isClosed}
                onClick={(e) => {
                  lastTriggerRef.current = e.currentTarget;
                  setConfirmAction('close_room');
                }}
              >
                Close toast
              </button>
            </div>

            {isClosed && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  void audio.disableSound();
                  setCreatedRoom(null);
                  setRoomState(null);
                  setDisplayedPlayback(null);
                }}
              >
                Start a new toast
              </button>
            )}
          </section>

          {!isClosed && <section className="card host-panel display-options">
            <h2 style={{ margin: 0, fontSize: '1.05rem' }}><MoonStar size={17}/> Stage display options</h2>
            <div className="control-grid">
              <button
                type="button"
                className="btn btn-compact"
                aria-pressed={staticCharacter}
                onClick={() => setStaticCharacter((v) => !v)}
              >
                Static star: {staticCharacter ? 'On' : 'Off'}
              </button>
              <button
                type="button"
                className="btn btn-compact"
                aria-pressed={reducedMotion}
                onClick={onToggleReducedMotion}
              >
                Reduced motion: {reducedMotion ? 'On' : 'Off'}
              </button>
              <button
                type="button"
                className="btn btn-compact"
                aria-pressed={showCaptions}
                onClick={() => setShowCaptions((v) => !v)}
              >
                Captions: {showCaptions ? 'On' : 'Off'}
              </button>
              <button
                type="button"
                className="btn btn-compact"
                aria-pressed={muted}
                onClick={() => {
                  const nextMuted = !muted;
                  setMuted(nextMuted);
                  if (!nextMuted) {
                    void audio.enableSound();
                  } else {
                    void audio.disableSound();
                  }
                }}
              >
                Stage audio: {muted ? 'Muted' : audio.audioEnabled ? 'On' : 'Off'}
              </button>
            </div>
            {audio.chimeStatus === 'confirmed' && !muted && (
              <button
                type="button"
                className="btn btn-ghost btn-compact"
                onClick={() => void audio.enableSound()}
              >
                Play test chime again
              </button>
            )}
          </section>}
        </aside>
      </main>

      {confirmAction && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-modal-title"
          onKeyDown={(e) => {
            if (e.key === 'Escape') setConfirmAction(null);
            if (e.key === 'Tab') {
              const buttons = Array.from(e.currentTarget.querySelectorAll('button'));
              e.preventDefault();
              buttons.find(button => button !== document.activeElement)?.focus();
            }
          }}
        >
          <div className="modal-card">
            <h2 id="confirm-modal-title" style={{ margin: 0, fontSize: '1.15rem' }}>
              {confirmAction === 'clear_turn'
                ? 'Clear the current turn?'
                : 'Close this Christmas toast?'}
            </h2>
            <p className="muted" style={{ margin: 0 }}>
              {confirmAction === 'clear_turn'
                ? `This passes ${roomState.activeAlias ?? 'the current speaker'}'s turn cleanly without lighting a bulb or approving any text.`
                : 'This ends the session for all guests, clears active media, and closes the room.'}
            </p>
            <div className="row-between">
              <button
                ref={cancelBtnRef}
                type="button"
                className="btn btn-ghost"
                onClick={() => setConfirmAction(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-stop"
                onClick={() => {
                  const action = confirmAction;
                  setConfirmAction(null);
                  if (action === 'clear_turn') {
                    void sendHostCommand('PASS', {});
                  } else {
                    void sendHostCommand('CLOSE', {});
                  }
                }}
              >
                {confirmAction === 'clear_turn' ? 'Clear turn' : 'Close toast'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
