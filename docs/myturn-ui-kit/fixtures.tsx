import type { AdjustmentProps, Focus, ObservationProps, Region, Tuning } from './dashboard/contract.js';

export const cases = [
  'Camera off', 'Starting', 'No face', 'Multiple faces', 'Camera denied',
  'Live brow lift', 'Live with audio', 'Clip paused', 'Audio only',
] as const;
export type Scene = typeof cases[number];
const status = ['off','starting','searching','multiple','error','tracking','tracking','tracking','off'] as const;
export const defaults: Tuning = {
  head: 100, eyes: 100, brows: 100, cheeks: 100, mouth: 100, hands: true, gaze: true,
};
const keys = [
  'browDownLeft', 'browDownRight', 'browInnerUp', 'browOuterUpLeft',
  'browOuterUpRight', 'cheekPuff', 'cheekSquintLeft', 'cheekSquintRight',
  'eyeBlinkLeft', 'eyeBlinkRight', 'eyeLookDownLeft', 'eyeLookDownRight',
  'eyeLookInLeft', 'eyeLookInRight', 'eyeLookOutLeft', 'eyeLookOutRight',
  'eyeLookUpLeft', 'eyeLookUpRight', 'eyeSquintLeft', 'eyeSquintRight',
  'eyeWideLeft', 'eyeWideRight', 'jawForward', 'jawLeft',
  'jawOpen', 'jawRight', 'mouthClose', 'mouthDimpleLeft',
  'mouthDimpleRight', 'mouthFrownLeft', 'mouthFrownRight', 'mouthFunnel',
  'mouthLeft', 'mouthLowerDownLeft', 'mouthLowerDownRight', 'mouthPressLeft',
  'mouthPressRight', 'mouthPucker', 'mouthRight', 'mouthRollLower',
  'mouthRollUpper', 'mouthShrugLower', 'mouthShrugUpper', 'mouthSmileLeft',
  'mouthSmileRight', 'mouthStretchLeft', 'mouthStretchRight', 'mouthUpperUpLeft',
  'mouthUpperUpRight', 'noseSneerLeft', 'noseSneerRight',
];
const highlights: Record<string, number> = {
  browOuterUpLeft: .59, browOuterUpRight: .48, browInnerUp: .44, eyeBlinkLeft: .04,
  eyeBlinkRight: .03, mouthSmileLeft: .22, mouthSmileRight: .18, jawOpen: .09, mouthPucker: .05,
};
const regions: Region[] = ['head', 'eyes', 'brows', 'cheeks', 'mouth'];
const names = ['Left blink','Right blink','Left brow lift','Right brow lift','Left smile','Right smile','Jaw open','Lips pursed'];
const featured = ['eyeBlinkLeft','eyeBlinkRight','browOuterUpLeft','browOuterUpRight','mouthSmileLeft','mouthSmileRight','jawOpen','mouthPucker'];

// These synthetic slot illustrations stand in for local canvases during UI design.
function Illustration({region}: {region: 'brows' | 'eyes' | 'mouth' | 'head'}) {
  const crop = {head: '0 0 160 140', brows: '29 19 102 34', eyes: '29 36 102 34', mouth: '46 84 68 27'};
  return <svg role="img" aria-label={'Synthetic ' + region} viewBox={crop[region]}
    style={{display:'block',width:'100%',height:'auto',maxHeight:region === 'head' ? 160 : 84}}>
    <g fill="none" stroke="#81e3cc" strokeWidth="1.5" strokeLinecap="round">
      <path d="M80 5 C3 5 27 123 80 134 C133 123 157 5 80 5Z" strokeDasharray="2 3"/>
      <path d="M37 35 Q53 21 70 33 M90 35 Q107 25 123 37" strokeWidth="3"/>
      <path d="M38 51 Q54 38 70 51 Q54 61 38 51 M90 51 Q106 38 122 51 Q106 61 90 51"/>
      <circle cx="54" cy="50" r="4"/><circle cx="106" cy="50" r="4"/>
      <path d="M79 49 L73 75 Q80 79 87 75"/>
      <path d="M56 92 Q80 99 104 92 Q80 112 56 92Z" stroke="#ffcd83"/>
    </g>
  </svg>;
}

export function example(scene: Scene, focus: Focus = 'auto', tuning: Tuning = defaults) {
  const state = status[cases.indexOf(scene)]!;
  const tracked = state === 'tracking';
  const clip = scene === 'Clip paused';
  const audio = scene === 'Live with audio' || clip || scene === 'Audio only';
  const active = !tracked || focus === 'off' ? null : focus === 'auto' ? 'brows' : focus;
  const observation: ObservationProps = {
    source: state === 'off' ? 'off' : clip ? 'clip' : 'camera', paused: clip, status: state,
    faceMap: tracked ? <Illustration region="head"/> : null,
    closeup: active ? <Illustration region={active}/> : null,
    focus, activeRegion: active, onFocus: () => {},
    angles: tracked ? {turn: -8, nod: 3, tilt: 2} : null, pointCount: tracked ? 478 : 0,
    blinkRate: tracked && audio ? 14 : null,
    overview: tracked ? featured.map((key, i) => ({label: names[i]!, value: highlights[key]!})) : [],
    signals: tracked ? keys.map(key => ({
      label: key.replace(/[A-Z]/g, letter => ' ' + letter.toLowerCase()), value: highlights[key] ?? 0,
    })) : [],
    cues: tracked ? [{id:'brow-lift',category:'brows',label:'Brow lift',strength:.59,detail:'59%'}] : [],
    log: tracked ? [
      {id:3,category:'brows',timeLabel:'00:18',label:'Brow lift',detail:'59%'},
      {id:2,category:'head',timeLabel:'00:16',label:'Head shift',detail:'+13° turn'},
      {id:1,category:'mouth',timeLabel:'00:13',label:'Smile shape',detail:'L 38% / R 53%'},
    ] : [],
    onClearLog: () => {},
    audio: audio ? {level:.53,pitchBand:'mid',pauseMs:0,speaking:true} : null,
    history: tracked || audio ? Array.from({length:100}, (_, i) => ({
      motion: tracked && (i < 48 || i > 54) ? .12 + .42 * Math.sin(i / 9) ** 6 : null,
      audio: audio ? .07 + .64 * Math.abs(Math.cos(i / 3) * Math.sin(i / 14)) : null,
    })) : [],
  };
  const adjustment: AdjustmentProps = {
    tuning, tracking: tracked && !clip, calibrated:false, calibrating:false,
    calibrate: () => {}, reset: () => {}, update: () => {},
    comparison: tracked ? Object.fromEntries(regions.map((region, i) => {
      const input = [.18,.04,.59,.08,.22][i]!;
      return [region,{input,output:Math.min(1, input * tuning[region] / 100)}];
    })) as NonNullable<AdjustmentProps['comparison']> : null,
  };
  return {observation, adjustment};
}
