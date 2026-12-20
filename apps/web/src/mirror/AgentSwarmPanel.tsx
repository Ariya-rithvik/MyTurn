import { useEffect, useRef, useState } from 'react';
import { Activity, Eye, Radio, Users } from 'lucide-react';
import {
  MAX_AGENTS_PER_ROOM,
  mouthPoseToControls,
  neutral,
  type ClientSession,
  type LiveAvatarState,
  type Motion,
  type Pose,
  type Transport,
} from '@myturn/protocol';

export interface AgentSwarmPanelProps {
  pose: Pose | null;
  live: LiveAvatarState | null;
  agentCount?: number;
  transport?: Transport;
  roomId?: string;
  credential?: string;
  speakerAlias?: string | null;
}

interface AgentSnapshot {
  id: number;
  connected: boolean;
  framesReceived: number;
  lastMouthPose: string;
  lastExpression: string;
  lastWord: string;
  lastPredicted: string;
}

const EXPRESSION_BG: Record<string, string> = {
  smiling: '#163d34',
  laughing: '#1d4d3a',
  surprised: '#173652',
  frowning: '#3f2233',
  speaking: '#1a3848',
  neutral: '#0f2738',
};

const EXPRESSION_RING: Record<string, string> = {
  smiling: '#ffd174',
  laughing: '#7ef0b5',
  surprised: '#74c8ff',
  frowning: '#ff8da1',
  speaking: '#ffb84d',
  neutral: '#58829a',
};

