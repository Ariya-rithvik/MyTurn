import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

const trial = '/?mirror=1&trial=1';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

// Replace both input devices before the application loads. The tracker, capture,
// audio decoder, local speech engine and renderer still run in the browser.
async function syntheticDevices(page: Page, denyCamera = false) {
  const fixture = (path: string) => readFileSync(new URL(path, import.meta.url)).toString('base64');
  await page.addInitScript(async ({ portrait, speech, denyCamera }) => {
    const tracks: MediaStreamTrack[] = [];
    const inputs = new Set<BaseAudioContext>();
    const state = { cameras: 0, mics: 0, plays: 0, tracks, revoked: [] as string[] };
    Reflect.set(window, 'trialMedia', state);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = url => { state.revoked.push(url); revoke(url); };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args: Parameters<typeof start>) {
      // Exclude the microphone source and OfflineAudioContext resampling.
      if (this.context instanceof AudioContext && !inputs.has(this.context) &&
          this.buffer?.getChannelData(0).some(value => Math.abs(value) > .01)) state.plays++;
      return start.apply(this, args);
    };
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {configurable:true,
      value: async (constraints: MediaStreamConstraints) => {
        const media = new MediaStream();
        if (constraints.video) {
          state.cameras++;
          if (denyCamera) throw new DOMException('Camera permission denied', 'NotAllowedError');
          const image = new Image();
          image.src = 'data:image/png;base64,' + portrait;
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = 640;
          canvas.height = 480;
          const ctx = canvas.getContext('2d')!;
          const paint = () => {
            const shift = 3 * Math.sin(performance.now() / 490);
            ctx.drawImage(image, -4 + shift, -3, 648, 486);
          };
          paint();
          const track = canvas.captureStream(20).getVideoTracks()[0]!;
          const timer = window.setInterval(() => {
            if (track.readyState === 'ended') clearInterval(timer);
            else paint();
          }, 50);
          media.addTrack(track);
        }
        if (constraints.audio) {
          state.mics++;
          const ctx = new AudioContext();
          inputs.add(ctx);
          const source = ctx.createBufferSource();
          source.buffer = await ctx.decodeAudioData(Uint8Array.from(atob(speech), c => c.charCodeAt(0)).buffer);
          source.loop = true;
          const output = ctx.createMediaStreamDestination();
          source.connect(output);
          await ctx.resume();
          source.start();
          const track = output.stream.getAudioTracks()[0]!;
          media.addTrack(track);
          const timer = window.setInterval(() => {
            if (track.readyState !== 'ended') return;
            clearInterval(timer);
            source.stop();
            void ctx.close();
          }, 100);
        }
        tracks.push(...media.getTracks());
        return media;
      },
    });
  }, {
    portrait: fixture('./fixtures/guest.png'),
    speech: fixture('../../docs/previews/MyTurn-English.wav'),
    denyCamera,
  });
}

function stats(page: Page) {
  return page.evaluate(() => {
    const { cameras, mics, plays, tracks, revoked } = Reflect.get(window, 'trialMedia');
    const active = (kind: string) => tracks.filter((t: MediaStreamTrack) => t.kind === kind && t.readyState === 'live').length;
    return { cameras, mics, plays, activeVideo: active('video'), activeAudio: active('audio'), revoked: revoked as string[] };
  });
}

test('a denied trial camera leaves the microphone off and permits retry', async ({ page }) => {
  await syntheticDevices(page, true);
  await page.goto(trial);
  const start = button(page, 'Start camera');
  await expect(start).toBeEnabled();
  expect(await stats(page)).toMatchObject({ cameras: 0, mics: 0 });
  await start.click();
  await expect.poll(async () => (await stats(page)).cameras).toBe(1);
  await expect(start).toBeEnabled();
  await start.click();
  await expect.poll(async () => (await stats(page)).cameras).toBe(2);
  expect(await stats(page)).toMatchObject({ mics: 0, activeVideo: 0, activeAudio: 0, plays: 0 });
});

