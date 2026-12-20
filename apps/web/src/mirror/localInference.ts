import type {Recording} from './offlineVoice.js';

export async function localRequest(path:string,body:BodyInit,headers:Record<string,string>={},signal?:AbortSignal){
  const response=await fetch('http://127.0.0.1:8798/'+path,{
    method:'POST',cache:'no-store',redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',
    headers:{'X-MyTurn':'1',...headers},body,signal:signal??AbortSignal.timeout(30000)
  });
  if(!response.ok)throw Error('Local model unavailable');
  return response;
}

export async function prepareReference(clip:Recording){
  const length=clip.samples.length/clip.sampleRate;
  if(length<3)throw Error('Provide at least 3 seconds of clear speech.');
  const ctx=new OfflineAudioContext(1,Math.floor(Math.min(length,20)*22050),22050);
  const node=ctx.createBufferSource();
  node.buffer=ctx.createBuffer(1,clip.samples.length,clip.sampleRate);
  node.buffer.getChannelData(0).set(clip.samples);
  node.connect(ctx.destination);node.start();
  const samples=(await ctx.startRendering()).getChannelData(0);
  if(!samples.some(x=>Math.abs(x)>.02))throw Error('Please use a clearer clip.');
  return samples;
}

export async function convertVoice(samples:Float32Array,reference:Float32Array,signal:AbortSignal){
  const pcm=new Float32Array(reference.length+samples.length);
  pcm.set(reference);pcm.set(samples,reference.length);
  const res=await localRequest('voice',pcm.buffer,{'X-Reference':String(reference.length)},signal);
  const out=new Float32Array(await res.arrayBuffer());
  if(!out.length||Math.abs(out.length-samples.length)>1024||!out.every(Number.isFinite))throw Error('Conversion failed');
  return out;
}
