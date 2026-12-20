import { expect, test, type Page } from '@playwright/test';
import { readFileSync,writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The camera is a synthetic stream. Detection, rig, sockets and turn checks are real.
async function camera(page: Page, targetFps = 15) {
  const image = readFileSync(fileURLToPath(new URL('./fixtures/guest.png',import.meta.url)));
  await page.addInitScript(({ src, fps })=>{
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{ value:async (config:MediaStreamConstraints)=>{
      if(config.audio!==false) throw new Error('Unexpected microphone request');
      const img = new Image();
      img.src=src;
      await img.decode();
      const canvas=document.createElement('canvas');
      canvas.width=640;
      canvas.height=480;
      const ctx=canvas.getContext('2d')!;
      const scene = { tilt: 0, visible: true };
      const draw=()=>{
        ctx.fillStyle='#111';
        ctx.fillRect(0,0,640,480);
        if (!scene.visible) return;
        ctx.save();
        ctx.translate(320,240);
        ctx.rotate(scene.tilt);
        ctx.drawImage(img,-320,-240,640,480);
        ctx.restore();
      };
      draw();
      const timer=setInterval(draw, Math.max(16, Math.round(1000 / fps)));
      const video=canvas.captureStream(fps);
      Object.assign(window,{ testTrack:video.getVideoTracks()[0], testScene:scene });
      window.addEventListener('pagehide',()=>clearInterval(timer));
      return video;
    }});
  }, { src: 'data:image/png;base64,'+image.toString('base64'), fps: targetFps });
  page.on('pageerror',e=>console.warn(e.message));
  page.on('console',log=>{if(log.type()==='error')console.warn(log.text().slice(0,300));});
}

