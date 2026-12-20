# MyTurn Verification, Proof & Demo Report

## Build & Automated Test Runs (Local Mode & Fixture Mode)
Windows working tree on December 18, 2026. Tests use synthetic lines and separate browser contexts.
- `npm run typecheck`: **PASS** across `@myturn/protocol`, `@myturn/api`, `@myturn/web`, `@myturn/e2e`
- `npm run build`: **PASS** across `@myturn/protocol`, `@myturn/api`, `@myturn/web`
- All 98 tests passed with `npm test` (9 protocol, 12 API, 77 web). The interview additions cover cue timing, matching, rejection, explicit approval, forgetting and external texture rejection.
- Before the interview additions, all 11 Chrome E2E tests passed with `TEST_VOICE=browser` and `npm run test:e2e --workspace=@myturn/e2e -- --workers=1`. The half-speed flash and 180 Hz burst differed by 27 ms, within the 100 ms target.
- During a 30-second synthetic camera trial with both hands, the final rolling sample measured **21.7 new poses per second** and **55 ms median time** from frame capture to WebGL submission. The latency met the 150 ms target. The rate fell short of the 24 fps target. A previous asynchronous run before adding a wait for delayed hand samples reached 25.5 fps and 47 ms. The older serial camera path measured 7.9 fps and 135 ms. Load varies across runs.
- The rate measures face-driven updates. The dedicated hand worker may update more slowly. The test samples at most 120 recent intervals and timings. It excludes physical camera acquisition, display latency, network delivery and meeting software.
- Asset research comparing MakeHuman/MPFB2 (`CC0 1.0` core assets + `faceunits01`), Avaturn `T2`, and Unreal MetaHuman is recorded in [`ASSET_RESEARCH_REPORT.md`](ASSET_RESEARCH_REPORT.md).

Four focused Chrome scenarios passed after the interview update. They covered long private drafts and importing the bundled GLB as a test file, the meeting window, typed speech with observers and a narrow phone layout. A personal model supplied by a speaker and real mouth movement samples remain untested. See [Using MyTurn in an interview](INTERVIEW.md).

### Live avatar evidence

[Watch the captioned demo](previews/MyTurn-Studio.mp4) or read the [recording notes](STUDIO_DEMO.md). The local mouth matcher requires a sequence of distinct shapes. After a pause, possible phrases remain available briefly. Tapping one adds text to the private draft. A test checks that selecting a phrase leaves speech idle even when the option to read completed words is active. No transcription accuracy was measured.

The browser tests feed an AI-generated adult portrait through a synthetic video track. Chrome runs the actual MediaPipe models and WebGL rig. The tests verify a smile, two 21-point hands, correct wrist sides, a change in head roll, loss of tracking, explicit restart, and camera shutdown on pass. Another scenario checks that drafts stay out of outgoing WebSocket messages, explicit lines reach the display, and 200 display sockets receive updates and close. The server suite also rejects guest and host subscriptions to the display stream.

The Studio checks also cover both character styles, 478 points in the private map, all 51 signal meters, resting calibration, and movement controls. Disabling hands removes them from the transmitted frame. Zero mouth strength removes the detected smile from outgoing coefficients. The 320-pixel layout handles camera denial.

The local file test uses `tests/e2e/fixtures/guest-tone.webm`, an eight-second version of the same synthetic portrait with a generated 180 Hz tone. It checks recognition of the middle pitch band, muted playback, pausing longer than the worker watchdog interval, resuming and clearing the analysis. The separate avatar window test checks local speech start/completion, mouth movement, caption removal and the absence of camera video, editable drafts and face-map controls in that window.

The microphone tests use simulated input and permission changes. Physical webcams, real microphone transcription, crossed-hand accuracy, physical phones, and audio routing in a live call remain unverified. See the [separate live AWS test](WINTER_HACKS.md).

### Rig qualification, shape mapping, and license gate

