import { useCallback, useEffect, useRef, useState } from 'react';
import {
  findActiveMouthPose,
  PROTOCOL_VERSION,
  type ClientSession,
  type MouthPose,
  type PlaybackMedia,
  type PublicPlaybackSummary,
  type Transport,
  type VisemeMark,
} from '../transport/index.js';

function createReqId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function base64ToBlobUrl(base64: string, mimeType: string): string {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mimeType });
  return URL.createObjectURL(blob);
}

export interface UseStageAudioOptions {
  transport: Transport;
  stageSession: ClientSession | null;
  activePlayback: PublicPlaybackSummary | null;
  connectionStatus: import('../transport/index.js').ConnectionStatus;
  muted: boolean;
  onClearedByWatchdog?: (reason: string) => void;
}

export interface StageAudioState {
  audioEnabled: boolean;
  chimeStatus: 'idle' | 'confirming' | 'confirmed' | 'blocked';
  isPlaying: boolean;
  mouthPose: MouthPose;
  hasTimedVisemes: boolean;
  audioSource: PlaybackMedia['source'] | null;
  audioWarning: string | null;
  enableSound: () => Promise<boolean>;
  confirmSound: () => Promise<void>;
  disableSound: () => Promise<void>;
  stopImmediately: (reason?: string) => void;
}

