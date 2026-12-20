import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

const url = '/?mirror=1&tavus=1';
test('local Tavus setup is dormant with no key and never prompts for media', async ({page}) => {
  const outside: string[] = [];
  page.on('request', r => {
    if (/^https?:/.test(r.url()) && new URL(r.url()).hostname !== '127.0.0.1') outside.push(r.url());
  });
  await page.goto(url);
  await expect(page.getByRole('heading',{name:'Connect your account'})).toBeVisible();
  await expect(page.getByText('Start-MyTurn-Tavus.cmd')).toBeVisible();
  await page.getByLabel('Private draft · English').fill('Local only');
  await page.getByRole('button',{name:'Back to Studio'}).click();
  await expect(page.getByLabel(/Live Type/)).toHaveValue('Local only');
  await page.getByRole('button',{name:'Tavus avatar'}).click();
  await expect(page.getByLabel('Private draft · English')).toHaveValue('Local only');
  expect(outside).toEqual([]);
});

test('Tavus Echo sends only reviewed words, supports Stop and cleans up without devices', async ({page}) => {
  const unexpected: string[] = [];
  const requests: {path: string; data: Record<string,unknown>}[] = [];
  const calls: {name:string; value:Record<string,any>}[] = [];
  await page.exposeFunction('dailyTest', (name:string,value:Record<string,any>) => calls.push({name,value}));
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {value: () => {
      Reflect.get(window,'dailyTest')('device', {});
      throw Error('Forbidden');
    }});
  });
  await page.route('**/*', async route => {
    const request = route.request();
    const u = new URL(request.url());
    if (u.hostname !== '127.0.0.1') {
      unexpected.push(u.origin);
      return route.abort();
    }
    if (u.pathname.includes('daily-co') && u.pathname.endsWith('.js')) {
      return route.fulfill({contentType:'application/javascript',body:`
        export default { createCallObject(options) {
          window.dailyTest('created', options);
          const events = {};
          const ctx = new AudioContext();
          const audio = ctx.createMediaStreamDestination().stream.getAudioTracks()[0];
          const canvas = document.createElement('canvas');
          const video = canvas.captureStream(10).getVideoTracks()[0];
          return {
            on(event, cb) {events[event]=cb;return this;},
            participants() {return {remote:{local:false, tracks:{video:{track:video},audio:{track:audio}}}};},
            async join(opts){window.dailyTest('join',opts);events['participant-joined']();},
            sendAppMessage(value) {window.dailyTest('sent', value);},
            async destroy(){video.stop();audio.stop();await ctx.close();window.dailyTest('destroy',{});}
          };
        }};
      `});
    }
    if (!u.pathname.startsWith('/api/tavus/')) return route.continue();
    const path = u.pathname.split('/').pop()!;
    requests.push({path,data:request.postDataJSON()});
    const answers: Record<string,object> = {
      status:{configured:true},faces:{faces:[{id:'r11',name:'Test Face'}]},
      start:{conversationId:'c12',url:'https://tavus.daily.co/c12',token:'fixture',maxSeconds:120},
      end:{ended:true}
    };
    return route.fulfill({json:answers[path]});
  });
  await page.goto(url);
  const button = (name:string) => page.getByRole('button',{name,exact:true});
  const draft = page.getByLabel('Private draft · English');
  await draft.fill('UNAPPROVED');
  await button('Load faces').click();
  await page.getByRole('combobox',{name:'Avatar'}).selectOption('r11');
  const start = button('Start video · 1 min max');
  await expect(start).toBeDisabled();
  expect(requests.filter(r=>r.path==='start')).toHaveLength(0);
  await page.getByRole('checkbox',{name:/I have permission/}).check();
  await start.click();
  await expect.poll(()=>requests.find(r=>r.path==='start')?.data.trial).toBe(true);
  await expect(button('Review words')).toBeEnabled({timeout:15000});
  await button('Review words').click();
  const popupPromise = page.waitForEvent('popup');
  await button('Open avatar window').click();
  const popup = await popupPromise;
  await expect(popup.getByLabel('Tavus AI avatar')).toBeAttached();
  await expect(popup.locator('body')).not.toContainText('UNAPPROVED');
  await draft.fill('Approved phrase.');
  await expect(button('Confirm and speak')).toHaveCount(0);
  expect(calls.filter(c=>c.name==='sent')).toHaveLength(0);
  await button('Review words').click();
  await button('Confirm and speak').click();
  await expect(popup.locator('body')).toContainText('Approved phrase.');
  await button('Stop speech').click();
  await expect(popup.locator('body')).not.toContainText('Approved phrase.');
  await button('End video').click();
  await expect.poll(()=>requests.filter(r=>r.path==='end').length).toBe(1);
  await expect.poll(()=>calls.some(c=>c.name==='destroy')).toBe(true);
  expect(calls.filter(c=>c.name==='device')).toHaveLength(0);
  for (const name of ['created','join']) {
    expect(calls.find(c=>c.name===name)?.value).toMatchObject({audioSource:false,videoSource:false,startAudioOff:true,startVideoOff:true});
  }
  expect(calls.filter(c=>c.name==='sent').map(c=>c.value)).toMatchObject([
    {event_type:'conversation.echo',conversation_id:'c12',properties:{text:'Approved phrase.', modality:'text'}},
    {event_type:'conversation.interrupt',conversation_id:'c12'}
  ]);
  expect(JSON.stringify(requests)).not.toMatch(/UNAPPROVED|Approved phrase/);
  expect(unexpected).toEqual([]);
});

