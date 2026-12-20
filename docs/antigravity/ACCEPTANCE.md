# Acceptance checks for MyTurn

Start with [the audit](BASELINE.md). Use the existing workspace. Preserve current changes and inspect untracked files. Run the standard checks and new regression checks separately so a green legacy suite cannot hide a failed privacy test. These commands use the installed dependencies in this checkout. Use a new test-output folder if one contains results worth keeping. Run browser suites sequentially.

## Reproduce with isolated fixtures

From the project root in PowerShell, with no real call active, no hardware hub running, no model download, and no accounts signed in to a test browser, run

```powershell
git status --short
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
python docs/antigravity/check_hub_isolated.py
node node_modules/vitest/vitest.mjs run --config docs/antigravity/preview.vitest.config.mjs
node docs/antigravity/check_motion.mjs
```

- The Python wrapper runs the audited tests in a temporary working directory with optional hardware modules disabled and external socket connections blocked. Do not invoke the original suite against personal storage. Fix isolation in the underlying tests too.
- The extra Preview test uses the real control flow with a fake connected output, a generated waveform and a fetch spy. It must initially catch one attempted public send and ultimately pass with zero. If the API changes, keep the same guarantee at the actual publication boundary. Add a positive test showing an explicitly approved turn plays exactly once.
- The motion check uses Node 24 and the saved algorithm candidates. It is a numerical comparison. Port these assertions into the active suite after integration. It does not prove human likeness or meeting sync.

The default Chrome run uses the project's own synthetic camera and audio fixtures. Use the installed Chrome project. No browser package installer or Windows Security changes are needed.

```powershell
$env:NO_PROXY='127.0.0.1,localhost'
$env:MYTURN_NEURAL='0'
$env:PREVIEW=''
$env:TEST_VOICE='mock'
npm.cmd run test:e2e --workspace=@myturn/e2e -- --workers=1 --output=../../build/antigravity-checks/chrome
```

For faster reproduction of the current hidden-camera failure, run

```powershell
npm.cmd run test:e2e --workspace=@myturn/e2e -- --workers=1 liveTrial.spec.ts -g "hiding the trial" --output=../../build/antigravity-checks/hidden
```

Only when local resources permit, use the following additional checks. Inspect available disk, committed memory, available RAM and GPU memory first. Avoid concurrent heavy tasks. The runner starts a private child model server for origin 5217 and shuts down only that child. It refuses to take over an occupied test port. The first command runs the guided trial from a fresh service. The second first measures one fixture frame. Use the third after integrating motion controls. Each is a separate run. The third is currently expected to fail because the controls only exist in candidate source. No real user media is needed.

```powershell
python docs/antigravity/check_local_models.py
python docs/antigravity/check_local_models.py --warm
python docs/antigravity/check_local_models.py --warm --motion
```

To isolate the voice converter, stop the test server first and run the following command separately. It uses the same two synthetic repository WAV fixtures as `scripts/test_avatar_runtime.py` and prints numbers only.

```powershell
D:\MyTurnRuntime\env\Scripts\python.exe -B docs/antigravity/check_voice_only.py
```

Also exercise `tests/e2e/neural.spec.ts` in a fixture-only local run when supported. It uses project assets, includes a synthetic screenshot and has a separate optional capture mode. Leave that capture mode off. Never point it at user media. Report any resource-related skips. The browser test server has a different port from the normal Studio. Do not widen the hub origin allowlist to arbitrary sites to make tests pass.

## Cases to automate before handing back

Use a fake monotonic clock, a packet recorder scoped to synthetic test data, separate virtual private and public sinks, and a receiver that observes post-composition frames, captions and audio. A mock receiver can establish event sequences and privacy, not physical driver compatibility.

