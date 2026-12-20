import { describe, expect, it } from 'vitest';
import { SignCapture, addExample, recognizeSequence, joinPersonalSigns } from './signMotion.js';
import {
  BUILTIN_SIGNS,
  SignDebounce,
  SignEvalTracker,
  classifyBuiltinHand,
  glossesToSentence,
  matchCustomSign,
  normalizeRigHand,
} from './signRecognizer.js';

/** Build a synthetic 21-landmark hand (63 floats) for exact deterministic geometry tests. */
function makeHand(opts: {
  thumb?: boolean;
  index?: boolean;
  middle?: boolean;
  ring?: boolean;
  pinky?: boolean;
  okPinch?: boolean;
  spread?: number;
  scale?: number;
  offset?: [number, number, number];
}): number[] {
  const pts: Array<[number, number, number]> = Array.from({ length: 21 }, () => [0, 0, 0]);
  const s = opts.scale ?? 1;
  const [ox, oy, oz] = opts.offset ?? [0, 0, 0];
  const spread = opts.spread ?? 1.25;

  // Wrist (0) & palm knuckles (5, 9, 13, 17)
  pts[0] = [0, 0, 0];
  pts[1] = [-0.25, 0.25, 0];
  pts[2] = [-0.45, 0.45, 0];
  pts[3] = opts.thumb ? [-0.72, 0.65, 0] : [-0.22, 0.62, 0];
  pts[4] = opts.thumb ? [-1.05, 0.78, 0] : [-0.08, 0.65, 0];

  const xs = [-spread * 0.45, -spread * 0.12, spread * 0.18, spread * 0.48];
  const specs: Array<[number, number, number, number, boolean]> = [
    [5, 6, 7, 8, Boolean(opts.index)],
    [9, 10, 11, 12, Boolean(opts.middle)],
    [13, 14, 15, 16, Boolean(opts.ring)],
    [17, 18, 19, 20, Boolean(opts.pinky)],
  ];
  specs.forEach(([mcp, pip, dip, tip, open], idx) => {
    const x = xs[idx]!;
    pts[mcp] = [x, 1.0, 0];
    if (open) {
      pts[pip] = [x, 1.45, 0];
      pts[dip] = [x, 1.78, 0];
      pts[tip] = [x, 2.05, 0];
    } else {
      pts[pip] = [x, 1.15, 0];
      pts[dip] = [x, 0.85, 0.12];
      pts[tip] = [x, 0.68, 0.2];
    }
  });
  if (opts.okPinch) {
    pts[4] = [-0.45, 1.2, 0];
    pts[8] = [-0.42, 1.24, 0];
  }
  return pts.flatMap(([x, y, z]) => [ox + x * s, oy + y * s, oz + z * s]);
}

describe('signRecognizer', () => {
  it('normalizes translation and scale identically', () => {
    const a = normalizeRigHand(makeHand({ index: true, middle: true }));
    const b = normalizeRigHand(makeHand({ index: true, middle: true, scale: 3.2, offset: [0.8, -0.4, 0.2] }));
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    for (let i = 0; i < 63; i += 1) {
      expect(a![i]!).toBeCloseTo(b![i]!, 4);
    }
  });

  it('rejects malformed poses and duplicated timestamps, and adds a held sign only once', () => {
    const corrupt = makeHand({});
    corrupt[61] = NaN;
    expect(classifyBuiltinHand(corrupt)).toBeNull();
    const gate = new SignDebounce(.75, 4, 950, 2);
    const pred = classifyBuiltinHand(makeHand({thumb:true}))!;
    for (let i=0; i<20; i++) gate.push(pred,100);
    expect(gate.glosses).toEqual([]);
    for (let i=2; i<=30; i++) gate.push(pred,i*100);
    expect(gate.glosses).toEqual(['YES']);
    for (let i=31; i<35; i++) gate.push(null,i*100);
    for (let i=35; i<40; i++) gate.push(pred,i*100);
    expect(gate.glosses).toEqual(['YES','YES']);
    for (let i=40; i<=49; i++) gate.push(classifyBuiltinHand(makeHand({})),i*100);
    expect(gate.glosses).toEqual(['YES','YES']);
  });

  it('classifies all 10 built-in gestures cleanly including Yes vs No and Hello vs Wait', () => {
    expect(BUILTIN_SIGNS).toHaveLength(10);
    expect(classifyBuiltinHand(makeHand({ index: true, middle: true, ring: true, pinky: true, spread: 1.4 }))?.label).toBe('HELLO');
    expect(classifyBuiltinHand(makeHand({ index: true, middle: true, ring: true, pinky: true, spread: 0.72 }))?.label).toBe('WAIT');
    expect(classifyBuiltinHand(makeHand({ middle: true, ring: true, pinky: true, okPinch: true }))?.label).toBe('OK');
    // Fixed SignLingua bug: YES (thumbs up) must NOT be shadowed by NO (closed fist)
    expect(classifyBuiltinHand(makeHand({ thumb: true }))?.label).toBe('YES');
    expect(classifyBuiltinHand(makeHand({}))?.label).toBe('NO');
    expect(classifyBuiltinHand(makeHand({ index: true, middle: true }))?.label).toBe('GOOD');
    expect(classifyBuiltinHand(makeHand({ index: true }))?.label).toBe('YOU');
    expect(classifyBuiltinHand(makeHand({ thumb: true, index: true }))?.label).toBe('QUESTION');
    expect(classifyBuiltinHand(makeHand({ pinky: true }))?.label).toBe('HELP');
    expect(classifyBuiltinHand(makeHand({ index: true, middle: true, ring: true }))?.label).toBe('TIMELINE');
  });

  it('abstains on ambiguous mid-spread open palm', () => {
    expect(classifyBuiltinHand(makeHand({ index: true, middle: true, ring: true, pinky: true, spread: 1.05 }))).toBeNull();
  });

  it('matches custom taught signs via DTW and abstains on unknown traces', () => {
    const budget = normalizeRigHand(makeHand({ index: true, ring: true }))!;
    const friday = normalizeRigHand(makeHand({ middle: true, pinky: true }))!;
    const custom = [
      { label: 'BUDGET', samples: [[budget, budget, budget, budget]] },
      { label: 'FRIDAY', samples: [[friday, friday, friday, friday]] },
    ];
    expect(matchCustomSign([budget, budget, budget, budget, budget], custom)?.label).toBe('BUDGET');
    expect(matchCustomSign([friday, friday, friday], custom)?.label).toBe('FRIDAY');
    // Completely different pose must abstain
    const other = normalizeRigHand(makeHand({ index: true, middle: true, ring: true, pinky: true, spread: 1.5 }))!;
    expect(matchCustomSign([other, other, other, other], custom)).toBeNull();
  });

  it('debounces consecutive predictions with cooldown and maps SignLingua + meeting templates', () => {
    const db = new SignDebounce(0.75, 3, 1000);
    const pred = { label: 'HELLO', source: 'builtin' as const, confidence: 0.85 };
    expect(db.push(pred, 0)).toBeNull();
    expect(db.push(pred, 100)).toBeNull();
    expect(db.push(pred, 200)).toBe('HELLO');
    // Suppressed during cooldown
    expect(db.push(pred, 400)).toBeNull();
    expect(db.push(pred, 500)).toBeNull();
    expect(db.push(pred, 600)).toBeNull();
    // Next distinct sign works immediately
    const you = { label: 'YOU', source: 'builtin' as const, confidence: 0.86 };
    expect(db.push(you, 700)).toBeNull();
    expect(db.push(you, 800)).toBeNull();
    expect(db.push(you, 900)).toBe('YOU');
    expect(glossesToSentence(db.glosses)).toBe('Hello, how are you?');
    expect(glossesToSentence(['YES', 'TIMELINE'])).toBe('Yes, the timeline works for me.');
    expect(glossesToSentence(['WAIT'])).toBe('One moment, please.');
  });

  it('tracks honest user-labeled session accuracy (e.g. 4 / 5 correct)', () => {
    const tracker = new SignEvalTracker();
    expect(tracker.summary().display).toBe('No labeled trials yet');
    tracker.record('HELLO', true);
    tracker.record('YES', true);
    tracker.record('NO', true);
    tracker.record('WAIT', false);
    const summary = tracker.record('TIMELINE', true);
    expect(summary.total).toBe(5);
    expect(summary.correct).toBe(4);
    expect(summary.wrong).toBe(1);
    expect(summary.accuracy).toBe(0.8);
    expect(summary.display).toBe('4 / 5 correct (80%)');
    expect(summary.perLabel.WAIT).toEqual({ total: 1, correct: 0 });
  });
});

