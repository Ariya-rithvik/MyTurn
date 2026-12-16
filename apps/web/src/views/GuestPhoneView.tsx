import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ALLOWED_EXPRESSIONS,
  ALLOWED_VOICES,
  computeApprovalDigest,
  countCodepoints,
  DEFAULT_EXPRESSION,
  DEFAULT_VOICE,
  LEASE_RENEW_INTERVAL_MS,
  MAX_LINE_CODEPOINTS,
  MAX_LINES_PER_GUEST,
  parseInviteString,
  PROTOCOL_VERSION,
  validateLineText,
  type ClientSession,
  type ConnectionStatus,
  type ExpressionId,
  type JoinRoomResult,
  type PrivateMemberState,
  type PublicRoomState,
  type RoomPreviewResult,
  type Transport,
  type VoiceId,
} from '../transport/index.js';
import { StatusBadge } from '../components/StatusBadge.js';

type LineMode = 'myself' | 'avatar' | 'caption';

interface CueCard {
  id: string;
  text: string;
}

interface PendingApproval {
  cardId: string;
  turnId: string;
  text: string;
  voice: VoiceId;
  expression: ExpressionId;
  digest: string;
}

type SpeechStatus = 'idle' | 'preparing' | 'playing' | 'finished' | 'failed';

function createReqId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export interface GuestPhoneViewProps {
  transport: Transport;
  onNavigateHome: () => void;
  initialInviteOverride?: string;
}

