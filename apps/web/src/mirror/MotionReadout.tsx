import { useEffect, useRef, useState, type MutableRefObject } from 'react';

export type RenderLevels = {
  browIn: number;
  browOut: number;
  smileIn: number;
  smileOut: number;
  jawIn: number;
  jawOut: number;
  talk: boolean;
  tracked: boolean;
};

export type RenderSink = MutableRefObject<((sample: RenderLevels) => void) | null>;

const levels = ['browIn', 'browOut', 'smileIn', 'smileOut', 'jawIn', 'jawOut'] as const;
const empty = () => ({
  browIn: 0,
  browOut: 0,
  smileIn: 0,
  smileOut: 0,
  jawIn: 0,
  jawOut: 0,
  speechPeak: 0,
  speechMean: 0,
  tracked: 0,
  frames: 0,
});
const quantize = (x: number) => Math.min(100, Math.round(Math.abs(x) * 100));

// Numeric sharing stays off by default and never targets the Media Hub port (8799).
// Only enable when an explicit separate loopback metrics collector URL is configured.
const METRICS_URL = (import.meta.env?.VITE_MOTION_METRICS_URL as string | undefined) || '';

export function MotionReadout({ sink }: { sink: RenderSink }) {
  const [sharing, setSharing] = useState(false);
  const [note, setNote] = useState('');
  const [display, setDisplay] = useState(empty);
  const enabled = useRef(false);

  useEffect(() => {
    let aggregate = empty();
    let peak = empty();
    let spoken = 0;
    let total = 0;
    let closed = false;
    const reset = () => {
      aggregate = empty();
      spoken = total = 0;
    };
    const controller = new AbortController();
    sink.current = (frame) => {
      for (const k of levels) {
        const val = quantize(frame[k]);
        peak[k] = Math.max(peak[k], val);
        aggregate[k] = Math.max(aggregate[k], val);
      }
      aggregate.frames += 1;
      if (frame.tracked) aggregate.tracked += 1;
      if (frame.talk) {
        aggregate.speechPeak = Math.max(aggregate.speechPeak, quantize(frame.jawOut));
        total += quantize(frame.jawOut);
        spoken += 1;
      }
    };
    const draw = setInterval(() => {
      setDisplay(peak);
      peak = empty();
    }, 180);
    function end(message: string) {
      enabled.current = false;
      setSharing(false);
      setNote(message);
    }
    const limit = sharing ? setTimeout(() => end('Sharing stopped after two minutes.'), 120000) : 0;
    let pending = false;
    const send =
      sharing && METRICS_URL
        ? setInterval(async () => {
            if (!enabled.current || document.hidden || pending || !aggregate.frames) {
              reset();
              return;
            }
            aggregate.speechMean = spoken ? Math.round(total / spoken) : 0;
            aggregate.tracked = Math.round((100 * aggregate.tracked) / aggregate.frames);
            aggregate.frames = Math.min(100, aggregate.frames);
            const body = JSON.stringify(aggregate);
            reset();
            pending = true;
            try {
              const response = await fetch(METRICS_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body,
                credentials: 'omit',
                redirect: 'error',
                cache: 'no-store',
                referrerPolicy: 'no-referrer',
                signal: controller.signal,
              });
              if (!response.ok) throw Error();
              if (!closed) setNote('Sending movement numbers to the configured local monitor.');
            } catch {
              if (!closed) end('Local monitor unavailable. Meters still work privately.');
            } finally {
              pending = false;
            }
          }, 1000)
        : 0;
    return () => {
      closed = true;
      controller.abort();
      sink.current = null;
      clearInterval(draw);
      clearInterval(send);
      clearTimeout(limit);
    };
  }, [sink, sharing]);

  return (
    <div className="motion-readout">
      <div className="motion-bars">
        {(['brow', 'smile', 'jaw'] as const).map((region) => (
          <div key={region}>
            <span>{region}</span>
            <meter min={0} max={100} value={display[`${region}Out`]} aria-label={`${region} output`} />
            <span>
              {display[`${region}In`]} → {display[`${region}Out`]}
            </span>
          </div>
        ))}
      </div>
      <small>Camera → animation strength (0–100). During speech the sound drives the jaw.</small>
      {METRICS_URL && location.hostname === '127.0.0.1' && (
        <>
          <label>
            <input
              type="checkbox"
              aria-label="Share movement numbers"
              checked={sharing}
              onChange={(e) => {
                enabled.current = e.currentTarget.checked;
                setSharing(enabled.current);
                setNote('');
              }}
            />{' '}
            Share movement numbers
          </label>
          <small>
            {note || 'Optional · 2 minutes of numeric summaries. No video, audio, face points, or typed words.'}
          </small>
        </>
      )}
    </div>
  );
}
