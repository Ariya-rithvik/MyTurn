import {expect,test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

test('held-out ASL hello to reviewed local synthetic voice and avatar-only video',async({page,context,baseURL})=>{
  test.setTimeout(165000);
  const gpu=process.env.MYTURN_NEURAL==='1';
  const origin=new URL(baseURL!).origin;
  const outside:string[]=[];
  const errors:string[]=[];
  const assets=new Set<string>();
  page.on('pageerror',e=>errors.push(e.message));
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await context.route('**/*',route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin===origin){
      if(url.pathname==='/api/tavus/status')return route.fulfill({json:{configured:false}});
      if(!url.pathname.startsWith('/api/') && request.method()==='GET'){
        assets.add(url.pathname);
        return route.continue();
      }
    }
    if(url.origin==='http://127.0.0.1:8798' && ['/portrait','/frame','/release','/warm'].includes(url.pathname)){
      return gpu?route.continue():route.abort();
    }
    if(url.protocol==='blob:')return route.continue();
    outside.push(url.origin+url.pathname);
    return route.abort();
  });
  const photo=readFileSync(new URL('./fixtures/guest.png',import.meta.url));
  const clips=JSON.parse(readFileSync(new URL('../../apps/web/src/mirror/aslTest/clips.json',import.meta.url),'utf8')).clips;
  const hello=clips.find((c:{sign:string})=>c.sign==='hello').frames as (number|null)[][];
  await context.addInitScript(({src,hello})=>{
    const sim={cameras:0,mics:0,asl:-1,poseFrames:0,clock:0,live:false,start:0};
    Reflect.set(window,'clipTest',sim);
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async (opts:MediaStreamConstraints)=>{
      if(opts.audio||!opts.video){sim.mics++;throw Error('Unexpected mic request');}
      sim.cameras++;
      const img=new Image();
      img.src=src;await img.decode();
      const canvas=document.createElement('canvas');
      canvas.width=640;canvas.height=480;
      const ctx=canvas.getContext('2d')!;
      const feed=canvas.captureStream(30);
      const timer=setInterval(()=>{
        sim.live=feed.active;
        if(!feed.active)clearInterval(timer);
        else ctx.drawImage(img,0,0,640,480);
      },33);
      return feed;
    }});
    const NativeWorker=window.Worker;
    window.Worker=class extends NativeWorker {
      constructor(url:string|URL,options?:WorkerOptions){
        super(url,options);
        if(!String(url).includes('tracker.js?face'))return;
        // First verify real face/pose inference. Then replay the public clip
        // at its own camera cadence, independent of local pose model speed.
        let reference:Record<string,unknown>|undefined;
        const send=this.postMessage.bind(this);
        this.postMessage=(message,options?:any)=>{
          if(reference && message.asl && sim.asl>=0 && sim.asl<=hello.length){
            message.frame.close();
            const data={...reference,captureAtMs:message.captureAtMs};
            window.setTimeout(()=>this.dispatchEvent(new MessageEvent('message',{data})),30);
          } else send(message,options);
        };
        this.addEventListener('message',({data})=>{
          if(!data.pose)return;
          data.pose.hands=[];
          const {face,details}=data.pose;
          for(const group of [face,details])for(const key of Object.keys(group))group[key]=0;
          if(sim.start){
            const t=(performance.now()-sim.start)/1000;
            face.brows=.085*Math.max(0,Math.sin(t*2.15));
            face.smile=.055*Math.max(0,Math.sin(t*1.2));
            face.blinkLeft=face.blinkRight=Math.max(0,1-Math.abs((t%3.6)-1.65)*7);
          }
          if(!data.asl)return;
          if(sim.asl<0)reference=data;
          sim.poseFrames++;
          data.asl.hands=[];
          if(sim.asl<0)return;
          const i=sim.asl++;
          const row=hello[i];
          if(!row)return;
          const xy=(index:number,count:number)=>Array.from({length:count},(_,k)=>({
            x:row[2*(index+k)]??NaN,y:row[2*(index+k)+1]??NaN
          }));
          const hands=[];
          if(row[80]!=null)hands.push({label:'Right',points:xy(40,21)});
          if(row[188]!=null)hands.push({label:'Left',points:xy(94,21)});
          // Retain the original 30 Hz timing of this recorded landmark fixture.
          if(!i)sim.clock=data.captureAtMs;
          data.captureAtMs=sim.clock+i*1000/30;
          data.asl={face:xy(0,40),pose:xy(61,33),hands};
        });
      }
    };
  },{src:'data:image/png;base64,'+photo.toString('base64'),hello});
  await page.goto('/?mirror=1&tavus=1');
  if(gpu) {
    await button('Prepare LivePortrait').click();
    await expect(page.getByText(/LivePortrait ready/)).toBeVisible({timeout:60000});
  }
  await page.getByLabel(/Vertical video/).check();
  await page.locator('input[type=file]').setInputFiles({name:'guest.png',mimeType:'image/png',buffer:photo});
  await expect(page.getByText(gpu?/Mirroring locally.*LivePortrait detail active/:/Mirroring locally.*Lightweight/)).toBeVisible({timeout:45000});
  await button('Start signing (hands stay hidden)').click();
  await button('ASL 250').click();
  await expect(page.getByText('Browse supported ASL words')).toBeVisible({timeout:30000});
  await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'clipTest').poseFrames),{timeout:20000}).toBeGreaterThan(1);
  await page.evaluate(()=>{Reflect.get(window,'clipTest').asl=0;});
  const picks=page.getByLabel('ASL top choices');
  await expect(picks).toBeVisible({timeout:18000});
  const draft=page.getByLabel('Private draft · English');
  await expect(draft).toHaveValue('');
  await picks.getByRole('button',{name:'hello',exact:true}).click();
  await button('Use draft').click();
  await expect(draft).toHaveValue('hello');
  await button('Stop signing').click();
  await draft.fill('Hello. I use My Turn to communicate. I choose my words, check the message, and decide when to speak.');
  await button('Review words').click();
  await expect(page.getByText('Speak these words on this device?')).toBeVisible();
  await page.evaluate(()=>{Reflect.get(window,'clipTest').start=performance.now();});
  await button('Confirm and record avatar').click();
  const link=page.getByRole('link',{name:'Download avatar video'});
  await expect(link).toBeVisible({timeout:65000});
  await button('Turn off camera').click();
  await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'clipTest').live)).toBe(false);
  await expect(link).toBeVisible();
  const saved=page.waitForEvent('download');
  await link.click();
  const download=await saved;
  await download.saveAs(fileURLToPath(new URL('../../build/'+(gpu?'MyTurn-sample':'MyTurn-check')+'.webm',import.meta.url)));
  await button('Discard clip').click();
  await expect(link).toHaveCount(0);
  expect(await page.evaluate(()=>Reflect.get(window,'clipTest'))).toMatchObject({cameras:1,mics:0});
  expect(assets.has('/pose_landmarker_lite.task')).toBe(true);
  expect(assets.has('/asl/model.onnx')).toBe(true);
  expect(outside).toEqual([]);
  expect(errors).toEqual([]);
});