test('guided trial takes a photo, records separate samples, previews an approved line and clears capture', async ({ page }) => {
  test.setTimeout(180_000);
  await syntheticDevices(page);
  const outside: string[] = [], errors: string[] = [];
  let conversions = 0;
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', request => {
    const url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && url.hostname !== '127.0.0.1') outside.push(url.origin);
    if (request.method() === 'POST' && url.pathname === '/voice') conversions++;
  });
  await page.goto(trial);
  await button(page, 'Start camera').click();
  const photo = button(page, 'Take photo');
  await expect(photo).toBeEnabled({ timeout: 30_000 });
  await photo.click();
  await expect(button(page,'Retake photo')).toBeVisible();
  if(process.env.PREVIEW)await page.screenshot({path:'test-results/trial-photo.png'});
  await button(page, 'Record expressions').click({ timeout: 45_000 });
  const replay = page.locator('video[aria-label="Expression replay"]');
  await expect(replay).toBeAttached({ timeout: 20_000 });
  await expect(page.getByText(/Expression check · [1-9]\d* frames/)).toBeVisible();
  const videoUrl = await replay.evaluate(v => (v as HTMLVideoElement).src);
  expect(videoUrl).toMatch(/^blob:/);
  await button(page, 'Replay side by side').click();
  await expect(replay).toBeVisible();
  await expect.poll(() => replay.evaluate(v => (v as HTMLVideoElement).currentTime)).toBeGreaterThan(.1);
  expect(await replay.evaluate(v => (v as HTMLVideoElement).muted)).toBe(true);
  await button(page, 'Return to live').click();
  expect(await stats(page)).toMatchObject({ mics: 0, activeVideo: 1 });
  await button(page, 'Record voice').click();
  const audio = page.locator('audio[aria-label="Voice replay"]');
  await expect(audio).toBeVisible({ timeout: 20_000 });
  if(process.env.PREVIEW)await page.screenshot({path:'test-results/trial-all.png'});
  const audioUrl = await audio.evaluate(a => (a as HTMLAudioElement).src);
  expect(audioUrl).toMatch(/^blob:/);
  await expect.poll(() => stats(page)).toMatchObject({ mics: 1, activeAudio: 0, activeVideo: 1, plays: 0 });
  const consent = page.getByRole('checkbox', { name: 'Use my voice for new sentences', exact: true });
  await expect(consent).not.toBeChecked();
  const sentence = page.getByLabel('Test sentence', { exact: true });
  const preview = button(page, 'Speak preview');
  await sentence.fill('This is my private camera test.');
  expect((await stats(page)).plays).toBe(0);
  await preview.click();
  await expect.poll(async () => (await stats(page)).plays, { timeout: 50_000 }).toBeGreaterThan(0);
  expect(conversions).toBe(0);
  if (process.env.MYTURN_NEURAL === '1') {
    await expect(page.locator('[data-neural=ready]').first()).toBeVisible({ timeout: 45_000 });
    await expect(preview).toBeEnabled({ timeout: 10_000 });
    const previous = (await stats(page)).plays;
    await consent.check();
    await sentence.fill('My new sentence uses the local voice converter.');
    await preview.click();
    await expect.poll(async () => (await stats(page)).plays, { timeout: 50_000 }).toBeGreaterThan(previous);
    expect(conversions).toBeGreaterThan(0);
  }
  await button(page, 'End and clear').click();
  await expect.poll(() => stats(page)).toMatchObject({ activeAudio: 0, activeVideo: 0,
    revoked: expect.arrayContaining([videoUrl, audioUrl]) });
  await expect(page.locator('video[aria-label="Expression replay"][src^="blob:"], audio[aria-label="Voice replay"][src^="blob:"]')).toHaveCount(0);
  await expect(page.locator('[data-neural=ready]')).toHaveCount(0);
  await expect(sentence).toHaveCount(0);
  await expect(consent).toHaveCount(0);
  await expect(button(page,'Start camera')).toBeEnabled();
  expect(await page.locator('video').evaluateAll(elements => elements.every(v => !(v as HTMLVideoElement).srcObject))).toBe(true);
  expect(outside).toEqual([]);
  expect(errors).toEqual([]);
});

test('hiding the trial while a microphone request is pending releases late input',async({page})=>{
  await syntheticDevices(page);
  await page.goto(trial);
  await button(page,'Start camera').click({timeout:30000});
  await button(page,'Take photo').click({timeout:30000});
  await expect(button(page,'Retake photo')).toBeVisible();
  await page.evaluate(()=>{
    const devices=navigator.mediaDevices;
    const original=devices.getUserMedia.bind(devices);
    Object.defineProperty(devices,'getUserMedia',{value:async(c:MediaStreamConstraints)=>{
      const stream=await original(c);
      await new Promise<void>(resolve=>Reflect.set(window,'allowFakeMic',resolve));
      return stream;
    }});
  });
  await button(page,'Record voice').click();
  await page.waitForFunction(()=>!!Reflect.get(window,'allowFakeMic'));
  await page.evaluate(()=>{
    Object.defineProperty(document,'hidden',{configurable:true,value:true});
    document.dispatchEvent(new Event('visibilitychange'));
    Reflect.get(window,'allowFakeMic')();
  });
  await expect.poll(()=>stats(page)).toMatchObject({activeVideo:0,activeAudio:0,plays:0});
  await expect(button(page,'Start camera')).toBeEnabled();
  await expect(page.getByLabel('Voice replay')).toHaveCount(0);
});
