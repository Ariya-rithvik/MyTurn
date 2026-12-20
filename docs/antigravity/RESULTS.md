# MyTurn implementation results

## One paragraph for the owner

In English, a person who stammers can now type or use eye/switch input, prepare phrases in the persistent Voice Bank, rehearse privately with **Preview** or inside the private **Live Trial** (with **Calibrate without video** movement-only calibration), review exact ordered wording warnings for numbers, dates, codes, negations, and commitments, and stop playback immediately—all locally and free with zero Tavus usage, zero paid API calls, and zero external uploads. Both previously confirmed privacy bugs are closed and verified under automated regression tests: **Preview** emits zero public `/audio/play` requests even when a virtual microphone is connected and armed, and hiding the private trial immediately tears down active camera/microphone tracks. Local CUDA checks passed for OpenVoice alone, LivePortrait + OpenVoice together in a single guided-trial Chrome run (after freeing checkpoint memory and with 6.33 GB free RAM), and the real-pixel eyebrow/smile/jaw-ceiling expression trial. **A real Zoom/Meet/Teams interview call is still blocked** because virtual audio/camera Python bridges (`sounddevice`, `pyvirtualcam`, `mediapipe`), OBS/VB-Cable device verification, Electron runtime testing, and a consenting human test call have not been completed; **use only the private demo and synthetic tests until those hardware checks pass.**

## Release decision

