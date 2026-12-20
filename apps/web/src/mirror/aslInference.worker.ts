import type * as Ort from 'onnxruntime-web';
import { encodeAsl, aslGuesses, featuresPerFrame, type AslSample } from './aslFeatures.js';

async function checked(path:string, expected:string) {
  const res=await fetch('/asl/'+path,{credentials:'omit',redirect:'error'});
  if(!res.ok) throw Error('ASL assets unavailable');
  const data=await res.arrayBuffer();
  const hash=await crypto.subtle.digest('SHA-256',data);
  const hex=Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
  if(hex!==expected) throw Error('ASL assets failed validation');
  return new Uint8Array(data);
}

async function load() {
  const ort: typeof Ort = await import('onnxruntime-web/wasm');
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = new URL('/vision/', self.location.origin).href;
  const [vocab,model]=await Promise.all([
    checked('labels.json','96244c54104bc5544f57672fdcc1de48ef46f27663ce23c2957c9035209b6439'),
    checked('model.onnx','2fc9038cc409a5117a3eb2bb350b005663957a03e19f24c24b1f209c703c753d'),
  ]);
  const labels:string[]=JSON.parse(new TextDecoder().decode(vocab)).signs.map((s:{label:string})=>s.label);
  const session=await ort.InferenceSession.create(model,{executionProviders:['wasm']});
  return {ort,session,labels};
}

let system:Awaited<ReturnType<typeof load>> | null=null;
self.onmessage=async ({data}:{data:{samples?:AslSample[]}})=>{
  const {samples}=data;
  let input: Float32Array | undefined;
  try {
    if(!samples) {
      system=await load();
      self.postMessage({labels:system.labels});
      return;
    }
    if(!system) throw Error();
    input=encodeAsl(samples);
    const tensor=new system.ort.Tensor('float32',input,[1,input.length/featuresPerFrame,featuresPerFrame]);
    try {
      const outputs=await system.session.run({frames:tensor});
      try { self.postMessage(aslGuesses(outputs.logits!.data as Float32Array,system.labels)); }
      finally { for(const value of Object.values(outputs)) value.dispose(); }
    } finally {tensor.dispose();}
  } catch {
    self.postMessage({error:true});
  } finally {
    input?.fill(0);
    samples?.forEach(s=>s.data.fill(0));
  }
};
