import type { AdjustmentProps } from './contract.js';

// Replace this stub. Keep the named export and controlled props.
export function AdjustmentPanel(props: AdjustmentProps) {
  return <section aria-label="Movement adjustments">
    <h2>Movement adjustments</h2>
    <p>Brows {props.tuning.brows}%</p>
    <button type="button" onClick={props.calibrate} disabled={!props.tracking || props.calibrating}>
      {props.calibrating ? 'Hold still…' : props.calibrated ? 'Recalibrate' : 'Set resting face'}
    </button>
    <button type="button" onClick={props.reset}>Reset</button>
  </section>;
}