- The [Studio GLB](AVATAR.md) bundles a clothed human with 51 face targets and two deformable hands. The local Studio fallback and Winter remain procedural. Chrome checks the missing-file fallback and reloading the correct model after switching styles.
- **Procedural fallback mapping for 51 `FACE_DETAIL_KEYS`, gaze, jaw, neck, and articulated hands**:
  - **Eye lids & gaze** (`faceRig.ts`): `eyeBlinkLeft/Right` (`f.blinkLeft/Right`), `eyeWideLeft/Right`, `eyeSquintLeft/Right`, and eye gaze blend (`lookX`/`lookY` plus `eyeLookInLeft/Right`, `eyeLookOutLeft/Right`, `eyeLookUpLeft/Right`, `eyeLookDownLeft/Right`).
  - **Brows**: `browInnerUp`, `browOuterUpLeft/Right`, and `browDownLeft/Right` combined with `f.brows`.
  - **Cheeks & nose**: `cheekPuff`, `cheekSquintLeft/Right`, and **combined bilateral nose sneer** (`(noseSneerLeft + noseSneerRight) * 0.5`).
  - **Jaw & mouth**: `jawOpen` (`f.jaw`), **combined lateral jaw slide** (`jawRight - jawLeft`, gated to speech rest), `jawForward`, `mouthLeft/Right`, `mouthSmileLeft/Right`, `mouthFrownLeft/Right`, `mouthStretchLeft/Right`, `mouthDimpleLeft/Right`, `mouthPressLeft/Right`, `mouthUpperUpLeft/Right`, `mouthLowerDownLeft/Right`, `mouthShrugUpper/Lower`, `mouthRollUpper/Lower`, `mouthFunnel`, `mouthPucker`, `mouthClose`. MediaPipe's extra `tongueOut` shape is not in the 51-key subset; tongue mesh visibility follows speech/jaw opening (`pose !== 'closed' && f.jaw > 0.27`).
  - **Head / neck & hands** (`HumanAvatar.tsx` & `tracker.ts`): head rotation applies `pitch * 0.92`, `yaw * 0.97`, and `roll` (`YXZ`); both 21-landmark hands (63 coordinates each) map left/right via explicit `handSides` (`tracker.ts`), falling back to horizontal order only for legacy callers without `handSides`.

[Studio](previews/idle-avatar.png) · [Face map](previews/live-avatar.png) · [Winter](previews/winter-avatar.png) · [Local clip](previews/clip-avatar.png) · [Meeting](previews/meeting-avatar.png) · [Guest](previews/guest-avatar.png) · [Stage](previews/shared-avatar.png)

Installed Chrome also ran the flow with offline device speech. Set `$env:TEST_VOICE='browser'` in PowerShell before `npm run test:e2e` to repeat it. The test observes browser speech status, the start event, natural completion, early stop and lease expiry. No microphone or system audio recording was used. The local mock suite separately exercises synthetic mouth timing. The later [live AWS test](WINTER_HACKS.md) verified Polly synthesis in a separate two-browser run.

## Acceptance Matrix Status