describe('personal sign sequences', () => {
  function trace(direction:number, count=12, pair=false, jitter=0) {
    const capture = new SignCapture();
    for (let i=0; i<count; i++) {
      const fraction = i/(count-1);
      const a = makeHand({scale:.35,index:true,offset:[-.6 + direction*.5*fraction, -.5+jitter*Math.sin(i), 0]});
      const b = makeHand({scale:.35,thumb:true,offset:[.6, -.3-.25*fraction, 0]});
      capture.push(pair ? (i%2 ? [b,a] : [a,b]) : [a], 80*i);
    }
    const result=capture.finish();
    if (result.type!=='complete') throw Error('No valid sign sample');
    return result.trace;
  }

  it('recognizes taught direction and tempo changes without mistaking a held pose or unknown hand count',()=>{
    const library = [
      {label:'next',samples:[trace(1)]},
      {label:'previous',samples:[trace(-1)]},
      {label:'I need more time.',samples:[trace(1,12,true)]},
    ];
    expect(recognizeSequence(trace(1,18,false,.012),library)).toBe('next');
    expect(recognizeSequence(trace(-1,7),library)).toBe('previous');
    expect(recognizeSequence(trace(0),library)).toBeNull();
    expect(recognizeSequence(trace(1,8,true,.024),library)).toBe('I need more time.');
    expect(recognizeSequence(trace(-1,16,true),library)).toBeNull();
    expect(recognizeSequence(trace(1),[...library, {label:'near duplicate',samples:[trace(1,10)]}])).toBeNull();
  });

  it('ends one sign after a gap, ignores brief misses, rejects stale or unstable sequences', () => {
    const capture = new SignCapture();
    const pose = [makeHand({index:true})];
    capture.push(pose,0);
    capture.push(pose,80);
    expect(capture.push([],160).type).toBe('waiting');
    capture.push(pose,240);
    capture.push(pose,320);
    expect(capture.push([],660).type).toBe('complete');
    expect(capture.push([],800).type).toBe('waiting');
    capture.push(pose,900);
    expect(capture.push(pose,1500).type).toBe('invalid');
    for(let i=0;i<8;i++) capture.push(i%2 ? pose : [...pose,...pose],1600+i*80);
    expect(capture.finish().type).toBe('invalid');
  });

  it('retains up to four examples and preserves spelling, punctuation and intentional spaces', () => {
    let library = addExample([], 'Hi!', trace(1));
    for(let i=0;i<6;i++) library = addExample(library,'Hi!',trace(1,12+i));
    expect(library).toHaveLength(1);
    expect(library[0]!.samples).toHaveLength(4);
    expect(joinPersonalSigns(['Hi!',"I'm",'M','a','y',' ','I'])).toBe("Hi! I'm May I");
  });
});
