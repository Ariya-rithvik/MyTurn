import { afterEach, expect, it, vi } from 'vitest';
import type { DailyCall } from '@daily-co/daily-js';
import { EchoSession } from './tavusClient.js';

function fixture() {
  const events = new Map<string, (e: unknown) => void>();
  const video = {readyState:'live'}, audio = {readyState:'live'};
  vi.stubGlobal('MediaStream', class {
    getVideoTracks() { return [video]; }
    getAudioTracks() { return [audio]; }
  });
  const call = {
    on(event:string, cb:(e:unknown)=>void) {events.set(event, cb); return this;},
    participants:()=>({remote:{local:false, tracks:{video:{track:video}, audio:{track:audio}}}}),
    join:vi.fn(), sendAppMessage:vi.fn(), destroy:vi.fn(async()=>{}),
  };
  vi.stubGlobal('fetch',vi.fn(async () => Response.json({
    conversationId:'sample',url:'https://tavus.daily.co/sample',token:'only-test',maxSeconds:120,
  })));
  const hooks = {stream:vi.fn(),phase:vi.fn(),ended:vi.fn(),expires:vi.fn()};
  const session = new EchoSession(hooks,async()=>call as unknown as DailyCall);
  function event(type:string, role:string) {
    events.get('app-message')!({data:{event_type:'conversation.'+type, properties:{role}}});
  }
  return {session,call,hooks,event};
}

afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});

it('ignores repeated approvals while a turn is queued and only reopens on PAL completion',async()=>{
  const {session,call,hooks,event} = fixture();
  expect(session.speak('too early')).toBe(false);
  await session.start('stock');
  expect(hooks.phase).toHaveBeenLastCalledWith('ready');
  expect(call.sendAppMessage).not.toHaveBeenCalled();
  expect(session.speak('Price $45,000.')).toBe(true);
  expect(session.speak('duplicate')).toBe(false);
  event('started_speaking','user');
  expect(hooks.phase).toHaveBeenLastCalledWith('waiting');
  event('started_speaking','pal');
  expect(hooks.phase).toHaveBeenLastCalledWith('speaking');
  event('stopped_speaking','replica');
  expect(hooks.phase).toHaveBeenLastCalledWith('ready');
  expect(session.speak('  ')).toBe(false);
  expect(session.speak('a'.repeat(501))).toBe(false);
  expect(call.sendAppMessage).toHaveBeenCalledOnce();
  await session.close();
  await session.close();
  expect(call.destroy).toHaveBeenCalledOnce();
  expect(session.speak('after closing')).toBe(false);
});

it('requests cleanup after a missing speech acknowledgment without resending text', async()=>{
  vi.useFakeTimers();
  const {session,hooks,call} = fixture();
  await session.start('stock');
  session.speak('One moment.');
  vi.advanceTimersByTime(18100);
  expect(hooks.ended).toHaveBeenCalledWith(expect.stringContaining('No speech confirmation'));
  expect(call.sendAppMessage).toHaveBeenCalledOnce();
  await session.close();
});
