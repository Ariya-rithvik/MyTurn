# MyTurn · Your words, your pace

At a Christmas gathering, the microphone can move on before someone who stammers finishes a sentence. MyTurn lets the speaker hold their place, prepare a message privately and decide when the room hears it.

**[Watch the 1:52 demo with sound](https://github.com/Ariya-rithvik/MyTurn/raw/refs/heads/main/docs/previews/MyTurn-Live-AWS.mp4)** · [English subtitles](docs/previews/MyTurn-Live-AWS.srt) · [Winter Hacks writeup](docs/WINTER_HACKS.md) · [AWS setup](infra/README.md)

## Three ways to prepare a message

| Input | What the speaker does |
| --- | --- |
| Typing | Write or edit a private draft. [Eye controls](docs/EYE_ACCESS.md) provide another way to select keys. |
| Lip reading • experimental | Mouth a short English phrase and review the suggestion. In informal trials the creator reported roughly one or two correct guesses in five attempts. This is a personal observation, not a measured accuracy rate. |
| Signs and gestures | Use gesture shortcuts, personal cues or supported individual American Sign Language signs. Choose or correct each word before speaking. Continuous signing and ASL grammar translation remain future work. |

### What the other person sees

The speaker can use their own camera for input and share only the avatar window with sound. Their hands, draft and controls stay out of the shared view. A listener sees a speaking avatar after the speaker confirms the words. The demo uses Jamie, a stock Tavus avatar. A personal portrait is available for local rehearsal. The camera can also track brows, blinks and smiles. A photorealistic live copy of the speaker and reliable routing across meeting apps remain goals.

![Reviewing a sign draft, confirming it and playing it through the Tavus avatar](docs/previews/sign-review.gif)

## Live AWS test · Christmas toast

In the second part of the demo, a guest joins a shared winter stage from another browser session. The guest saves a turn, reviews a line and sends it to a speaking star. The stage runs separately from the Tavus avatar.

![The shared Christmas stage plays the guest’s approved toast with Amazon Polly](docs/previews/polly-toast.gif)

On December 20, 2026 we tested a local browser frontend against the deployed AWS backend in Mumbai. API Gateway handled HTTP requests and WebSocket updates, Lambda ran the room logic and DynamoDB held temporary room state. Amazon Polly returned **5.66 seconds of Kajal speech and 62 mouth timing marks** for one approved toast. The browser test observed six distinct mouth poses. See [the live test and timestamps](docs/WINTER_HACKS.md).

For a no-cloud check, run `npm ci` then `npm run check:aws` with AWS SAM CLI installed. This separate test simulates DynamoDB and disables Polly.

[Local avatar demo](docs/previews/MyTurn-local-avatar-demo.mp4) · [Rehearsal guide](docs/TAVUS.md)

## Try Studio locally

1. Install dependencies with `npm ci` from the repository root.
2. On Windows, open `Start-MyTurn-Tavus.cmd` and press Enter with the key blank for local rehearsal. Open [Studio](http://127.0.0.1:5186/?mirror=1&tavus=1) in Chrome.
3. Choose an authorized portrait, prepare a draft and select **Review words**. Choose local playback or **Confirm and record avatar** to save a WebM. Starting a Tavus room is optional and can consume paid minutes.

LivePortrait requires [separate local setup](docs/LOCAL_AVATAR.md). The optional English sentence model requires `scripts/install-local-vsr.ps1` and is for noncommercial research only. Recognition can misread words and signs. Review every suggestion before speaking. Continuous sign translation and real meeting device routing remain unverified.

## Other modes and setup

For Zoom/Meet/Teams virtual camera & mic routing, persistent Voice Bank, shorthand expansion, hidden-hand signs, and optional cloud GPU offload, start with [the virtual call setup guide](docs/VIRTUAL_CALL_SETUP.md).

For local LivePortrait animation and personal English voice conversion, start with [the neural avatar setup](docs/LOCAL_AVATAR.md).

For avatar communication, see the [Tamil and English eye typing guide](docs/EYE_ACCESS.md) and [interview setup](docs/INTERVIEW.md).

**One Christmas toast, many voices.** A guest starts in their own voice, hands a single approved line to an animated star character on a shared laptop stage, then takes back the floor. Another friend reserves a place in the queue and contributes in voice, character speech, or visible text—or passes without pressure.

![MyTurn host screen](docs/previews/home.png)

## Interviews and meetings

[Open Studio](http://127.0.0.1:5173/?mirror=1) after starting the local app. See [the interview guide](docs/INTERVIEW.md) for personal models, taught mouth cues, typed answers and window sharing. The speaker supplies all wording.

## Try a toast

Start the laptop stage in Chrome and enable sound. Confirm the two notes, then share the QR or invitation link. On the guest phone, choose **Save my place**. Edit a card, select **Avatar**, review the exact words and approve one line. **Stop and take over** interrupts the star. **Pass** skips a turn and **Pass the toast** marks a finished contribution. **Present** hides the controls and invite, and Escape restores them.

[Guest invitation](docs/previews/join.png) · [Presentation view](docs/previews/present.png) · [Phone setup](docs/previews/home-mobile.png)

## MyTurn Studio

[Watch the 56-second Studio demo](docs/previews/MyTurn-Studio.mp4) · [Captions](docs/previews/MyTurn-Studio.srt) · [Recording notes](docs/STUDIO_DEMO.md)

Start `npm run dev` and open [MyTurn Studio](http://127.0.0.1:5173/?mirror=1) in Chrome. Choose the [Studio human avatar](docs/AVATAR.md) or the **Winter** character. Select **Start camera**, allow video and keep one face in view. Tilt your head, blink, smile or raise both hands. **Show camera view** compares your mirrored video with the 3D character. Camera video stays on your device.

![Private avatar preview with a tracked face and two hands](docs/previews/live-avatar.png)

- **Face map** shows a private outline from 478 landmarks, automatic or pinned close-ups, head angles, a ten-second history and all 51 expression signals. Meter percentages describe model output. They cannot establish honesty, intent or a person's emotional state.
- **Adjust** measures two seconds of rest and two seconds of comfortable movement. Follow the prompts, then review the suggested gains. Increase small movements up to 200%, reduce motion in specific regions or switch off gaze and hands. Calibration is temporary.
- **Speak** offers editable quick phrases, a local voice and speed control, plus manual expression choices. With no camera, choose a phrase, use **Preview** or press Enter. Mouth animation follows speech start and word events when available and otherwise estimates timing.
- **Analyze video** works locally with your own clip or a clip you have permission to analyze. Playback starts muted. Pause to inspect one expression. Choose **Stop video** to release the file and clear its history. The browser needs to support the clip's format.

### Using the avatar in a call

Choose **Open avatar window**. Share only the new MyTurn window in your meeting app and keep the original tab visible. Type a phrase or choose one. **Speak and caption** shows it in the avatar window and speaks on this device. With voice muted or unavailable, use **Show caption**. **Clear caption** removes the line. The other window excludes the camera feed, drafts, private measurements and controls. A meeting app must separately support and enable sharing computer audio. Sharing that audio may make local previews audible. No virtual camera or microphone driver is installed.

### Using the avatar at a toast

Join the invitation, open **Mirror my face and hands** and select **Save my place**. Choose **Share avatar on stage** during your turn. Sharing sends adjusted animation controls to authenticated displays. Camera tracking stops sharing when the face disappears or a second face appears. Select **Share avatar on stage** again when ready. **Stop sharing** returns to private preview. **Stop camera** releases the camera.

**Send line to stage** sends your chosen words and requests playback using the stage device's voice. **Listen (mic)** uses local sound levels for mouth motion. Optional browser transcription may send audio to a speech service. It starts off. Mouth suggestions compare several distinct shapes with a small local phrase list. They can be wrong. Select a suggestion to add it to your private draft. MyTurn never speaks or transmits a guess automatically.

Use localhost on the laptop or HTTPS for a phone camera. See [browser camera requirements](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia) and [speech recognition privacy](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition).

[Meeting window](docs/previews/meeting-avatar.png) · [Guest controls](docs/previews/guest-avatar.png) · [Avatar on stage](docs/previews/shared-avatar.png)

### Speech modes

- Local development defaults to offline speech in the stage browser. Chrome needs an installed English (India) or English (US) voice matching the guest's selection. An unavailable voice offers the guest a caption alternative. This path displays a speaking indicator because browser voices do not supply phoneme timings.
- Set `LOCAL_SPEECH=mock` for deterministic test tones with synthetic mouth timings. Fixture mode stays in one browser and uses mock media.
- [AWS mode](infra/README.md) uses Polly audio and viseme marks. An approved line goes to the backend and Polly. Each timed mouth pose follows the stage audio clock. No AWS resources are required for the default local setup.

## Workspace Structure
- `packages/protocol` — Shared TypeScript `v1` protocol types, runtime command validators, SHA-256 permit digest helpers, fragment invite parsing, and viseme-to-mouth-pose mapping.
- `services/api` — Pure room/turn/permit/lease state machine (`MyTurnEngine`), in-memory store, DynamoDB store, local HTTP + WebSocket server, Polly client, and AWS Lambda handlers (`nodejs24.x`).
- `apps/web` — React + Vite interface (`/` host stage, `/join` guest cue cards) consuming `apps/web/src/transport/index.ts`.
- `infra` — AWS SAM backend template (`template.yaml`), Amplify Hosting spec (`amplify.yml`), and deployment/teardown guide.
- `tests/e2e` — Multi-context Playwright specs (shared stage + two guests).

## Environment Setup
1. Use Node.js 24 and installed Chrome. Defaults work without credentials. Set overrides in the shell before starting dev. Vite also reads apps/web/.env.local.
2. Install dependencies:
   ```bash
   npm ci
   ```

## Commands
- `npm run dev` — Starts local HTTP/WebSocket API (`127.0.0.1:8787`) and Vite UI (`127.0.0.1:5173`) in `local` mode.
- `npm run dev:lan` — Exposes Vite on the LAN with the API behind its proxy on loopback so phones on the same Wi-Fi network can scan the QR code or open the invite URL.
- `npm run dev:fixture` — Runs the Vite UI in in-browser `fixture` mode without starting the backend.
- `npm run typecheck` — Typechecks all workspaces (`protocol`, `api`, `web`, `e2e`).
- `npm run build` — Builds `protocol`, `api`, and `web`.
- `npm run test` — Runs Vitest unit/component tests across `protocol`, `api`, and `web`.
- `npm run test:e2e` — Runs eight browser tests in installed Chrome on loopback ports 5217 and 8827. Optional `npm run test:cross --workspace=@myturn/e2e` requires supported Firefox and WebKit builds. Leave OS security checks enabled.

## Disclosure & Reuse
- The existing implementation has commits from December 16, 2026, before the Winter Hacks opening. The [event rules](https://www.wemakedevs.org/aws/winter/rules) exclude projects begun early. Treat this as a development demo unless organisers explicitly confirm an exception.
- See [verification and rehearsal](docs/PROOF_AND_DEMO.md).
- Assisted by AI coding agents (`Codex` and `Antigravity` role workflows).
- The winter village artwork was generated for MyTurn with OpenAI image generation. The star and tree are custom SVG. Fraunces and DM Sans ship locally via Fontsource (OFL). Icon components are from Lucide.
- Open-source dependencies include React, Vite, TypeScript, `qrcode`, `ws`, `@aws-sdk/*`, Vitest, Testing Library, and Playwright.