| Path | Status | Evidence and limitations |
| --- | --- | --- |
| Private typed / eye-driven speech | Passed with synthetic fixtures | `npm test` 129/129 (`@myturn/web` 108/108), Chrome E2E `mirror.spec.ts` (including Tamil eye typing, `360px`, denied camera) and `components.test.tsx`. Uses mock/offline browser speech in automated runs. |
| Private trial lifecycle | Passed with synthetic fixtures | `liveTrial.spec.ts:89`, `:103`, `:172` all passed in Chrome; hiding the trial releases late camera/mic tracks (`EXIT_HIDDEN=0`, previously `activeVideo: 1`). Also passed with CUDA LivePortrait + OpenVoice (`check_local_models.py --warm`). |
| Public audio isolation and Stop | Passed with synthetic fixtures | `docs/antigravity/preview.vitest.config.mjs` passed (0 public routes; before: `['/audio/play?preview=0']`). New `privatePreview.test.tsx` (2/2), `deliveryContract.test.ts` (4/4), and `check_hub_isolated.py` (15/15) verify explicit `destination=private|virtualMic`, session arming, `confirmed=1`, duplicate `(sessionId, turnId, clauseIndex)` dedup, `sink_conflict` 409 block, and stale-turn `/stop` rejection. Physical audio sink drain not measured. |
| Selected camera or avatar output | Implemented; hardware pending | `camera_hub.py` enforces Tier A crop, Tier B seated plate, neutral-slate fallback (never raw camera when unsafe in hidden-hand mode), and yaw-guard hysteresis (`>25°` enter, `<20°` resume). Verified via unit tests (`test_hidden_hand_gate_and_yaw_hysteresis`). `pyvirtualcam` and `mediapipe` are absent; real camera/OBS not tested. |
| Voice Bank and desktop shortcuts | Passed in web tests; desktop binary untested | `voiceBankStore.test.ts` (2/2) and `voiceBridge.test.tsx` (4/4) passed. `apps/desktop/main.js` and `preload.js` add IPC sender validation, navigation/window locks, and `getShortcutConflicts`, but Electron runtime was not launched or E2E-tested. |
| LivePortrait, small brow and smile | Measured locally (CUDA, synthetic fixture) | `check_local_models.py --warm --motion` (with test-only `VITE_MOTION_METRICS_URL=http://127.0.0.1:8799/metrics`) passed `expressionTrial.spec.ts:135` (`37.4s`): isolated 0.04 brow -> `brow mean 1.399 (16.2% changed)`, `mouth 0`, `bg 0`; isolated 0.04 smile -> `mouth mean 2.017 (29.2% changed)`, `brow 0.002`, `bg 0`; 12s movement-only calibration raised gains with `recorders=0`, `mics=0`. Real human face comfort/likeness pending. |
| Standard speech timing and lip closure | Measured locally (synthetic) | `check_motion.mjs` passed (`runningJaw: '0.279'`, down from `'0.576'`; `candidateRealignedMs: 599`). `speechMotion.test.ts` (7/7) passed. `expressionTrial.spec.ts` confirmed `jawIn=0`, `jawOut <= 45` (`0.45`) at max speech slider. Signed acoustic-to-pixel receiver skew not yet measured on real audio/video drivers. |
| Personal voice conversion | Measured locally (CUDA, synthetic WAV) | `check_voice_only.py` passed (`cuda load ms 1954 convert ms 1812 audio ms 3158`). Guided trial combining LivePortrait + OpenVoice passed once (`liveTrial.spec.ts:103`, `47.2s`, `Portrait preparation ms 3189`) after adding `del weights; gc.collect()` and `_free_caches()` in `avatar_runtime.py`. Repeated cold-start stress under low RAM remains unverified. |
| Silent cues / unrestricted lip reading | Model missing / deferred | `MouthRoiBuffer` (roll-stabilized, RAM-only `96×96` grayscale, 25 FPS resample) passed unit tests. Cloud `USR 2.0` / `Auto-AVSR` weights are not deployed locally; `services/cloud_gpu/app.py` returns `503`/`501` honestly outside `MYTURN_CLOUD_MOCK=1`. No accuracy claim made. |
| Speech smoothing / incoming captions | Passed with synthetic text | `disfluency.py` + `shorthandClient.ts` offline cleaner tested in `test_media_hub.py` and `voiceBridge.test.tsx` (preserves `$45,000`, `10:30`, `co-founder`, `real-time`, `very very`). Live streaming ASR / system-audio loopback is not wired. |
| Signing / hidden hands | Unit-tested; model & camera pending | `GlossBuffer` cooldown/debounce, normalization invariance, PyTorch/ONNX smoke training (`test_sign_train_smoke`), and hidden-hand neutral-slate gate passed (`check_hub_isolated.py` 15/15). No trained ASL/ISL model or real `mediapipe` webcam feed tested. `MuseTalk 1.5` runner is `501` in `services/cloud_gpu/app.py`. |
| Storage, erase and offline behavior | Passed with isolated fixtures | `PersonalVsrDataset.wipe_verified()` rejects unsafe roots (`Path.cwd()`), captures errors, verifies non-existence, and returns HTTP `500` with `wiped: false` on failure. `test_hub_server_auth_and_endpoints` uses `tmp_path` + external sentinel check. `LlmBridge` disables external APIs unless `MYTURN_ALLOW_EXTERNAL_LLM=1`. |
| Virtual device receiver | Hardware pending | `AudioRouter` blocks device enumeration in dry-run, rejects missing sinks with `AudioSinkError` (`409`) in real mode, detects `sink_conflict`. No physical VB-Cable or OBS Virtual Camera installed or probed. |
| Physical call and human trial | Deferred / blocked | Not started. Requires installed virtual drivers, privacy verification by the owner on their own hardware, and a consenting partner call. |

## Reproduce

- **Branch and revision:** `main` at `2d4b0e3` (dirty working tree with pre-existing modifications and untracked files; nothing committed or pushed).
- **Pre–Dec 16 disclosure:** `README.md` retains the note about pre–Dec 16, 2026 commits before Winter Hacks opening.
- **Files modified in this handoff pass:**
  - Frontend & contract: `apps/web/src/mirror/deliveryContract.ts` (new), `deliveryContract.test.ts` (new), `privatePreview.test.tsx` (new), `expressiveMotion.ts` (new), `MovementControls.tsx` (new), `MotionReadout.tsx` (new), `speechMotion.ts`, `speechMotion.test.ts`, `apps/web/public/speech-worker.js`, `offlineVoice.ts`, `portraitBlend.ts`, `PhotoAvatar.tsx`, `NeuralPortrait.tsx`, `LiveTrial.tsx`, `liveTrial.css`, `Mirror.tsx`, `VoiceBridgePanel.tsx`, `CalibrationWizard.tsx`, `shorthandClient.ts`, `voiceBridge.test.tsx`.
  - Local Media Hub, runtime, cloud contract & desktop: `scripts/media_hub/config.py`, `audio_router.py`, `llm_bridge.py`, `vsr_capture.py`, `personal_data.py`, `camera_hub.py`, `server.py`, `test_media_hub.py`, `scripts/avatar_runtime.py`, `services/cloud_gpu/app.py`, `apps/desktop/main.js`, `apps/desktop/preload.js`.
