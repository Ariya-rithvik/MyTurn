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