export function GuestPhoneView({
  transport,
  onNavigateHome,
  initialInviteOverride,
}: GuestPhoneViewProps) {
  // Parse invite from URL fragment purely (StrictMode-safe) and clear hash in effect
  const [initialFragmentParsed] = useState<{ roomId: string; inviteSecret: string } | null>(() => {
    if (initialInviteOverride) return parseInviteString(initialInviteOverride);
    if (typeof window !== 'undefined' && window.location.hash) {
      return parseInviteString(window.location.href);
    }
    return null;
  });

  const [inviteInput, setInviteInput] = useState(() =>
    initialFragmentParsed ? `${initialFragmentParsed.roomId}.${initialFragmentParsed.inviteSecret}` : '',
  );
  const [showManualInvite, setShowManualInvite] = useState(() => !initialFragmentParsed);
  const [roomPreview, setRoomPreview] = useState<RoomPreviewResult | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.hash) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  useEffect(() => {
    if (!inviteInput || !parseInviteString(inviteInput)) {
      setRoomPreview(null);
      return;
    }
    let cancelled = false;
    transport
      .previewInvite(inviteInput)
      .then((info) => {
        if (!cancelled) setRoomPreview(info);
      })
      .catch(() => {
        if (!cancelled) setRoomPreview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [inviteInput, transport]);

  const [aliasInput, setAliasInput] = useState('');
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  const [joined, setJoined] = useState<JoinRoomResult | null>(null);
  const [roomState, setRoomState] = useState<PublicRoomState | null>(null);
  const [selfState, setSelfState] = useState<PrivateMemberState | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('disconnected');
  const [actionError, setActionError] = useState<string | null>(null);
  const [speechStatus, setSpeechStatus] = useState<SpeechStatus>('idle');
  const [speechError, setSpeechError] = useState<string | null>(null);

  // Private cue cards stored in memory only
  const [cards, setCards] = useState<CueCard[]>([
    { id: 'card-1', text: '' },
    { id: 'card-2', text: '' },
  ]);
  const [selectedCardId, setSelectedCardId] = useState<string>('card-1');
  const [deliveryMode, setDeliveryMode] = useState<LineMode>('myself');
  const [voice, setVoice] = useState<VoiceId>(DEFAULT_VOICE);
  const [expression, setExpression] = useState<ExpressionId>(DEFAULT_EXPRESSION);
  const [readingLocalSelf, setReadingLocalSelf] = useState(false);

  const pendingApprovalRef = useRef<PendingApproval | null>(null);
  const playDispatchedForPermitRef = useRef<Set<string>>(new Set());
  const nextCardSeqRef = useRef(3);
  const prevTurnActivityRef = useRef<string | null>(null);

  const session = useMemo<ClientSession | null>(
    () =>
      joined
        ? {
            roomId: joined.roomId,
            role: 'guest',
            credential: joined.memberCredential,
            memberId: joined.memberId,
            alias: joined.alias,
          }
        : null,
    [joined],
  );

  // Warn before accidental reload while private drafts exist
  useEffect(() => {
    const hasDraft = cards.some((c) => c.text.trim().length > 0);
    if (!hasDraft || !joined || roomState?.status === 'CLOSED') return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [cards, joined, roomState?.status]);

  const selectedCard = useMemo(
    () => cards.find((c) => c.id === selectedCardId) ?? cards[0] ?? null,
    [cards, selectedCardId],
  );

  const dispatchPlayIfMatches = useCallback(
    async (permitId: string, contentDigest: string, turnId: string) => {
      if (!session) return;
      const pending = pendingApprovalRef.current;
      if (
        !pending ||
        pending.turnId !== turnId ||
        pending.digest !== contentDigest ||
        playDispatchedForPermitRef.current.has(permitId)
      ) {
        return;
      }
      playDispatchedForPermitRef.current.add(permitId);
      pendingApprovalRef.current = null;
      try {
        const res = await transport.send(session, {
          v: PROTOCOL_VERSION,
          requestId: createReqId(),
          roomId: session.roomId,
          turnId,
          kind: 'PLAY',
          payload: { permitId, contentDigest },
        });
        setRoomState(res.state);
        if (res.self) setSelfState(res.self);
        if (!res.ok && res.error) {
          setSpeechStatus('failed');
          setSpeechError(res.error.message);
        } else {
          setSpeechStatus('playing');
        }
      } catch (err) {
        setSpeechStatus('failed');
        setSpeechError(err instanceof Error ? err.message : "Couldn't start playback.");
      }
    },
    [session, transport],
  );

  // Connect guest session to live room events
  useEffect(() => {
    if (!session) return;
    let highestRevision = 0;

    const unsubscribe = transport.connect(
      session,
      (event) => {
        if (event.type !== 'CLOSED' && event.revision < highestRevision) {
          return;
        }
        if (event.revision > highestRevision) {
          highestRevision = event.revision;
        }

        if (event.type === 'STATE') {
          setRoomState(event.state);
          if (event.self) setSelfState(event.self);

          const prevActivity = prevTurnActivityRef.current;
          prevTurnActivityRef.current = event.state.turnActivity;
          if (prevActivity === 'PLAYING' && event.state.turnActivity === 'COMPOSING') {
            setSpeechStatus('finished');
          }
          if (event.self?.lastError && (event.self.lastError.code === 'AUDIO_BLOCKED' || event.self.lastError.code === 'SPEECH_UNAVAILABLE')) {
            setSpeechStatus('failed');
            setSpeechError(event.self.lastError.message);
          }
        } else if (event.type === 'PREPARED') {
          void dispatchPlayIfMatches(event.permitId, event.contentDigest, event.turnId);
        } else if (event.type === 'PLAYBACK') {
          if (event.mode === 'AVATAR') {
            setSpeechStatus('playing');
          }
        } else if (event.type === 'STOPPED') {
          pendingApprovalRef.current = null;
          setSpeechStatus((prev) => (prev === 'playing' || prev === 'preparing' ? 'idle' : prev));
        } else if (event.type === 'ERROR') {
          pendingApprovalRef.current = null;
          setSpeechStatus('failed');
          setSpeechError(event.message);
        } else if (event.type === 'CLOSED') {
          pendingApprovalRef.current = null;
          setRoomState((prev) => (prev ? { ...prev, status: 'CLOSED', activePlayback: null } : prev));
        }
      },
      setConnectionStatus,
    );

    return () => {
      unsubscribe();
    };
  }, [dispatchPlayIfMatches, session, transport]);

  // Renewable playback control lease every 1 second while playing on our turn
  const activePlaybackId =
    selfState?.isCurrentTurn &&
    roomState?.activePlayback?.mode === 'AVATAR' &&
    roomState.activePlayback.playbackId
      ? roomState.activePlayback.playbackId
      : null;
  const currentTurnId = roomState?.turnId ?? undefined;

  useEffect(() => {
    if (!session || !activePlaybackId || !currentTurnId) return;
    const timer = setInterval(() => {
      void transport.send(session, {
        v: PROTOCOL_VERSION,
        requestId: createReqId(),
        roomId: session.roomId,
        turnId: currentTurnId,
        kind: 'RENEW_LEASE',
        payload: { playbackId: activePlaybackId },
      });
    }, LEASE_RENEW_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [activePlaybackId, currentTurnId, session, transport]);

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (joining) return;
    setJoining(true);
    setJoinError(null);
    try {
      const res = await transport.join(inviteInput, aliasInput);
      setJoined(res);
      setRoomState(res.state);
      setSelfState(res.self);
    } catch (err) {
      setJoinError(err instanceof Error ? err.message : 'Could not join this toast.');
    } finally {
      setJoining(false);
    }
  };

  const sendSimpleCommand = async (
    kind:
      | 'QUEUE'
      | 'WITHDRAW'
      | 'MORE_TIME'
      | 'SAY_SELF'
      | 'STOP'
      | 'FINISH'
      | 'PASS'
      | 'TAP_TREE',
  ) => {
    if (!session) return;
    setActionError(null);
    if (kind === 'STOP' || kind === 'PASS' || kind === 'FINISH') {
      pendingApprovalRef.current = null;
      setSpeechStatus('idle');
      setSpeechError(null);
      setReadingLocalSelf(false);
    }
    try {
      const res = await transport.send(session, {
        v: PROTOCOL_VERSION,
        requestId: createReqId(),
        roomId: session.roomId,
        ...(roomState?.turnId ? { turnId: roomState.turnId } : {}),
        kind,
        payload: kind === 'STOP' ? { reason: 'USER_STOP' } : {},
      });
      setRoomState(res.state);
      if (res.self) setSelfState(res.self);
      if (!res.ok && res.error) {
        setActionError(res.error.message);
      } else if (kind === 'SAY_SELF') {
        setReadingLocalSelf(true);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Action failed.');
    }
  };

  const cancelPendingPreparation = useCallback(() => {
    if (!pendingApprovalRef.current || !session) return;
    pendingApprovalRef.current = null;
    setSpeechStatus('idle');
    void transport.send(session, {
      v: PROTOCOL_VERSION,
      requestId: createReqId(),
      roomId: session.roomId,
      ...(roomState?.turnId ? { turnId: roomState.turnId } : {}),
      kind: 'STOP',
      payload: { reason: 'USER_STOP' },
    });
  }, [roomState?.turnId, session, transport]);

  const handleCardTextChange = (cardId: string, nextText: string) => {
    if (pendingApprovalRef.current?.cardId === cardId) {
      cancelPendingPreparation();
    }
    setCards((prev) => prev.map((c) => (c.id === cardId ? { ...c, text: nextText } : c)));
  };

  const handleMoveCard = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= cards.length) return;
    setCards((prev) => {
      const next = [...prev];
      const item = next[index]!;
      next[index] = next[target]!;
      next[target] = item;
      return next;
    });
  };

  const handleDeleteCard = (cardId: string) => {
    if (cards.length <= 1) {
      handleCardTextChange(cardId, '');
      return;
    }
    if (pendingApprovalRef.current?.cardId === cardId) {
      cancelPendingPreparation();
    }
    setCards((prev) => {
      const next = prev.filter((c) => c.id !== cardId);
      if (selectedCardId === cardId && next[0]) {
        setSelectedCardId(next[0].id);
      }
      return next;
    });
  };

  const handleAddCard = () => {
    if (cards.length >= MAX_LINES_PER_GUEST) return;
    const id = `card-${nextCardSeqRef.current++}`;
    setCards((prev) => [...prev, { id, text: '' }]);
    setSelectedCardId(id);
  };

  const handleSpeakOnce = async () => {
    if (!session || !selectedCard || !roomState?.turnId) return;
    if (speechStatus === 'preparing' || speechStatus === 'playing' || pendingApprovalRef.current) {
      return;
    }

    const valid = validateLineText(selectedCard.text);
    if (!valid.ok) {
      setSpeechStatus('failed');
      setSpeechError(valid.message);
      return;
    }

    setSpeechError(null);
    setActionError(null);
    setSpeechStatus('preparing');

    const digest = await computeApprovalDigest({
      actorId: joined!.memberId,
      roomId: session.roomId,
      turnId: roomState.turnId,
      text: valid.value,
      mode: 'AVATAR',
      expression,
      voice,
    });

    pendingApprovalRef.current = {
      cardId: selectedCard.id,
      turnId: roomState.turnId,
      text: valid.value,
      voice,
      expression,
      digest,
    };

    try {
      const res = await transport.send(session, {
        v: PROTOCOL_VERSION,
        requestId: createReqId(),
        roomId: session.roomId,
        turnId: roomState.turnId,
        kind: 'PREPARE',
        payload: {
          text: valid.value,
          voice,
          expression,
        },
      });
      setRoomState(res.state);
      if (res.self) setSelfState(res.self);
      if (!res.ok && res.error) {
        pendingApprovalRef.current = null;
        setSpeechStatus('failed');
        setSpeechError(res.error.message);
        return;
      }
      const permit = res.self?.activePermit;
      if (permit && pendingApprovalRef.current) {
        await dispatchPlayIfMatches(permit.permitId, permit.contentDigest, permit.turnId);
      }
    } catch (err) {
      pendingApprovalRef.current = null;
      setSpeechStatus('failed');
      setSpeechError(err instanceof Error ? err.message : "Couldn't prepare voice.");
    }
  };

  const handleShareAsText = async () => {
    if (!session || !selectedCard || !roomState?.turnId) return;
    const valid = validateLineText(selectedCard.text);
    if (!valid.ok) {
      setActionError(valid.message);
      return;
    }
    setActionError(null);
    setSpeechError(null);
    try {
      const res = await transport.send(session, {
        v: PROTOCOL_VERSION,
        requestId: createReqId(),
        roomId: session.roomId,
        turnId: roomState.turnId,
        kind: 'SHOW_TEXT',
        payload: {
          text: valid.value,
          expression,
        },
      });
      setRoomState(res.state);
      if (res.self) setSelfState(res.self);
      if (!res.ok && res.error) {
        setActionError(res.error.message);
      } else {
        setSpeechStatus('finished');
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not share text.');
    }
  };

  const handleAdvanceLocalCard = () => {
    if (!selectedCard) return;
    const idx = cards.findIndex((c) => c.id === selectedCard.id);
    const next = cards[(idx + 1) % cards.length];
    if (next) setSelectedCardId(next.id);
  };

  if (!joined || !roomState || !selfState) {
    return (
      <div className="app-shell">
        <header className="top-bar">
          <div className="brand-mark">
            <span aria-hidden="true">★</span>
            <span>MyTurn • Join</span>
          </div>
          <StatusBadge mode={transport.mode} connectionStatus="connected" />
        </header>

        <main className="guest-main">
          <section className="card host-panel" aria-labelledby="join-heading">
            <h1 id="join-heading" style={{ margin: 0, fontSize: '1.5rem' }}>
              Join the Christmas toast
            </h1>
            <div className="privacy-banner">
              <strong>Only lines you share appear on the big screen.</strong> Drafts stay private on
              your phone.
            </div>

            <form onSubmit={handleJoin} className="host-panel">
              {showManualInvite ? (
                <div className="field-group">
                  <label className="field-label" htmlFor="invite-code-input">
                    Invite link or room code
                  </label>
                  <input
                    id="invite-code-input"
                    className="input"
                    placeholder="Paste invite link or room.secret"
                    value={inviteInput}
                    onChange={(e) => setInviteInput(e.target.value)}
                    required
                  />
                </div>
              ) : (
                <div className="host-panel">
                  <div className="row-between">
                    <span className="status-pill" data-testid="invite-ready-pill">
                      {roomPreview
                        ? `Room: ${roomPreview.roomName}`
                        : `Room invite ready (${initialFragmentParsed?.roomId})`}
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-compact"
                      onClick={() => setShowManualInvite(true)}
                    >
                      Use different invite
                    </button>
                  </div>
                  {roomPreview && (
                    <div className="muted" data-testid="invite-preview-prompt">
                      Question: {roomPreview.prompt}
                    </div>
                  )}
                </div>
              )}

              <div className="field-group">
                <label className="field-label" htmlFor="alias-input">
                  Your name
                </label>
                <input
                  id="alias-input"
                  className="input"
                  placeholder="e.g. Asha"
                  value={aliasInput}
                  onChange={(e) => setAliasInput(e.target.value)}
                  maxLength={32}
                  required
                />
              </div>

              {joinError && (
                <div className="alert-box" role="alert">
                  <span>{joinError}</span>
                </div>
              )}

              <button type="submit" className="btn btn-primary" disabled={joining}>
                {joining ? 'Joining...' : 'Join toast'}
              </button>
            </form>

            <button type="button" className="btn btn-ghost btn-compact" onClick={onNavigateHome}>
              Host a toast instead
            </button>
          </section>
        </main>
      </div>
    );
  }

  const isClosed = roomState.status === 'CLOSED';
  const isMyTurn = selfState.isCurrentTurn && !isClosed;
  const selectedTextTrimmed = selectedCard?.text.trim() ?? '';
  const selectedCodepoints = countCodepoints(selectedTextTrimmed);
  const selectedValid = selectedCodepoints > 0 && selectedCodepoints <= MAX_LINE_CODEPOINTS;

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="brand-mark">
          <span aria-hidden="true">★</span>
          <span>
            {roomState.roomName} • {selfState.alias}
          </span>
        </div>
        <StatusBadge
          mode={transport.mode}
          connectionStatus={isClosed ? 'closed' : connectionStatus}
        />
      </header>

      <main className="guest-main">
        <div className="privacy-banner">
          <strong>{roomState.prompt}</strong>
          <div className="muted">
            Only lines you share appear on the big screen. Approved star lines go to the app
            speech service to play once.
          </div>
        </div>

        {isClosed && (
          <section className="card host-panel" role="status">
            <h1 style={{ margin: 0, fontSize: '1.25rem' }}>This toast has ended</h1>
            <p className="muted" style={{ margin: 0 }}>
              The host closed the room and cleared temporary audio.
            </p>
            <button type="button" className="btn btn-primary" onClick={onNavigateHome}>
              Back to start
            </button>
          </section>
        )}

        {!isClosed && (
          <section className="card host-panel" aria-label="Turn status">
            <div className="row-between">
              <div>
                {isMyTurn ? (
                  <strong data-testid="turn-banner">It&apos;s your turn</strong>
                ) : selfState.queuePosition !== null ? (
                  <strong data-testid="turn-banner">
                    Waiting in line: #{selfState.queuePosition}
                  </strong>
                ) : (
                  <strong data-testid="turn-banner">
                    {roomState.activeAlias
                      ? `Now speaking: ${roomState.activeAlias}`
                      : 'Stage is open'}
                  </strong>
                )}
                <div className="muted">
                  {roomState.queueCount}{' '}
                  {roomState.queueCount === 1 ? 'person waiting' : 'people waiting'} •{' '}
                  {roomState.lightCount} {roomState.lightCount === 1 ? 'light lit' : 'lights lit'}
                </div>
              </div>
            </div>

            {isMyTurn && (
              <div className="cue-card-actions">
                <button
                  type="button"
                  className="btn btn-compact"
                  onClick={() => void sendSimpleCommand('MORE_TIME')}
                >
                  More time
                </button>
                <button
                  type="button"
                  className="btn btn-compact"
                  onClick={() => void sendSimpleCommand('PASS')}
                >
                  Pass
                </button>
              </div>
            )}

            {actionError && (
              <div className="alert-box" role="alert">
                <span>{actionError}</span>
              </div>
            )}

            {roomState.lightCount > 0 && (
              <div className="row-between">
                <span className="muted">
                  Tree star: {roomState.treeLights}{' '}
                  {roomState.treeLights === 1 ? 'friend lit it' : 'friends lit it'}
                </span>
                <button
                  type="button"
                  className="btn btn-compact"
                  disabled={selfState.hasTappedTree}
                  onClick={() => void sendSimpleCommand('TAP_TREE')}
                >
                  {selfState.hasTappedTree ? 'Tree lit ★' : 'Light the tree together ★'}
                </button>
              </div>
            )}
          </section>
        )}

        {/* Independent delivery, expression, and voice preferences */}
        {!isClosed && (
          <section className="card host-panel" aria-label="Delivery preferences">
            <span className="field-label">How to share your selected card</span>
            <div className="segmented" role="radiogroup" aria-label="Delivery mode">
              <button
                type="button"
                role="radio"
                aria-checked={deliveryMode === 'myself'}
                className={
                  deliveryMode === 'myself' ? 'segment-btn segment-btn--active' : 'segment-btn'
                }
                onClick={() => setDeliveryMode('myself')}
              >
                Myself
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={deliveryMode === 'avatar'}
                className={
                  deliveryMode === 'avatar' ? 'segment-btn segment-btn--active' : 'segment-btn'
                }
                onClick={() => setDeliveryMode('avatar')}
              >
                Avatar
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={deliveryMode === 'caption'}
                className={
                  deliveryMode === 'caption' ? 'segment-btn segment-btn--active' : 'segment-btn'
                }
                onClick={() => setDeliveryMode('caption')}
              >
                Caption
              </button>
            </div>

            {deliveryMode !== 'myself' && (
              <div className="control-grid">
                <div className="field-group">
                  <label className="field-label" htmlFor="expression-select">
                    Star expression
                  </label>
                  <select
                    id="expression-select"
                    className="select"
                    value={expression}
                    onChange={(e) => {
                      if (pendingApprovalRef.current) cancelPendingPreparation();
                      setExpression(e.target.value as ExpressionId);
                    }}
                  >
                    {ALLOWED_EXPRESSIONS.map((exp) => (
                      <option key={exp} value={exp}>
                        {exp === 'smiling' ? 'Smiling' : 'Neutral'}
                      </option>
                    ))}
                  </select>
                </div>

                {deliveryMode === 'avatar' && (
                  <div className="field-group">
                    <label className="field-label" htmlFor="voice-select">
                      Character voice
                    </label>
                    <select
                      id="voice-select"
                      className="select"
                      value={voice}
                      onChange={(e) => {
                        if (pendingApprovalRef.current) cancelPendingPreparation();
                        setVoice(e.target.value as VoiceId);
                      }}
                    >
                      {ALLOWED_VOICES.map((v) => (
                        <option key={v} value={v}>
                          {v === 'Kajal' ? 'Kajal (en-IN)' : 'Joanna (en-US)'}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {/* Private cue cards */}
        {!isClosed && (
          <section className="host-panel" aria-label="Private cue cards">
            <div className="row-between">
              <h2 style={{ margin: 0, fontSize: '1.05rem' }}>
                Private cue cards ({cards.length}/{MAX_LINES_PER_GUEST})
              </h2>
              {cards.length < MAX_LINES_PER_GUEST && (
                <button type="button" className="btn btn-compact" onClick={handleAddCard}>
                  + Add cue card
                </button>
              )}
            </div>

            {cards.map((card, index) => {
              const isSelected = selectedCard?.id === card.id;
              const len = countCodepoints(card.text.trim());
              const overLimit = len > MAX_LINE_CODEPOINTS;
              return (
                <article
                  key={card.id}
                  className={isSelected ? 'cue-card cue-card--selected' : 'cue-card'}
                >
                  <div className="cue-card-header">
                    <button
                      type="button"
                      className={
                        isSelected
                          ? 'btn btn-primary btn-compact'
                          : 'btn btn-ghost btn-compact'
                      }
                      aria-pressed={isSelected}
                      onClick={() => setSelectedCardId(card.id)}
                    >
                      {isSelected ? `Selected: Line ${index + 1}` : `Use Line ${index + 1}`}
                    </button>

                    <div className="cue-card-actions">
                      <button
                        type="button"
                        className="btn btn-ghost btn-compact"
                        aria-label={`Move line ${index + 1} up`}
                        disabled={index === 0}
                        onClick={() => handleMoveCard(index, -1)}
                      >
                        Up
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-compact"
                        aria-label={`Move line ${index + 1} down`}
                        disabled={index === cards.length - 1}
                        onClick={() => handleMoveCard(index, 1)}
                      >
                        Down
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-compact"
                        aria-label={`Delete line ${index + 1}`}
                        onClick={() => handleDeleteCard(card.id)}
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  <label className="sr-only" htmlFor={`cue-input-${card.id}`}>
                    Private line {index + 1}
                  </label>
                  <textarea
                    id={`cue-input-${card.id}`}
                    className="textarea"
                    placeholder="Write a line privately..."
                    value={card.text}
                    onFocus={() => setSelectedCardId(card.id)}
                    onChange={(e) => handleCardTextChange(card.id, e.target.value)}
                  />
                  <div className="row-between">
                    <span className={overLimit ? 'status-pill status-pill--danger' : 'muted'}>
                      {len} / {MAX_LINE_CODEPOINTS} characters
                    </span>
                    {overLimit && (
                      <span className="muted">Shorten to {MAX_LINE_CODEPOINTS} characters</span>
                    )}
                  </div>
                </article>
              );
            })}
          </section>
        )}

        {/* Current-turn confirmation and action area */}
        {isMyTurn && selectedCard && (
          <section className="confirm-box" aria-label="Confirm line action">
            {deliveryMode === 'myself' && (
              <>
                <div>
                  <strong>Read in your own voice</strong>
                  <div className="muted">
                    Destination: Your phone only (never sent) • Mode: Myself
                  </div>
                </div>
                <p className="confirm-preview" data-testid="self-reading-card">
                  {selectedTextTrimmed || 'Ready to speak in the room.'}
                </p>
                <div className="cue-card-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void sendSimpleCommand('SAY_SELF')}
                  >
                    I&apos;ll say this
                  </button>
                  <button
                    type="button"
                    className="btn btn-compact"
                    onClick={handleAdvanceLocalCard}
                  >
                    Next
                  </button>
                </div>
                {readingLocalSelf && (
                  <span className="status-pill">Speaking in the room</span>
                )}
              </>
            )}

            {deliveryMode === 'avatar' && (
              <>
                <div>
                  <strong>Confirm star voice</strong>
                  <div className="muted">
                    Destination: Shared big screen • Mode: Avatar ({voice}, {expression})
                  </div>
                </div>
                <p className="confirm-preview" data-testid="confirm-exact-words">
                  {selectedTextTrimmed || 'Select or type a private line above first.'}
                </p>

                <div className="row-between" aria-live="polite">
                  <span className="status-pill" data-testid="speech-status">
                    {speechStatus === 'preparing'
                      ? 'Preparing'
                      : speechStatus === 'playing'
                        ? 'Playing'
                        : speechStatus === 'finished'
                          ? 'Finished'
                          : speechStatus === 'failed'
                            ? "Couldn't play"
                            : 'Ready'}
                  </span>
                </div>

                {speechError && (
                  <div className="alert-box" role="alert">
                    <span>{speechError}</span>
                    <button
                      type="button"
                      className="btn btn-compact"
                      disabled={!selectedValid}
                      onClick={() => void handleShareAsText()}
                    >
                      Share as text instead
                    </button>
                  </div>
                )}

                <div className="cue-card-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={
                      !selectedValid ||
                      speechStatus === 'preparing' ||
                      speechStatus === 'playing'
                    }
                    onClick={() => void handleSpeakOnce()}
                  >
                    Speak this line once
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={!selectedValid || speechStatus === 'playing'}
                    onClick={() => void handleShareAsText()}
                  >
                    Share as text
                  </button>
                </div>
              </>
            )}

            {deliveryMode === 'caption' && (
              <>
                <div>
                  <strong>Confirm visible text</strong>
                  <div className="muted">
                    Destination: Shared big screen • Mode: Text only ({expression})
                  </div>
                </div>
                <p className="confirm-preview" data-testid="confirm-exact-words">
                  {selectedTextTrimmed || 'Select or type a private line above first.'}
                </p>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!selectedValid}
                  onClick={() => void handleShareAsText()}
                >
                  Share as text
                </button>
              </>
            )}
          </section>
        )}
      </main>

      {/* Sticky safe-area bottom control bar keeping Stop always reachable */}
      {!isClosed && (
        <div className="sticky-bar" role="region" aria-label="Quick turn controls">
          <div className="sticky-bar-inner">
            <button
              type="button"
              className="btn btn-stop"
              disabled={!isMyTurn}
              onClick={() => void sendSimpleCommand('STOP')}
            >
              <span aria-hidden="true">■</span>
              <span>Stop and take over</span>
            </button>

            {isMyTurn ? (
              <button
                type="button"
                className="btn btn-primary btn-secondary-bar"
                onClick={() => void sendSimpleCommand('FINISH')}
              >
                Pass the toast
              </button>
            ) : selfState.queuePosition === null ? (
              <button
                type="button"
                className="btn btn-primary btn-secondary-bar"
                onClick={() => void sendSimpleCommand('QUEUE')}
              >
                Save my place
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-secondary-bar"
                onClick={() => void sendSimpleCommand('WITHDRAW')}
              >
                Leave queue
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