| ID | Scenario and expected outcome |
| --- | --- |
| P01 | With Bridge connected and disarmed, type a private marker, pause 15 seconds, rehearse in every input mode and switch tabs. Zero private characters, audio packets, mouth animation, captions or screenshots reach the public path. Repeat with the public path armed but **Preview** pressed |
| P02 | Approve one exact phrase with Q3, $45,000, October 15, a name, a repeated quantity and “do not”. Exactly one public utterance and matching caption. Reordered prices, missing negations, duplicate tokens, edited hypotheses, IME Enter and held keys cannot bypass the displayed choice |
| P03 | Cancel during generation, prefetch, network delay, playback, microphone permission and device loss. Flush queued frames, silence the next audio callback and reject stale messages. Replay a duplicate clause and a prior session ID. Neither may play. A newer turn must survive an old completion |
| P04 | Hidden private trial, page close, clear, camera denial and second-face detection release or suspend capture as specified. Verify zero video/audio tracks after hiding the trial, no remaining replay URL and no resurrected late mic. Normal Studio tab switches keep the draft. Explicit call mode survives minimize |
| P05 | No installed devices, failed open, default speaker set to the virtual cable, identical private/public sinks, unplug and reconnect. No simulated success in real mode. No public routing until verified and explicitly armed again. No denial triggers a repeated permission loop |
| P06 | Dry-run spies reject any real hardware open, device enumeration, external request or deletion outside a temporary test root. Test unauthorized and expired sessions on preview, audio, state, WS and deletion. Verify no personal content in logs, exports or failures |
| P07 | Wipe while restoring clips, processing a reference or finishing a recording. Confirm each store and handle is empty. A deliberately failed operation must display partial failure and allow retry. No stale callback restores cleared material |
| A01 | Without typing or speech, navigate the eye/switch board, enter a message, correct a word, pause, review, confirm and stop. A blink or lost tracking alone cannot send. Verify keyboard-only, no-camera and 360 px width modes. Keep existing language tests green |
| A02 | Exercise global shortcuts with focused, minimized and text-editing windows. Reject shortcut collisions. Confirm one event per action, no duplicate from IPC and local keydown, and cancel capture on interrupted hold |
| M01 | Feed 0.04 isolated brow and smile signals after neutral, asymmetric sides, blink, stillness and head-only motion. At defaults measure the synthetic rendered facial regions. Starting thresholds from `expressionTrial.spec.ts` are mean absolute RGB change over 0.2, over 2% of target pixels changing by at least two levels, and over twice unrelated/background change. Also check neutral jitter and unintended jaw motion |
| M02 | Calibrate with a noisy rest phase, missing frames, one-sided movement and weak signals. Verify no new MediaRecorder or mic, no persistent media, no automatic network telemetry, gain changes only on reliable signals and consistent results after moving to Studio |
| M03 | Use known tones, silence and annotated synthetic phonemes. Validate closures, rounded vowels, quiet breaths, ordered guide marks and final rest. Compare standard, recorded and converted paths. At maximum manual setting, candidate jaw stays at or below 0.45. Measure visible aperture separately. A smile should remain visible during speech |
| M04 | Test cold and warm startup, missing weights, conversion failure and forced low-memory error. Record preparation time, first audible sample, first correct frame and peak memory. Show which provider produced each result. Never show a fallback as LivePortrait or personal voice |
| M05 | Exercise the virtual receiver for ongoing speech, drift, slow frame generation, frozen browser UI, minimized controls, device churn and disconnect. Use timestamped synthetic frames and PCM pulses. Check post-output timing, duplicate/missing clauses and mouth closure through pauses |
| M06 | Inject high yaw, hand at temples, hands in front of lips, low light, lost landmarks and missing seated loop. In protected framing count zero unapproved frames including the entire transition. In transparent view preserve the intended hand motion |
| I01 | Unknown silent cues, ambiguous words, weak gestures and uncertain recognition must abstain or propose editable alternatives. Require an explicit decision. Count false activations per idle minute, top choices, coverage and corrections on held-out data. No personal training without separate permission |
| I02 | Test hesitation, intentional emphasis, long gaps, technical names, decimals, dates and code terms in the text cleaner. Never silently change or commit wording. With ASR unavailable, keep typed review functional and label speech recognition unavailable |
| R01 | Re-run original room/stage, privacy, lease-expiry, reconnect, pause/stop, ordinary Studio, eye access and mobile tests. Ensure there is one active camera owner. Confirm optional features do not break original flows |

## Performance evidence and limits

Targets from the plan are engineering goals. Report sample count, median and 95th percentile, cold and warm separately. Mark actual receiver measurements, software simulations and hardware measurements distinctly. For repeatable synthetic timing, use at least 20 turns and a 10-minute stream where resources allow. Report a shorter duration accurately.

- For an armed saved phrase aim for under 300 ms from the user trigger to the first public audio sample. For local synthesized shorthand aim for under 1.8 s from approval. Exclude the human's time to read and decide. Record both measures separately.
- For camera stability aim for 25–30 distinct frames per second. For sync aim for absolute audio-video skew within 40 ms at the receiver. Report dropped, repeated and late frames and maximum drift. A control readout and tracker latency cannot substitute for this measurement.
- Use a marked audio pulse and corresponding mouth event. Compute signed video presentation time minus audio presentation time on the same monotonic receiver clock. Measure onset, closure and end events. Count synchronization misses even for long sentences and slow voice conversion.
- Report stops to last public sample and last unapproved frame. Require zero new output from cancelled generations. Separate device-buffer drain latency from application cancellation time.
- No perfect lip reading, voice fidelity, gesture accuracy or human comfort claims from fixtures.

## Later private human check

Only after privacy fixes pass and the user chooses to try it. No agent accesses real camera, video, audio or user files. The user privately compares the two views. Provide movement-only calibration, a speech preview with the standard voice, and an optional user-controlled personal voice trial. Display clear Stop and End controls. Allow rest, a single gentle eyebrow raise, a faint smile and a comfortable pause with no required speech. Compare quiet and expressive settings. The only optional support summary should contain numeric tracking coverage, neutral jitter, response peaks, time offsets, frame counts and the user's voluntary ratings. No media, raw landmarks, per-frame trajectories or text. Keep sharing off by default.

Once the user separately chooses a consenting partner and physical devices, confirm what the other person actually sees and hears in a private test call. Check speaker echo, double playback, cable selection, private rehearsal, camera framing and instant Stop. Repeat per client and device. Keep actual client meetings, driver installation, user recruiting and research participation outside the automated assignment.