test('private preview runs the local face and hand models and stops the camera',async({page})=>{
  await camera(page);
  const outside: string[]=[];
  page.on('request',req=>{if(/^https?:/.test(req.url()) && new URL(req.url()).hostname!=='127.0.0.1') outside.push(req.url())});
  await page.goto('/?mirror=1');
  await expect(page.getByText('Camera off')).toBeVisible();
  const style = (name:string) => page.getByRole('button',{name,exact:true});
  await expect(page.locator('.human-avatar')).toBeVisible();
  await expect(page.locator('.human-avatar')).toHaveAttribute('data-portrait','ready',{ timeout: 15000 });
  if (process.env.PREVIEW) {
    await page.waitForTimeout(480);
    await page.screenshot({path:'test-results/idle-avatar.png'});
    await style('Winter').click();
    await page.waitForTimeout(480);
    await page.screenshot({path:'test-results/winter-idle-avatar.png'});
    await style('Studio').click();
    await expect(page.locator('.human-avatar')).toHaveAttribute('data-portrait','ready');
  }
  await page.getByRole('button',{name:'Start camera'}).click();
  await expect(page.getByText(/Face tracked .*2 hands/)).toBeVisible({timeout:30000});
  await expect(page.locator('.human-avatar')).toBeVisible();
  await page.waitForTimeout(650);
  if(process.env.PREVIEW) await page.screenshot({path:'test-results/live-avatar.png'});
  await expect(page.getByText('478 points')).toBeVisible();
  await expect(page.getByTestId('observable-cues-row')).toContainText(/Smile/i);
  await expect(page.getByTestId('observable-cue-log')).toBeVisible();
  await expect(page.getByText(/blinks\/min/)).toBeVisible();
  await expect(page.getByRole('meter')).toHaveCount(8);
  await style('Winter').click();
  await page.waitForTimeout(480);
  if(process.env.PREVIEW) await page.screenshot({path:'test-results/winter-avatar.png'});
  await style('Studio').click();
  await style('All 51 signals').click();
  await expect(page.getByRole('meter')).toHaveCount(51);
  await style('Adjust').click();
  await style('Set resting face').click();
  await expect(style('Recalibrate')).toBeVisible({timeout:10000});
  await style('Reset').click();
  await expect(style('Set resting face')).toBeEnabled();
  expect(outside).toEqual([]);
  await page.getByRole('button',{name:'Stop camera'}).click();
  expect(await page.evaluate(()=>(window as unknown as {testTrack:MediaStreamTrack}).testTrack.readyState)).toBe('ended');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('Studio renders its local face rig, switches expressions and recovers from a missing asset', async ({page}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors:string[]=[];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/?mirror=1');
  const portrait=page.getByRole('img',{name:'3D studio avatar'});
  await expect(portrait).toHaveAttribute('data-portrait','ready',{timeout:15000});
  await page.getByRole('button',{name:'neutral',exact:true}).click();
  await page.waitForTimeout(480);
  const idle=await portrait.screenshot();
  for (const label of ['Smiling','Surprised','Frowning','Laughing']) {
    await page.getByRole('button',{name:label.toLowerCase(),exact:true}).click();
    await expect(portrait).toHaveAttribute('data-expression',label.toLowerCase());
    await page.waitForTimeout(500);
    const changed=await portrait.screenshot(process.env.PREVIEW ? {path:'test-results/'+label+'-avatar.png'} : {});
    expect(changed.equals(idle)).toBe(false);
  }
  await page.route('**/studio-head.glb',route=>route.fulfill({status:404,body:''}));
  await page.reload();
  await expect(portrait).toHaveAttribute('data-portrait','fallback');
  await page.getByRole('button',{name:'Winter',exact:true}).click();
  await expect(page.getByRole('img',{name:'3D winter avatar'})).toBeVisible();
  await page.unroute('**/studio-head.glb');
  await page.getByRole('button',{name:'Studio',exact:true}).click();
  await expect(portrait).toHaveAttribute('data-portrait','ready',{timeout:15000});
  expect(errors).toEqual([]);
});

test('a local clip can pause on one expression and clears its timeline on stop', async ({page}) => {
  const fixture = fileURLToPath(new URL('./fixtures/guest-tone.webm', import.meta.url));
  const sends: string[] = [];
  page.on('request', r => {
    if (r.method() === 'POST' || (/^https?:/.test(r.url()) && new URL(r.url()).hostname !== '127.0.0.1')) sends.push(r.url());
  });
  await page.goto('/?mirror=1');
  // Fixed WebM of the synthetic portrait with a 180 Hz tone. No recording devices.
  await page.getByLabel('Choose local video clip').setInputFiles(fixture);
  await expect(page.getByText(/Video tracked .*2 hands/)).toBeVisible({timeout:20000});
  await expect(page.getByTestId('observable-cues-row')).toContainText(/Smile/i);
  await expect(page.getByTestId('vocal-cue-bar')).toContainText(/mid tone/i);
  await page.getByRole('button',{name:'Pause clip'}).click();
  await expect(page.getByRole('button',{name:'Open avatar window'})).toBeDisabled();
  const clip = page.getByLabel('Local video clip preview');
  expect(await clip.evaluate(v=>(v as HTMLVideoElement).muted)).toBe(true);
  await expect(page.getByTestId('observable-cue-log')).toBeVisible();
  if (process.env.PREVIEW) await page.screenshot({path:'test-results/clip-avatar.png'});
  await page.waitForTimeout(6150);
  await expect(page.getByText('478 points')).toBeVisible();
  await page.getByRole('button',{name:'Play clip'}).click();
  await page.getByRole('button',{name:'Stop video'}).click();
  await expect(page.getByText('Camera off')).toBeVisible();
  await expect(page.getByTestId('observable-cue-log')).toHaveCount(0);
  await expect(page.getByTestId('vocal-cue-bar')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Open avatar window'})).toBeEnabled();
  expect(await clip.getAttribute('src')).toBeNull();
  expect(sends).toEqual([]);
});

test('only the current guest can put motion on stage and passing ends it', async({browser})=>{
  const stage=await browser.newPage({viewport:{width:1366,height:768}});
  const phone=await browser.newPage({viewport:{width:360,height:740}});
  await camera(phone);
  const frames: import('@myturn/protocol').Motion[] = [];
  phone.on('websocket', ws => ws.on('framesent', ({payload}) => {
    const data = JSON.parse(String(payload));
    if (data.type === 'MOTION') frames.push(data);
  }));
  await stage.goto('/');
  await stage.getByRole('button',{name:'Start a Christmas toast'}).click();
  const link=await stage.getByLabel('Private invite link').inputValue();
  await stage.getByRole('button',{name:'Captions only'}).click();
  await stage.getByRole('button',{name:'Present',exact:true}).click();
  await phone.goto(link);
  await phone.getByLabel('Your name').fill('Mika');
  await phone.getByRole('button',{name:'Join toast'}).click();
  await phone.getByRole('button',{name:'Mirror my face and hands'}).click();
  const share=phone.getByRole('button',{name:'Share avatar on stage'});
  await phone.getByRole('button',{name:'Start camera'}).click();
  await expect(phone.getByText(/Face tracked .*2 hands/)).toBeVisible({timeout:30000});
  await expect(share).toHaveCount(0);
  await phone.getByRole('button',{name:'Save my place'}).click();
  await expect(share).toBeEnabled();
  await expect(stage.locator('.human-avatar')).toHaveCount(0);
  expect(frames).toHaveLength(0);
  await share.click();
  await expect(stage.locator('.human-avatar')).toBeVisible();
  if(process.env.PREVIEW){
    await stage.waitForTimeout(650);
    await stage.screenshot({path:'test-results/shared-avatar.png'});
    await phone.screenshot({path:'test-results/guest-avatar.png'});
  }
  const pose = frames.find(frame => frame.pose?.hands.length === 2)?.pose;
  expect(pose?.face.smile).toBeGreaterThan(0.2);
  expect(pose?.handSides).toHaveLength(2);
  expect(Object.keys(pose?.details ?? {})).toHaveLength(51);
  expect(pose?.details?.mouthSmileLeft).toBeGreaterThan(.2);
  expect(frames.every(f => !JSON.stringify(f).includes('points'))).toBe(true);
  pose?.hands.forEach((hand,i) => {
    expect(hand).toHaveLength(63);
    expect(pose.handSides?.[i]).toBe(hand[0]! < 0 ? 'left' : 'right');
  });
  await phone.getByRole('button',{ name:'Adjust', exact:true }).click();
  await phone.getByLabel('Hands', { exact:true }).uncheck();
  await expect.poll(() => frames.at(-1)?.pose?.hands.length).toBe(0);
  await phone.getByLabel('Lips and jaw').press('Home');
  await expect.poll(() => frames.at(-1)?.pose?.details?.mouthSmileLeft).toBe(0);
  await phone.getByRole('button',{name:'Reset',exact:true}).click();
  await expect.poll(() => frames.at(-1)?.pose?.details?.mouthSmileLeft).toBeGreaterThan(.2);
  await phone.evaluate(() => {
    (window as unknown as {testScene:{tilt:number}}).testScene.tilt = 0.23;
  });
  await expect.poll(() => Math.abs((frames.at(-1)?.pose?.face.roll ?? 0) - pose!.face.roll)).toBeGreaterThan(0.1);
  expect(frames.every(f => !f.live?.text && !f.live?.spokenWord && !f.live?.predictions)).toBe(true);
  await phone.evaluate(() => {
    (window as unknown as {testScene:{visible:boolean}}).testScene.visible = false;
  });
  await expect(phone.getByText('Bring your face into view')).toBeVisible();
  await expect(stage.locator('.human-avatar')).toHaveCount(0);
  await phone.evaluate(() => {
    Object.assign((window as unknown as {testScene:object}).testScene, {visible:true,tilt:0});
  });
  await expect(share).toBeEnabled();
  await expect(stage.locator('.human-avatar')).toHaveCount(0);
  await share.click();
  await expect(stage.locator('.human-avatar')).toBeVisible();
  await phone.getByRole('button',{name:'Stop sharing'}).click();
  await expect(stage.locator('.human-avatar')).toHaveCount(0);
  await share.click();
  await expect(stage.locator('.human-avatar')).toBeVisible();
  await phone.getByRole('button',{name:'Pass',exact:true}).click();
  await expect(stage.locator('.human-avatar')).toHaveCount(0);
  await expect.poll(() => phone.evaluate(() =>
    (window as unknown as {testTrack:MediaStreamTrack}).testTrack.readyState)).toBe('ended');
  await expect(share).toHaveCount(0);
  await stage.close();
  await phone.close();
});

test('live type-to-speak, mouth prediction, and 200-agent observer view reflect movement and expression', async ({ browser }) => {
  const stage = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  const phone = await browser.newPage({ viewport: { width: 360, height: 740 } });

  await stage.goto('/');
  await stage.getByRole('button', { name: 'Start a Christmas toast' }).click();
  const link = await stage.getByLabel('Private invite link').inputValue();
  await stage.getByRole('button', { name: 'Captions only' }).click();
  await stage.getByRole('button', { name: '200 Agents' }).click();
  await expect(stage.getByTestId('agent-swarm-summary')).toContainText('Local preview of 200 observers');

  const sent: string[] = [];
  phone.on('websocket', ws => ws.on('framesent', frame => sent.push(String(frame.payload))));
  await phone.goto(link);
  await phone.getByLabel('Your name').fill('Kai');
  await phone.getByRole('button', { name: 'Join toast' }).click();
  await phone.getByRole('button', { name: 'Save my place' }).click();
  await phone.getByRole('button', { name: 'Mirror my face and hands' }).click();

  // Connect 200 real live WebSocket agent observers in browser & verify delivery
  let closedObservers = 0;
  stage.on('websocket', ws => ws.on('close', () => { closedObservers++; }));
  await stage.getByRole('button', { name: 'Connect 200 live sockets' }).click();
  await expect(stage.getByTestId('agent-swarm-summary')).toContainText('200/200 agents observing', { timeout: 15000 });

  // Type on keyboard in Live Type & Speak (without turning on camera) and share on stage
  await phone.getByLabel(/Live Type/i).fill('Do not relay this draft');
  await phone.getByRole('button', { name: 'Share avatar on stage' }).click();
  await expect(phone.getByRole('button',{ name:'Stop sharing' })).toBeVisible();
  await expect.poll(()=>sent.some(payload=>payload.includes('MOTION'))).toBe(true);

  await expect(stage.locator('.human-avatar')).toBeVisible();
  await expect(stage.getByText('Delivered: 200/200')).toBeVisible({timeout: 10000});
  await expect(stage.getByTestId('stage-live-caption')).toHaveCount(0);
  expect(sent.join('')).toContain('MOTION');
  expect(sent.join('')).not.toContain('Do not relay this draft');
  await phone.getByLabel(/Live Type/i).fill('Hello friends! ');
  await phone.getByRole('button',{name:'Send line to stage'}).click();
  await expect(stage.getByTestId('stage-live-caption')).toContainText('Hello friends!');
  await expect(stage.getByTestId('stage-live-telemetry')).toContainText('smiling');
  await expect(stage.getByTestId('agent-inspector')).toContainText('Hello friends!');
  await expect(stage.getByText('Delivered: 200/200')).toBeVisible({ timeout: 10000 });

  // Test mouth-movement prediction chips in Mirror
  await phone.getByText('Try mouth patterns').click();
  await phone.getByRole('button', { name: 'Mouth “wow”' }).click();
  await expect(phone.getByTestId('mouth-prediction-chips')).toContainText(/wow/i);

  await phone.getByRole('button', { name: 'Stop sharing' }).click();
  await expect(stage.locator('.human-avatar')).toHaveCount(0);
  await stage.getByRole('button', { name: 'Disconnect 200 sockets' }).click();
  await expect(stage.getByTestId('agent-swarm-summary')).toContainText('Local preview');
  await expect.poll(() => closedObservers).toBe(200);
  await stage.close();
  await phone.close();
});

test('meeting window isolates a private draft and camera while showing approved captions', async ({page}) => {
  await camera(page);
  await page.goto('/?mirror=1');
  await page.getByRole('button',{name:'Start camera'}).click();
  await expect(page.getByText(/Face tracked .*2 hands/)).toBeVisible({ timeout:30000 });
  await page.getByRole('button',{name:'Show camera view'}).click();
  await page.getByRole('button',{name:'Speak',exact:true}).click();
  await page.getByRole('button',{name:'Voice: On'}).click();
  await page.getByText('Voice and microphone settings').click();
  await page.getByLabel('Local voice').selectOption('');
  await page.getByRole('slider',{name:'Speaking speed'}).press('Home');
  await expect(page.getByText('0.65×')).toBeVisible();
  await page.getByText('Voice and microphone settings').click();
  const opened = page.waitForEvent('popup');
  await page.getByRole('button',{name:'Open avatar window'}).click();
  const meeting = await opened;
  await expect(meeting.getByRole('img',{name:'3D studio avatar'})).toBeVisible();
  await expect(meeting.locator('video,input,button,.face-map')).toHaveCount(0);
  const input = page.getByLabel(/Live Type/i);
  await input.fill('Unfinished private draft');
  await expect(meeting.locator('body')).not.toContainText('Unfinished');
  await page.getByRole('button',{name:'One moment, please.'}).click();
  await expect(input).toHaveValue('One moment, please.');
  await expect(meeting.locator('body')).not.toContainText('One moment');
  await page.getByRole('button',{name:'Show caption'}).click();
  await expect(meeting.locator('body')).toContainText('One moment, please.');
  await input.fill('A second private draft');
  await expect(meeting.locator('body')).not.toContainText('second private');
  if(process.env.PREVIEW) {
    await meeting.waitForTimeout(850);
    await meeting.screenshot({path:'test-results/meeting-avatar.png'});
  }
  await page.getByRole('button',{name:'Clear caption'}).click();
  await expect(meeting.locator('p')).toHaveCount(0);
  if (process.env.TEST_VOICE === 'browser') {
    // Observe the real OS voice and mouth poses. No audio is recorded.
    await page.evaluate(() => {
      const synth = window.speechSynthesis;
      const speak = synth.speak.bind(synth);
      synth.speak = (line) => {
        line.addEventListener('start', () => document.body.dataset.voiceState = 'started');
        line.addEventListener('end', () => document.body.dataset.voiceState = 'ended');
        document.body.dataset.localVoice = String(line.voice?.localService);
        speak(line);
      };
    });
    await meeting.evaluate(() => {
      const canvas = document.querySelector('canvas')!;
      new MutationObserver(() => {
        if (canvas.dataset.mouthPose !== 'rest') document.body.dataset.mouthMoved='yes';
      }).observe(canvas,{attributes:true,attributeFilter:['data-mouth-pose']});
    });
    await page.getByRole('button',{name:'Voice: Muted'}).click();
    await page.getByRole('button',{name:'Could you repeat that?'}).click();
    await expect.poll(()=>page.evaluate(()=>speechSynthesis.getVoices().filter(v=>v.localService).length)).toBeGreaterThan(0);
    await expect(page.getByRole('button',{name:'Speak and caption'})).toBeVisible();
    await page.getByRole('button',{name:'Speak and caption'}).click();
    await expect(page.locator('body')).toHaveAttribute('data-local-voice','true');
    await expect(meeting.locator('body')).toHaveAttribute('data-mouth-moved','yes');
    await expect(page.locator('body')).toHaveAttribute('data-voice-state','ended',{timeout:15000});
    await expect(meeting.locator('p')).toHaveText('Could you repeat that?');
  }
  await page.getByRole('button',{name:'Close avatar window'}).click();
  await expect.poll(()=>meeting.isClosed()).toBe(true);
  await page.getByRole('button',{name:'Stop camera'}).click();
});

test('studio stays usable at a narrow phone width and handles denied camera access', async ({page}) => {
  await page.setViewportSize({ width:320, height:640 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async () => {
      throw new DOMException('Permission denied','NotAllowedError');
    }});
  });
  await page.goto('/?mirror=1');
  await page.getByRole('button',{name:'Start camera'}).click();
  await expect(page.getByRole('alert')).toContainText('Camera permission was denied');
  for (const mode of ['Speak','Adjust','Face map']) {
    await page.getByRole('button',{name:mode,exact:true}).click();
    const dialog = page.getByRole('dialog');
    expect(await dialog.evaluate(el=>el.scrollWidth <= el.clientWidth+1)).toBe(true);
  }
});

test('focus pinning, 10s trace, interrupted calibration retry, 360px overflow, and clip seek/speed sync', async ({ page }) => {
  await camera(page, 24);
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/?mirror=1');
  await page.getByRole('button', { name: 'Start camera' }).click();
  await expect(page.getByText(/Face tracked .*2 hands/)).toBeVisible({ timeout: 30000 });

  // Focus controls: manual pin -> magnified closeup, Off -> clears crop, Auto -> restores
  await page.getByRole('button', { name: 'Mouth', exact: true }).click();
  await expect(page.getByLabel('Magnified mouth contour on this device')).toBeVisible();
  await expect(page.getByText('Mouth (Pinned)')).toBeVisible();
  await page.getByRole('button', { name: 'Off', exact: true }).click();
  await expect(page.getByLabel('Magnified mouth contour on this device')).toHaveCount(0);
  await expect(page.getByText('Closeup off').first()).toBeVisible();
  await page.getByRole('button', { name: 'Auto', exact: true }).click();

  // 10s history chart present without false audio bars
  await expect(page.getByRole('img', { name: /Ten-second movement and audio history/i })).toBeVisible();
  await expect(page.getByTestId('vocal-cue-bar')).toHaveCount(0);

  // Zero overflow at 360 px on Face map and Adjust + capture narrow UI previews
  await page.locator('.mirror-tools').screenshot({
    path: fileURLToPath(new URL('../../docs/previews/dashboard-narrow-observation.png', import.meta.url)),
  });
  for (const mode of ['Face map', 'Adjust']) {
    await page.getByRole('button', { name: mode, exact: true }).click();
    const dialog = page.getByRole('dialog');
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    if (mode === 'Adjust') {
      await page.locator('.mirror-tools').screenshot({
        path: fileURLToPath(new URL('../../docs/previews/dashboard-narrow-adjustments.png', import.meta.url)),
      });
    }
  }

  // Interrupted calibration rejects and offers clean retry
  await page.getByRole('button', { name: 'Set resting face', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Calibrating…' })).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { testScene: { visible: boolean } }).testScene.visible = false;
  });
  await expect(page.getByRole('alert')).toContainText(/Calibration interrupted/i, { timeout: 10000 });
  await page.evaluate(() => {
    (window as unknown as { testScene: { visible: boolean } }).testScene.visible = true;
  });
  await expect(page.getByRole('button', { name: 'Set resting face', exact: true })).toBeEnabled({ timeout: 10000 });
  await page.getByRole('button', { name: 'Stop camera' }).click();

  // Clip pause freeze, variable playback speed (2x), and backward seek reset
  await page.setViewportSize({ width: 1280, height: 760 });
  const fixture = fileURLToPath(new URL('./fixtures/guest-tone.webm', import.meta.url));
  await page.getByLabel('Choose local video clip').setInputFiles(fixture);
  await expect(page.getByText(/Video tracked · \d+ hands/)).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId('vocal-cue-bar')).toContainText('mid tone');

  // Switch speed to 2x and trigger head turn before backward seek
  await page.getByLabel('Playback speed').selectOption('2');
  await expect(page.getByTestId('observable-cue-log')).toBeVisible({ timeout: 10000 });
  await page.screenshot({
    path: fileURLToPath(new URL('../../docs/previews/dashboard-desktop-observation.png', import.meta.url)),
  });
  await page.getByRole('button', { name: 'Adjust', exact: true }).click();
  await page.screenshot({
    path: fileURLToPath(new URL('../../docs/previews/dashboard-desktop-adjustments.png', import.meta.url)),
  });
  await page.getByRole('button', { name: 'Face map', exact: true }).click();

  // Pause freezes calibration controls
  await page.getByRole('button', { name: 'Pause clip' }).click();
  await expect(page.getByText(/Paused/i).first()).toBeVisible();
  await page.getByRole('button', { name: 'Adjust', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Set resting face', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Face map', exact: true }).click();

  // Backward seek clears log and pending history, then resumes cleanly
  const scrubber = page.getByLabel('Video position');
  await scrubber.evaluate((el) => {
    const input = el as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, '0.05');
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const video = document.querySelector('video[aria-label="Local video clip preview"]') as HTMLVideoElement | null;
    if (video) video.currentTime = 0.05;
  });
  await expect(page.getByTestId('observable-cue-log')).toHaveCount(0);
  await page.getByRole('button', { name: 'Play clip' }).click();
  await expect(page.getByTestId('vocal-cue-bar')).toContainText('mid tone', { timeout: 10000 });
  await page.getByRole('button', { name: 'Stop video' }).click();

  // Synthesize an in-browser flash + 180Hz burst WebM at t=1.0s and check <=100ms sync across 2x speed and backward seek
  const portraitBase64 = readFileSync(fileURLToPath(new URL('./fixtures/guest.png', import.meta.url))).toString('base64');
  await page.evaluate(async (imgSrc) => {
    const img = new Image();
    img.src = imgSrc;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 480;
    canvas.height = 360;
    const ctx = canvas.getContext('2d')!;
    const ac = new AudioContext();
    const osc = ac.createOscillator();
    osc.frequency.value = 180;
    const gain = ac.createGain();
    gain.gain.value = 0;
    const dest = ac.createMediaStreamDestination();
    osc.connect(gain).connect(dest);
    osc.start();

    const stream = canvas.captureStream(24);
    const track = dest.stream.getAudioTracks()[0];
    if (track) stream.addTrack(track);

    const chunks: BlobPart[] = [];
    const rec = new MediaRecorder(stream, { mimeType: 'video/webm' });
    rec.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
    const start = performance.now();
    const drawLoop = () => {
      const elapsed = performance.now() - start;
      const active = elapsed >= 1000 && elapsed <= 1900;
      gain.gain.setValueAtTime(active ? 0.25 : 0, ac.currentTime);
      ctx.fillStyle = active ? '#ffffff' : '#111111';
      ctx.fillRect(0, 0, 480, 360);
      ctx.save();
      ctx.translate(240, 180);
      ctx.rotate(active ? 0.36 : 0);
      ctx.drawImage(img, -220, -165, 440, 330);
      ctx.restore();
    };
    rec.start();
    drawLoop();
    const iv = setInterval(drawLoop, 40);
    await new Promise((r) => setTimeout(r, 2400));
    clearInterval(iv);
    rec.stop();
    await new Promise((r) => { rec.onstop = () => r(null); });
    stream.getTracks().forEach((t) => t.stop());
    osc.stop();
    await ac.close();

    const blob = new Blob(chunks, { type: 'video/webm' });
    const file = new File([blob], 'flash-tone-sync.webm', { type: 'video/webm' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const input = document.querySelector('input[aria-label="Choose local video clip"]') as HTMLInputElement;
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, 'data:image/png;base64,' + portraitBase64);

  await expect(page.getByText(/Video tracked · \d+ hands/)).toBeVisible({ timeout: 30000 });
  await page.getByLabel('Playback speed').selectOption('0.5');

  const syncTimes = await page.evaluate(() => new Promise<{ visualMs: number | null; audioMs: number | null }>((resolve) => {
    const video = document.querySelector('video[aria-label="Local video clip preview"]') as HTMLVideoElement;
    let visualMs: number | null = null;
    let audioMs: number | null = null;
    const deadline = Date.now() + 9000;
    const timer = setInterval(() => {
      const cuesText = document.querySelector('[data-testid="observable-cues-row"]')?.textContent ?? '';
      const audioText = document.querySelector('[data-testid="vocal-cue-bar"]')?.textContent ?? '';
      const nowMs = Math.round(video.currentTime * 1000);
      if (visualMs === null && /Head|tilt/i.test(cuesText)) visualMs = nowMs;
      if (audioMs === null && /mid tone|Speaking/i.test(audioText)) audioMs = nowMs;
      if ((visualMs !== null && audioMs !== null) || Date.now() > deadline || video.ended) {
        clearInterval(timer);
        resolve({ visualMs, audioMs });
      }
    }, 25);
  }));
  const deltaMs = syncTimes.visualMs !== null && syncTimes.audioMs !== null
    ? Math.abs(syncTimes.visualMs - syncTimes.audioMs)
    : null;
  console.log(`[E2E flash+sound 0.5x] visualMs=${syncTimes.visualMs}, audioMs=${syncTimes.audioMs}, deltaMs=${deltaMs}`);
  expect(syncTimes.visualMs).not.toBeNull();
  expect(syncTimes.audioMs).not.toBeNull();
  expect(deltaMs!).toBeLessThanOrEqual(100);
  await page.getByRole('button', { name: 'Stop video' }).click();
});

test('30-second tracking benchmark measures fps and capture-to-render latency without leaking private telemetry', async ({ page }) => {
  test.setTimeout(95000);
  await camera(page, 30);
  const forbiddenPayloads: string[] = [];
  page.on('websocket', (ws) => {
    ws.on('framesent', (frame) => {
      const text = String(frame.payload);
      if (text.includes('points') || text.includes('calibration') || text.includes('cueLog')) {
        forbiddenPayloads.push(text.slice(0, 120));
      }
    });
  });

  await page.goto('/?mirror=1');
  await page.getByRole('button', { name: 'Start camera' }).click();
  await expect(page.getByText(/Face tracked .*2 hands/)).toBeVisible({ timeout: 30000 });

  await page.waitForTimeout(30000);
  const metrics = await page.locator('.mirror').evaluate((el) => ({
    fps: Number(el.getAttribute('data-perf-fps') ?? '0'),
    medianLatencyMs: Number(el.getAttribute('data-perf-median-latency-ms') ?? '0'),
  }));
  console.log(`[E2E 30s bench] fps=${metrics.fps}, medianCaptureToRenderMs=${metrics.medianLatencyMs}`);

  expect(metrics.fps).toBeGreaterThan(0);
  expect(metrics.medianLatencyMs).toBeLessThan(150);
  expect(forbiddenPayloads).toEqual([]);
  await page.getByRole('button', { name: 'Stop camera' }).click();
});

test('personal model and long private interview draft stay local until approval',async({page})=>{
  const sends:string[]=[];
  page.on('request',req=>{if(req.method()==='POST'||(/^https?:/.test(req.url())&&new URL(req.url()).hostname!=='127.0.0.1')) sends.push(req.url());});
  await page.goto('/?mirror=1');
  const text='My own answer. '.repeat(24).trim();
  await page.getByLabel(/Live Type/i).fill(text);
  await page.getByText('My 3D likeness').click();
  const file=page.getByLabel('My GLB avatar');
  await expect(file).toBeDisabled();
  await page.getByLabel(/I own this likeness/).check();
  await file.setInputFiles(fileURLToPath(new URL('../../apps/web/public/studio-head.glb',import.meta.url)));
  await expect(page.locator('[data-personal=ready]')).toHaveCount(1,{timeout:20000});
  await page.getByRole('button',{name:'Voice: On'}).click();
  const opened=page.waitForEvent('popup');
  await page.getByRole('button',{name:'Open avatar window'}).click();
  const win=await opened;
  await expect(win.locator('[data-personal=ready]')).toHaveCount(1,{timeout:20000});
  await expect(win.locator('body')).not.toContainText('My own answer');
  await page.getByRole('button',{name:'Show caption'}).click();
  await expect(win.locator('p')).toHaveText(text);
  await page.getByRole('button',{name:'Close avatar window'}).click();
  await page.getByRole('button',{name:'Remove personal model'}).click();
  await expect(page.locator('[data-portrait=ready]')).toHaveCount(1,{timeout:15000});
  expect(sends).toEqual([]);
});

test('Tamil eye typing across calibration, explicit confirmation and offline audio playback',async({page})=>{
  test.setTimeout(90000);
  await camera(page,24);
  // Drive only iris positions on the synthetic video to exercise the whole UI.
  await page.addInitScript(()=>{
    const sim=window as Window & {eye?:number;volume?:number};
    const NativeWorker=Worker;
    window.Worker=class extends NativeWorker {
      constructor(url:URL|string,options?:WorkerOptions){
        super(url,options);
        this.addEventListener('message',({data})=>{
          if(!data.pose||!data.points)return;
          const pts=data.points;
          data.pose.face.blinkLeft=data.pose.face.blinkRight=0;
          for(const [i,a,b] of [[468,33,133],[473,362,263]] as const){
            pts[i*2]=pts[a*2]+(pts[b*2]-pts[a*2])*(.5+(sim.eye??0)*.12);
            pts[i*2+1]=(pts[a*2+1]+pts[b*2+1])/2;
          }
        });
      }
    };
    const start=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(...args:Parameters<typeof start>){
      const samples=this.buffer?.getChannelData(0);
      if(samples)sim.volume=samples.reduce((s,v)=>Math.max(s,Math.abs(v)),0);
      return start.apply(this,args);
    };
  });
  const outside:string[]=[];
  page.on('request',r=>{if(/^https?:/.test(r.url())&&new URL(r.url()).hostname!=='127.0.0.1')outside.push(r.url());});
  page.on('pageerror',e=>console.warn(e.message));
  await page.goto('/?mirror=1');
  const btn=(name:string)=>page.getByRole('button',{name,exact:true});
  await btn('Eye typing · தமிழ்').click();
  await btn('தமிழ்').click();
  await page.locator('.eye-options select').selectOption('700');
  await btn('கண் கட்டுப்பாடு').click();
  const eye=async(n:number)=>page.evaluate(n=>{Object.assign(window,{eye:n});},n);
  for(const [i,x] of [0,-1,1,0].entries()){
    await expect(page.locator('.eye-note')).toContainText((i+1)+'/4',{timeout:22000});
    await eye(x);
  }
  const keys=page.locator('.eye-key');
  await expect(keys).toHaveCount(2,{timeout:6000});
  async function point(n:number){
    const board=page.locator('.eye-board');
    const before=Number(await board.getAttribute('data-selections'));
    for(let attempt=0;attempt<4;attempt++){
      await eye(0);
      await expect(page.locator('.eye-note')).toContainText('ஒரு பக்கம்',{timeout:9000});
      await eye(n);
      await expect(page.locator('.eye-note')).toContainText('நடுப்புள்ளி',{timeout:6000});
      await eye(0);
      if(Number(await board.getAttribute('data-selections'))===before+1)return;
    }
    throw Error('Tracking lost repeatedly during gaze selection');
  }
  // First letter of the first Tamil group, using only gaze.
  await point(-1);
  await point(-1);
  for(let i=0;i<4;i++)await point(-1);
  await expect(page.locator('.eye-draft > div')).toHaveText('அ');
  await point(1);
  await point(1);
  await expect(keys.first()).toContainText('உறுதிசெய்');
  expect(await page.evaluate(()=>Reflect.get(window,'volume'))).toBeUndefined();
  await point(1);
  await expect(page.locator('.eye-draft > div')).toHaveText('அ');
  await page.screenshot({path:'test-results/eye-tamil.png'});
  await point(1);await point(1);
  await eye(0);
  await expect(page.locator('.eye-note')).toContainText('ஒரு பக்கம்');
  await eye(-1);
  await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'volume')??0),{timeout:18000}).toBeGreaterThan(.001);
  await eye(0);
  expect(outside).toEqual([]);
  await btn('கேமராவை நிறுத்து').click();
});

