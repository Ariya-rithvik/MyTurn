# MyTurn • The Christmas Toast

**One Christmas toast, many voices.** A guest starts in their own voice, hands a single approved line to an animated star character on a shared laptop stage, then takes back the floor. Another friend reserves a place in the queue and contributes in voice, character speech, or visible text—or passes without pressure.

> **Important event timing & honesty note:** Refer to [infra/README.md](infra/README.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for deployment and privacy boundaries. Local development uses labelled mock WAV synthesis (`source: "local-mock"`); Amazon Polly MP3 + viseme speech marks (`source: "aws-polly"`) run only in deployed/configured AWS mode (`ap-south-1`, `Kajal` neural engine).

## Workspace Structure
- `packages/protocol` — Shared TypeScript `v1` protocol types, runtime command validators, SHA-256 permit digest helpers, fragment invite parsing, and viseme-to-mouth-pose mapping.
- `services/api` — Pure room/turn/permit/lease state machine (`MyTurnEngine`), in-memory store, DynamoDB store, local HTTP + WebSocket server, Polly client, and AWS Lambda handlers (`nodejs24.x`).
- `apps/web` — React + Vite interface (`/` host stage, `/join` guest cue cards) consuming `apps/web/src/transport/index.ts`.
- `infra` — AWS SAM backend template (`template.yaml`), Amplify Hosting spec (`amplify.yml`), and deployment/teardown guide.
- `tests/e2e` — Multi-context Playwright specs (shared stage + two guests).

## Environment Setup
1. Copy `.env.example` to `.env` if customizing ports or AWS variables (`.env` is gitignored).
2. Install dependencies:
   ```bash
   npm install
   ```

## Commands
- `npm run dev` — Starts local HTTP/WebSocket API (`127.0.0.1:8787`) and Vite UI (`127.0.0.1:5173`) in `local` mode.
- `npm run dev:lan` — Binds both servers on `0.0.0.0` so phones on the same Wi-Fi network can scan the QR code or open the invite URL.
- `npm run dev:fixture` — Runs the Vite UI in in-browser `fixture` mode without starting the backend.
- `npm run typecheck` — Typechecks all workspaces (`protocol`, `api`, `web`, `e2e`).
- `npm run build` — Builds `protocol`, `api`, and `web`.
- `npm run test` — Runs Vitest unit/component tests across `protocol`, `api`, and `web`.
- `npm run test:e2e` — Runs multi-context Playwright end-to-end tests against the local server.

## Disclosure & Reuse
- Built cleanly as a new TypeScript npm workspace project for the MyTurn group toast experience.
- Assisted by AI coding agents (`Codex` and `Antigravity` role workflows).
- Open-source dependencies include React, Vite, TypeScript, `qrcode`, `ws`, `@aws-sdk/*`, Vitest, Testing Library, and Playwright.