- **Previously existing untracked directories preserved:** `ANTIGRAVITY_START_HERE.md`, `apps/desktop/`, `apps/web/public/`, `apps/web/src/mirror/`, `docs/antigravity/`, `docs/myturn-ui-kit/`, `scripts/media_hub/`, `services/cloud_gpu/`, `tests/e2e/{expressionTrial,liveTrial,mirror,neural}.spec.ts`, fixtures.
- **Working commands (PowerShell 5.1, from repo root):**
  - Typecheck: `npm.cmd run typecheck`
  - Unit tests: `npm.cmd test`
  - Build: `npm.cmd run build`
  - Isolated preview regression: `node node_modules/vitest/vitest.mjs run --config docs/antigravity/preview.vitest.config.mjs`
  - Isolated hub suite: `python docs/antigravity/check_hub_isolated.py`
  - Motion check: `node docs/antigravity/check_motion.mjs`
  - Hidden-trial E2E: `$env:NO_PROXY='127.0.0.1,localhost'; $env:MYTURN_NEURAL='0'; $env:PREVIEW=''; $env:TEST_VOICE='mock'; npm.cmd run test:e2e --workspace=@myturn/e2e -- --workers=1 liveTrial.spec.ts -g "hiding the trial" --output=../../build/antigravity-checks/hidden`
  - Full Chrome E2E: `$env:NO_PROXY='127.0.0.1,localhost'; $env:MYTURN_NEURAL='0'; $env:PREVIEW=''; $env:TEST_VOICE='mock'; npm.cmd run test:e2e --workspace=@myturn/e2e -- --workers=1 --output=../../build/antigravity-checks/chrome-run2`
  - Isolated OpenVoice (CUDA): `D:\MyTurnRuntime\env\Scripts\python.exe -B docs/antigravity/check_voice_only.py`
  - LivePortrait guided trial (CUDA, loopback `127.0.0.1:8798` / `127.0.0.1:5217`): `python docs/antigravity/check_local_models.py --warm`
  - LivePortrait motion trial (requires explicit opt-in metrics URL because port `8799` sharing is disabled by default): `$env:VITE_MOTION_METRICS_URL='http://127.0.0.1:8799/metrics'; python docs/antigravity/check_local_models.py --warm --motion`
  - Dry-run Media Hub (dormant by default; pass `--live` only manually when hardware is installed): `python -m scripts.media_hub.server --dry-run` (default URL `http://127.0.0.1:8799`; stop with `Ctrl+C`).
  - Web dev Studio (separate from E2E port `5217`): `npm.cmd run dev --workspace=@myturn/web` (`http://127.0.0.1:5173`).
- **Dependencies & model sources:** Installed workspace packages only; Python 3.14 (global) for hub unit tests and `D:\MyTurnRuntime\env` (Python 3.11.9, CUDA PyTorch) for existing local LivePortrait + OpenVoice weights. **No paid APIs, no Tavus calls/accounts/uploads, no new packages or drivers installed, no model downloads performed.**
- **Intentionally skipped steps:** OBS Virtual Camera / VB-Cable installation, `sounddevice`/`pyvirtualcam`/`mediapipe` pip installs, `USR 2.0`/`MuseTalk 1.5` downloads, Electron packaging/launch, `tests/e2e/neural.spec.ts` standalone run, and any physical camera/mic/call testing.
- **Approved delivery route:** `Mirror.tsx` → `resolveDelivery()` → `sendAudioToHub(..., { destination: 'virtualMic', confirmed: true, turnId, clauseIndex })` → `server.py` `/audio/play` (checks `X-MyTurn: 1`, loopback, `Origin`, `X-MyTurn-Session`, `session_armed`, `confirmed=1`, dedup) → `AudioRouter.play_wav()` (blocks on `sink_conflict` or missing sink in real mode) → VB-Cable (untested physically). Video uses `CameraHub.compose_output_frame()` → `pyvirtualcam` (untested physically).
- **Fallback behavior:** Hub offline / disarmed / `sink_conflict` keeps playback private or local browser speech. Missing LivePortrait / OpenVoice returns structured `{ stage, errorType, error }` JSON (`507` on memory errors). Missing `cloud_url` / `USR 2.0` / `MuseTalk 1.5` returns `503`/`501` without faking readiness. Unsafe hidden-hand states output a neutral non-biometric slate when no seated plate is ready.