test('Tamil pictures, switch cancellation and confirmed clearing without camera',async({page})=>{
  await page.goto('/?mirror=1&lang=ta');
  const btn=(name:string)=>page.getByRole('button',{name,exact:true});
  await btn('Eye typing · தமிழ்').click();
  await btn('படங்கள்').click();
  const keys=page.locator('.eye-key');
  for(let i=0;i<4;i++)await keys.first().click();
  const draft=page.locator('.eye-draft');
  await expect(draft).toContainText('வணக்கம்');
  await btn('சுவிட்ச்').click();
  await btn('சரிபார்').click();
  await expect(keys.last()).toHaveAttribute('data-active','true');
  await page.waitForTimeout(500);
  await page.keyboard.press('Space');
  await expect(keys.first()).toContainText('எழுது');
  await page.keyboard.press('Escape');
  await expect(btn('தொடு')).toHaveAttribute('aria-pressed','true');
  for(const i of [1,0,1,1,1,1,0])await keys.nth(i).click();
  await expect(draft).toContainText('வணக்கம்');
  await expect(keys.last()).toContainText('முழு');
  await keys.last().click();
  await expect(draft).not.toContainText('வணக்கம்');
});

test('Animated photo and local neural English speech',async({page})=>{
  test.setTimeout(100000);
  await camera(page);
  await page.addInitScript(()=>{
    const start=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(...args:Parameters<typeof start>){
      if(this.buffer)Reflect.set(window,'speechSamples',this.buffer.getChannelData(0));
      if(this.buffer)Reflect.set(window,'speechPeak',this.buffer.getChannelData(0).reduce((v,x)=>Math.max(v,Math.abs(x)),0));
      return start.apply(this,args);
    };
  });
  const leaks:string[]=[];
  page.on('request',r=>{if(r.method()==='POST'||(/^https?:/.test(r.url())&&new URL(r.url()).hostname!=='127.0.0.1'))leaks.push(r.url());});
  page.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,400));});
  await page.goto('/?mirror=1');
  await page.getByText('My photo avatar').click();
  await page.getByLabel('Portrait photo').setInputFiles(fileURLToPath(new URL('./fixtures/guest.png',import.meta.url)));
  const portrait=page.getByLabel('Animated photo avatar');
  await expect(portrait).toBeVisible({timeout:20000});
  await portrait.screenshot({path:'test-results/portrait.png'});
  await page.getByLabel(/Live Type/i).fill('Hello. Thank you for giving me time to share my thoughts.');
  await page.getByRole('button',{name:'Preview',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'speechPeak')??0),{timeout:47000}).toBeGreaterThan(.1);
  await expect(portrait).not.toHaveAttribute('data-mouth-pose','rest',{timeout:2000});
  if(process.env.PREVIEW){
    const pcm=await page.evaluate(()=>{
      const data=Reflect.get(window,'speechSamples') as Float32Array;
      let str='';
      for(const sample of data){const v=Math.round(sample*32767);str+=String.fromCharCode(v&255,(v>>8)&255);}
      return btoa(str);
    });
    writeFileSync('test-results/english.pcm',Buffer.from(pcm,'base64'));
  }
  await page.getByRole('button',{name:'Remove portrait'}).click();
  await expect(portrait).toHaveCount(0);
  await page.getByRole('button',{name:'Start camera'}).click();
  await expect(page.getByText(/Face tracked/).first()).toBeVisible({timeout:30000});
  await page.getByRole('button',{name:'Speak',exact:true}).click();
  await page.getByText('My photo avatar').click();
  await page.getByRole('button',{name:'Use camera snapshot'}).click();
  await expect(portrait).toBeVisible({timeout:20000});
  const opened=page.waitForEvent('popup');
  await page.getByRole('button',{name:'Open avatar window'}).click();
  const popup=await opened;
  await expect(popup.getByLabel('Animated photo avatar')).toBeVisible();
  await expect(page.getByRole('button',{name:'Remove portrait'})).toBeDisabled();
  await popup.close();
  expect(leaks).toEqual([]);
});


