import { describe, expect, it, vi } from 'vitest';
import type { IncomingMessage } from 'node:http';
import { localTavusRequest, TavusRooms } from './tavus.js';

const owner = 'test-one-12345678901234567890';
const start = { owner, faceId: 'r123', approved: true };
function fake() {
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    expect((init?.headers as Record<string, string>)['x-api-key']).toBe('fixture-only');
    const path = new URL(String(url)).pathname;
    if (path === '/v2/faces') return Response.json({data:[
      {face_id:'r123', face_name:'Test', status:'completed', private:'omit'},
      {face_id:'r2', face_name:'Training',status:'started'},
    ]});
    if (path === '/v2/pals') return Response.json({pal_id:'p123'});
    if (path === '/v2/conversations') return Response.json({
      conversation_id:'c123', conversation_url:'https://tavus.daily.co/c123', meeting_token:'test-token',
    });
    if (path === '/v2/conversations/c123/end') return new Response(null,{status:204});
    return new Response(null,{status:404});
  });
  return { api:new TavusRooms('fixture-only', fetcher), fetcher };
}

describe('Tavus private room billing and session boundary', () => {
  it('only accepts deliberate POSTs from local Studio', () => {
    const req = { method:'POST',socket:{remoteAddress:'127.0.0.1'},headers:{
      origin:'http://127.0.0.1:5186', 'x-myturn-avatar':'1'
    }} as unknown as IncomingMessage;
    expect(localTavusRequest(req,'5186')).toBe(true);
    expect(localTavusRequest(req,'5187')).toBe(false);
    req.headers.origin = 'https://example.org';
    expect(localTavusRequest(req,'5186')).toBe(false);
  });
  it('does not contact the provider without a key or during startup', async () => {
    const {fetcher} = fake();
    const api = new TavusRooms('',fetcher);
    expect(await api.handle('status',{})).toEqual({configured:false,maxSeconds:120});
    await expect(api.handle('faces',{})).rejects.toMatchObject({status:503});
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('requires selection, billing opt-in and an exclusive room, drops unrelated client fields', async () => {
    const {api,fetcher} = fake();
    await expect(api.handle('start',start)).rejects.toMatchObject({status:400});
    expect(await api.handle('faces',{})).toEqual({faces:[{id:'r123',name:'Test'}]});
    await expect(api.handle('start',{...start, approved:false})).rejects.toMatchObject({status:400});
    const pending = api.handle('start',{...start,draft:'unapproved'});
    await expect(api.handle('start',start)).rejects.toMatchObject({status:409});
    const result = await pending;
    expect(result.token).toBe('test-token');
    const bodies = fetcher.mock.calls.map(([,init]) => JSON.parse(String(init?.body ?? '{}')));
    expect(bodies[1]).toMatchObject({pipeline_mode:'echo',greeting:'',dynamic_greeting:false,default_face_id:'r123'});
    expect(bodies[2]).toMatchObject({pal_id:'p123',face_id:'r123',require_auth:true,properties:{max_call_duration:120,enable_recording:false}});
    expect(JSON.stringify(bodies)).not.toContain('unapproved');
    await api.handle('end',{owner:owner+'wrong'});
    expect(fetcher).toHaveBeenCalledTimes(3);
    await api.handle('end',{owner});
    expect(fetcher.mock.calls[3]?.[0]).toBe('https://tavusapi.com/v2/conversations/c123/end');
    const trial = await api.handle('start',{...start,trial:true});
    expect(trial.maxSeconds).toBe(60);
    expect(JSON.parse(String(fetcher.mock.calls[4]?.[1]?.body))).toMatchObject({properties:{max_call_duration:60}});
    await api.close();
    expect(fetcher.mock.calls.filter(([url])=>String(url).endsWith('/pals'))).toHaveLength(1);
  });
  it('cancels creation during profile setup without starting a billable conversation', async () => {
    const {api,fetcher} = fake();
    await api.handle('faces',{});
    const creating = api.handle('start',start);
    await api.handle('end',{owner});
    await expect(creating).rejects.toMatchObject({status:409});
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('cleans up a room missing private credentials and never relays provider error bodies', async () => {
    const {api,fetcher} = fake();
    await api.handle('faces',{});
    fetcher.mockResolvedValueOnce(Response.json({pal_id:'p123'}))
      .mockResolvedValueOnce(Response.json({conversation_id:'c123',conversation_url:'https://tavus.daily.co/c123'}));
    await expect(api.handle('start',start)).rejects.toMatchObject({status:502});
    expect(fetcher.mock.calls[3]?.[0]).toBe('https://tavusapi.com/v2/conversations/c123/end');
    fetcher.mockResolvedValueOnce(new Response('secret',{status:401}));
    await expect(api.handle('faces',{})).rejects.toThrow('Tavus rejected the server key.');
  });
});
