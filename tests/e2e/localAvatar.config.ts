import {defineConfig} from '@playwright/test';
// Use the already running loopback LivePortrait service. Both specs replace
// camera access and Tavus requests before the test navigates to Studio.
export default defineConfig({
  testDir:'.',testMatch:['avatarClip.spec.ts','tavus.spec.ts'],
  use:{channel:'chrome',baseURL:'http://127.0.0.1:5186',trace:'off',screenshot:'off'},
  workers:1,expect:{timeout:12000},timeout:90000
});
