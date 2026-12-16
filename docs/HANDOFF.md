# Codex -> Antigravity Base Handoff

## Frozen v1 Contract
- Protocol package: `packages/protocol/src/index.ts` (`@myturn/protocol`)
- Browser transport: `apps/web/src/transport/index.ts`
- Fixture factory & toggles: `apps/web/src/transport/fixtureTransport.ts` (`createFixtureSessions`, `createFixtureTransportWithControls`, `FIXTURE_EXAMPLE_EVENTS`)

## Ownership
- Codex owns root workspace, `package.json` / `package-lock.json`, `packages/protocol`, `services/api`, `infra`, `tests/e2e`, `docs`, and `apps/web/src/transport`.
- Antigravity owns `apps/web` excluding `apps/web/src/transport` and dependency manifests.

## Commands
- Install: `npm install`
- Typecheck: `npm run typecheck`
- Build: `npm run build`
- Unit tests: `npm run test`
- Local multi-client dev: `npm run dev` (or `npm run dev:lan` for phone testing on Wi-Fi)
- Fixture-only UI dev: `npm run dev:fixture`
