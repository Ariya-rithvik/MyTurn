import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

type Signal = 'neutral' | 'brow' | 'smile';
type Simulation = {
  signal: Signal; frames: number; since: number; baseline?: Uint8Array;
  calibratingAt?: number; phases: number[]; recorders: number; mics: number;
};
const metricsURL = 'http://127.0.0.1:8799/metrics';
const fields = ['browIn', 'browOut', 'smileIn', 'smileOut', 'jawIn', 'jawOut',
  'speechPeak', 'speechMean', 'tracked', 'frames'].sort();

async function installFixture(page: Page) {
  const image = readFileSync(new URL('./fixtures/guest.png', import.meta.url));
  await page.addInitScript(src => {
    const sim: Simulation = { signal: 'neutral', frames: 0, since: performance.now(),
      phases: [0, 0, 0, 0], recorders: 0, mics: 0 };
    Reflect.set(window, 'expressionSimulation', sim);
    const NativeRecorder = window.MediaRecorder;
    window.MediaRecorder = class extends NativeRecorder {
      constructor(stream: MediaStream, options?: MediaRecorderOptions) {
        sim.recorders++;
        super(stream, options);
      }
    };
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: async (constraints: MediaStreamConstraints) => {
        if (constraints.audio) sim.mics++;
        if (!constraints.video || constraints.audio) throw new Error('Only a synthetic camera is available');
        const photo = new Image();
        photo.src = src;
        await photo.decode();
        const canvas = document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 480;
        const ctx = canvas.getContext('2d')!;
        const paint = () => ctx.drawImage(photo, 0, 0, 640, 480);
        paint();
        const stream = canvas.captureStream(20);
        const timer = window.setInterval(() => {
          if (stream.active) paint();
          else clearInterval(timer);
        }, 50);
        return stream;
      },
    });

    // The real worker locates the face in the fixture. Change only its numeric
    // expression signals before the application sees the response.
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(url: URL | string, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener('message', ({ data }) => {
          if (!data.pose?.face || !data.pose?.details || !data.points) return;
          const { face, details } = data.pose;
          for (const group of [face, details, data.signals ?? {}]) {
            for (const key of Object.keys(group)) group[key] = 0;
          }
          // Drive the actual 12-second app clock from the user's calibration click.
          let signal = sim.signal;
          if (sim.calibratingAt !== undefined) {
            const phase = Math.floor(((data.captureAtMs ?? performance.now()) - sim.calibratingAt) / 3000);
            if (phase >= 0 && phase < 4) sim.phases[phase] = sim.phases[phase]! + 1;
            signal = phase === 1 ? 'brow' : phase === 2 ? 'smile' : 'neutral';
          }
          if (signal === 'brow') {
            face.brows = details.browOuterUpLeft = details.browOuterUpRight = .04;
            if (data.signals) data.signals.browUp = .04;
          } else if (signal === 'smile') {
            face.smile = .04;
            details.mouthSmileLeft = details.mouthSmileRight = .032;
            if (data.signals) data.signals.mouthSmile = .032;
          }
          sim.frames++;
        });
      }
    };
  }, 'data:image/png;base64,' + image.toString('base64'));
}

async function measure(page: Page, signal: Signal) {
  await page.evaluate(next => {
    const sim = Reflect.get(window, 'expressionSimulation') as Simulation;
    sim.signal = next;
    sim.frames = 0;
    sim.since = performance.now();
  }, signal);
  await page.waitForFunction(() => {
    const sim = Reflect.get(window, 'expressionSimulation') as Simulation;
    return sim.frames >= 6 && performance.now() - sim.since > 500;
  }, undefined, { timeout: 12_000 });

  // Sample WebGL immediately after the next draw, before the browser clears its
  // drawing buffer. Pixels stay in the test page. Return only region averages.
  return page.locator('canvas[data-neural=ready]').evaluate(async el => {
    const sim = Reflect.get(window, 'expressionSimulation') as Simulation;
    const gl = (el as HTMLCanvasElement).getContext('webgl2')!;
    const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
    const pixels = new Uint8Array(width * height * 4);
    await new Promise<void>(resolve => {
      const draw = gl.drawElements.bind(gl);
      gl.drawElements = (...args: Parameters<typeof draw>) => {
        draw(...args);
        gl.drawElements = draw;
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        resolve();
      };
    });
    const baseline = sim.baseline ??= pixels;
    // Relative regions for the stationary guest.png portrait, in top-down UVs.
    function region(left: number, top: number, right: number, bottom: number) {
      let sum = 0, changed = 0, count = 0;
      for (let y = Math.floor(height * top); y < height * bottom; y++) {
        for (let x = Math.floor(width * left); x < width * right; x++) {
          const i = 4 * ((height - 1 - y) * width + x);
          let delta = 0;
          for (let c = 0; c < 3; c++) delta += Math.abs(pixels[i+c]! - baseline[i+c]!);
          sum += delta / 3;
          if (delta >= 6) changed++;
          count++;
        }
      }
      return { mean: sum / count, changed: changed / count };
    }
    return {
      brow: region(.26, .17, .74, .35),
      mouth: region(.31, .42, .69, .61),
      background: region(.03, .09, .14, .29),
    };
  });
}

