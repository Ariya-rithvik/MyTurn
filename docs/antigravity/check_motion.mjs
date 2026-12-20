// Node 24. Compare only controller values, using a synthetic waveform. No devices.
import { readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import assert from 'node:assert/strict';
import { neutral } from '@myturn/protocol';
import { articulation } from '../../apps/web/src/mirror/speechMotion.ts';

const fixtureFiles = ['expressiveMotion.ts', 'speechMotion.ts'].map(name =>
  new URL('./motion-reference/' + name + '.txt', import.meta.url));
const loader = registerHooks({
  load(url, context, nextLoad) {
    if (!fixtureFiles.some(file => file.href === url)) return nextLoad(url, context);
    const code = readFileSync(new URL(url), 'utf8');
    return { format: 'module', source: stripTypeScriptTypes(code), shortCircuit: true };
  },
});
const face = await import(fixtureFiles[0]);
const speech = await import(fixtureFiles[1]);
loader.deregister();

const rate = 16000;
const sound = Float32Array.from({length: rate}, (_, i) =>
  i < rate / 4 ? 0 : .1 * Math.SQRT2 * Math.sin(2 * Math.PI * 500 * i / rate));
const oldValue = articulation(sound, rate, .5, 'open').jaw;
const proposed = speech.articulation(sound, rate, .5, 'open').jaw;
assert.equal(speech.articulation(sound, rate, .1, 'open').jaw, 0);
assert.equal(speech.articulation(sound, rate, .5, 'closed').jaw, 0);
assert.ok(proposed > 0 && proposed <= .36);
assert.ok(face.speechJaw(1, {speechGain:1.25}) <= .45);
const pose = {face:{...neutral, brows:.04, smile:.04, jaw:.1}, hands:[]};
const mild = face.faceMotion(pose, {});
const boosted = face.faceMotion(pose, {gain:3});
assert.ok(mild.browL > .04 && mild.smileL > .04);
assert.ok(boosted.browL > mild.browL && boosted.smileL > mild.smileL);
assert.equal(mild.jaw, boosted.jaw);
assert.equal(face.calibrateRegion({change:.01,noise:.02,baseline:0},1.5,2.6), 2.6);
const sequence = onset => Float32Array.from({length:rate}, (_,i) =>
  i < rate*.24 || (i >= rate*onset && i < rate*.9) ? .15*Math.sin(.4*i) : 0);
const marks = [[0,'m'],[240,'_'],[495,'i'],[900,'_']];
const aligned = speech.alignMarks(marks, sequence(.495), sequence(.6), rate);
assert.deepEqual(aligned.map(m => m[1]), marks.map(m => m[1]));
assert.ok(Math.abs(aligned[2][0]-600)<35);
console.table({
  runningJaw: oldValue.toFixed(3), candidateJaw: proposed.toFixed(3),
  candidateBrow: mild.browL.toFixed(3), candidateSmile: mild.smileL.toFixed(3),
  candidateRealignedMs: Math.round(aligned[2][0])
});
console.log('Synthetic control values only. No inference about rendered pixels, realism or actual device timing.');
