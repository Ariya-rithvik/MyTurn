# What is in this workspace today

This audit covers the working directory, including files absent from Git at HEAD `2d4b0e3`. A clean checkout of that commit loses much of the project. The pasted plan repeats the roadmap and includes an earlier AI's progress report. Treat those as product intent and history. Use the running code and the tests below to decide what works. Previous summaries in `docs/STATUS_AND_GAP_AUDIT.md`, `VIRTUAL_CALL_SETUP.md` and `LOCAL_AVATAR.md` contain claims to recheck.

## What a person can try

The browser Studio has typed speech, personal phrase recordings, gaze/switch input, tracked facial and hand movements, a photo avatar and a separate presentation window. The private trial can compare an animated portrait with camera movements locally. The Python bridge is another path. A visible browser avatar does **not** establish that the same avatar reaches a video call.

**Do not connect the current build to a real meeting.** A private Preview can attempt public output. A hidden private trial can keep the camera active. Until corrected, use synthetic fixtures. If a private trial is already open, use End and clear and close its tab. Do not rely on minimizing it.

## Evidence from the current checkout

| Check | Observed result | Scope |
| --- | --- | --- |
| Type checking and production build | Both passed. Vite warns about large chunks | Protocol, API, web and type checks for browser tests. Electron is outside root workspaces |
| Existing unit and component tests | 118 passed across 9 protocol, 12 API and 97 web tests | Existing assertions do not check private Preview with a connected virtual mic |
| Isolated Python tests | 11 passed, 3 export warnings | Temporary test dataset, optional hardware disabled. Synthetic two-label training smoke test and mock cloud response only |
| Standard local Chrome suite | 19 passed, 1 failed, 2 skipped out of 22 | Browser fixtures. The two gated tests need the local model service. The separate guided model run is reported below |
| 30-second Chrome tracker fixture | 27.4 FPS, median capture-to-render 43 ms in one run | Browser tracking on a generated stream. Neither virtual camera throughput nor lip-to-audio delay |
| New isolated regression check | **Failed** as expected. One intercepted `/audio/play?preview=0` on one private Preview, expected zero | Real Mirror and audio request code, stubbed device report, generated waveform and intercepted network. No meeting or real device used |
| Existing Chrome failure | **Failed** at `tests/e2e/liveTrial.spec.ts:194`. Hiding a trial with a microphone promise pending left one video track active, zero audio, zero plays | Test demands zero active video and audio tracks and a return to Start camera |
| Local model trial, fresh process | **Failed** at `liveTrial.spec.ts:150`. Browser showed standard animation and never reached neural ready | Cause of the initial fallback was not established. The original launcher also hid service diagnostics |
| Local model trial after a synthetic warm-up | CUDA reported available. Portrait preparation took 4,329 ms. A generated frame arrived. The browser reached neural ready and played standard speech. **Failed** at line 156 when switching to personal voice | OpenVoice failed during `Voice.__init__` with a CPU allocation error requesting 1,474,560 bytes. The converted line never started. No conclusion about voice likeness |
| OpenVoice in its own process | **Passed** using repository fixtures on CUDA. Model construction 1,828 ms, conversion 1,922 ms for 3,158 ms of output in one run | Valid, non-silent, changed waveform. This points to checking combined resource usage and load order first. It does not demonstrate human likeness or reliable joint operation |
| Candidate numerical motion check | **Passed**. A 0.10 RMS synthetic tone with an open-vowel hint drove the current jaw to 0.576 and the candidate to 0.279. A 0.04 input gave candidate brow 0.127 and smile 0.101. A guide mark at 495 ms moved to 599 ms for an onset at 600 ms | Pure controller calculations in `check_motion.mjs` on Node 24. No change to running code or human perception test |

## Code and gaps by feature

File names in the browser column are relative to `apps/web/src/mirror/`. Python hub files are under `scripts/media_hub/`.

