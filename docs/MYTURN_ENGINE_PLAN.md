# MyTurn engine integration checklist

The UI brief is in [myturn-ui-kit/START_HERE.md](myturn-ui-kit/START_HERE.md). The returned UI uses the [frozen types](myturn-ui-kit/dashboard/contract.ts). The original contract and the copy in the application have matching hashes. Checkmarks cover local implementation and automated checks. Hardware acceptance remains open. See the [proof report](PROOF_AND_DEMO.md) and [avatar source and limitations](AVATAR.md).

## Connect the panels

- [x] Review `ObservationPanel` and `AdjustmentPanel` in `apps/web/src/mirror/dashboard/` against the agreed props. Keep `Observation` and `Adjustments` in `FaceTools.tsx` as adapters. Keep media access, tuning, calibration and cleanup in `Mirror.tsx`.
- [x] Build `faceMap` and `closeup` as opaque ReactNode slots inside the adapters. Give the panels display values, bounded audio and activity samples, selected controls and callbacks. Preserve keyboard labels, focus and reset behavior. Check empty, paused, audio unavailable and multiple-face states at 360 px and desktop widths.
- [x] Keep raw pixels, point arrays, recordings, drafts and resting samples out of panel data. Pass only opaque display slots, local readings, settings and short-lived history. Never persist or transmit this history. Restrict clip analysis to the local preview. Inspect HTTP requests and WebSocket frames during preview, sharing and teardown. Verify the meeting window exposes only the rendered avatar and explicitly approved captions.

## Align focus and timing

- [x] Rank sustained changes relative to the resting face in `cueAnalyzer.ts`. Select the strongest visible region for automatic closeup. Require a continuous lead for 250 ms and hold focus for 800 ms to reduce flicker. Allow manual pinning. Clear the crop immediately if tracking loses the single face.
- [x] Render a magnified contour from already mirrored points, correcting for the frame aspect ratio. Respect Off, hidden camera view and reduced motion. Keep the pinned view steady. Use a bounded ten-second history of movement strength and audio level with gaps for unavailable inputs. Keep the activity chart distinct from a raw audio waveform.
- [x] In `runVisionLoop`, tag each captured frame with its source generation and timestamp. Use clip presentation time in milliseconds for recorded footage and monotonic capture time for live video. Timestamp audio samples on the same source clock. Pair each frame with the nearest sample within 100 ms. Mark missing audio unavailable.
- [x] Freeze timers on pause. On seek, replay or source change, invalidate pending results and reset `CueTracker`, mouth predictions, focus and sample history. Test backward seeks and variable playback speed with a synchronized flash and sound. Target agreement within 100 ms.

## Calibrate personal amplification

- [x] Extend `faceTuning.ts` beyond averaging the first 12 frames. Collect two seconds of stable rest followed by comfortable, voluntary movements. Reject interrupted samples and offer a retry. Estimate each region’s baseline, noise and usable range using robust percentiles.
- [x] Bound gains, preserve left and right differences and apply tuning once. Keep measurements independent of amplified animation. Test subtle movement, intentional blinks, head rotation and reset. Target less than 5% resting drift and no clipping through the comfortable range.

## Qualify a realistic human rig

- [x] Require documented rights for modification, redistribution and meeting use before bundling an asset. Verify texture rights and attribution. Map the 51 `FACE_DETAIL_KEYS`, gaze, jaw, neck and both articulated hands. Document combined or missing shapes.
- [ ] Retain Studio and Winter in `HumanAvatar.tsx`. Fall back to Studio on asset or rig failure. Test a missing model, asymmetric gestures, speech and crossed hands. Measure 30 seconds on each target device. Aim for 24 fps and under 150 ms median capture-to-render latency.

The model, both styles, automatic fallback, asymmetric expressions and speech paths are implemented. Remaining checks include crossed hands on a real camera, sustained performance on target devices, speech routing in a call and resting drift with consenting speakers. Synthetic movement tests cannot establish those results.

Run these checks from the repository root and report failures and untested devices.

```powershell
npm.cmd run build
npm.cmd run typecheck
npm.cmd test
npm.cmd run test:e2e --workspace=@myturn/e2e -- --workers=1
```