export function useStageAudio({
  transport,
  stageSession,
  activePlayback,
  connectionStatus,
  muted,
  onClearedByWatchdog,
}: UseStageAudioOptions): StageAudioState {
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [chimeStatus, setChimeStatus] = useState<'idle' | 'confirming' | 'confirmed' | 'blocked'>('idle');
  const [isPlaying, setIsPlaying] = useState(false);
  const [mouthPose, setMouthPose] = useState<MouthPose>('rest');
  const [hasTimedVisemes, setHasTimedVisemes] = useState(true);
  const [audioSource, setAudioSource] = useState<PlaybackMedia['source'] | null>(null);
  const [audioWarning, setAudioWarning] = useState<string | null>(null);

  const speechRef = useRef<SpeechSynthesisUtterance | null>(null);
  const speechTimeout = useRef<number | undefined>();
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const blobUrlRef = useRef<string | null>(null);
  const rafRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const generationRef = useRef(0);
  const handledPlaybackIdsRef = useRef<Set<string>>(new Set());
  const visemesRef = useRef<VisemeMark[]>([]);
  const currentPlaybackIdRef = useRef<string | null>(null);
  const stageSessionRef = useRef(stageSession);
  stageSessionRef.current = stageSession;

  const stopRaf = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const cleanupAudioElement = useCallback(() => {
    stopRaf();
    window.clearTimeout(speechTimeout.current);
    const speech = speechRef.current;
    if (speech) {
      speech.onstart = speech.onend = speech.onerror = null;
      speechRef.current = null;
      window.speechSynthesis.cancel();
    }
    const audio = audioElRef.current;
    if (audio) {
      audio.onended = null;
      audio.onpause = null;
      audio.onerror = null;
      try {
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
      } catch {
        // Ignore jsdom or detached media errors
      }
    }
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
    visemesRef.current = [];
    currentPlaybackIdRef.current = null;
    setIsPlaying(false);
    setMouthPose('rest');
  }, [stopRaf]);

  const stopImmediately = useCallback(
    (reason?: string) => {
      generationRef.current += 1;
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
      cleanupAudioElement();
      if (reason) {
        setAudioWarning(reason);
      }
    },
    [cleanupAudioElement],
  );

  const sendStageReady = useCallback(
    async (enabled: boolean) => {
      const sess = stageSessionRef.current;
      if (!sess) return;
      try {
        await transport.send(sess, {
          v: PROTOCOL_VERSION,
          requestId: createReqId(),
          roomId: sess.roomId,
          kind: 'STAGE_READY',
          payload: { audioEnabled: enabled },
        });
      } catch {
        // Ignore transient disconnect
      }
    },
    [transport],
  );

  const playChime = useCallback(async (): Promise<boolean> => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return false;
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      const now = ctx.currentTime;
      const notes = [523.25, 659.25];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + i * 0.11);
        gain.gain.setValueAtTime(0.0001, now + i * 0.11);
        gain.gain.exponentialRampToValueAtTime(0.08, now + i * 0.11 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.11 + 0.16);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + i * 0.11);
        osc.stop(now + i * 0.11 + 0.18);
      });
      setTimeout(() => {
        void ctx.close().catch(() => {});
      }, 450);
      return true;
    } catch {
      return false;
    }
  }, []);

  const enableSound = useCallback(async (): Promise<boolean> => {
    setAudioWarning(null);
    window.speechSynthesis?.getVoices();
    const ok = await playChime();
    if (!ok) {
      setAudioEnabled(false);
      setChimeStatus('blocked');
      setAudioWarning('Browser blocked audio output. Guests can share lines as text instead.');
      await sendStageReady(false);
      return false;
    }
    if (!audioElRef.current && typeof Audio !== 'undefined') {
      audioElRef.current = new Audio();
    }
    setChimeStatus('confirming');
    return true;
  }, [playChime, sendStageReady]);

  const confirmSound = useCallback(async () => {
    setAudioWarning(null);
    setAudioEnabled(true);
    setChimeStatus('confirmed');
    await sendStageReady(true);
  }, [sendStageReady]);

  const disableSound = useCallback(async () => {
    const playbackId = currentPlaybackIdRef.current;
    const sess = stageSessionRef.current;
    stopImmediately();
    if (playbackId && sess) {
      void transport.send(sess, {
        v: PROTOCOL_VERSION, requestId: createReqId(), roomId: sess.roomId,
        kind: 'FAILED', payload: { playbackId, code: 'AUDIO_BLOCKED', message: 'Stage muted.' },
      }).catch(() => setAudioWarning('Could not notify the guest. Check the stage connection.'));
    }
    setAudioEnabled(false);
    setChimeStatus('idle');
    await sendStageReady(false);
  }, [sendStageReady, stopImmediately, transport]);

  // Announce stage display readiness when stage session connects
  useEffect(() => {
    if (!stageSession) return;
    void sendStageReady(audioEnabled);
  }, [audioEnabled, sendStageReady, stageSession]);

  // Reset audio if stage tab is hidden or page closes
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        void disableSound();
      }
    };
    const onPageHide = () => {
      stopImmediately();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      stopImmediately();
    };
  }, [disableSound, stopImmediately]);

  // Mute preference changes
  useEffect(() => {
    if (muted && audioEnabled) {
      void disableSound();
    }
  }, [audioEnabled, disableSound, muted]);

  // Clear audio on disconnect or reconnect; never replay automatically
  useEffect(() => {
    if (connectionStatus === 'reconnecting' || connectionStatus === 'disconnected' || connectionStatus === 'closed') {
      stopImmediately();
      setAudioEnabled(false);
      setChimeStatus('idle');
    }
  }, [connectionStatus, stopImmediately]);

  // Watchdog for playback lease expiry
  useEffect(() => {
    if (!activePlayback || activePlayback.mode !== 'AVATAR') {
      return;
    }
    const msLeft = Math.max(0, activePlayback.leaseExpiresAt - Date.now());
    const timer = setTimeout(() => {
      stopImmediately('Control paused because the speaker phone disconnected.');
      onClearedByWatchdog?.('LEASE_EXPIRED');
    }, msLeft);
    return () => clearTimeout(timer);
  }, [activePlayback, onClearedByWatchdog, stopImmediately]);

  // Handle incoming activePlayback changes
  useEffect(() => {
    const sess = stageSession;
    if (!sess) return;

    if (!activePlayback || activePlayback.mode !== 'AVATAR' || !activePlayback.playbackId) {
      if (currentPlaybackIdRef.current !== null || abortRef.current !== null) {
        stopImmediately();
      }
      return;
    }

    const playbackId = activePlayback.playbackId;
    if (handledPlaybackIdsRef.current.has(playbackId)) {
      return;
    }
    handledPlaybackIdsRef.current.add(playbackId);

    if (!audioEnabled || muted || document.hidden || connectionStatus !== 'connected' ||
        activePlayback.leaseExpiresAt <= Date.now()) {
      void transport.send(sess, {
        v: PROTOCOL_VERSION,
        requestId: createReqId(),
        roomId: sess.roomId,
        kind: 'FAILED',
        payload: {
          playbackId,
          code: 'AUDIO_BLOCKED',
          message: 'Sound is muted or not enabled on the stage.',
        },
      });
      return;
    }

    stopImmediately();
    const myGen = ++generationRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    currentPlaybackIdRef.current = playbackId;
    setAudioWarning(null);

    void (async () => {
      try {
        const media = await transport.fetchMedia(sess, playbackId, controller.signal);
        if (myGen !== generationRef.current || controller.signal.aborted) {
          return;
        }

        setAudioSource(media.source);
        const visemes = media.visemes ?? [];
        visemesRef.current = visemes;
        setHasTimedVisemes(visemes.length > 0);


        const finishPlayback = () => {
          if (myGen !== generationRef.current) return;
          cleanupAudioElement();
          void transport.send(sess, {
            v: PROTOCOL_VERSION,
            requestId: createReqId(),
            roomId: sess.roomId,
            kind: 'ENDED',
            payload: { playbackId },
          });
        };

        const failPlayback = (code: 'AUDIO_BLOCKED' | 'SPEECH_UNAVAILABLE', message: string) => {
          if (myGen !== generationRef.current) return;
          cleanupAudioElement();
          setAudioWarning(message);
          if (code === 'AUDIO_BLOCKED') {
            setAudioEnabled(false);
            setChimeStatus('blocked');
          }
          void transport.send(sess, {
            v: PROTOCOL_VERSION,
            requestId: createReqId(),
            roomId: sess.roomId,
            kind: 'FAILED',
            payload: { playbackId, code, message },
          });
        };

        if (media.source === 'browser-speech') {
          const lang = media.voice === 'Joanna' ? 'en-US' : 'en-IN';
          const voices = window.speechSynthesis?.getVoices().filter(v => v.localService) ?? [];
          const voice = voices.find(v => v.lang === lang && /Heera|Zira/.test(v.name))
            ?? voices.find(v => v.lang === lang);
          if (!voice || document.hidden) {
            failPlayback('SPEECH_UNAVAILABLE', 'This stage has no matching offline voice. Try another voice or share a caption.');
            return;
          }
          const line = new SpeechSynthesisUtterance(activePlayback.caption);
          speechRef.current = line;
          line.voice = voice;
          line.lang = voice.lang;
          line.onstart = () => {
            if (myGen !== generationRef.current) return;
            window.clearTimeout(speechTimeout.current);
            setIsPlaying(true);
            void transport.send(sess, {
              v: PROTOCOL_VERSION, requestId: createReqId(), roomId: sess.roomId,
              kind: 'STARTED', payload: { playbackId },
            }).catch(() => stopImmediately('Stage disconnected.'));
          };
          line.onend = finishPlayback;
          line.onerror = () => failPlayback('SPEECH_UNAVAILABLE', 'Device speech failed. Share a caption instead.');
          speechTimeout.current = window.setTimeout(() => {
            failPlayback('AUDIO_BLOCKED', 'Speech did not start. Check stage sound or share a caption.');
          }, 4000);
          window.speechSynthesis.speak(line);
          return;
        }

        const audio = audioElRef.current ?? new Audio();
        audioElRef.current = audio;
        const url = base64ToBlobUrl(media.audioBase64, media.mimeType);
        blobUrlRef.current = url;
        audio.src = url;
        audio.onended = finishPlayback;
        audio.onpause = () => {
          setMouthPose('rest');
          stopRaf();
        };
        audio.onerror = () => {
          failPlayback('SPEECH_UNAVAILABLE', 'Audio could not decode on this browser.');
        };

        const tick = () => {
          if (myGen !== generationRef.current) return;
          if (!audio.paused && !audio.ended) {
            if (visemesRef.current.length > 0) {
              setMouthPose(findActiveMouthPose(visemesRef.current, audio.currentTime * 1000));
            }
            rafRef.current = requestAnimationFrame(tick);
          } else {
            setMouthPose('rest');
          }
        };

        await audio.play();
        if (myGen !== generationRef.current) return;
        setIsPlaying(true);
        if (visemes.length > 0) {
          rafRef.current = requestAnimationFrame(tick);
        }
        void transport.send(sess, {
          v: PROTOCOL_VERSION,
          requestId: createReqId(),
          roomId: sess.roomId,
          kind: 'STARTED',
          payload: { playbackId },
        });
      } catch (err) {
        if (myGen !== generationRef.current || controller.signal.aborted) {
          return;
        }
        const msg = err instanceof Error ? err.message : 'Playback blocked.';
        const isNotAllowed = err instanceof DOMException && err.name === 'NotAllowedError';
        cleanupAudioElement();
        setAudioWarning(
          isNotAllowed
            ? 'Browser blocked autoplay. Re-enable sound or ask guest to share as text.'
            : msg,
        );
        if (isNotAllowed) {
          setAudioEnabled(false);
          setChimeStatus('blocked');
        }
        void transport.send(sess, {
          v: PROTOCOL_VERSION,
          requestId: createReqId(),
          roomId: sess.roomId,
          kind: 'FAILED',
          payload: {
            playbackId,
            code: isNotAllowed ? 'AUDIO_BLOCKED' : 'SPEECH_UNAVAILABLE',
            message: msg,
          },
        });
      }
    })();
  }, [
    activePlayback,
    audioEnabled,
    cleanupAudioElement,
    connectionStatus,
    muted,
    stageSession,
    stopImmediately,
    stopRaf,
    transport,
  ]);

  return {
    audioEnabled,
    chimeStatus,
    isPlaying,
    mouthPose,
    hasTimedVisemes,
    audioSource,
    audioWarning,
    enableSound,
    confirmSound,
    disableSound,
    stopImmediately,
  };
}
