import { expect, it, vi } from 'vitest';
import { trimCue, matchCue, readPersonalModel } from './personalCues.js';

const move = [0,.05,.4,.78,.8,.48,.1,0].map(x=>[x,0,0]);
it('recognizes a slower cue while rejecting idle, ambiguous and unfamiliar motion', () => {
  const a={text:'Please pause',trace:trimCue(move)};
  const b={text:'I can explain',trace:trimCue(move.map(([x])=>[0,x!,0]))};
  expect(matchCue(trimCue(move.flatMap(v=>[v,v])),[a,b])).toBe(a.text);
  expect(matchCue(a.trace,[a,{...a,text:'other'}])).toBeNull();
  expect(matchCue(b.trace,[a])).toBeNull();
  expect(trimCue(Array(30).fill([0,.02,0]))).toEqual([]);
});

it('refuses external textures before opening a model',async()=>{
  const json = new TextEncoder().encode(JSON.stringify({images:[{uri:'https://example.org/test.png'}]}));
  const bytes=new Uint8Array(20+json.length);
  new Uint32Array(bytes.buffer,0,5).set([0x46546c67,2,bytes.length,json.length,0x4e4f534a]);
  bytes.set(json,20);
  const fetchSpy=vi.spyOn(globalThis,'fetch');
  try {
    await expect(readPersonalModel({size:bytes.length,arrayBuffer:async()=>bytes.buffer} as File)).rejects.toThrow('self-contained');
    expect(fetchSpy).not.toHaveBeenCalled();
  } finally { fetchSpy.mockRestore(); }
});
