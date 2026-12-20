// Local Piper (LJSpeech) inference. The caller owns the eSpeak instance.
import * as ort from './vision/ort.wasm.min.mjs';
ort.env.wasm.numThreads=1;
ort.env.wasm.wasmPaths=new URL('./vision/',import.meta.url).href;
let ready;
export async function generate(module,voice,text,rate){
  ready??=Promise.all([ort.InferenceSession.create('/english.onnx',{executionProviders:['wasm']}),
    fetch('/english.onnx.json').then(r=>r.json())]);
  const [session,config]=await ready;
  voice.set_voice(config.espeak.voice);
  const map=config.phoneme_id_map;
  const ptr=voice.convert_to_phonemes(text,true).ptr;
  if(!ptr)throw Error('phoneme conversion failed');
  const bytes=module.HEAPU8;
  const ipa=new TextDecoder().decode(bytes.subarray(ptr,bytes.indexOf(0,ptr)))
    .replaceAll('_','').replace(/ *\| */g,', ').trim()+(text.match(/[.!?,;:]$/)?.[0]??'.');
  const ids=[...map['^'],...map['_']];
  for(const c of ipa)if(map[c])ids.push(...map[c],...map['_']);
  if(ids.length<=2)throw Error('Empty pronunciation');
  ids.push(...map['$']);
  const {noise_scale,length_scale,noise_w}=config.inference;
  const result=await session.run({
    input:new ort.Tensor('int64',BigInt64Array.from(ids,BigInt),[1,ids.length]),
    input_lengths:new ort.Tensor('int64',BigInt64Array.of(BigInt(ids.length)),[1]),
    scales:new ort.Tensor('float32',Float32Array.of(noise_scale,length_scale/rate,noise_w),[3])
  });
  const samples=result.output.data;
  let peak=.01;
  for(const x of samples)peak=Math.max(peak,Math.abs(x));
  for(let i=0;i<samples.length;i++)samples[i]*=.92/peak;
  return samples;
}
