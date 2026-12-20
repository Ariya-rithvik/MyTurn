# MyTurn Architecture & Security Boundaries

## Overview
MyTurn is a shared festive toast web experience across one public stage screen (`/`) and private guest phones (`/join`).

## Workspaces
- `packages/protocol`: Frozen `v1` schemas, command/event unions, Unicode codepoint bounds (200 chars), viseme-to-mouth-pose mapping, fragment invite URL helpers, and SHA-256 approval digest encoding.
- `services/api`: Pure state machine (`MyTurnEngine`), `MemoryRoomStore`, `DynamoRoomStore`, Amazon Polly neural MP3 + JSON viseme synthesis (`createPollySynthesizer`), local mock WAV + viseme synthesis (`createLocalMockSynthesizer`), local HTTP+WebSocket server (`localServer.ts`), and AWS Lambda handlers (`lambdaHttp.ts`, `lambdaWs.ts`).
- `apps/web`: React + Vite UI (`/` host stage, `/join` guest cue cards) consuming `apps/web/src/transport/index.ts`.
- `infra`: AWS SAM template (`template.yaml`), Amplify Hosting build spec (`amplify.yml`), and deployment/teardown instructions.
- `tests/e2e`: Multi-context Playwright specs (stage + two guests).

## Privacy & Playback Guarantees
- **Drafts stay on the phone:** Line cards live in browser memory only (`beforeunload` prompt warns on reload). `SAVE MY PLACE` (`QUEUE`), `MORE_TIME`, and `I'll say this` (`SAY_SELF`) send zero draft text.
- **Permit binding:** `PREPARE` computes a SHA-256 digest over `(actorId, roomId, turnId, mode, voice, expression, text)`. Editing a line or tapping `STOP` invalidates pending permits. `PLAY` carries only `permitId` and `contentDigest`—never free-form text—and succeeds at most once.
- **Role separation:** `GET /media/{playbackId}` requires the stage `displayCredential` and an active matching `playbackId`. `STOP`, `ENDED`, `FAILED`, `PASS`, `FINISH`, `CLOSE`, and 3.5-second lease expiry clear transient media immediately.
- **Redacted logging:** Server logs record `{ ts, action, roomId, role, requestId, durationMs, outcome, code }` only—no message text, aliases, or credentials.

## Offline stage audio

For the local launcher, `browser-speech` uses the same approval, revision, lease and stage-only media checks as recorded speech. After the media check, the stage reads the approved caption with a browser voice marked local. The existing v1 voice choices select en-IN or en-US in this mode. The API returns a text/plain media descriptor with empty audio and timing fields. No synthetic timings are inferred from text. The stage confirms playback with the browser's start event and clears the utterance on interruption, timeout, page hide or loss of connection.

The guest stops renewing at the moment they tap Stop. If the HTTP request fails, the stage's watchdog silences the line when its last lease expires. No client can prevent a recording of speech after it reaches the room. Local HTTP is unencrypted and is intended for synthetic content on a trusted network.

## Live avatar

**User controls.** The [textured Studio model](AVATAR.md), procedural fallback and Winter character share the same motion controls. The tracker exposes 51 normalized expression coefficients, head rotation and two hands. The raw 478-point outline is drawn in the local monitor only. The personal reference uses two seconds at rest and two seconds of voluntary movement. It stores only calibration controls in session memory. Region strength adjustments are applied before rendering and stage transmission. Disabling hands removes both hands from outgoing data. Disabling gaze zeros both combined gaze and individual eye direction coefficients.

**Observations.** The movement history stays in memory. The monitor uses onset thresholds for changes in head angle, mouth shape, brows and gaze. It waits for 15 seconds of continuous face tracking before estimating blink frequency over a rolling interval of up to 30 seconds. Local audio activity uses a relative level meter and approximate pitch bands for periodic sounds. These estimates can be affected by lighting, noise, camera angle and intentional gestures. They make no claim about honesty, emotional state or health.

**Local video.** A selected file is opened via an object URL. When supported, an audio stream from the element feeds the sound meter. Camera and microphone capture are separate from clip analysis. Playback starts muted. Pause holds the current frame. Seeking clears the prior timeline. Stop terminates the worker, releases the stream and URL, and resets the measurements. File analysis is disabled in a toast and while the meeting window is open.

**Meeting window.** A separate window renders a second WebGL view of the adjusted character. Captions appear only after an explicit action. The private monitor, draft, quick phrases, preview video and controls remain in the original tab. Audio is played by the local browser. The meeting application controls window and system audio capture. Keep the source tab visible to avoid its automatic privacy shutdown.

The Vite build bundles a classic worker and copies the MediaPipe WASM runtime from the installed package into `public/vision`. Matching files are left in place. New files replace the prior version only after the write finishes. Restart Vite after changing the worker. Camera capture uses `audio: false`. One frame is processed at a time. The worker closes each bitmap, checks for a single face, normalizes both hands and returns expression controls, head rotation and 21 joints per detected hand. Three.js animates a local articulated human figure. No model is trained on the guest.

The two versioned model files are included under `apps/web/public`. Their SHA-256 digests are listed below.

| Model | SHA-256 |
| --- | --- |
| [Face Landmarker](https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task) | `64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff` |
| [Hand Landmarker](https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task) | `fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1` |

The active guest can share through transient `MOTION` messages. The relay validates room, speaker and turn and sends only to authenticated stage sessions. The stage discards stale sequence numbers and clears missing streams after 1.25 seconds for camera poses or 4 seconds for text or mic animation. A null pose with no live state ends sharing. Loss of tracking, page hide, disconnect and turn changes interrupt sharing. Motion data is excluded from snapshots and the room store.

Live speech uses a separate explicit send action. Each press of **Send line to stage** sends the reviewed text with a new utterance ID. Subsequent frames can carry the approved caption without retriggering speech. This path uses browser voices with approximate mouth timing. It does not use Polly or the card permit protocol. Draft text, preview speech, interim transcripts, camera pixels, audio and word guesses are excluded from automatic transmissions. The microphone and the potentially networked browser transcription option have separate controls.

The observer grid starts as a local visualization. **Connect 200 live sockets** opens separate display sessions in local server mode. Delivery counts sockets that have received a frame. The observers are simulated viewers. Running this load test against cloud infrastructure can incur costs.

## Storage limits

The local store sweeps expired records every 30 seconds. The DynamoDB TTL is asynchronous. The engine checks room and permit expiry independently. Conditional room writes decide which playback wins. Permit, request and media records are separate writes. An interrupted cloud invocation can leave a temporary record until TTL. Distributed retries and live-account permissions still need cloud testing.
