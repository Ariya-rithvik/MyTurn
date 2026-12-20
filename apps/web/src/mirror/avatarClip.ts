// The recorder receives the local avatar canvas track and the approved offline
// synth's source nodes. It cannot access a webcam, screen, mic or system mix.
export function createAvatarClip(video:MediaStreamTrack, ready:(blob:Blob|null)=>void) {
  let destination:MediaStreamAudioDestinationNode|undefined;
  let recorder:MediaRecorder|undefined;
  const parts:Blob[]=[];
  let cancelled=false;
  let failed=false;
  let ending=false;
  let tail=0;
  function release() {
    clearTimeout(tail);
    destination?.stream.getTracks().forEach(t=>t.stop());
    destination?.disconnect();
    destination=undefined;
  }
  function cancel() {
    cancelled=true;
    if(recorder && recorder.state!=='inactive') recorder.stop();
    release();
    parts.length=0;
  }
  function connect(audio:AudioContext,source:AudioBufferSourceNode) {
    if(cancelled || failed || ending) return;
    try {
      if(!destination) {
        if(video.kind!=='video' || video.readyState!=='live') throw Error();
        destination=audio.createMediaStreamDestination();
        const output=new MediaStream([video,...destination.stream.getAudioTracks()]);
        const mimeType=['video/webm;codecs=vp8,opus','video/webm'].find(m=>MediaRecorder.isTypeSupported(m));
        if(!mimeType) throw Error();
        recorder=new MediaRecorder(output,{mimeType,videoBitsPerSecond:3500000});
        recorder.ondataavailable=e=>{if(!cancelled && e.data.size) parts.push(e.data);};
        recorder.onerror=()=>{failed=true;};
        recorder.onstop=()=>{
          release();
          if(!cancelled) ready(!failed && ending && parts.length?new Blob(parts,{type:'video/webm'}):null);
          cancelled=true;
          parts.length=0;
        };
        recorder.start(1000);
      }
      source.connect(destination);
    } catch {
      failed=true;
      cancel();
      ready(null);
    }
  }
  function finish() {
    if(cancelled || ending) return;
    ending=true;
    if(!recorder || recorder.state==='inactive') {cancel();ready(null);return;}
    // Keep the audio device's final syllable and the return to rest.
    tail=window.setTimeout(()=>{
      if(recorder && recorder.state!=='inactive') recorder.stop();
    },300);
  }
  return {connect,finish,cancel};
}