test('local rehearsal and live hybrid protect the mouth and never share camera tracks', async ({page})=>{
  test.setTimeout(145000);
  const neural=process.env.MYTURN_NEURAL==='1';
  const photo=readFileSync(new URL('./fixtures/guest.png',import.meta.url));
  const outside:string[]=[];
  const room:string[]=[];
  const errors:string[]=[];
  const rendered:string[]=[];
  page.on('console',m=>{if(m.type()==='error' && /shader|WebGLProgram/i.test(m.text())) errors.push(m.text());});
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(src=>{
    const sim={level:0,mic:0,cams:[] as MediaStream[],x:0,y:0,shape:'rest',frames:0,sign:false,crops:0};
    Reflect.set(window,'hybridTest',sim);
    const make=async()=>{
      const img=new Image();
      img.src=src;await img.decode();
      const c=document.createElement('canvas');
      c.width=640;c.height=480;
      const ctx=c.getContext('2d')!;
      const stream=c.captureStream(20);
      const timer=setInterval(()=>{if(stream.active)ctx.drawImage(img,0,0,640,480);else clearInterval(timer);},50);
      return stream;
    };
    Reflect.set(window,'makeRemote',make);
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async (options:MediaStreamConstraints)=>{
      if(options.audio) {sim.mic++;throw Error('Unexpected mic request');}
      const stream=await make();
      sim.cams.push(stream);
      return stream;
    }});
    const WorkerBase=window.Worker;
    window.Worker=class extends WorkerBase {
      constructor(url:URL|string,options?:WorkerOptions) {
        super(url,options);
        this.addEventListener('message',({data})=>{
          if(!data.pose?.face || !data.points) return;
          if(data.crop) sim.crops++;
          sim.frames++;
          const sig=data.signals;
          for(const k of Object.keys(sig))sig[k]=0;
          if(sim.shape==='round')sig.mouthPucker=.5;
          if(sim.shape==='open')sig.jawOpen=.46;
          if(sim.sign){
            const pts=[[0,0,0],[-.25,.25,0],[-.45,.45,0],[-.72,.65,0],[-1.05,.78,0]];
            for(const x of [-.55,-.15,.22,.58]) pts.push([x,1,0],[x,1.15,0],[x,.85,.12],[x,.68,.2]);
            data.pose.hands=[pts.flat().map(v=>v*.35)];
          }
          sim.x=Math.round(640*(1-data.points[26]));
          sim.y=Math.round(480*data.points[27]);
          const {face,details}=data.pose;
          for(const group of [face,details]) for(const key of Object.keys(group))group[key]=0;
          face.brows=face.smile=sim.level;
          details.browOuterUpLeft=details.browOuterUpRight=details.mouthSmileLeft=details.mouthSmileRight=sim.level;
        });
      }
    };
  },'data:image/png;base64,'+photo.toString('base64'));
  await page.route('**/*',async route=>{
    const u=new URL(route.request().url());
    if(u.hostname!=='127.0.0.1') {outside.push(u.origin);return route.abort();}
    if(u.port==='8798') {
      rendered.push(u.pathname);
      if(!neural) return route.abort();
    }
    if(u.pathname.includes('daily-co') && u.pathname.endsWith('.js'))return route.fulfill({
      contentType:'application/javascript',body:`
      export default {createCallObject(options){
        if(options.videoSource!==false || options.audioSource!==false) throw Error('Device enabled');
        let video;
        const ctx=new AudioContext();
        const audio=ctx.createMediaStreamDestination().stream.getAudioTracks()[0];
        const events={};
        return {
          on(name,handler){events[name]=handler;return this;},
          async join(){
            video=(await window.makeRemote()).getVideoTracks()[0];
            window.originalTracks=[video,audio];
            events['participant-joined']();
          },
          participants(){return video?{remote:{local:false,tracks:{video:{track:video},audio:{track:audio}}}}:{};},
          sendAppMessage(value){
            window.echo=value.properties.text;
            events['app-message']({data:{event_type:'conversation.started_speaking',properties:{role:'replica'}}});
          },
          async destroy(){video.stop();audio.stop();await ctx.close();}
        };
      }};`});
    if(!u.pathname.startsWith('/api/tavus/')) return route.continue();
    const path=u.pathname.split('/').pop()!;
    room.push(path);
    const answers:Record<string,object>={status:{configured:true},faces:{faces:[{id:'r1',name:'Fixture'}]},
      start:{conversationId:'c1',url:'https://tavus.daily.co/c1',token:'fixture',maxSeconds:60},end:{ended:true}};
    return route.fulfill({json:answers[path]});
  });
  await page.goto(url);
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  const tracking=page.getByText(/Mirroring locally.*(LivePortrait detail active|Lightweight motion)/);
  const ready=async()=>{
    await expect(tracking).toBeVisible({timeout:45000});
    await expect(tracking).toContainText(neural?'LivePortrait detail active':'Lightweight motion');
  };
  await button('Prepare LivePortrait').click();
  await expect(page.getByText(neural?/LivePortrait ready/:/Lightweight motion still works/)).toBeVisible({timeout:90000});
  await page.locator('input[type=file]').setInputFiles({name:'guest.png',mimeType:'image/png',buffer:photo});
  await ready();
  const privateDraft=page.getByLabel('Private draft · English');
  const faceInView=page.getByText(/^Face in view/);
  await button('Start lip reading').click();
  await expect(faceInView).toBeVisible();
  const mouth=async (start:string)=>{
    await button(start).click();
    for(const shape of ['rest','round','open','round','rest']){
      await page.evaluate(shape=>{
        const sim=Reflect.get(window,'hybridTest');
        sim.shape=shape;sim.frames=0;
      },shape);
      await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'hybridTest').frames),{intervals:[65,90]}).toBeGreaterThan(4);
    }
    await button('Finish mouth movement').click();
  };
  await page.getByText(/Teach words and phrases/).click();
  await page.getByLabel('Word or phrase',{exact:true}).fill('Good morning.');
  await mouth('Teach mouth movement');
  await expect(page.getByText(/Saved a movement example/)).toBeVisible();
  await mouth('Read lips');
  await expect(privateDraft).toHaveValue('');
  await button('Good morning.').click();
  await expect(privateDraft).toHaveValue('Good morning.');
  await button('Review words').click();
  await expect(button('Confirm and speak locally')).toBeEnabled();
  await privateDraft.fill('Good morning. Thank you for your time.');
  await expect(button('Confirm and speak locally')).toHaveCount(0);
  await button('Review words').click();
  await button('Confirm and speak locally').click();
  await expect(page.getByText('Local rehearsal finished.')).toBeVisible({timeout:60000});
  expect(await page.evaluate(()=>Reflect.get(window,'hybridTest').crops)).toBe(0);
  if(process.env.MYTURN_VSR_BENCH==='1'){
    await button('Enable local English model').click();
    await expect(page.getByText('English model ready on this device')).toBeVisible({timeout:65000});
    await mouth('Read lips');
    await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'hybridTest').crops)).toBeGreaterThan(8);
    await expect(page.getByText(/English model suggestion|No clear words/)).toBeVisible({timeout:40000});
    await button('Turn off English model').click();
  }
  await privateDraft.fill('');
  expect([...new Set(room)]).toEqual(['status']);
  await button('Turn off camera').click();
  const activeCams=()=>page.evaluate(()=>Reflect.get(window,'hybridTest').cams.filter((c:MediaStream)=>c.active).length);
  await expect.poll(activeCams).toBe(0);
  await button('Load faces').click();
  await page.getByRole('combobox',{name:'Avatar'}).selectOption('r1');
  await page.getByRole('checkbox',{name:/I have permission/}).check();
  await button('Start video · 1 min max').click();
  await button('Mirror with camera').click();
  await ready();
  await button('Start lip reading').click();
  await expect(faceInView).toBeVisible();
  await mouth('Read lips');
  await button('Good morning.').click();
  await button('Review words').click();
  await button('Start signing (hands stay hidden)').click();
  await page.evaluate(()=>{Reflect.get(window,'hybridTest').sign=true;});
  await expect(page.getByLabel('Edit sign draft')).toHaveValue('Yes.',{timeout:20000});
  await button('Use draft').click();
  await expect(button('Confirm and speak')).toHaveCount(0);
  await expect(privateDraft).toHaveValue('Good morning. Yes.');
  expect(await page.evaluate(()=>Reflect.get(window,'echo'))).toBeUndefined();
  expect(await activeCams()).toBe(1);
  expect(await page.evaluate(()=>Reflect.get(window,'hybridTest').cams.length)).toBe(2);
  await button('Review words').click();
  await button('Confirm and speak').click();
  await expect(page.locator('.tv-tag')).toContainText('Speaking');
  const feed=page.getByLabel('Tavus AI avatar');
  expect(await feed.evaluate((el:HTMLVideoElement)=>{
    const stream=el.srcObject as MediaStream;
    const [video,audio]=Reflect.get(window,'originalTracks');
    const cam=Reflect.get(window,'hybridTest').cams.at(-1);
    return stream.getVideoTracks()[0]!==video && stream.getAudioTracks()[0]===audio &&
      stream.getVideoTracks()[0]!==cam.getVideoTracks()[0] && Reflect.get(window,'echo')==='Good morning. Yes.';
  })).toBe(true);
  const diff=()=>feed.evaluate((el:HTMLVideoElement)=>{
    const sim=Reflect.get(window,'hybridTest');
    const c=document.createElement('canvas');c.width=640;c.height=480;
    const ctx=c.getContext('2d')!;
    ctx.drawImage(el,0,0,640,480);
    const bytes=ctx.getImageData(0,0,640,480).data;
    if(!sim.base) {sim.base=bytes;sim.level=.04;return {changed:0,center:0};}
    let changed=0,center=0;
    for(let i=0;i<bytes.length;i+=4){
      if(Math.abs(bytes[i]!-sim.base[i])>4) {
        changed++;
        if(Math.abs(i/4%640-sim.x)<6 && Math.abs(Math.floor(i/2560)-sim.y)<5) center++;
      }
    }
    return {changed,center};
  });
  await diff();
  await expect.poll(async()=>Number(await page.getByLabel('Brows',{exact:true}).getAttribute('value'))).toBeGreaterThan(.06);
  await expect.poll(async()=>Number(await page.getByLabel('Smile',{exact:true}).getAttribute('value'))).toBeGreaterThan(.05);
  await expect.poll(async()=>(await diff()).changed).toBeGreaterThan(60);
  const result=await diff();
  console.log('Synthetic 0.04 movement',result);
  expect(result.center).toBe(0);
  // Hold the same strong smile across the speaking-to-ready transition.
  await page.evaluate(()=>{Reflect.get(window,'hybridTest').level=.65;});
  await expect.poll(async()=>Number(await page.getByLabel('Smile',{exact:true}).getAttribute('value'))).toBeGreaterThan(.75);
  await expect.poll(async()=>(await diff()).changed).toBeGreaterThan(result.changed+300);
  expect((await diff()).center).toBe(0);
  await button('Stop speech').click();
  await expect(page.locator('.tv-tag')).toContainText('Ready');
  if(neural) await expect.poll(async()=>(await diff()).center).toBeGreaterThan(5);
  console.log('Silent smile',await diff());
  await button('End video').click();
  await expect.poll(activeCams).toBe(0);
  expect(await page.evaluate(()=>Reflect.get(window,'hybridTest').mic)).toBe(0);
  expect(outside).toEqual([]);
  expect(errors).toEqual([]);
  if(neural) {
    expect(rendered.filter(r=>r==='/frame')).toHaveLength(12);
    expect(rendered.filter(r=>r==='/release')).toHaveLength(2);
  }
});
