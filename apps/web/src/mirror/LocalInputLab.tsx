import { useCallback, useEffect, useState } from 'react';
import { LipToDraftPanel } from './LipToDraftPanel.js';
import { SignToDraftPanel } from './SignToDraftPanel.js';
import { usePrivateTracker, type AslLandmarks, type LipInput } from './privateTracker.js';

interface Props {
  mirrorCameraActive: boolean;
  onStopMirrorCamera: () => void;
  onAppendDraft: (text: string) => void;
}

/**
 * Shared local camera host for Local Studio (LivePortrait / Bridge tab) providing
 * full parity with Tavus Studio: movement-only + Auto-AVSR lip reading AND
 * Shortcuts + My signs + ASL 250 hidden-hand signing, with strictly one active camera owner.
 */
export function LocalInputLab({ mirrorCameraActive, onStopMirrorCamera, onAppendDraft }: Props) {
  const [signHands, setSignHands] = useState(false);
  const [asl, setAsl] = useState(false);
  const [reader, setReader] = useState<LipInput | null>(null);
  const [epoch, setEpoch] = useState(0);
  const [handsTick, setHandsTick] = useState<{ hands: number[][]; ts: number; asl?: AslLandmarks } | null>(null);
  const [notice, setNotice] = useState('');

  const cameraOn = signHands || !!reader;

  const shutdown = useCallback((reason = '') => {
    setReader(null);
    setSignHands(false);
    setAsl(false);
    setHandsTick(null);
    setEpoch((n) => n + 1);
    setNotice(reason);
  }, []);

  // Guarantee a single camera owner: if Studio camera starts, yield cleanly.
  useEffect(() => {
    if (mirrorCameraActive && cameraOn) {
      shutdown('Studio camera started — paused lip reading & signing to avoid camera conflict.');
    }
  }, [mirrorCameraActive, cameraOn, shutdown]);

  useEffect(() => {
    if (!signHands) setHandsTick(null);
  }, [signHands]);

  usePrivateTracker(cameraOn && !mirrorCameraActive, {
    hands: signHands,
    asl,
    lipInput: reader,
    fail: shutdown,
    measure: (data) => {
      if (signHands) {
        setHandsTick({
          hands: data.pose?.hands ?? [],
          ts: data.captureAtMs,
          ...(data.asl ? { asl: data.asl } : {}),
        });
      }
    },
  });

  const handleConnectLip = useCallback(
    (input: LipInput | null) => {
      if (input && mirrorCameraActive) onStopMirrorCamera();
      setNotice('');
      setReader(input);
    },
    [mirrorCameraActive, onStopMirrorCamera],
  );

  const handleToggleSign = useCallback(
    (enabled: boolean) => {
      if (enabled && mirrorCameraActive) onStopMirrorCamera();
      setNotice('');
      setSignHands(enabled);
    },
    [mirrorCameraActive, onStopMirrorCamera],
  );

  return (
    <div className="local-input-lab" aria-label="Local lip reading and sign input lab">
      {notice && (
        <p className="face-note" role="status">
          {notice}
        </p>
      )}
      {cameraOn && (
        <button type="button" className="btn btn-stop btn-compact" onClick={() => shutdown()}>
          Turn off input camera
        </button>
      )}
      <LipToDraftPanel connect={handleConnectLip} append={onAppendDraft} resetSession={epoch} />
      <SignToDraftPanel
        onUseDraft={onAppendDraft}
        sharedOnly
        sharedCameraActive
        resetSession={epoch}
        onSharedHandsToggle={handleToggleSign}
        onAslToggle={setAsl}
        sharedHandsTick={handsTick}
      />
    </div>
  );
}