## Results

**Suite counts**

| Suite | Pass | Fail | Skip | Notes |
| --- | --- | --- | --- | --- |
| `docs/antigravity/preview.vitest.config.mjs` | 1 | 0 | 0 | Before: 0 pass / 1 fail (`['/audio/play?preview=0']`) |
| `docs/antigravity/check_hub_isolated.py` | 15 | 0 | 0 | 3 PyTorch ONNX deprecation warnings; before: 11 pass |
| `docs/antigravity/check_motion.mjs` | 1 | 0 | 0 | `runningJaw: '0.279'` (before: `'0.576'`) |
| `npm.cmd run typecheck` (4 workspaces) | 4/4 | 0 | 0 | `protocol`, `api`, `web`, `e2e` |
| `npm.cmd test` (`protocol` / `api` / `web`) | 129 | 0 | 0 | 9 protocol + 12 api + 108 web (26 files) |
| `npm.cmd run build` | 3/3 | 0 | 0 | `protocol`, `api` Lambda bundle, `web` Vite build (`7.67s`) |
| Chrome E2E hidden-trial (`liveTrial.spec.ts:172`) | 1 | 0 | 0 | Before: fail (`activeVideo: 1`); after: pass (`5.1s`) |
| Chrome E2E full suite (`--workers=1`, `MYTURN_NEURAL=0`) | 20 | 0 | 2 | Skipped: `expressionTrial.spec.ts:135`, `neural.spec.ts:5` (`4.0m`) |
| `check_voice_only.py` (CUDA) | 1 | 0 | 0 | `load ms 1954`, `convert ms 1812`, `audio ms 3158` |
| `check_local_models.py --warm` (CUDA) | 1 | 0 | 0 | `Portrait preparation ms 3189`, `liveTrial.spec.ts:103` (`47.2s`) |
| `check_local_models.py --warm --motion` (default env) | 0 | 1 | 0 | Stopped at `:178` because `Share movement numbers` is gated off without `VITE_MOTION_METRICS_URL` |
| `check_local_models.py --warm --motion` (`VITE_MOTION_METRICS_URL` set) | 1 | 0 | 0 | `Portrait preparation ms 3665`, `expressionTrial.spec.ts:135` (`37.4s`) |
| `tests/e2e/neural.spec.ts` / Desktop Electron binary | 0 | 0 | Not run | Deferred; not invoked in this pass |

**ACCEPTANCE.md P01–R01 mapping**

