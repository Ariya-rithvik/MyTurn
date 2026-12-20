import { useMemo, useState } from 'react';
import type { Focus, ObservationProps } from './contract.js';
import './dashboard.css';

const FOCUS_OPTIONS: readonly { value: Focus; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'brows', label: 'Brows' },
  { value: 'eyes', label: 'Eyes' },
  { value: 'mouth', label: 'Mouth' },
  { value: 'head', label: 'Head' },
  { value: 'off', label: 'Off' },
];

const REGION_LABEL: Record<Exclude<Focus, 'auto' | 'off'>, string> = {
  brows: 'Brows',
  eyes: 'Eyes',
  mouth: 'Mouth',
  head: 'Head',
};

const SOURCE_LABEL: Record<ObservationProps['source'], string> = {
  off: 'Off',
  camera: 'Camera',
  clip: 'Recorded clip',
};

const STATUS_LABEL: Record<ObservationProps['status'], string> = {
  off: 'Source is off',
  starting: 'Starting video…',
  searching: 'Looking for one face…',
  multiple: 'Multiple faces detected — paused',
  tracking: 'Tracking single face',
  error: 'Source error',
};

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function formatPitch(pitchBand: NonNullable<ObservationProps['audio']>['pitchBand']): string {
  if (pitchBand === 'silent') return 'quiet';
  if (pitchBand === 'unclear') return 'unclear pitch';
  return `${pitchBand} tone`;
}

function buildSegmentedPath(
  values: readonly (number | null)[],
  width: number,
  top: number,
  height: number,
): string {
  if (values.length === 0) return '';
  const stepX = values.length > 1 ? width / (values.length - 1) : 0;
  let d = '';
  let penDown = false;
  for (let i = 0; i < values.length; i += 1) {
    const val = values[i];
    if (val === undefined || val === null || !Number.isFinite(val)) {
      penDown = false;
      continue;
    }
    const x = values.length === 1 ? width * 0.5 : i * stepX;
    const y = top + (1 - clamp01(val)) * height;
    d += `${penDown ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)} `;
    penDown = true;
  }
  return d.trim();
}

