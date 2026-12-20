// @vitest-environment node
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {it,expect} from 'vitest';
import {aslGuesses, encodeAsl, packAsl} from './aslFeatures.js';
import type {AslLandmarks} from './privateTracker.js';

const bytes=(path:string)=>readFileSync(new URL(path,import.meta.url));
const check=(path:string,sha:string)=>{
  const data=bytes(path);
  expect(createHash('sha256').update(data).digest('hex')).toBe(sha);
  return data;
};

it('packs unmirrored wrists by nearest pose side even if hand detections swap',()=>{
  const points=(n:number,x:number)=>Array.from({length:n},()=>({x,y:.3}));
  const pose=points(33,.5);
  pose[15]!.x=.68;
  pose[16]!.x=.32;
  const hands=[{points:points(21,.31),label:'Right'},{points:points(21,.69),label:'Left'}];
  const sample:AslLandmarks={face:points(40,.5),pose,hands};
  const a=packAsl(sample);
  expect(a[80]).toBeCloseTo(.69);
  expect(a[188]).toBeCloseTo(.31);
  expect(packAsl({...sample,hands:[...hands].reverse()})).toEqual(a);
  expect(()=>encodeAsl(Array.from({length:12},(_,i)=>({data:packAsl({...sample,hands:[]}),time:i*35})))).toThrow();
});

it('runs the local ONNX recognizer on all six published held-out landmark clips',async()=>{
  const {InferenceSession,Tensor,env}=await import('onnxruntime-web/wasm');
  env.wasm.numThreads=1;
  const clips=JSON.parse(check('./aslTest/clips.json','e3ff24f17258a0de6dfb0d13a07483b04025a3c919a73f2199f0dd633de045a3').toString()).clips as {
    sign:string;fps:number;frames:(number|null)[][];
  }[];
  const labels=JSON.parse(check('../../public/asl/labels.json','96244c54104bc5544f57672fdcc1de48ef46f27663ce23c2957c9035209b6439').toString()).signs.map((s:{label:string})=>s.label);
  const model=check('../../public/asl/model.onnx','2fc9038cc409a5117a3eb2bb350b005663957a03e19f24c24b1f209c703c753d');
  const session=await InferenceSession.create(new Uint8Array(model),{executionProviders:['wasm']});
  try {
    expect(clips.length).toBe(6);
    const top:string[]=[];
    for(const clip of clips) {
      const frames=encodeAsl(clip.frames.map((frame,i)=>({time:i*1000/clip.fps,data:Float32Array.from(frame.map(v=>v??NaN))})));
      const tensor=new Tensor('float32',frames,[1,frames.length/460,460]);
      const output=await session.run({frames:tensor});
      const guesses=aslGuesses(output.logits!.data as Float32Array,labels);
      console.log(clip.sign,guesses.words);
      top.push(guesses.words[0]!);
      for(const out of Object.values(output)) out.dispose();
      tensor.dispose();
    }
    // Known held-out confusion. "shh" and "quiet" are distinct labels,
    // so the six upstream demo examples yield five exact first choices.
    expect(top.filter((guess,i)=>guess===clips[i]!.sign)).toEqual(['blue','police','giraffe','smile','hello']);
    expect(top[clips.findIndex(clip=>clip.sign==='quiet')]).toBe('shh');
  } finally {await session.release();}
},30000);