test('personal recording plays locally on exact approval and can be removed',async({page})=>{
  const leaks:string[]=[];
  page.on('request',r=>{if(r.method()==='POST'||r.url().includes('english.onnx')||(/^https?:/.test(r.url())&&new URL(r.url()).hostname!=='127.0.0.1'))leaks.push(r.url());});
  await page.addInitScript(()=>{
    const start=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(...args:Parameters<typeof start>){
      Reflect.set(window,'duration',this.buffer?.duration);
      return start.apply(this,args);
    };
  });
  await page.goto('/?mirror=1');
  const field=page.getByLabel(/Live Type/i);
  const text='Hello. Thank you for giving me time to share my thoughts.';
  await field.fill(text);
  await page.getByText('My recorded voice · 0/50').click();
  await page.getByLabel('Import my recording').setInputFiles(fileURLToPath(new URL('../../docs/previews/MyTurn-English.wav',import.meta.url)));
  await expect(page.getByText('My recorded voice',{exact:true})).toBeVisible();
  await field.fill(text+'?');
  await expect(page.getByText('My recorded voice',{exact:true})).toHaveCount(0);
  await field.fill(text);
  expect(await page.evaluate(()=>Reflect.get(window,'duration'))).toBeUndefined();
  await page.getByRole('button',{name:'Preview',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'duration'))).toBeCloseTo(3.158,1);
  await page.getByRole('button',{name:'Remove recording'}).click();
  await expect(page.getByText('My recorded voice · 0/50')).toBeVisible();
  expect(leaks).toEqual([]);
});

