import type { FaceDetails } from '@myturn/protocol';

export type Trace = number[][];
export type Cue = { text: string; trace: Trace };

export function mouthSample(d: FaceDetails) {
  return [d.jawOpen, d.mouthFunnel, d.mouthPucker, d.mouthClose,
    (d.mouthStretchLeft+d.mouthStretchRight)/2,
    (d.mouthPressLeft+d.mouthPressRight)/2,
    (d.mouthUpperUpLeft+d.mouthUpperUpRight)/2,
    (d.mouthLowerDownLeft+d.mouthLowerDownRight)/2];
}

// Remove idle frames on either side. Retain pauses within a cue.
export function trimCue(samples: Trace): Trace {
  if (samples.length < 6) return [];
  const first = samples[0]!;
  const active = samples.map(row => row.some((v,k) => Math.abs(v-first[k]!) > .12));
  const start = active.indexOf(true), end = active.lastIndexOf(true);
  if (start < 0 || end-start < 3 || active.filter(Boolean).length < 3) return [];
  const result = samples.slice(Math.max(0,start-1),end+2);
  // Bound the alignment table even on high refresh rate cameras.
  return result.length <= 100 ? result : Array.from({length:100},(_,i)=>result[Math.round(i*(result.length-1)/99)]!);
}

// Dynamic time warping tolerates slower repetitions and short holds.
// The costs are distances between cues, never probabilities of speech.
export function cueDistance(a: Trace,b: Trace) {
  if (!a.length || !b.length || Math.max(a.length,b.length)>4*Math.min(a.length,b.length)) return Infinity;
  let prev = Array<number>(b.length+1).fill(Infinity);
  prev[0]=0;
  for (const x of a) {
    const row = [Infinity];
    for (let j=0;j<b.length;j++) {
      const y=b[j]!;
      const cost=Math.sqrt(x.reduce((s,v,k)=>s+(v-y[k]!)**2,0)/x.length);
      row.push(cost+Math.min(prev[j]!,prev[j+1]!+.01,row[j]!+.01));
    }
    prev=row;
  }
  return prev[b.length]! / Math.max(a.length,b.length);
}

export function matchCue(trace: Trace, cues: Cue[]) {
  const [best, next] = cues.map(c=>({text:c.text,cost:cueDistance(trace,c.trace)}))
    .sort((a,b)=>a.cost-b.cost);
  if (!best || best.cost > .105 || (next && next.cost-best.cost < .025)) return null;
  return best.text;
}

export async function readPersonalModel(file: File) {
  if (file.size>32*1024*1024 || file.size<24) throw Error('Choose a GLB smaller than 32 MB.');
  const bytes = await file.arrayBuffer();
  const view = new DataView(bytes);
  if (view.getUint32(0,true)!==0x46546c67 || view.getUint32(4,true)!==2 ||
      view.getUint32(8,true)!==file.size || view.getUint32(16,true)!==0x4e4f534a) throw Error('Choose a binary glTF 2 model.');
  const manifest=JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,20,view.getUint32(12,true))));
  if ([...(manifest.buffers??[]),...(manifest.images??[])].some(entry=>'uri' in entry)) {
    throw Error('Use a self-contained GLB with all images and data embedded.');
  }
  const names = new Set<string>(manifest.meshes?.flatMap((m:{extras?:{targetNames?:string[]}})=>m.extras?.targetNames??[]));
  if (!['jawOpen','eyeBlinkLeft','eyeBlinkRight','mouthSmileLeft','mouthSmileRight'].every(name=>names.has(name))) {
    throw Error('This model needs named jaw, blink and smile shapes. Export with ARKit face shapes.');
  }
  return URL.createObjectURL(new Blob([bytes],{type:'model/gltf-binary'}));
}