| Trial | Status | Evidence & Notes |
|---|---|---|
| Create and join | **PASS** (automated local) | E2E `myturn.spec.ts` creates room, confirms 2-step chime, verifies `#invite=` fragment clears from URL, shows room preview (`Christmas Toast`), verifies no host credential in invite URL, joins Guest A + Guest B. |
| Type a unique draft | **PASS** (automated local) | `components.test.tsx` (`SAY_SELF` spy) + `myturn.spec.ts` assert private draft never appears in Stage DOM, Guest B DOM, or outgoing guest request URLs and bodies through the self-voice step. |
| Queue in sequence | **PASS** (automated local + unit) | `engine.test.ts` checks FIFO queue + `requestId` deduplication; E2E checks Asha active + Rohan `#1` waiting (`1 person waiting`). |
| Pause without auto-completion | **PASS** (automated local) | E2E waits 15s with active turn paused and verifies no audio/caption starts automatically. |
| Mixed toast (`Myself` → `Avatar` → `Stop`) | **PASS** (automated local) | E2E + component tests verify independent `Myself`, `Avatar`, `Caption` transitions without leaking private drafts. |
| Change one word invalidates permit | **PASS** (unit + component) | `protocol.test.ts` + `engine.test.ts` (`STALE` error on altered digest) + `components.test.tsx` (edit during `PREPARE` cancels and never calls `PLAY`). |
| Duplicate command and event | **PARTIAL** (unit + stage hook) | `engine.test.ts` verifies `deduplicated: true` on same `requestId` and `USED` on permit replay; `useStageAudio.ts` suppresses duplicate `playbackId` and stale revisions. Two duplicate deliveries produced one media fetch. Audible starts were not counted. |
| Wrong actor or expired permit | **PASS** (unit) | `engine.test.ts` rejects Guest B `PLAY` (`WRONG_TURN`), host/guest `getMedia` (403), and used or expired permits. The expired approval emits no playback event. |
| Stop before synthesis returns | **PASS** (unit + component) | `engine.test.ts` (`delayMs: 80` + `STOP` -> `CANCELLED`, zero `PREPARED` events) + `components.test.tsx`. |
| Stop during playback | **PASS** (automated local + unit) | E2E `Stop and take over` clears stage caption immediately and deletes media (`engine.test.ts`). |
| Lost Stop request | **PASS** (Chrome) | The test drops the Stop request while the phone stays connected. Lease renewal stops and the stage returns to composing within six seconds. |
| Disconnect control phone | **PASS** (automated local + unit) | `engine.test.ts` + E2E test 2 closes `guestCtx` mid-playback and confirms stage clears on lease expiry within 7s. |
| Audio blocked / speech unavailable | **PASS** (component + unit) | `components.test.tsx` verifies `failNextPrepare` renders clear reason + one-tap `Share as text instead` fallback. |
| Missing mouth timings | **PASS** (unit + component) | `engine.test.ts` tests Polly marks failure tolerance (`visemes: []`); `components.test.tsx` verifies static talking indicator when `hasTimedVisemes === false`. |
| Room closed or new turn | **PASS** (automated local) | E2E tests `FINISH` advancing turn (`1 light lit` -> `2 lights lit`), `LOCK` rejecting new joins, and `CLOSE` ending guest & stage views. |
| Keyboard, focus & reduced motion | **PASS** (component + E2E) | `components.test.tsx` verifies `Escape` closes dialog and restores focus; E2E tests `Enter` submit on join, `Reduced motion`, collaborative `TAP_TREE`, `320`/`360`/`768`/`1366` widths, and `683×384` (200% zoom) zero overflow. |
| Two Chrome sessions + deployed AWS | **PASS** | [Room join, live updates, Polly speech and animated mouth playback](WINTER_HACKS.md). |
| Physical phones + live AWS Polly | **UNRUN** | Requires physical laptop + two phones on `npm run dev:lan` / deployed HTTPS and an authorized AWS SAM + Amplify deployment (`infra/README.md`). |
| Competing update | **PASS** | A competing turn wins the write. The old caption is rejected without a PLAYBACK event. |
| Infrastructure | **PARTIAL** | SAM validation with lint passed locally. Concurrent Lambda invocations and live speech remain unverified. |
| Other browsers | **BLOCKED** | Firefox and WebKit failed to launch. Windows Security also blocked a dependency check. Leave protections enabled. |

Chrome timings represent one run to visible caption and clearing. Acoustic latency, real keyboards, screen readers and physical devices remain unverified.

## Screen checks

The desktop [setup](previews/home.png) and [presentation](previews/present.png) use a 1366 × 768 viewport. The [mobile setup](previews/home-mobile.png) and [guest invitation](previews/join.png) use 360 × 740. All previews use synthetic content. The tests verify a 200-character text contribution remains visible with voice captions disabled.

## Rehearsal

1. Run `npm run dev:lan` on trusted private Wi-Fi. Open the printed LAN URL on the laptop so the QR points to an address phones can reach. Use synthetic content because local HTTP is unencrypted.
2. Start the toast. Enable sound, listen for two notes and confirm. Join from two phones and queue both. Type a private line on each. Wait 15 seconds.
3. Say one line yourself. Approve the next for the character. Local mode uses an installed voice by default. The test-tone option is labelled. Stop mid-line, resume in your own voice, then pass the toast. Check the next guest can share a caption and finish.
4. Repeat with the active phone disconnected. Verify the stage clears and never restarts on reconnect. Lock joins, close the room and check both phones. Avoid recording the QR or link.
5. Record device, browser, network, revision, expected and observed results. Obtain consent before recording. Run a separate HTTPS trial for real Polly speech and measure tap-to-sound on one recording.
