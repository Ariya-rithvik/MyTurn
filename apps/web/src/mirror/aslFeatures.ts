// GestureSign v2 input contract, adapted for the compact measurements shared by
// MyTurn. Attribution and upstream MIT license in public/asl/.
import type {AslLandmarks} from './privateTracker.js';
type XY = { x:number; y:number };

const lipRuns = [
  [61,146,91,181,84,17,314,405,321,375,291], [185,40,39,37,0,267,269,270,409],
  [78,95,88,178,87,14,317,402,318,324,308], [191,80,81,82,13,312,311,310,415],
];
const lipOrder = lipRuns.flat().sort((a,b)=>a-b);
const poseOrder = [0,2,5,7,8,11,12,13,14,15,16];
const mirroredPose = [0,5,2,8,7,12,11,14,13,16,15];
// Packed in the same order as the public held-out examples. Missing points
// retain NaN until the last step so velocities never jump through zero.
const left=40, pose=61, right=94;
export const frameWidth=230;
export const featuresPerFrame=460;
export interface AslSample {time:number; data:Float32Array}

export function packAsl(measurement:AslLandmarks):Float32Array {
  const frame=new Float32Array(frameWidth).fill(NaN);
  function put(i:number, point:XY|undefined) {
    if(point && Number.isFinite(point.x) && Number.isFinite(point.y)) {
      frame[2*i]=point.x;
      frame[2*i+1]=point.y;
    }
  }
  const {face,hands,pose:body}=measurement;
  lipOrder.forEach((id,i)=>put(i,face.length===40?face[i]:face[id]));
  for(let i=0;i<33;i++) put(pose+i,body[i]);
  const [a,b]=hands;
  if(!a) return frame;
  function diff(hand:XY|undefined, wrist:XY|undefined) {
    return hand && wrist ? Math.hypot(hand.x-wrist.x,hand.y-wrist.y) : Infinity;
  }
  const cost=(first:number,other:number)=>diff(a!.points[0],body[first])+(b?diff(b.points[0],body[other]):0);
  const l=cost(15,16), r=cost(16,15);
  const startsLeft=l===r ? a.label==='Right' : l<r;
  a.points.slice(0,21).forEach((p,i)=>put((startsLeft?left:right)+i,p));
  b?.points.slice(0,21).forEach((p,i)=>put((startsLeft?right:left)+i,p));
  return frame;
}

function median(values:number[],fallback:number) {
  const a=values.filter(Number.isFinite).sort((x,y)=>x-y);
  return a.length ? (a[Math.floor(a.length/2)]!+a[Math.floor((a.length-1)/2)]!)/2 : fallback;
}

function uniform(samples:AslSample[]) {
  const start=samples[0]!.time;
  const duration=samples.at(-1)!.time-start;
  const n=Math.min(64,1+Math.floor(duration*.03+1e-6));
  if(n<8 || duration>5500 || samples.some((s,i)=>s.data.length!==frameWidth ||
    !Number.isFinite(s.time) || (i>0 && (s.time<=samples[i-1]!.time || s.time-samples[i-1]!.time>500)))) {
    throw Error('Incomplete ASL sample');
  }
  let j=1;
  return Array.from({length:n},(_,i)=>{
    const time=start+duration*i/(n-1);
    while(j<samples.length-1 && samples[j]!.time<time) j++;
    const a=samples[j-1]!, b=samples[j]!;
    const mix=(time-a.time)/(b.time-a.time);
    return a.data.map((x,k)=>{
      const y=b.data[k]!;
      return Number.isFinite(x+y)?x+(y-x)*mix:mix<.5?x:y;
    });
  });
}

function dominance(seq:Float32Array[],id:number) {
  const x=id*2;
  let visible=0, travel=0;
  seq.forEach((frame,t)=>{
    if(!Number.isFinite(frame[x])) return;
    visible++;
    const prev=seq[t-1];
    if(prev && Number.isFinite(prev[x])) travel+=Math.abs(frame[x]!-prev[x]!)+Math.abs(frame[x+1]!-prev[x+1]!);
  });
  return {visible,travel};
}

