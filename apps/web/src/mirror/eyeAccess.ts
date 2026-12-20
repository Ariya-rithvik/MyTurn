export type Side = -1 | 1;
export type Calibration = { left:number; center:number; right:number; noise:number };
export type EyeSample = { time:number; x:number; closed:boolean; uncertain:boolean };
const median=(list:number[])=>[...list].sort((a,b)=>a-b)[Math.floor(list.length/2)]!;

// Iris position projected along the eye corners. Rotation and distance cancel.
// Screen direction is learned, so either raw or mirrored cameras can calibrate.
export function irisPosition(points:Float32Array, aspect:number) {
  if(points.length!==956 || !(aspect>0))return null;
  function ratio(i:number,a:number,b:number) {
    const x=points[b*2]!-points[a*2]!;
    const y=(points[b*2+1]!-points[a*2+1]!)/aspect;
    const length=x*x+y*y;
    if(length<.0002)return NaN;
    return ((points[2*i]!-points[a*2]!)*x+(points[2*i+1]!-points[a*2+1]!)*y/aspect)/length;
  }
  const l=ratio(468,33,133),r=ratio(473,362,263);
  if(![l,r].every(v=>v>.05&&v<.95)||Math.abs(l-r)>.32)return null;
  return (l+r)/2;
}

export function calibrate(groups:number[][]): Calibration | null {
  if(groups.length!==4||groups.some(g=>g.length<6||!g.every(Number.isFinite)))return null;
  const [c,l,r,c2]=groups.map(median) as [number,number,number,number];
  const center=(c+c2)/2;
  const noise=Math.max(...groups.map(group=>{
    const mid=median(group);
    return median(group.map(x=>Math.abs(x-mid)));
  }));
  const span=Math.min(Math.abs(l-center),Math.abs(r-center));
  if((l-center)*(r-center)>=0 || span<Math.max(.022,noise*3.5) || Math.abs(c-c2)>span*.45)return null;
  return {left:l,center,right:r,noise};
}

export class EyeControl {
  armed=false;
  side:Side|0=0;
  progress=0;
  private last=-Infinity;
  private since=0;
  private centerSince:number|null=null;
  private shut:number|null=null;
  private filtered:number|null=null;
  reset(){
    this.armed=false;this.side=0;this.progress=0;this.centerSince=null;
    this.shut=null;this.filtered=null;this.last=-Infinity;
  }
  update(sample:EyeSample,cal:Calibration,dwell:number,blink:boolean):Side|0 {
    const {time,x,closed,uncertain}=sample;
    const dt=time-this.last;
    if(dt<=0||dt>280||!Number.isFinite(x)||uncertain){this.reset();if(uncertain||!Number.isFinite(x))return 0;}
    this.last=time;
    if(closed){
      if(!blink||!this.armed||!this.side||time-this.since<320){this.reset();return 0;}
      this.shut??=time;
      if(time-this.shut>1300)this.reset();
      return 0;
    }
    if(this.shut!==null){
      const length=time-this.shut;
      const chosen=this.side;
      this.reset();
      return length>=450&&length<=1300?chosen:0;
    }
    const gain=1-Math.exp(-dt/(55+Math.min(110,cal.noise*5000)));
    this.filtered=this.filtered===null?x:this.filtered+(x-this.filtered)*gain;
    const delta=this.filtered-cal.center;
    const left=delta/(cal.left-cal.center), right=delta/(cal.right-cal.center);
    const side=left>=.62?-1:right>=.62?1:0;
    if(!side){
      this.progress=0;this.side=0;
      if(Math.max(left,right)<.36){
        this.centerSince??=time;
        if(time-this.centerSince>=240)this.armed=true;
      }else this.centerSince=null;
      return 0;
    }
    this.centerSince=null;
    if(!this.armed)return 0;
    if(this.side!==side){this.since=time;this.side=side;}
    this.progress=Math.min(1,(time-this.since)/(blink?320:dwell));
    if(this.progress<1||blink)return 0;
    this.reset();
    return side;
  }
}

export function erase(text:string) {
  const parts=Array.from(new Intl.Segmenter('ta',{granularity:'grapheme'}).segment(text));
  return text.slice(0,parts.at(-1)?.index??0);
}

export const letters='abcdefghijklmnopqrstuvwxyz'.split('');
export const vowels=Array.from('அஆஇஈஉஊஎஏஐஒஓஔஃ');
export const consonants=Array.from('கஙசஞடணதநபமயரலவழளறனஜஷஸஹஶ');
export const syllables=(c:string)=>['','ா','ி','ீ','ு','ூ','ெ','ே','ை','ொ','ோ','ௌ','்'].map(s=>c+s);
export const phrases=[
  ['👋','Hello','வணக்கம்'],['👍','Yes','ஆம்'],['👎','No','இல்லை'],
  ['🙏','Thank you','நன்றி'],['💧','I need water','எனக்குத் தண்ணீர் வேண்டும்'],
  ['🆘','I need help','எனக்கு உதவி வேண்டும்'],['⏳','Please wait','தயவுசெய்து காத்திருங்கள்'],
  ['🔁','Please repeat that','தயவுசெய்து மீண்டும் சொல்லுங்கள்'],
  ['🛑','Please stop','தயவுசெய்து நிறுத்துங்கள்'],['🛏️','I need rest','எனக்கு ஓய்வு வேண்டும்'],
  ['🚻','I need the toilet','நான் கழிப்பறைக்குச் செல்ல வேண்டும்'],
  ['💬','I want to speak','நான் பேச விரும்புகிறேன்'],
] as const;