test('small trial signals visibly affect their own regions and sharing sends only opt-in numbers', async ({ page }) => {
  test.skip(process.env.MYTURN_NEURAL !== '1', 'Requires local LivePortrait with --ports 5176 5217');
  test.setTimeout(180_000);
  await installFixture(page);
  const packets: Record<string, number>[] = [];
  const unexpected: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && (url.hostname !== '127.0.0.1' ||
        !['5217', '8798', '8799'].includes(url.port))) {
      unexpected.push(url.origin);
      return route.abort();
    }
    if (url.port !== '8799') return route.continue();
    const headers = {
      'Access-Control-Allow-Origin': 'http://127.0.0.1:5217',
      'Access-Control-Allow-Methods': 'OPTIONS, POST',
      'Access-Control-Allow-Headers': 'Content-Type',
    };
    if (request.url() !== metricsURL || !['POST', 'OPTIONS'].includes(request.method())) {
      unexpected.push('Unexpected metrics URL or method');
      return route.abort();
    }
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (!request.headers()['content-type']?.startsWith('application/json')) unexpected.push('Non-JSON payload');
    const body = request.postDataJSON();
    if (!body || Object.keys(body).sort().join(',') !== fields.join(',') ||
        !Object.values(body).every(value => typeof value === 'number' && Number.isFinite(value))) {
      unexpected.push('Unexpected field or nonnumeric metric');
    } else packets.push(body);
    return route.fulfill({ status: 200, headers, json: { ok: true } });
  });

  await page.goto('/?mirror=1&trial=1');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const slider = (name: string) => page.getByRole('slider', { name, exact: true });
  await button('Start camera').click();
  await button('Take photo').click({ timeout: 30_000 });
  await expect(page.locator('canvas[data-neural=ready]')).toBeVisible({ timeout: 60_000 });
  const share = page.getByRole('checkbox', { name: 'Share movement numbers', exact: true });
  await expect(share).not.toBeChecked();
  await page.getByLabel('Test sentence', { exact: true }).fill('Private words must stay out of metrics.');
  // Measure defaults, before any manual adjustment or personal calibration.
  const browGain = slider('Brow sensitivity'), smileGain = slider('Smile sensitivity');
  const defaultBrow = Number(await browGain.inputValue());
  const defaultSmile = Number(await smileGain.inputValue());
  await measure(page, 'neutral');
  const brow = await measure(page, 'brow');
  expect(packets).toHaveLength(0);
  await share.check();
  await expect.poll(() => packets.some(p => p.browIn! > 0 && p.browOut! > 0)).toBe(true);
  const smile = await measure(page, 'smile');
  await expect.poll(() => packets.some(p => p.smileIn! > 0 && p.smileOut! > 0)).toBe(true);
  console.log('Mean absolute RGB change, fraction of pixels changing by ≥2 levels', { brow, smile });
  for (const [target, unrelated, background] of [
    [brow.brow, brow.mouth, brow.background],
    [smile.mouth, smile.brow, smile.background],
  ] as const) {
    expect(target.mean).toBeGreaterThan(.2);
    expect(target.changed).toBeGreaterThan(.02);
    expect(target.mean).toBeGreaterThan(2 * Math.max(unrelated.mean, background.mean));
  }

  await measure(page, 'neutral');
  const calibration = button('Calibrate without video');
  await calibration.evaluate(el => {
    el.addEventListener('click', () => {
      const sim = Reflect.get(window, 'expressionSimulation') as Simulation;
      sim.calibratingAt = performance.now();
    }, { once: true, capture: true });
  });
  await calibration.click();
  await expect.poll(async () => Number(await browGain.inputValue()), { timeout: 20_000 })
    .toBeGreaterThan(defaultBrow);
  expect(Number(await smileGain.inputValue())).toBeGreaterThan(defaultSmile);
  const activity = await page.evaluate(() => {
    const sim = Reflect.get(window, 'expressionSimulation') as Simulation;
    delete sim.calibratingAt;
    return { phases: sim.phases, recorders: sim.recorders, mics: sim.mics };
  });
  expect(activity.phases.every(n => n > 0)).toBe(true);
  expect(activity.recorders).toBe(0);
  expect(activity.mics).toBe(0);
  await expect(page.locator('[aria-label="Expression replay"],[aria-label="Voice replay"]')).toHaveCount(0);

  // The camera jaw is fixed at zero. Speech alone must animate it without
  // exceeding the 0.45 ceiling even at the highest manual speech setting.
  await slider('Small movement boost').press('End');
  await browGain.press('Home');
  await smileGain.press('Home');
  expect(Number(await browGain.inputValue())).toBeLessThan(defaultBrow);
  expect(Number(await smileGain.inputValue())).toBeLessThan(defaultSmile);
  const speech = slider('Speech movement');
  await speech.press('Home');
  const minimum = Number(await speech.inputValue());
  await speech.press('End');
  expect(Number(await speech.inputValue())).toBeGreaterThan(minimum);
  const startIndex = packets.length;
  const speak = button('Speak preview');
  await speak.click();
  await expect.poll(() => packets.slice(startIndex).some(p => p.speechPeak! > 0 && p.jawOut! > 0),
    { timeout: 50_000 }).toBe(true);
  await expect(speak).toBeEnabled({ timeout: 15_000 });
  const endIndex = packets.length;
  await expect.poll(() => packets.length).toBeGreaterThan(endIndex);
  for (const sample of packets.slice(startIndex)) {
    expect(sample.jawIn).toBe(0);
    expect(sample.jawOut).toBeLessThanOrEqual(45);
    expect(sample.speechPeak).toBeLessThanOrEqual(45);
    expect(sample.speechMean).toBeLessThanOrEqual(sample.speechPeak!);
  }
  await share.uncheck();
  const sent = packets.length;
  await measure(page, 'neutral');
  await measure(page, 'brow');
  await measure(page, 'smile'); // Another 1.5 s of motion spans an entire reporting interval.
  expect(packets).toHaveLength(sent);
  await button('End and clear').click();
  expect(unexpected).toEqual([]);
  expect(errors).toEqual([]);
});
