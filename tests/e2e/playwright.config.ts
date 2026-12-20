import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  timeout: 75000,
  expect: {
    timeout: 8_000,
  },
  retries: 0,
  projects: [
    { name: 'chrome', use: { browserName: 'chromium', channel: 'chrome' } },
    { name: 'firefox', use: { browserName: 'firefox' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
  use: {
    baseURL: 'http://127.0.0.1:5217',
    trace: 'off',
    screenshot: 'off',
  },
  webServer: {
    command: 'node scripts/dev-local.mjs',
    cwd: repoRoot,
    env: { MYTURN_E2E: '1', WEB_PORT: '5217', PORT: '8827', LOCAL_SPEECH: process.env.TEST_VOICE ?? 'mock', AWS_POLLY_ENABLED: 'false', VITE_TRANSPORT_MODE: 'local' },
    url: 'http://127.0.0.1:5217',
    reuseExistingServer: false,
    timeout: 45_000,
  },
});