export function AgentSwarmPanel({
  pose,
  live,
  agentCount = MAX_AGENTS_PER_ROOM,
  transport,
  roomId,
  credential,
  speakerAlias,
}: AgentSwarmPanelProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const latestPose = useRef(pose);
  latestPose.current = pose;
  const latestLive = useRef(live);
  latestLive.current = live;

  const [selectedIdx, setSelectedIdx] = useState(0);
  const [liveSocketsActive, setLiveSocketsActive] = useState(false);
  const [connectedCount, setConnectedCount] = useState(agentCount);
  const [deliveredCount, setDeliveredCount] = useState(agentCount);
  const [, setTotalFrames] = useState(0);

  const agentStatesRef = useRef<AgentSnapshot[]>(
    Array.from({ length: agentCount }, (_, i) => ({
      id: i + 1,
      connected: true,
      framesReceived: 0,
      lastMouthPose: 'rest',
      lastExpression: 'neutral',
      lastWord: '',
      lastPredicted: '',
    })),
  );

  // Sync virtual snapshot when not running separate real socket fan-out
  useEffect(() => {
    if (liveSocketsActive) return;
    setConnectedCount(agentCount);
    setDeliveredCount(agentCount);
    const mouth = live?.mouthPose ?? (pose && pose.face.jaw > 0.25 ? 'open' : 'rest');
    const expr = live?.expression ?? (pose && pose.face.smile > 0.3 ? 'smiling' : 'neutral');
    const word = live?.spokenWord || live?.text || '';
    const pred = live?.predictedWord ?? '';
    for (const agent of agentStatesRef.current) {
      agent.connected = true;
      agent.framesReceived += 1;
      agent.lastMouthPose = mouth;
      agent.lastExpression = expr;
      agent.lastWord = word;
      agent.lastPredicted = pred;
    }
    setTotalFrames((n) => n + 1);
  }, [agentCount, live, liveSocketsActive, pose]);

  // Optional real 200-agent transport socket fan-out
  useEffect(() => {
    if (!liveSocketsActive || !transport || !roomId || !credential) return;
    let disposed = false;
    const unsubs: Array<() => void> = [];
    const connectedFlags = new Array<boolean>(agentCount).fill(false);
    const batchTimers: number[] = [];

    for (const a of agentStatesRef.current) {
      a.connected = false;
      a.framesReceived = 0;
      a.lastWord = '';
      a.lastPredicted = '';
      a.lastMouthPose = 'rest';
      a.lastExpression = 'neutral';
    }
    setConnectedCount(0);
    setDeliveredCount(0);

    let pendingStatsUpdate = false;
    const scheduleStats = () => {
      if (pendingStatsUpdate || disposed) return;
      pendingStatsUpdate = true;
      requestAnimationFrame(() => {
        pendingStatsUpdate = false;
        if (disposed) return;
        let conn = 0;
        let deliv = 0;
        for (let i = 0; i < agentStatesRef.current.length; i += 1) {
          if (connectedFlags[i]) conn += 1;
          if (connectedFlags[i] && agentStatesRef.current[i]!.framesReceived > 0) deliv += 1;
        }
        setConnectedCount(conn);
        setDeliveredCount(deliv);
        setTotalFrames((n) => n + 1);
      });
    };

    const session: ClientSession = {
      roomId,
      role: 'stage',
      credential,
    };

    // Stagger connections in batches of 25 so the UI thread stays silky smooth.
    const batchSize = 25;
    for (let start = 0; start < agentCount; start += batchSize) {
      const timer = window.setTimeout(() => {
        if (disposed) return;
        const end = Math.min(agentCount, start + batchSize);
        for (let idx = start; idx < end; idx += 1) {
          const unsub = transport.connect(
            session,
            () => {},
            (status) => {
              connectedFlags[idx] = status === 'connected';
              const snap = agentStatesRef.current[idx];
              if (snap) snap.connected = status === 'connected';
              scheduleStats();
            },
            (frame: Motion) => {
              const snap = agentStatesRef.current[idx];
              if (!snap) return;
              snap.framesReceived += 1;
              snap.lastMouthPose = frame.live?.mouthPose ?? (frame.pose && frame.pose.face.jaw > 0.25 ? 'open' : 'rest');
              snap.lastExpression = frame.live?.expression ?? (frame.pose && frame.pose.face.smile > 0.3 ? 'smiling' : 'neutral');
              snap.lastWord = frame.live?.spokenWord ?? frame.live?.text ?? '';
              snap.lastPredicted = frame.live?.predictedWord ?? '';
              scheduleStats();
            },
          );
          unsubs.push(unsub);
        }
      }, Math.floor(start / batchSize) * 45);
      batchTimers.push(timer);
    }

    const cleanupAll = () => {
      disposed = true;
      for (const t of batchTimers) window.clearTimeout(t);
      for (const u of unsubs) u();
    };
    window.addEventListener('pagehide', cleanupAll);

    return () => {
      window.removeEventListener('pagehide', cleanupAll);
      cleanupAll();
    };
  }, [agentCount, credential, liveSocketsActive, roomId, transport]);

  // 60 FPS batched canvas renderer for all 200 mini-agent faces
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let width = 640;
    let height = 320;
    let dpr = Math.min(2, window.devicePixelRatio || 1);

    const resize = new ResizeObserver(() => {
      if (!canvas.clientWidth || !canvas.clientHeight) return;
      dpr = Math.min(2, window.devicePixelRatio || 1);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    });
    resize.observe(canvas);

    const render = (now: number) => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const cols = width >= 540 ? 20 : 10;
      const rows = Math.ceil(agentCount / cols);
      const cellW = width / cols;
      const cellH = height / rows;
      const radius = Math.max(5, Math.min(cellW, cellH) * 0.34);

      const curPose = latestPose.current;
      const curLive = latestLive.current;
      const face = curLive
        ? mouthPoseToControls(curLive.mouthPose, curLive.expression, curPose?.face ?? null)
        : curPose?.face ?? neutral;
      const mouthPose = curLive?.mouthPose ?? (face.jaw > 0.25 ? 'open' : 'rest');
      const expression = curLive?.expression ?? (face.smile > 0.3 ? 'smiling' : 'neutral');

      const bg = EXPRESSION_BG[expression] ?? EXPRESSION_BG.neutral!;
      const ring = EXPRESSION_RING[expression] ?? EXPRESSION_RING.neutral!;
      const blinkCycle = (now * 0.001) % 3.9;
      const autoBlink = !curPose && blinkCycle > 3.74 ? 1 : 0;
      const eyeOpenL = Math.max(0.1, 1 - (curPose ? face.blinkLeft : autoBlink));
      const eyeOpenR = Math.max(0.1, 1 - (curPose ? face.blinkRight : autoBlink));

      for (let i = 0; i < agentCount; i += 1) {
        const col = i % cols;
        const row = Math.floor(i / cols);
        const cx = col * cellW + cellW / 2;
        const cy = row * cellH + cellH / 2;
        const snap = agentStatesRef.current[i];
        const isSelected = i === selectedIdx;
        const isConn = snap?.connected ?? true;

        // Cell card
        ctx.fillStyle = isConn ? bg : '#0b1822';
        ctx.fillRect(col * cellW + 1, row * cellH + 1, Math.max(1, cellW - 2), Math.max(1, cellH - 2));
        if (isSelected) {
          ctx.strokeStyle = '#ffd174';
          ctx.lineWidth = 1.8;
          ctx.strokeRect(col * cellW + 1.5, row * cellH + 1.5, Math.max(1, cellW - 3), Math.max(1, cellH - 3));
        }

        // Subtle head tilt offset
        const hx = cx + face.yaw * radius * 0.32;
        const hy = cy + face.pitch * radius * 0.25;

        // Face circle
        ctx.beginPath();
        ctx.arc(hx, hy, radius, 0, Math.PI * 2);
        ctx.fillStyle = isConn ? '#c17a55' : '#5b4b44';
        ctx.fill();
        ctx.lineWidth = isSelected ? 1.5 : 0.9;
        ctx.strokeStyle = ring;
        ctx.stroke();

        // Eyes
        const eyeY = hy - radius * 0.16;
        const eyeDx = radius * 0.34;
        const eyeRx = Math.max(1, radius * 0.12);
        const eyeRyL = Math.max(0.5, radius * 0.12 * eyeOpenL * (expression === 'surprised' ? 1.3 : 1));
        const eyeRyR = Math.max(0.5, radius * 0.12 * eyeOpenR * (expression === 'surprised' ? 1.3 : 1));

        ctx.fillStyle = '#1d1421';
        ctx.beginPath();
        ctx.ellipse(hx - eyeDx, eyeY, eyeRx, eyeRyL, 0, 0, Math.PI * 2);
        ctx.ellipse(hx + eyeDx, eyeY, eyeRx, eyeRyR, 0, 0, Math.PI * 2);
        ctx.fill();

        // Brows
        const browY = eyeY - radius * (0.24 + face.brows * 0.12);
        ctx.strokeStyle = '#251823';
        ctx.lineWidth = Math.max(0.9, radius * 0.09);
        ctx.beginPath();
        ctx.moveTo(hx - eyeDx - eyeRx, browY + (expression === 'frowning' ? -1 : 0));
        ctx.lineTo(hx - eyeDx + eyeRx, browY + (expression === 'frowning' ? 1 : 0));
        ctx.moveTo(hx + eyeDx - eyeRx, browY + (expression === 'frowning' ? 1 : 0));
        ctx.lineTo(hx + eyeDx + eyeRx, browY + (expression === 'frowning' ? -1 : 0));
        ctx.stroke();

        // Mouth reflecting exact pose + expression
        const my = hy + radius * 0.34;
        const mw = radius * (mouthPose === 'wide' ? 0.52 : mouthPose === 'rounded' ? 0.24 : 0.42);
        ctx.strokeStyle = '#481b29';
        ctx.fillStyle = '#481b29';
        ctx.lineWidth = Math.max(1, radius * 0.11);

        if (mouthPose === 'open' || mouthPose === 'rounded') {
          const mh = radius * (mouthPose === 'open' ? 0.28 : 0.24);
          ctx.beginPath();
          ctx.ellipse(hx, my, mw * 0.85, mh, 0, 0, Math.PI * 2);
          ctx.fill();
          if (mouthPose === 'open' && expression !== 'surprised') {
            ctx.fillStyle = '#fff6dc';
            ctx.fillRect(hx - mw * 0.5, my - mh * 0.65, mw, mh * 0.45);
          }
        } else if (mouthPose === 'teeth') {
          ctx.fillStyle = '#fff6dc';
          ctx.fillRect(hx - mw * 0.75, my - radius * 0.08, mw * 1.5, radius * 0.16);
          ctx.strokeRect(hx - mw * 0.75, my - radius * 0.08, mw * 1.5, radius * 0.16);
        } else if (mouthPose === 'closed') {
          ctx.beginPath();
          ctx.moveTo(hx - mw, my);
          ctx.lineTo(hx + mw, my);
          ctx.stroke();
        } else {
          // wide or rest: smile / frown curve
          const curve = (face.smile - face.frown) * radius * 0.28 + (mouthPose === 'wide' ? radius * 0.12 : 0);
          ctx.beginPath();
          ctx.moveTo(hx - mw, my);
          ctx.quadraticCurveTo(hx, my + curve, hx + mw, my);
          ctx.stroke();
        }
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(rafId);
      resize.disconnect();
    };
  }, [agentCount, selectedIdx]);

  const handleCanvasClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cols = rect.width >= 540 ? 20 : 10;
    const rows = Math.ceil(agentCount / cols);
    const col = Math.min(cols - 1, Math.max(0, Math.floor(((event.clientX - rect.left) / rect.width) * cols)));
    const row = Math.min(rows - 1, Math.max(0, Math.floor(((event.clientY - rect.top) / rect.height) * rows)));
    const idx = row * cols + col;
    if (idx < agentCount) setSelectedIdx(idx);
  };

  const selectedAgent = agentStatesRef.current[selectedIdx] ?? agentStatesRef.current[0]!;
  const activeMouth = live?.mouthPose ?? (pose && pose.face.jaw > 0.25 ? 'open' : 'rest');
  const activeExpression = live?.expression ?? (pose && pose.face.smile > 0.3 ? 'smiling' : 'neutral');

  return (
    <section className="agent-swarm card" aria-label="200-agent observer network">
      <div className="row-between">
        <div>
          <strong className="agent-swarm-title">
            <Users size={18} /> Observer grid
          </strong>
          <div className="muted" data-testid="agent-swarm-summary">
            {liveSocketsActive
              ? `${connectedCount}/${agentCount} agents observing`
              : `Local preview of ${agentCount} observers`}
            {speakerAlias ? ` · ${speakerAlias}` : ''}
          </div>
        </div>
        {transport && roomId && credential && (
          <button
            type="button"
            className={liveSocketsActive ? 'btn btn-stop btn-compact' : 'btn btn-compact'}
            onClick={() => setLiveSocketsActive((v) => !v)}
          >
            <Radio size={15} />
            {liveSocketsActive ? 'Disconnect 200 sockets' : 'Connect 200 live sockets'}
          </button>
        )}
      </div>

      <div className="agent-telemetry-strip">
        <span className="status-pill"><Activity size={14} /> Mouth: {activeMouth}</span>
        <span className="status-pill"><Eye size={14} /> Expression: {activeExpression}</span>
        {liveSocketsActive && <span className="status-pill">Delivered: {deliveredCount}/{agentCount}</span>}
        {live?.predictedWord && (
          <span className="status-pill status-pill--warn">
            Mouth prediction: “{live.predictedWord}”
          </span>
        )}
      </div>

      <canvas
        ref={canvasRef}
        className="agent-grid-canvas"
        onClick={handleCanvasClick}
        aria-label={`Grid of ${agentCount} live agent avatars`}
      />

      <div className="agent-inspector" data-testid="agent-inspector">
        <div className="row-between">
          <strong>Agent #{String(selectedAgent.id).padStart(3, '0')}</strong>
          <span className="muted">
            {selectedAgent.connected ? 'Synced' : 'Connecting…'} · Updates seen: {selectedAgent.framesReceived}
            {liveSocketsActive ? ' · Live socket' : ' · Local preview'}
          </span>
        </div>
        <div className="muted">
          Sees mouth: <strong>{selectedAgent.lastMouthPose}</strong> · Expression: <strong>{selectedAgent.lastExpression}</strong>
          {selectedAgent.lastWord && <> · Words: “{selectedAgent.lastWord}”</>}
          {selectedAgent.lastPredicted && <> · Predicted: “{selectedAgent.lastPredicted}”</>}
        </div>
      </div>
    </section>
  );
}
