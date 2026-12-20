import {writeFileSync} from 'node:fs';
import {test,expect} from '@playwright/test';
import {fileURLToPath} from 'node:url';

test('LivePortrait and OpenVoice render locally with a synthetic reference',async({page})=>{
  test.skip(process.env.MYTURN_NEURAL!=='1','Start local inference with --ports 5176 5217');
  test.setTimeout(130000);
  const leaks:string[]=[],errors:string[]=[];
  let audio=false,frames=0;
  page.on('request',r=>{
    if(/^https?:/.test(r.url())&&new URL(r.url()).hostname!=='127.0.0.1')leaks.push(r.url());
  });
  page.on('response',r=>{
    if(r.url().startsWith('http://127.0.0.1:8798/')&&r.request().method()==='POST'){
      if(!r.ok())errors.push(r.url());
      if(r.url().endsWith('/frame'))frames++;
      if(r.url().endsWith('/voice')&&r.ok())audio=true;
    }
  });
  page.on('console',m=>{if(m.type()==='error'&&m.text().includes('Shader'))errors.push(m.text());});
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{
    const start=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(...args:Parameters<typeof start>){
      if(this.context instanceof AudioContext&&this.buffer){
        Reflect.set(window,'played',this.buffer.getChannelData(0).some(x=>Math.abs(x)>.01));
        if(Reflect.get(window,'saveDemo')){
          const portrait=document.querySelector('canvas[data-neural]') as HTMLCanvasElement;
          const samples=this.buffer.getChannelData(0);
          let pcm='';
          for(const x of samples){const v=Math.round(32767*x);pcm+=String.fromCharCode(v&255,(v>>8)&255);}
          Reflect.set(window,'pcm',btoa(pcm));
          // Read test frames just after drawing, before browser compositing.
          const gl=portrait.getContext('webgl2')!;
          const draw=gl.drawElements.bind(gl);
          const captures:{time:number;jpeg:string}[]=[];
          const origin=performance.now();
          let last=-100;
          gl.drawElements=(...args:Parameters<typeof draw>)=>{
            draw(...args);
            const time=performance.now()-origin;
            if(time-last>=34){
              captures.push({time,jpeg:portrait.toDataURL('image/jpeg',.94).split(',')[1]!});
              last=time;
            }
          };
          this.addEventListener('ended',()=>setTimeout(()=>{
            gl.drawElements=draw;
            Reflect.set(window,'demo',captures);
          },400),{once:true});
        }
      }
      return start.apply(this,args);
    };
  });
  await page.goto('/?mirror=1');
  await page.getByText('My photo avatar').click();
  await page.getByLabel('Portrait photo').setInputFiles(fileURLToPath(new URL('./fixtures/guest.png',import.meta.url)));
  await page.getByLabel('Use LivePortrait on this computer').check({timeout:20000});
  await expect(page.locator('[data-neural=ready]')).toHaveCount(1,{timeout:45000});
  await expect.poll(()=>page.locator('[data-neural=ready]').getAttribute('data-blend-fps')).toBeTruthy();
  console.log('Prepared expression playback fps',await page.locator('[data-neural=ready]').getAttribute('data-blend-fps'));
  await page.locator('[data-neural=ready]').screenshot({path:'test-results/neural-preview.png'});
  await page.getByLabel('Small movement boost').press('ArrowRight');
  await page.getByText('Personal English voice · OpenVoice',{exact:true}).click();
  const file=page.getByLabel('Voice reference file');
  await expect(file).toBeDisabled();
  await page.getByLabel('I have permission to synthesize this voice.').check();
  await file.setInputFiles(fileURLToPath(new URL('../../docs/previews/MyTurn-English.wav',import.meta.url)));
  await expect(page.getByText('Personal English voice · OpenVoice active')).toBeVisible();
  await page.getByLabel(/Live Type/i).fill('Hello everyone. I have a new idea to share with you today. Thank you for listening.');
  if(process.env.PREVIEW)await page.evaluate(()=>{Reflect.set(window,'saveDemo',true);});
  await page.getByRole('button',{name:'Preview',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'played')),{timeout:50000}).toBe(true);
  expect(audio).toBeTruthy();
  expect(frames).toBeGreaterThan(1);
  if(process.env.PREVIEW){
    await page.waitForFunction(()=>!!Reflect.get(window,'demo'),undefined,{timeout:20000});
    const frames=await page.evaluate(()=>Reflect.get(window,'demo') as {time:number;jpeg:string}[]);
    const gaps=frames.slice(1).map((frame,i)=>frame.time-frames[i]!.time);
    expect(frames.length).toBeGreaterThan(15);
    console.log('Captured frames, maximum gap in ms',frames.length,Math.max(...gaps));
    const manifest=frames.map(({jpeg},i)=>{
      const name='play-'+i+'.jpg';
      writeFileSync('test-results/'+name,Buffer.from(jpeg,'base64'));
      return 'file '+name+'\nduration '+((gaps[i]??40)/1000);
    });
    writeFileSync('test-results/play.txt',manifest.join('\n'));
    const pcm=await page.evaluate(()=>Reflect.get(window,'pcm') as string);
    writeFileSync('test-results/local-avatar.pcm',Buffer.from(pcm,'base64'));
  }
  const win=page.waitForEvent('popup');
  await page.getByRole('button',{name:'Open avatar window'}).click();
  const popup=await win;
  await expect(popup.locator('[data-neural=ready]')).toHaveCount(1,{timeout:25000});
  await expect(popup.locator('body')).not.toContainText('I can share');
  await popup.close();
  await expect(page.getByLabel('Animation mode')).toBeEnabled();
  const before=frames;
  await page.getByLabel('Animation mode').selectOption('direct');
  await expect.poll(()=>frames).toBeGreaterThan(before+1);
  await page.getByRole('button',{name:'Forget voice reference'}).click();
  await page.getByRole('button',{name:'Remove portrait'}).click();
  await expect(page.locator('[data-neural]')).toHaveCount(0);
  expect(errors).toEqual([]);
  expect(leaks).toEqual([]);
});