| Area | Working pieces or scaffold | Missing link or failure |
| --- | --- | --- |
| Exact words and private draft | `Mirror.tsx`, `liveSpeech.ts`, `MeetingView.tsx`, `EyeBoard.tsx`, `eyeAccess.ts`. Studio keeps drafts across tab switches. Tests exercise eye typing, switch input and clearing | `speakSegment` sets `routeToHub` from device availability alone. `sendAudioToHub` and server `/audio/play` default to public. Popup visibility is unsuitable as a permission signal. `stopPreview` cancels local audio only |
| Camera and trial | `LiveTrial.tsx` holds in-memory clips and calls `clear()` on hide. `Mirror.tsx` owns camera tracks | Standalone hide returns early. The child clears local state without stopping the parent stream. The meeting hub can separately open the same physical camera |
| Voice Bank and shortcuts | `VoiceBank.tsx` and `voiceBankStore.ts` include 3 categories, opt-in IndexedDB, 50 clips and 80 MiB limits. Browser shortcuts are present | `apps/desktop/main.js` registers global keys and `preload.js` exposes events. No web subscriber. Shortcut conflicts, duplicate events and minimized-window delivery need proof |
| Prompt and approval | `VoiceBridgePanel.tsx`, `shorthandClient.ts`, `llm_bridge.py` include proposals, shorthand expansion and warnings | Number sets lose order and duplicates. Alternatives can leave an old diff. Shift+Enter can also fire native click. The latest VSR clip can differ from the selected draft. External model keys can select a provider without an explicit per-session sharing decision |
| Local voice | `offlineVoice.ts` splits by clause, prefetches the next clause, keeps worker request IDs and offers a WAV output hook. `localInference.ts` calls the local converter | `public/speech-worker.js` returns empty neural marks. Converted voice also drops timing. `speechMotion.ts` relies on energy and zero crossings and permits jaw up to 0.74. The public device has no playback clock connected to the animation |
| Facial motion | `tracker.ts`, `trackingFilter.ts`, `faceTuning.ts`, `trialMetrics.ts`. `NeuralPortrait.tsx` requests prepared expressions or direct frames from `scripts/avatar_runtime.py`. `portraitBlend.ts` blends 16 poses. `PhotoAvatar.tsx` provides fallback | Camera jaw already has a multiplier and receives extra gain again. Smile and brow boosts are coupled. Talking overlays can suppress smile. The newer calibration, timing and movement drafts in this handoff are separate from running code |
| Meeting camera | `camera_hub.py` has crop, seated loop, blend, overlay, patch queue and optional pyvirtualcam | Hub is a distinct pipeline. No connected patch producer or audio-timestamp selection. Manual yaw field and manual crop modes do not detect a turn or guarantee hands stay hidden. Hand tracking is conditional on classifier availability |
| Meeting audio | `audio_router.py` can address sounddevice outputs. Server has chimes and WAV playback | Missing devices can simulate success, previews can select the public device, and shared playback/stop can interrupt another turn. Dry run does not isolate the audio backend. No successful physical call was established |
| Silent speech | Browser `mouthPredictor.ts` and `personalCues.ts` provide hints. `vsr_capture.py` includes cropping. `server.py` exposes capture routes | Current hub buffers full frames. Encoder calls crop without tracked mouth coordinates. No verified local open-vocabulary decoder. `services/cloud_gpu/app.py` has a fixed mock result and assumes an unverified external loader |
| Signing and voice smoothing | `sign_model.py`, capture and training tools, gloss proposals. `disfluency.py` and browser fallback clean already-entered text. `context_memory.py` stores submitted context | No evidence of a trained signer model on this device, continuous ASL/ISL translation, real streaming microphone recognition, or automatic incoming meeting transcription |
| Advanced talking head | Local prepared LivePortrait renderer is separate from `services/cloud_gpu/app.py` | Real `/lipsync` returns HTTP 501. `/prepare_plate` writes a temporary file without lifecycle cleanup. A directory or fast health response cannot establish inference readiness |
| Retention | Optional clip persistence, context memory, personal VSR opt-in and clear buttons exist | IndexedDB stores raw PCM, optional VSR files store clips and plain text. `handleWipeAll` ignores failure results. A running hub can immediately repopulate camera buffers. No verified encrypted storage or end-to-end wipe |

## Environment and collisions

- Browser mode normally uses 5173 and API 8787. The avatar launcher defaults to 5176 and 8796. Browser tests use 5217 and 8827. Local model service uses 8798. The Media Hub and the draft monitoring script **both request 8799**. Leave the monitor off. Use local meters by default.
- This machine has a separate Python 3.11 model environment under `D:\MyTurnRuntime`. The default Python 3.14 environment ran the isolated hub tests. Dependency inspection found no `sounddevice`, `pyvirtualcam` or `mediapipe` Python package in those two environments. Browser MediaPipe is separate. No physical driver state has been verified.
- Existing avatar runtime and JavaScript dependencies are available locally. Reuse them. Do not download large models, change system Python or install drivers as a side effect of testing.
- Free space on C: fell to roughly 250 MiB during the model tests. Check capacity before repeating them. Low disk space and the observed CPU allocation failure are distinct findings. Do not delete personal files, resize paging files or infer GPU exhaustion from that error.
- `test_hub_server_auth_and_endpoints` currently calls `/wipe` against a default relative `build/personal_vsr` location. It also invokes chimes. Use the included isolated runner until the underlying test is changed to use temporary storage and injected fake hardware.
