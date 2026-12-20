import type { ObservationProps } from './contract.js';

// Replace this stub. The workbench owns the source and focus settings.
export function ObservationPanel(props: ObservationProps) {
  return <section aria-label="Private face measurements">
    <h2>Face map</h2>
    <p>{props.status} · {props.source} · {props.pointCount} points</p>
    {props.faceMap}
    {props.closeup}
    <p>{props.cues.map(cue => cue.label).join(' · ')}</p>
  </section>;
}
