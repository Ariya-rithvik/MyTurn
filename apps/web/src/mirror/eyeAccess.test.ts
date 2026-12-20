import { expect,it } from 'vitest';
import { calibrate, EyeControl, erase, irisPosition, syllables } from './eyeAccess.js';

const c={left:.38,right:.62,center:.5,noise:.002};
function harness(blink=false){
  const eye=new EyeControl();
  let time=0;
  const hold=(x:number,ms:number,closed=false)=>{
    const hits=[];
    for(let t=0;t<ms;t+=50){
      const hit=eye.update({time:time+=50,x,closed,uncertain:false},c,750,blink);
      if(hit)hits.push(hit);
    }
    return hits;
  };
  return {eye,hold,gap:()=>{time+=420;}};
}
it('learns mirrored directions and rejects noisy or indistinguishable calibration',()=>{
  const samples=(...v:number[])=>v.map(x=>Array(10).fill(x));
  expect(calibrate(samples(.5,.59,.4,.5))?.left).toBe(.59);
  expect(calibrate(samples(.5,.51,.49,.5))).toBeNull();
  expect(calibrate(samples(.5,.65,.6,.5))).toBeNull();
  expect(calibrate(samples(.5,.6,.4,.59))).toBeNull();
  expect(irisPosition(new Float32Array(956),1.3)).toBeNull();
});
it('requires return to center and rejects short glances and stale frames',()=>{
  const {hold,gap}=harness();
  expect(hold(.38,2000)).toEqual([]);
  hold(.5,550);
  expect(hold(.38,2800)).toEqual([-1]);
  expect(hold(.62,2000)).toEqual([]);
  hold(.5,600);expect(hold(.62,450)).toEqual([]);
  gap();expect(hold(.62,2000)).toEqual([]);
  hold(.5,550);expect(hold(.62,1200)).toEqual([1]);
});
it('rejects an ordinary blink and long closure, selecting after an intentional blink and reopen',()=>{
  for(const ms of [150,650,1750]){
    const {hold}=harness(true);
    hold(.5,450);hold(.38,700);
    expect(hold(.5,ms,true)).toEqual([]);
    expect(hold(.5,150)).toEqual(ms===650?[-1]:[]);
  }
});
it('types Tamil உயிர்மெய் and deletes one combined character',()=>{
  expect(syllables('க')).toContain('கௌ');
  expect(erase('தமிழ்')).toBe('தமி');
  expect(erase('கி')).toBe('');
});
