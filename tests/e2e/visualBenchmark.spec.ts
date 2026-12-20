import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// One public-domain White House test sentence, already preprocessed to 25 fps.
// Source and attribution: https://github.com/amywork777/lipflow/blob/748ff059067b7f9c4bc3d851d09f4aabaa49d11b/ios/README.md
// Fixture: https://raw.githubusercontent.com/amywork777/lipflow/748ff059067b7f9c4bc3d851d09f4aabaa49d11b/ios/Lipflow/Resources/sample.roi
// Reference: https://obamawhitehouse.archives.gov/the-press-office/2016/03/12/weekly-address-legacy-nancy-reagan
// The adjacent sample.json in the source repository is a prediction, not the reference.
const transcript = 'Born in New York City, and raised mostly in Chicago, Nancy Davis graduated from Smith College in 1943.';

function words(text: string) {
  return text.toLowerCase().replace(/\b1943\b/g, 'nineteen forty three').match(/[a-z0-9']+/g) ?? [];
}

// Word error rate counts substitutions, omissions and insertions. Report the
// result even when accuracy is low. A pass only proves inference completed.
function measure(reference: string, actual: string) {
  const truth = words(reference);
  const guess = words(actual);
  let row = Array.from({ length: guess.length + 1 }, (_, i) => i);
  for (const word of truth) {
    const next = [row[0]! + 1];
    for (const [i, token] of guess.entries()) {
      next.push(Math.min(row[i + 1]! + 1, next[i]! + 1, row[i]! + Number(word !== token)));
    }
    row = next;
  }
  const errors = row.at(-1)!;
  return { referenceWords: truth.length, predictedWords: guess.length, errors, wer: errors / truth.length };
}

test('offline English visual speech recognition on a public sentence', async ({ page, baseURL }) => {
  test.skip(process.env.MYTURN_VSR_BENCH !== '1', 'Requires local research weights and the public sample.');
  test.setTimeout(180_000);
  const origin = new URL(baseURL!).origin;
  expect(['127.0.0.1', 'localhost']).toContain(new URL(origin).hostname);
  const clip = readFileSync(new URL('../../build/local-vsr/aria-vsr-public-test.roi', import.meta.url));
  expect(clip.length).toBe(192 * 96 * 96);
  expect(createHash('sha256').update(clip).digest('hex')).toBe('af75fbf60cc663f6219bc8f48912c4a934d1a9c5fab98e748ba3389e6d54b35e');

  // An empty local page loads only the real decoder and fixture. No camera,
  // microphone, room, provider or model downloading is required.
  let denied = 0;
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || url.pathname.startsWith('/api/') || route.request().method() !== 'GET') {
      denied++;
      return route.abort();
    }
    if (url.pathname === '/vsr-bench') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Offline VSR</title>' });
    if (url.pathname === '/vsr-bench.roi') return route.fulfill({ contentType: 'application/octet-stream', body: clip });
    return route.continue();
  });
  await page.goto('/vsr-bench');
  const result = await page.evaluate(async () => {
    const reader = new Worker('/src/mirror/visualReader.worker.ts?worker_file&type=module', { type: 'module' });
    const raw = new Uint8Array(await (await fetch('/vsr-bench.roi')).arrayBuffer());
    const frames = Array.from({ length: raw.length / (96 * 96) }, (_, frame) => {
      const crop = new Uint8Array(88 * 88);
      for (let y = 0; y < 88; y++) {
        const start = frame * 96 * 96 + (y + 4) * 96 + 4;
        crop.set(raw.subarray(start, start + 88), y * 88);
      }
      return { atMs: frame * 40, crop };
    });
    raw.fill(0);
    try {
      return await new Promise<{ text: string; frames: number; inferenceMs: number }>((resolve, reject) => {
        let start = 0;
        reader.onerror = event => reject(Error(event.message));
        reader.onmessage = ({ data }) => {
          if (data.error) return reject(Error(data.id === 1 ? 'Decoder loading failed' : 'Inference failed'));
          if (data.id === 1 && data.ready) {
            start = performance.now();
            reader.postMessage({ id: 2, frames }, frames.map(f => f.crop.buffer));
          } else if (data.id === 2 && typeof data.text === 'string') {
            resolve({ text: data.text, frames: frames.length, inferenceMs: Math.round(performance.now() - start) });
          }
        };
        reader.postMessage({ id: 1 });
      });
    } finally {
      reader.terminate();
    }
  });
  expect(denied).toBe(0);
  console.log(JSON.stringify({ reference: transcript, ...result, ...measure(transcript, result.text) }));
});