function buildAreaRuns(
  values: readonly (number | null)[],
  width: number,
  top: number,
  height: number,
): string[] {
  if (values.length === 0) return [];
  const stepX = values.length > 1 ? width / (values.length - 1) : 0;
  const baseline = top + height;
  const runs: string[] = [];
  let runPoints: Array<{ x: number; y: number }> = [];

  const flush = () => {
    if (runPoints.length < 2) {
      runPoints = [];
      return;
    }
    const first = runPoints[0]!;
    const last = runPoints[runPoints.length - 1]!;
    const line = runPoints.map((pt, idx) => `${idx === 0 ? 'M' : 'L'}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
    runs.push(`${line} L${last.x.toFixed(1)},${baseline.toFixed(1)} L${first.x.toFixed(1)},${baseline.toFixed(1)} Z`);
    runPoints = [];
  };

  for (let i = 0; i < values.length; i += 1) {
    const val = values[i];
    if (val === undefined || val === null || !Number.isFinite(val)) {
      flush();
      continue;
    }
    const x = values.length === 1 ? width * 0.5 : i * stepX;
    const y = top + (1 - clamp01(val)) * height;
    runPoints.push({ x, y });
  }
  flush();
  return runs;
}

export function ObservationPanel({
  source,
  paused,
  status,
  faceMap,
  closeup,
  focus,
  activeRegion,
  onFocus,
  angles,
  pointCount,
  blinkRate,
  overview,
  signals,
  cues,
  log,
  onClearLog,
  audio,
  history,
}: ObservationProps) {
  const [showAll, setShowAll] = useState(false);

  const visibleSignals = showAll && signals.length > 0 ? signals : overview;
  const motionPath = useMemo(
    () => buildSegmentedPath(history.map((h) => h.motion), 300, 5, 31),
    [history],
  );
  const motionAreas = useMemo(
    () => buildAreaRuns(history.map((h) => h.motion), 300, 5, 31),
    [history],
  );
  const audioPath = useMemo(
    () => buildSegmentedPath(history.map((h) => h.audio), 300, 44, 24),
    [history],
  );

  const historySummary = useMemo(() => {
    if (history.length === 0) {
      return 'No 10-second activity history yet.';
    }
    let latestMotion: number | null = null;
    let latestAudio: number | null = null;
    let gapBins = 0;
    for (let i = history.length - 1; i >= 0; i -= 1) {
      const item = history[i]!;
      if (latestMotion === null && item.motion !== null) latestMotion = item.motion;
      if (latestAudio === null && item.audio !== null) latestAudio = item.audio;
      if (item.motion === null || item.audio === null) gapBins += 1;
    }
    const motionText = latestMotion === null ? 'motion unavailable' : `motion ${Math.round(latestMotion * 100)}%`;
    const audioText = latestAudio === null ? 'audio unavailable' : `audio ${Math.round(latestAudio * 100)}%`;
    const windowSec = (history.length * 0.1).toFixed(1).replace(/\.0$/, '');
    const gapsText = gapBins > 0 ? ` (${gapBins} gap bins)` : '';
    return `Last ${windowSec}s: ${motionText}, ${audioText}${gapsText}.`;
  }, [history]);

  const activeRegionText = focus === 'off'
    ? 'Closeup off'
    : activeRegion
      ? `${REGION_LABEL[activeRegion]}${focus === 'auto' ? ' (Auto)' : ' (Pinned)'}`
      : focus === 'auto'
        ? 'Waiting for change'
        : `${REGION_LABEL[focus]} (Pinned)`;

  const emptyMessage = status === 'multiple'
    ? 'Paused for privacy while more than one face is visible.'
    : status === 'error'
      ? 'Could not read frames from the selected source.'
      : status === 'searching'
        ? 'Looking for one clear face to measure subtle movements.'
        : status === 'starting'
          ? 'Preparing camera or clip frames locally in your browser.'
          : paused && source === 'clip'
            ? 'Playback is paused on the current clip frame.'
            : 'Start Camera or Load a local clip to measure observable facial signals without recording or inferring intent.';

  return (
    <div className="myturn-dashboard observation">
      <div className="myturn-panel-header">
        <span
          className="myturn-status-pill"
          data-status={status}
          data-paused={paused ? 'true' : 'false'}
        >
          <span className="myturn-badge-dot" aria-hidden="true" />
          <span>{`${SOURCE_LABEL[source]} · ${paused ? 'Paused' : STATUS_LABEL[status]}`}</span>
        </span>
        {pointCount > 0 && (
          <span className="myturn-signal-tag">{pointCount} points</span>
        )}
      </div>

      <div className="myturn-focus-bar" role="group" aria-label="Closeup focus">
        {FOCUS_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={focus === option.value}
            onClick={() => onFocus(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>

      {angles ? (
        <div className="myturn-instruments">
          <div className="myturn-visual-column">
            <div className="myturn-slot-card" aria-label="478-point face map">
              {faceMap}
            </div>
            {focus !== 'off' && (
              <div className="myturn-slot-card" aria-label="Magnified region closeup">
                <div className="myturn-closeup-meta">
                  <span>Closeup</span>
                  <span>{activeRegionText}</span>
                </div>
                {closeup ?? (
                  <p className="myturn-face-note">Waiting for steady single-face region…</p>
                )}
              </div>
            )}
          </div>

          <div className="myturn-angle-readings">
            <div className="myturn-angle-row">
              <span>Turn</span>
              <b>{angles.turn}°</b>
            </div>
            <div className="myturn-angle-row">
              <span>Nod</span>
              <b>{angles.nod}°</b>
            </div>
            <div className="myturn-angle-row">
              <span>Tilt</span>
              <b>{angles.tilt}°</b>
            </div>
            <small>
              {blinkRate === null ? 'Measuring blinks/min…' : `${blinkRate} blinks/min`}
            </small>
            {focus === 'off' && <small>Closeup off</small>}
          </div>
        </div>
      ) : (
        <div className="myturn-empty-card" role="status">
          <p>{emptyMessage}</p>
          {faceMap ? <div className="myturn-slot-card">{faceMap}</div> : null}
        </div>
      )}

      {audio !== null && (
        <div className="vocal-cue-bar" data-testid="vocal-cue-bar">
          <div className="myturn-cue-header">
            <strong style={{ fontSize: '0.82rem', color: '#ffefc7' }}>
              {audio.speaking ? 'Speaking' : 'Voice quiet'}
            </strong>
            <span className="myturn-num" style={{ fontSize: '0.78rem' }}>
              {formatPitch(audio.pitchBand)} · {Math.round(clamp01(audio.level) * 100)}%
              {audio.pauseMs >= 200 ? ` · ${(audio.pauseMs / 1000).toFixed(1)}s pause` : ''}
            </span>
          </div>
          <div className="vocal-energy-track" aria-hidden="true">
            <div
              className="vocal-energy-fill"
              style={{ width: `${Math.round(clamp01(audio.level) * 100)}%` }}
            />
          </div>
        </div>
      )}

      <div className="myturn-history-card">
        <div className="myturn-history-head">
          <strong>10s activity &amp; audio trace</strong>
          <span className="myturn-history-legend">
            <span className="myturn-legend-item">
              <span className="myturn-legend-swatch" style={{ background: '#77e1c2' }} aria-hidden="true" />
              <span>Motion</span>
            </span>
            <span className="myturn-legend-item">
              <span className="myturn-legend-swatch" style={{ background: '#ffcf70' }} aria-hidden="true" />
              <span>{audio === null ? 'Audio unavailable' : 'Audio'}</span>
            </span>
          </span>
        </div>
        <svg
          className="myturn-history-svg"
          viewBox="0 0 300 72"
          preserveAspectRatio="none"
          role="img"
          aria-label={`Ten-second movement and audio history. ${historySummary}`}
        >
          <line x1="0" y1="38" x2="300" y2="38" stroke="#7ec2d828" strokeWidth="1" />
          {motionAreas.map((areaPath, index) => (
            <path key={index} d={areaPath} fill="#77e1c229" />
          ))}
          {motionPath && (
            <path d={motionPath} fill="none" stroke="#77e1c2" strokeWidth="2" strokeLinejoin="round" />
          )}
          {audioPath && (
            <path d={audioPath} fill="none" stroke="#ffcf70" strokeWidth="1.75" strokeDasharray="3 2" />
          )}
        </svg>
        <p className="myturn-history-summary">{historySummary}</p>
      </div>

      <div className="cue-observatory">
        <div className="myturn-cue-header">
          <h3>Observable cues</h3>
          {log.length > 0 && (
            <button type="button" className="link-face" onClick={onClearLog}>
              Clear
            </button>
          )}
        </div>

        {(cues.length > 0 || angles !== null) && (
          <div className="cue-pill-row" data-testid="observable-cues-row">
            {cues.length > 0 ? (
              cues.map((cue) => (
                <span
                  key={cue.id}
                  className="cue-badge"
                  data-category={cue.category}
                >
                  <span>{cue.label}</span>
                  {cue.detail ? <small>{cue.detail}</small> : null}
                </span>
              ))
            ) : (
              <span className="myturn-face-note">
                No distinct change detected — observable signals only.
              </span>
            )}
          </div>
        )}
        {cues.length === 0 && angles === null && (
          <p className="myturn-face-note">
            Observable signals only — no honesty or hidden intent claims.
          </p>
        )}

        {log.length > 0 && (
          <ol className="cue-log-list" data-testid="observable-cue-log">
            {log.map((entry) => (
              <li key={entry.id}>
                <span className="cue-time">{entry.timeLabel}</span>
                <span>{entry.label}</span>
                <span className="cue-detail">{entry.detail}</span>
              </li>
            ))}
          </ol>
        )}
      </div>

      {visibleSignals.length > 0 && (
        <>
          <div className="myturn-cue-header">
            <span className="myturn-face-note">
              {showAll ? `All ${visibleSignals.length} facial signals` : `Key ${visibleSignals.length} facial signals`}
            </span>
            {signals.length > overview.length && (
              <button
                type="button"
                className="link-face"
                aria-expanded={showAll}
                onClick={() => setShowAll((prev) => !prev)}
              >
                {showAll ? 'Show overview' : `All ${signals.length} signals`}
              </button>
            )}
          </div>
          <div className={`face-meters${showAll ? ' all-signals' : ''}`}>
            {visibleSignals.map((signal) => {
              const clamped = clamp01(signal.value);
              return (
                <label key={signal.label} className="face-meter">
                  <div>
                    <span>{signal.label}</span>
                    <span>{Math.round(clamped * 100)}%</span>
                  </div>
                  <meter
                    min={0}
                    max={1}
                    value={clamped}
                    aria-label={signal.label}
                  />
                </label>
              );
            })}
          </div>
          <p className="myturn-face-note">
            Movement levels precede your adjustments. Facial cues describe observable movement without judging truth, emotion or intent.
          </p>
        </>
      )}
    </div>
  );
}

export default ObservationPanel;
