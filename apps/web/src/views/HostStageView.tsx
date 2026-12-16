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
  const [creating, setCreating] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);

  const [createdRoom, setCreatedRoom] = useState<CreateRoomResult | null>(null);
  const [roomState, setRoomState] = useState<PublicRoomState | null>(null);
  const [displayedPlayback, setDisplayedPlayback] = useState<PublicPlaybackSummary | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('disconnected');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [showQr, setShowQr] = useState(true);
  const [copiedNotice, setCopiedNotice] = useState(false);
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
  useEffect(() => {
    if (!stageSession) return;
    let highestRevision = 0;

    const unsubscribe = transport.connect(
      stageSession,
      (event) => {
        if (event.type !== 'CLOSED' && event.revision < highestRevision) {
          return;
        }
        if (event.revision > highestRevision) {
          highestRevision = event.revision;
        }

        if (event.type === 'STATE') {
          setRoomState(event.state);
          setDisplayedPlayback(event.state.activePlayback);
          if (event.state.status === 'CLOSED') {
            audio.stopImmediately();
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
          setDisplayedPlayback(null);
        } else if (event.type === 'CLOSED') {
          audio.stopImmediately();
          setDisplayedPlayback(null);
          setRoomState((prev) => (prev ? { ...prev, status: 'CLOSED', activePlayback: null } : prev));
        }
      },
      setConnectionStatus,
    );

    return () => {
      unsubscribe();
    };
  }, [audio.stopImmediately, stageSession, transport]);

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
      const res = await transport.send(hostSession, {
        v: PROTOCOL_VERSION,
        requestId: createReqId(),
        roomId: hostSession.roomId,
        kind,
        payload: payload as never,
      });
      setRoomState(res.state);
      if (kind === 'STOP' || kind === 'PASS' || kind === 'CLOSE') {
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
      <div className="app-shell">
        <header className="top-bar">
          <div className="brand-mark">
            <span aria-hidden="true">★</span>
            <span>MyTurn • Shared Stage</span>
          </div>
          <StatusBadge mode={transport.mode} connectionStatus="connected" />
        </header>

        <main className="stage-main">
          <section className="setup-shell card" aria-labelledby="setup-heading">
            <h1 id="setup-heading" className="setup-title">
              Start a Christmas toast
            </h1>
            <p className="setup-subtitle">
              Put this screen where everyone can see it. Friends join from their phones to speak in
              their own voice, hand a single line to the star, share text, or pass.
            </p>

            <form onSubmit={handleStartRoom} className="host-panel">
              <div className="field-group">
                <label className="field-label" htmlFor="room-name-input">
                  Gathering name
                </label>
                <input
                  id="room-name-input"
                  className="input"
                  value={roomNameInput}
                  onChange={(e) => setRoomNameInput(e.target.value)}
                  maxLength={48}
                  required
                />
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor="room-prompt-input">
                  Toast question
                </label>
                <input
                  id="room-prompt-input"
                  className="input"
                  value={promptInput}
                  onChange={(e) => setPromptInput(e.target.value)}
                  maxLength={140}
                  required
                />
              </div>

              {setupError && (
                <div className="alert-box" role="alert">
                  <span>{setupError}</span>
                </div>
              )}

              <button type="submit" className="btn btn-primary" disabled={creating}>
                {creating ? 'Starting toast...' : 'Start a Christmas toast'}
              </button>
            </form>

            <div className="row-between">
              <span className="muted">Joining someone else&apos;s toast on this device?</span>
              <button type="button" className="btn btn-ghost btn-compact" onClick={onNavigateJoin}>
                Open guest join
              </button>
            </div>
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
            : roomState.takingMoreTime
              ? 'Taking a moment'
              : roomState.activeAlias
                ? 'Composing privately'
                : 'Waiting for next guest';

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="brand-mark">
          <span aria-hidden="true">★</span>
          <span>{roomState.roomName}</span>
        </div>
        <StatusBadge
          mode={transport.mode}
          connectionStatus={isClosed ? 'closed' : connectionStatus}
          audioSource={audio.audioSource}
        />
      </header>

      <main className="stage-main stage-main--active">
        <section className="stage-theater" aria-label="Shared toast stage">
          <Garland lightCount={roomState.lightCount} reducedMotion={reducedMotion} />

          <h1 className="stage-prompt">{roomState.prompt}</h1>

          <div className="stage-meta-row" aria-live="polite">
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
          </div>

          {!isClosed && !audio.audioEnabled && (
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
                      ? 'Confirm your laptop speakers are audible, or switch to captions only.'
                      : 'Tap once so this browser allows the star character to speak. Guests can still use text captions if muted.'}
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

          <StarCharacter
            expression={displayedPlayback?.expression ?? 'smiling'}
            mouthPose={audio.mouthPose}
            isTalking={audio.isPlaying}
            hasTimedVisemes={audio.hasTimedVisemes}
            staticMode={staticCharacter}
            reducedMotion={reducedMotion}
          />

          {showCaptions && (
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
              ) : roomState.turnActivity === 'SPEAKING_SELF' && roomState.activeAlias ? (
                <p className="stage-caption-text">
                  {roomState.activeAlias} is sharing in their own voice
                </p>
              ) : (
                <p className="stage-caption-speaker">
                  Only lines a guest chooses to share appear here. Drafts remain private on each
                  phone.
                </p>
              )}
            </div>
          )}
        </section>

        <aside className="host-panel" aria-label="Host controls">
          <section className="card host-panel">
            <div className="row-between">
              <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Invite guests</h2>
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
                  Scan with a phone camera or share the private room invite link. Host controls
                  stay on this laptop.
                </p>
                <div className="control-grid">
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
          </section>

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
                disabled={isClosed}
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
                  setCreatedRoom(null);
                  setRoomState(null);
                  setDisplayedPlayback(null);
                }}
              >
                Start a new toast
              </button>
            )}
          </section>

          <section className="card host-panel">
            <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Stage display options</h2>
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
                    void audio.enableSound().then((ok) => {
                      if (ok) void audio.confirmSound();
                    });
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
          </section>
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
