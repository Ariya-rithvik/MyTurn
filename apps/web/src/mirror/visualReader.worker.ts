// Local research only. No network destinations other than this app's static model/runtime.
import { decodeCtc, videoTensor, pixels, type MouthImage } from './ctc.js';
import type * as Ort from 'onnxruntime-web';

async function verified(file:string,digest:string){
  const res=await fetch('/local-vsr/'+file,{cache:'no-store',credentials:'omit',redirect:'error'});
  if(!res.ok) throw Error('Unavailable');
  const data=await res.arrayBuffer();
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',data));
  if(Array.from(hash,n=>n.toString(16).padStart(2,'0')).join('')!==digest) throw Error('Unexpected checkpoint');
  return data;
}

async function load() {
  const ort: typeof Ort = await import('onnxruntime-web/wasm');
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = new URL('/vision/', self.location.origin).href;
  const vocab=await verified('tokens.json','97f0f20cfebadaf51f7cdb9e7a26835fa0fbd6a956701434e899a4f9934d979c');
  const tokens:string[]=JSON.parse(new TextDecoder().decode(vocab));
  const model=await verified('lipread_ctc.int8.onnx','da02d72ee472eb3d7d50f7dd309bfe81973acb4cac8bb770dd86aa97872f195b');
  const session=await ort.InferenceSession.create(new Uint8Array(model),{executionProviders:['wasm']});
  return {ort,session,tokens};
}

let engine:Awaited<ReturnType<typeof load>>|null=null;
self.onmessage=async ({data}:{data:{id:number;frames?:MouthImage[]}})=>{
  const {id,frames}=data;
  let input:Float32Array|undefined;
  try {
    if(!frames) {
      engine=await load();
      self.postMessage({id,ready:true});
      return;
    }
    if(!engine) throw Error();
    const {ort,session,tokens}=engine;
    input=videoTensor(frames);
    const video=new ort.Tensor('float32',input,[1,1,input.length/pixels,88,88]);
    try {
      const result=await session.run({video});
      const scores=result.log_probs!;
      try {
        const text=decodeCtc(scores.data as Float32Array,tokens);
        self.postMessage({id,text});
      } finally { scores.dispose(); }
    } finally {video.dispose();}
  } catch {
    self.postMessage({id,error:true});
  } finally {
    input?.fill(0);
    frames?.forEach(frame=>frame.crop.fill(0));
  }
};
