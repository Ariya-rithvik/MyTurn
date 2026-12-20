export type MouthImage={atMs:number;crop:Uint8Array};
export const pixels=88*88;

// Resample irregularly spaced camera measurements to the encoder's 25 Hz.
export function videoTensor(frames:readonly MouthImage[]) {
  const start=frames[0]?.atMs??0;
  const duration=(frames.at(-1)?.atMs??0)-start;
  if(duration<300 || duration>10500 || frames.length<6 ||
     frames.some(({crop,atMs},i)=>crop.length!==pixels || !Number.isFinite(atMs) ||
       (i>0 && (atMs<=frames[i-1]!.atMs || atMs-frames[i-1]!.atMs>220)))) {
    throw Error('Need a continuous mouth view. Try again in better light.');
  }
  const steps=Math.round(duration/40)+1;
  const input=new Float32Array(steps*pixels);
  let index=1;
  for(let i=0;i<steps;i++){
    const when=start+i*duration/(steps-1);
    while(index<frames.length-1 && frames[index]!.atMs<when) index++;
    const a=frames[index-1]!,b=frames[index]!;
    const mix=(when-a.atMs)/(b.atMs-a.atMs);
    for(let k=0;k<pixels;k++){
      const value=a.crop[k]!*(1-mix)+b.crop[k]!*mix;
      input[i*pixels+k]=(value/255-.421)/.165;
    }
  }
  return input;
}

export function decodeCtc(probs:Float32Array,tokens:readonly string[]){
  const count=tokens.length;
  if(count<3 || probs.length%count!==0) throw Error('Unexpected output');
  let previous=0;
  const pieces:string[]=[];
  for(let frame=0;frame<probs.length;frame+=count){
    let best=0;
    for(let j=1;j<count;j++) if(probs[frame+j]!>probs[frame+best]!) best=j;
    if(best!==previous && best!==0 && best!==count-1) pieces.push(tokens[best]!);
    previous=best;
  }
  const line=pieces.join('').replaceAll('▁',' ').replaceAll('<unk>',' […] ').replace(/\s+/g,' ').trim().toLowerCase();
  if(!/[a-z0-9]/.test(line) || line.length>500) return '';
  return line[0]!.toUpperCase()+line.slice(1).replace(/\bi\b/g,'I');
}
