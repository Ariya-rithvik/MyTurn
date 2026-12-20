import type { AdjustmentProps, Region } from './contract.js';
import './dashboard.css';

const REGION_SLIDERS: readonly { region: Region; label: string }[] = [
  { region: 'head', label: 'Head movement' },
  { region: 'eyes', label: 'Eyelids and gaze' },
  { region: 'brows', label: 'Brows' },
  { region: 'cheeks', label: 'Cheeks and nose' },
  { region: 'mouth', label: 'Lips and jaw' },
];

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export function AdjustmentPanel({
  tuning,
  update,
  tracking,
  calibrated,
  calibrating,
  calibrate,
  reset,
  comparison,
}: AdjustmentProps) {
  const setRegion = (region: Region, value: number) => {
    const bounded = Math.max(0, Math.min(200, Math.round(value / 5) * 5));
    update({ ...tuning, [region]: bounded });
  };

  return (
    <div className="myturn-dashboard adjustments">
      <div className="adjust-actions">
        <button
          type="button"
          className="btn"
          disabled={!tracking || calibrating}
          onClick={calibrate}
        >
          {calibrating ? 'Calibrating…' : calibrated ? 'Recalibrate' : 'Set resting face'}
        </button>
        <button type="button" className="btn btn-secondary" onClick={reset}>
          Reset
        </button>
      </div>

      <p className="myturn-face-note">
        Set a resting baseline and tune how strongly movements mirror (0% holds a region still; 200% doubles subtle motion). Changes affect this preview and the avatar when shared.
      </p>

      <div className="myturn-gain-list">
        {REGION_SLIDERS.map(({ region, label }) => {
          const comp = comparison?.[region];
          const inPct = comp ? Math.round(clamp01(comp.input) * 100) : 0;
          const outPct = comp ? Math.round(clamp01(comp.output) * 100) : 0;
          const sliderId = `myturn-gain-${region}`;
          return (
            <div key={region} className="myturn-gain-item">
              <div className="myturn-gain-row">
                <label htmlFor={sliderId}>{label}</label>
                <input
                  id={sliderId}
                  type="range"
                  min={0}
                  max={200}
                  step={5}
                  value={tuning[region]}
                  onChange={(e) => setRegion(region, Number(e.target.value))}
                />
                <span className="myturn-gain-value">{tuning[region]}%</span>
              </div>
              {comp && (
                <div className="myturn-compare-bars" aria-label={`Adjusted range ${inPct}% to ${outPct}%`}>
                  <div className="myturn-compare-line">
                    <span>In</span>
                    <div className="myturn-compare-track" aria-hidden="true">
                      <div className="myturn-compare-fill-in" style={{ width: `${inPct}%` }} />
                    </div>
                    <span className="myturn-num">{inPct}%</span>
                  </div>
                  <div className="myturn-compare-line">
                    <span>Out</span>
                    <div className="myturn-compare-track" aria-hidden="true">
                      <div className="myturn-compare-fill-out" style={{ width: `${outPct}%` }} />
                    </div>
                    <span className="myturn-num">{outPct}%</span>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {comparison === null && (
        <p className="myturn-face-note">
          Start Camera or play a clip to compare raw input and adjusted output side by side.
        </p>
      )}

      <div className="motion-switches">
        <label>
          <input
            type="checkbox"
            checked={tuning.gaze}
            onChange={(e) => update({ ...tuning, gaze: e.target.checked })}
          />
          <span>Eye direction</span>
        </label>
        <label>
          <input
            type="checkbox"
            checked={tuning.hands}
            onChange={(e) => update({ ...tuning, hands: e.target.checked })}
          />
          <span>Hands</span>
        </label>
      </div>
    </div>
  );
}

export default AdjustmentPanel;
