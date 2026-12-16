# MyTurn Verification, Proof & Demo Report

## Build & Automated Test Runs (Local Mode & Fixture Mode)
All commands below were executed on `main` after the final code edit:
- `npm run typecheck`: **PASS** across `@myturn/protocol`, `@myturn/api`, `@myturn/web`, `@myturn/e2e`
- `npm run build`: **PASS** across `@myturn/protocol`, `@myturn/api`, `@myturn/web`
- `npm run test`: **PASS** (`@myturn/protocol`: 5/5, `@myturn/api`: 6/6, `@myturn/web`: 4/4)
- `npm run test:e2e`: **PASS** (2/2 multi-context Playwright suites against `scripts/dev-local.mjs` HTTP+WS local server with `local-mock` WAV audio; measured `speak-to-caption=264ms`, `stop-to-cleared=59ms`)

> **Mock vs AWS distinction:** All local runs used `local-mock` WAV synthesis (`source: "local-mock"`) or `fixture-mock` (`source: "fixture-mock"`). Live AWS deployment (`sam deploy`, Amplify Hosting, and live Amazon Polly `Kajal` synthesis) was **not provisioned or executed** in this workspace.

## Acceptance Matrix Status

| Trial | Status | Evidence & Notes |
|---|---|---|
| Create and join | **PASS** (automated local) | E2E `myturn.spec.ts` creates room, confirms 2-step chime, verifies `#invite=` fragment clears from URL, shows room preview (`Christmas Toast`), verifies no host credential in invite URL, joins Guest A + Guest B. |
| Type a unique draft | **PASS** (automated local) | `components.test.tsx` (`SAY_SELF` spy) + `myturn.spec.ts` assert private draft never appears in Stage DOM, Guest B DOM, or `SAY_SELF` payload. |
| Queue simultaneously | **PASS** (automated local + unit) | `engine.test.ts` checks FIFO queue + `requestId` deduplication; E2E checks Asha active + Rohan `#1` waiting (`1 person waiting`). |
| Pause without auto-completion | **PASS** (automated local) | E2E waits 1.2s with active turn paused and verifies no audio/caption starts automatically. |
| Mixed toast (`Myself` → `Avatar` → `Stop`) | **PASS** (automated local) | E2E + component tests verify independent `Myself`, `Avatar`, `Caption` transitions without leaking private drafts. |
| Change one word invalidates permit | **PASS** (unit + component) | `protocol.test.ts` + `engine.test.ts` (`STALE` error on altered digest) + `components.test.tsx` (edit during `PREPARE` cancels and never calls `PLAY`). |
| Duplicate command and event | **PASS** (unit + stage hook) | `engine.test.ts` verifies `deduplicated: true` on same `requestId` and `USED` on permit replay; `useStageAudio.ts` suppresses duplicate `playbackId` and stale revisions. |
| Wrong actor or expired permit | **PASS** (unit) | `engine.test.ts` rejects Guest B `PLAY` (`WRONG_TURN`), host/guest `getMedia` (403), and expired/used permits. |
| Stop before synthesis returns | **PASS** (unit + component) | `engine.test.ts` (`delayMs: 80` + `STOP` -> `CANCELLED`, zero `PREPARED` events) + `components.test.tsx`. |
| Stop during playback | **PASS** (automated local + unit) | E2E `Stop and take over` clears stage caption immediately and deletes media (`engine.test.ts`). |
| Disconnect control phone | **PASS** (automated local + unit) | `engine.test.ts` + E2E test 2 closes `guestCtx` mid-playback and confirms stage clears on lease expiry within 7s. |
| Audio blocked / speech unavailable | **PASS** (component + unit) | `components.test.tsx` verifies `failNextPrepare` renders clear reason + one-tap `Share as text instead` fallback. |
| Missing mouth timings | **PASS** (unit + component) | `engine.test.ts` tests Polly marks failure tolerance (`visemes: []`); `components.test.tsx` verifies static talking indicator when `hasTimedVisemes === false`. |
| Room closed or new turn | **PASS** (automated local) | E2E tests `FINISH` advancing turn (`1 light lit` -> `2 lights lit`), `LOCK` rejecting new joins, and `CLOSE` ending guest & stage views. |
| Keyboard, focus & reduced motion | **PASS** (component + E2E) | `components.test.tsx` verifies `Escape` closes dialog and restores focus; E2E tests `Enter` submit on join, `Reduced motion`, collaborative `TAP_TREE`, `320`/`360`/`768`/`1366` widths, and `683×384` (200% zoom) zero overflow. |
| Physical phones + live AWS Polly | **UNRUN** | Requires physical laptop + two phones on `npm run dev:lan` / deployed HTTPS and an authorized AWS SAM + Amplify deployment (`infra/README.md`). |