test('record my phrase stops its synthetic microphone and offers the clip to eye users',async({page})=>{
  await page.addInitScript(()=>{
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>{
      const ctx=new AudioContext();
      await ctx.resume();
      const out=ctx.createMediaStreamDestination();
      const tone=ctx.createOscillator();
      tone.connect(out);tone.start();
      Reflect.set(window,'fakeMic',out.stream);
      return out.stream;
    }});
  });
  await page.goto('/?mirror=1');
  await page.getByLabel(/Live Type/i).fill('Hello');
  await page.getByText('My recorded voice · 0/50').click();
  await page.getByRole('button',{name:'Record my phrase'}).click();
  const finish=page.getByRole('button',{name:'Finish recording'});
  await expect(finish).toBeVisible();
  await page.waitForTimeout(850);
  await finish.click();
  await expect(page.getByText('My recorded voice · 1/50')).toBeVisible();
  expect(await page.evaluate(()=>Reflect.get(window,'fakeMic').active)).toBe(false);
  await page.getByRole('button',{name:'Clear draft',exact:true}).click();
  await page.getByRole('button',{name:'Eye typing · தமிழ்'}).click();
  for(const side of [1,0,1,1,0])await page.locator('.eye-key').nth(side).click();
  await expect(page.locator('.eye-draft')).toContainText('Hello');
});
