import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

// Exercise the UI, private camera lifecycle, tracker worker, shape recognizer
// and manual confirmation boundary. Only the hand coordinates are scripted.
test('signs stay private until edited and accepted, with no Tavus or microphone access', async ({page}) => {
  const unexpected:string[] = [];
  const errors:string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const req=route.request();
    const url=new URL(req.url());
    if(url.hostname==='127.0.0.1' && url.port==='5217') {
      if(url.pathname==='/api/tavus/status') return route.fulfill({json:{configured:false}});
      if(req.method()==='GET' && !url.pathname.startsWith('/api/')) return route.continue();
    }
    unexpected.push(url.origin+url.pathname);
    return route.abort();
  });

  const photo=readFileSync(new URL('./fixtures/guest.png',import.meta.url));
  await page.addInitScript(src=>{
    const sim={mode:'yes',microphones:0,streams:[] as MediaStream[],utterances:0,frames:0};
    Reflect.set(window,'signTest',sim);
    if(window.speechSynthesis) Object.defineProperty(window.speechSynthesis,'speak',{value:()=>{sim.utterances++;}});
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async(options:MediaStreamConstraints)=>{
      if(options.audio || !options.video) {sim.microphones++;throw Error('Unexpected device');}
      const img=new Image();
      img.src=src;
      await img.decode();
      const c=document.createElement('canvas');
      c.width=640;c.height=480;
      const ctx=c.getContext('2d')!;
      const stream=c.captureStream(20);
      sim.streams.push(stream);
      const timer=window.setInterval(()=>{
        if(stream.active) ctx.drawImage(img,0,0,640,480);
        else clearInterval(timer);
      },50);
      return stream;
    }});
    function hand(thumb:boolean) {
      const pts=[[0,0,0],[-.25,.25,0],[-.45,.45,0],
        thumb?[-.72,.65,0]:[-.22,.62,0],thumb?[-1.05,.78,0]:[-.08,.65,0]];
      for(const x of [-.55,-.15,.22,.58]) pts.push([x,1,0],[x,1.15,0],[x,.85,.12],[x,.68,.2]);
      return pts.flat().map(v=>v*.35);
    }
    const Base=window.Worker;
    window.Worker=class extends Base {
      constructor(url:string|URL, options?:WorkerOptions) {
        super(url,options);
        if(!String(url).includes('/vision/tracker.js')) return;
        this.addEventListener('message',({data})=>{
          if(!data.pose || !Number.isFinite(data.captureAtMs)) return;
          data.pose.hands=sim.mode==='none'?[]:[hand(sim.mode==='yes')];
          sim.frames++;
        });
      }
    };
  },'data:image/png;base64,'+photo.toString('base64'));

  await page.goto('/?mirror=1&tavus=1');
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  const privateDraft=page.getByLabel('Private draft · English');
  const signDraft=page.getByLabel('Edit sign draft');
  await expect(privateDraft).toHaveValue('');
  await button('Start signing (hands stay hidden)').click();
  await expect(signDraft).toHaveValue('Yes.',{timeout:30000});
  await expect(privateDraft).toHaveValue('');
  await page.evaluate(()=>{Reflect.get(window,'signTest').mode='no';});
  await expect(button('Mark NO wrong')).toBeVisible();
  await page.evaluate(()=>{Reflect.get(window,'signTest').mode='none';});
  await button('Undo last sign').click();
  await expect(signDraft).toHaveValue('Yes.');
  await signDraft.fill('Yes, I would like another minute.');
  await expect(privateDraft).toHaveValue('');
  await button('Use draft').click();
  await expect(privateDraft).toHaveValue('Yes, I would like another minute.');
  await expect(button('Review words')).toBeDisabled();
  await button('Stop signing').click();
  await expect.poll(()=>page.evaluate(()=>{
    const sim=Reflect.get(window,'signTest');
    return {
      microphones:sim.microphones,utterances:sim.utterances,streams:sim.streams.length,
      active:sim.streams.filter((s:MediaStream)=>s.active).length,tracked:sim.frames>=8,
    };
  })).toEqual({microphones:0,utterances:0,streams:1,active:0,tracked:true});
  expect(unexpected).toEqual([]);
  expect(errors).toEqual([]);
});