| ID | Mapped test(s) | Status |
| --- | --- | --- |
| P01 | `private-preview.check.tsx`, `privatePreview.test.tsx`, `deliveryContract.test.ts` | Passed with synthetic fixtures |
| P02 | `deliveryContract.test.ts` (ordered multiset, duplicate `$45,000`, reorder, `do not`), `voiceBridge.test.tsx` | Passed with synthetic fixtures (IME/held-key handled in `VoiceBridgePanel.tsx`; no standalone E2E IME test) |
| P03 | `test_hub_server_auth_and_endpoints` (dedup clause, stale `/stop` `turnId`), `offlineVoice.ts` | Passed with synthetic fixtures (device-buffer drain untested) |
| P04 | `liveTrial.spec.ts:89`, `:103`, `:172`, `voiceBridge.test.tsx` (tab-hide retains draft) | Passed with synthetic fixtures (OS minimize not E2E-tested) |
| P05 | `test_hub_server_auth_and_endpoints` (`sink_conflict` 409 on private & arm), `audio_router.py` | Unit-tested in dry-run; physical unplug/reconnect pending |
| P06 | `check_hub_isolated.py`, `test_external_llm_disabled_by_default`, `/frame.jpg` & session token checks | Passed with isolated fixtures |
| P07 | `test_personal_vsr_dataset_is_opt_in_and_wipeable`, `test_wipe_reports_partial_failure_on_unsafe_path`, `VoiceBridgePanel.tsx` | Passed with isolated fixtures |
| A01 | `mirror.spec.ts:600` (Tamil eye typing), `:679` (pictures/switch/clear), `:349` (`360px` / denied cam) | Passed with synthetic fixtures |
| A02 | `apps/desktop/main.js`, `preload.js` (`getShortcutConflicts`), `Mirror.tsx` dedup | Implemented; Electron runtime untested |
| M01 | `check_local_models.py --warm --motion` (`VITE_MOTION_METRICS_URL` override) | Measured locally on CUDA (brow `1.399`, smile `2.017`, bg `0`) |
| M02 | `expressionTrial.spec.ts:135` (`recorders=0`, `mics=0`, gains raised, no replay URLs) | Measured locally on CUDA (no telemetry by default) |
| M03 | `check_motion.mjs`, `speechMotion.test.ts` (7/7), `expressionTrial.spec.ts` (`jawOut <= 45`) | Passed with synthetic signals; real audio-video skew pending |
| M04 | `check_voice_only.py`, `check_local_models.py --warm`, `avatar_runtime.py` `/health` & `{stage,error}` | Measured locally (1 CUDA run each; low-RAM fault injection not run) |
| M05 | `mirror.spec.ts:366` (clip seek/speed delta `21ms`), `:544` (30s bench) | Partial simulation only; virtual receiver not tested |
| M06 | `test_hidden_hand_gate_and_yaw_hysteresis` (slate/plate/transparent + hysteresis) | Unit-tested; real `mediapipe` landmarks pending |
| I01 | `test_gloss_buffer_debounce_and_cooldown`, `test_mouth_roi_buffer_roll_and_resample`, `cloud_gpu/app.py` | Unit-tested; models missing / accuracy untested |
| I02 | `test_disfluency_and_head_yaw_guards`, `voiceBridge.test.tsx` | Passed with synthetic text; streaming ASR unavailable |
| R01 | `myturn.spec.ts` (2/2), `mirror.spec.ts` (12/12), `components.test.tsx` (4/4) | Passed with synthetic fixtures |

**Measurements**

| Measurement | Test conditions and run count | Before | After including median and p95 | Interpretation |
| --- | --- | --- | --- | --- |
| Public outputs on private rehearsal | `preview.vitest` (1 run) + `privatePreview.test.tsx` (1 run) | `1` (`/audio/play?preview=0`) | `0` public sends | Confirmed fixed at unit/control boundary |
| First audio, saved phrase | Not measured on real virtual sink | — | Pending | Target `<300 ms`; hardware pending |
| First audio, synthesized line | `myturn.spec.ts` mock (`1` run) | — | `speak-to-caption=167 ms` (mock) | Caption only; real TTS + VB-Cable pending |
| Cancellation to silence | `myturn.spec.ts` mock (`1` run) | — | `stop-to-cleared=162 ms` (mock) | UI/caption clear only; audio drain pending |
| Receiver FPS, dropped and repeated frames | `mirror.spec.ts:544` 30s browser bench (`1` run) | — | `21.9 FPS`, median capture-to-render `53 ms` | Tracker/render loop only; not virtual-cam receiver |
| Signed audio-video skew and drift | `mirror.spec.ts:366` 0.5× clip flash+sound (`1` run) | — | `visualMs=1091`, `audioMs=1070`, `deltaMs=21` | Local clip simulation only |
| Quiet brow, smile, jaw and rest jitter | `check_motion.mjs` + `expressionTrial.spec.ts` (`1` run CUDA) | `runningJaw=0.576` | `runningJaw=0.279`, brow `1.399`, smile `2.017`, `bg=0`, max speech `jawOut<=0.45` | Meets pixel-change thresholds on synthetic `guest.png` |
| Cold start, RAM, committed memory and GPU peak | `check_local_models.py --warm` / `--motion` (`2` CUDA runs; host `6.33 GB` free RAM, `15.46 GB` free virtual, `C: 7.08 GB` free) | LivePortrait+OpenVoice CPU alloc crash | Portrait prep `3189 ms` / `3665 ms`; both ran cleanly together (`47.2s`) | Peak VRAM/RAM not logged; single-run pass only |
| Personal voice model availability and latency | `check_voice_only.py` (`1` CUDA run) | `1828 ms` init, `1922 ms` convert | `1954 ms` load, `1812 ms` convert (`3158 ms` audio) | Available and working on CUDA; voice likeness unscored |
| Unapproved frames in protected view | `test_hidden_hand_gate_and_yaw_hysteresis` (`1` run) | No neutral-slate fallback | `0` raw frames emitted when unsafe | Unit-level proof only; real hand tracking pending |