// Model input rows: 186 body-relative coordinates, 84 palm-relative coordinates,
// four presence flags, 186 frame differences. Dominant hand first.
export function encodeAsl(samples:AslSample[]) {
  if(samples.length<4) throw Error('Too few frames');
  const seq=uniform(samples);
  const a=dominance(seq,left), b=dominance(seq,right);
  if(!a.visible && !b.visible) throw Error('No hands detected');
  const flip=a.visible===b.visible?a.travel>b.travel:a.visible>b.visible;
  const middleX:number[]=[], middleY:number[]=[], widths:number[]=[], ratios:number[]=[];
  for(const f of seq) {
    const x=(i:number)=>f[(pose+i)*2]!, y=(i:number)=>f[(pose+i)*2+1]!;
    middleX.push((x(11)+x(12))/2);middleY.push((y(11)+y(12))/2);
    widths.push(Math.hypot(x(11)-x(12),y(11)-y(12)));
    const ears=Math.hypot(x(7)-x(8),y(7)-y(8));
    if(ears>.0001) ratios.push(Math.hypot(x(2)+x(5)-x(9)-x(10), y(2)+y(5)-y(9)-y(10))/(2*ears));
  }
  const cx=median(middleX,.5), cy=median(middleY,.5);
  const width=median(widths,.25);
  const sx=width>.001 ? width : .25;
  const sy=sx*Math.min(1.2,Math.max(.2,median(ratios,.43)))/.43;
  const handIndices=(start:number)=>Array.from({length:21},(_,i)=>start+i);
  const ids=[
    ...handIndices(flip?left:right),...handIndices(flip?right:left),
    ...(flip?mirroredPose:poseOrder).map(i=>pose+i),
    ...lipRuns.flatMap(run=>flip?[...run].reverse():run).map(i=>lipOrder.indexOf(i)),
  ];
  const out=new Float32Array(seq.length*featuresPerFrame);
  let prev:Float64Array|undefined;
  const finite=(v:number)=>Number.isFinite(v)?v:0;
  seq.forEach((frame,t)=>{
    const row=t*featuresPerFrame;
    const xy=new Float64Array(186);
    ids.forEach((id,i)=>{
      xy[2*i]=(frame[2*id]!-cx)/sx*(flip?-1:1);
      xy[2*i+1]=(frame[2*id+1]!-cy)/sy;
      if(Number.isFinite(xy[2*i])) out[row+270+(i<21?0:i<42?1:i<53?2:3)]=1;
    });
    for(let i=0;i<xy.length;i++) {
      out[row+i]=finite(xy[i]!);
      if(prev) out[row+274+i]=finite(xy[i]!-prev[i]!);
    }
    for(const base of [0,42]) {
      const length=Math.hypot(xy[base+18]!-xy[base]!,xy[base+19]!-xy[base+1]!);
      for(let k=0;k<42;k++) {
        out[row+186+base+k]=finite((xy[base+k]!-xy[base+k%2]!)/(length>1e-6?length:1));
      }
    }
    prev=xy;
  });
  return out;
}

export function aslGuesses(logits:Float32Array,labels:string[]) {
  if(logits.length!==250 || labels.length!==250 || !logits.every(Number.isFinite)) throw Error('Invalid ASL output');
  const peak=Math.max(...logits);
  const scores=Array.from(logits,(value,i)=>({word:labels[i]!,weight:Math.exp((value-peak)/.8826538438450513)}));
  const sum=scores.reduce((n,s)=>n+s.weight,0);
  scores.sort((a,b)=>b.weight-a.weight);
  return {uncertain:scores[0]!.weight/sum<.2902794036564495,words:scores.slice(0,3).map(x=>x.word)};
}
