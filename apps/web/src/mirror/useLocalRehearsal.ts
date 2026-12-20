import { useCallback, useEffect, useRef, useState } from 'react';
import { speakOffline } from './offlineVoice.js';
import type { AudioMotion } from './speechMotion.js';
import { createAvatarClip } from './avatarClip.js';

// Called only by the local rehearsal's explicit confirmation button. Both
// voices run in the bundled worker. No microphone, remote TTS or meeting sink.
export function useLocalRehearsal() {
  const motion = useRef<AudioMotion | null>(null);
  const cancel = useRef<(() => void) | null>(null);
  const generation = useRef(0);
  const [active, setActive] = useState(false);
  const [message, setMessage] = useState('');
  const clip=useRef<ReturnType<typeof createAvatarClip>|null>(null);
  const [download,setDownload]=useState('');
  const [saving,setSaving]=useState(false);
  const [clipError,setClipError]=useState(false);
  useEffect(()=>()=>{if(download) URL.revokeObjectURL(download);},[download]);

  const release = useCallback(() => {
    ++generation.current;
    clip.current?.cancel();
    clip.current=null;
    const abort = cancel.current;
    cancel.current = null;
    abort?.();
    motion.current = null;
  }, []);
  const stop = useCallback(() => {
    release();
    setSaving(false);
    setActive(false);
    setMessage('');
  }, [release]);

  useEffect(() => {
    const hide = () => { if (document.hidden) stop(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', stop);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', stop);
      release();
    };
  }, [release, stop]);

  const speak = useCallback((approvedText: string, video?: MediaStreamTrack) => {
    const text = approvedText.trim();
    if (cancel.current || clip.current || document.hidden || !text || text.length > 500) return;
    const id = ++generation.current;
    setClipError(false);
    if(video) {
      setSaving(true);
      clip.current=createAvatarClip(video,blob=>{
        if(id!==generation.current)return;
        clip.current=null;
        setSaving(false);
        if(blob) setDownload(URL.createObjectURL(blob));
        else setClipError(true);
      });
    }
    setActive(true);
    let started = false;

    function play(language: 'neural' | 'en-us') {
      if (id !== generation.current) return;
      if (document.hidden) {stop(); return;}
      let complete = false;
      setMessage(language === 'neural' ? 'Preparing the local English voice…' : 'Preparing the basic local voice…');
      const finish = (failed: boolean) => {
        if (id !== generation.current || complete) return;
        complete = true;
        // A partially played sentence should never be replayed automatically.
        if (failed && !started && language === 'neural') {
          queueMicrotask(() => play('en-us'));
          return;
        }
        cancel.current = null;
        if(failed) {
          clip.current?.cancel();clip.current=null;setSaving(false);
        } else clip.current?.finish();
        motion.current = null;
        setActive(false);
        setMessage(failed ? 'Local playback failed. Check audio and try again.' : 'Local rehearsal finished.');
      };
      try {
        const abort = speakOffline(text, language, 1, {
          motion,
          approvedClip:clip.current?.connect,
          start() {
            if (id !== generation.current || complete) return;
            started = true;
            setMessage(language === 'neural' ? 'Speaking locally' : 'Speaking locally with the basic voice');
          },
          pose() { /* The renderer reads the audio-clock motion ref directly. */ },
          finish,
        });
        if (!complete) cancel.current = abort;
      } catch {
        finish(true);
      }
    }
    play('neural');
  }, [stop]);

  return { speak, stop, active:active || saving, message, motion, download, saving, clipError,
    discard:()=>setDownload('') };
}