**Changed tests explained:**
- `scripts/media_hub/test_media_hub.py`: Isolated `/wipe` into `tmp_path` with an external sentinel file; replaced legacy `?preview=` calls with explicit `?destination=` checks and added tests for legacy rejection (`400`), session arming (`403`), dedup, stale `/stop`, `sink_conflict` (`409`), `allow_external_llm=False`, hidden-hand gating, `MouthRoiBuffer`, and partial wipe failure (`500`).
- `apps/web/src/mirror/voiceBridge.test.tsx`: Updated `onSpeakText` assertion to verify the new explicit second argument (`'private'`).
- `apps/web/src/mirror/speechMotion.test.ts`: Ported the 7 motion-reference assertions covering `alignMarks`, `hintAt`, `outputTime`, and restrained jaw values.
- New tests: `deliveryContract.test.ts` (4 tests) and `privatePreview.test.tsx` (2 tests).
- `tests/e2e/expressionTrial.spec.ts` was **not** modified; running it with `$env:VITE_MOTION_METRICS_URL='http://127.0.0.1:8799/metrics'` keeps the production port-8799 collision fix intact while still exercising real pixel assertions.

## Return to Codex

**Three most consequential open issues:**
1. **No physical virtual-hardware bridge installed or tested (blocks real calls):** `sounddevice`, `pyvirtualcam`, and `mediapipe` are absent from both global Python 3.14 and `D:\MyTurnRuntime`, and OBS Virtual Camera / VB-Cable receiver latency, echo, and audio-video skew are unmeasured. **Repro:** `python -c "import sounddevice, pyvirtualcam, mediapipe"` fails; `scripts/media_hub/audio_router.py` and `camera_hub.py` run dry-run only. **Next action:** On user-approved hardware setup, install virtual drivers/packages, verify `sink_conflict` detection against real Windows devices, and measure real receiver FPS/skew with a consenting partner.
2. **Optional neural pipelines un-wired / missing weights:** `USR 2.0` / `Auto-AVSR` weights are not downloaded, `MuseTalk 1.5` realtime runner returns `501` in `services/cloud_gpu/app.py`, and streaming ASR / system-audio loopback is absent. **Repro:** Calling `/lipsync` in `services/cloud_gpu/app.py` with `MYTURN_CLOUD_MOCK=0` returns HTTP `501`; `/vsr/stop` without `MYTURN_CLOUD_GPU_URL` returns `503`. **Next action:** Keep unavailable states honest or wire local/cloud MIT checkpoints behind explicit opt-in config when resources permit.
3. **Desktop shell & `expressionTrial.spec.ts` default env mismatch:** `apps/desktop/main.js` / `preload.js` IPC changes have not been run inside Electron, and `expressionTrial.spec.ts` assumes port `8799` `/metrics` is always rendered even though `MotionReadout.tsx` now hides sharing unless `VITE_MOTION_METRICS_URL` is set (to avoid colliding with the Media Hub on `8799`). **Repro:** `python docs/antigravity/check_local_models.py --warm --motion` without `VITE_MOTION_METRICS_URL` stops at `expressionTrial.spec.ts:178`. **Next action:** Move `expressionTrial.spec.ts` to a dedicated test port/env flag (e.g. `8801` passed via `VITE_MOTION_METRICS_URL`) and run an Electron smoke check for global shortcut registration and conflict reporting.

**Still requires device, permission, or human feedback:** Installing OBS/VB-Cable and Python device packages; verifying physical camera/mic/headphone isolation and echo; running the private human expression/comfort check (`docs/HUMAN_TRIAL.md` / numeric-only); completing a consenting test call on Zoom/Meet/Teams; and confirming repeated cold-start RAM/VRAM headroom before real interview use. Also note: all changes remain uncommitted in `c:\Users\Ariyap\Downloads\amazonhacks` for Codex review.

## Latest full integration & verification update (2026-12-20 evening)

- **Optional Tavus Echo + Hybrid LivePortrait (added after initial handoff):** `Start-MyTurn-Tavus.cmd`, `scripts/tavus-start.mjs`, `services/api/src/tavus.ts`, `TavusStudio.tsx`, `tavusClient.ts`, `HybridControls.tsx`, `hybridSession.ts`, `hybridRenderer.ts`, `useLocalRehearsal.ts`. Boosted brow/cheek/corner warp ranges and unlocked LivePortrait's smile tile strictly when silent (`talking === false`); speaking mouth stays protected (`center: 0`).
- **250-sign local MIT ASL ONNX recognizer (`GestureSign v2`, `public/asl/model.onnx`) wired end-to-end:** Completed `onAslToggle`, `ASL 250` mode, lazy SHA-256-verified `aslInference.worker.ts`, top-3 clickable choices with explicit `uncertain` warning, and buffer zeroing/teardown in `SignToDraftPanel.tsx`.
- **Opt-in local English Auto-AVSR lip-reading model (`build/local-vsr/lipread_ctc.int8.onnx`, noncommercial research only, dev-server `/local-vsr/` only — never copied to `public/` or `dist/`):** Verified real offline inference in Chrome CPU WASM.
- **Full parity in Local Studio (`Mirror.tsx`):** Added `LocalInputLab.tsx` hosting both `LipToDraftPanel` and `SignToDraftPanel` (`Shortcuts`, `My signs`, `ASL 250`) with single-camera handoff (starting Studio camera yields `LocalInputLab` and vice versa) plus mobile-friendly CSS in `signPanel.css`.
- **Bug fixes made during this verification pass:**
  - Switched `visualReader.worker.ts` and `aslInference.worker.ts` from blocked `/vision/ort.wasm.min.mjs` dynamic import to `await import('onnxruntime-web/wasm')` (fixed Vite dev HTTP `500` error).
  - Added `worker: { format: 'es' }` in `apps/web/vite.config.ts` so code-split ORT module workers build cleanly in `dist/`.
  - Updated `tests/e2e/visualBenchmark.spec.ts` to load `?worker_file&type=module` in Vite dev.
  - Added `ASL 250` lazy-load, uncertain top-3, manual-accept, and cleanup unit test in `SignToDraftPanel.test.tsx`.
- **Fresh verified suite counts:**
  - `preview.vitest.config.mjs`: **1/1 passed** (`0` public audio sends)
  - `check_hub_isolated.py`: **15/15 passed** (`3` PyTorch ONNX deprecation warnings)
  - `check_motion.mjs`: **passed** (`runningJaw: '0.279'`)
  - `npm.cmd run typecheck`: **4/4 workspaces passed**
  - `npm.cmd test`: **167/167 passed** (`9` protocol + `17` api + `141` web; `aslFeatures.test.ts` passed `5/6` exact top-1 on published held-out clips, `quiet` → `shh`; `model-meta.json` reports `72.1%` top-1 / `88.1%` top-5 across `14,396` test clips)
  - `npm.cmd run build`: **3/3 workspaces passed** (`visualReader.worker`, `aslInference.worker`, `ort.wasm.bundle` emitted in `dist/assets/`)
  - Full Chrome E2E (`MYTURN_VSR_BENCH=1`, `MYTURN_NEURAL=0`, `--workers=1`): **25 passed, 2 skipped (`expressionTrial`, `neural`), 0 failed** (`4.9m`):
    - `liveTrial.spec.ts`: **3/3**, `mirror.spec.ts`: **15/15** (`fps=23.6`, median capture-to-render `51 ms`, `0.5×` flash+sound `deltaMs=90`), `myturn.spec.ts`: **2/2** (`speak-to-caption=278 ms`, `stop-to-cleared=55 ms`), `signToDraft.spec.ts`: **1/1**, `tavus.spec.ts`: **3/3** (`Synthetic 0.04 movement { changed: 1664, center: 0 }`, `Silent smile { changed: 4854, center: 0 }`), `visualBenchmark.spec.ts`: **1/1** (`12,378 ms`, `192` frames, `14/20` exact words, `wer: 0.3`).
- **Remaining limits:** Real webcam accuracy for `ASL 250`, personal signs, and `Auto-AVSR` is unmeasured on human live video; `expressionTrial` / `neural` E2E were skipped in this pass while port `8798` remained active; OBS/VB-Cable virtual devices, Electron runtime, and real Zoom/Meet/Teams calls remain pending hardware setup.
