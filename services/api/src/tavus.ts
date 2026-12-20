import type { IncomingMessage } from 'node:http';

const endpoint = 'https://tavusapi.com/v2';
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const maxSeconds = 120;
type Dict = Record<string, unknown>;
const object = (v: unknown): Dict => typeof v === 'object' && v !== null ? v as Dict : {};
const id = (v: unknown) => typeof v === 'string' && idPattern.test(v) ? v : '';
function stockSample(value: unknown): string | undefined {
  if (typeof value !== 'string' || !URL.canParse(value)) return;
  const u = new URL(value);
  if (u.protocol === 'https:' && !u.username && !u.password && !u.port &&
    /\.(tavus\.io|tavusapi\.com|tavus\.com|amazonaws\.com|cloudfront\.net)$/.test(u.hostname)) return u.href;
}
type Room = { owner: string; conversationId: string; closing: boolean; timer?: NodeJS.Timeout };
export class TavusError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

// The dev proxy rewrites Host, but preserves Origin. Never expose billing operations on the LAN.
export function localTavusRequest(req: IncomingMessage, port: string) {
  return req.method === 'POST' && req.headers['x-myturn-avatar'] === '1'
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')
    && ['http://127.0.0.1:' + port, 'http://localhost:' + port].includes(req.headers.origin ?? '');
}

export class TavusRooms {
  private room: Room | null = null;
  private faces = new Set<string>();
  private echoId = '';
  constructor(private key: string, private request: typeof fetch = fetch) {}

  private async call(path: string, body?: Dict) {
    let res: Response;
    try {
      res = await this.request(endpoint + path, {
        method: body ? 'POST' : 'GET', redirect: 'error',
        headers: { 'x-api-key': this.key, 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(15000),
      });
    } catch { throw new TavusError(502, 'Tavus did not respond. Check the dashboard before retrying.'); }
    if (!res.ok) {
      if (res.status === 404 && path.endsWith('/end')) return {};
      const message = res.status === 401 ? 'Tavus rejected the server key.'
        : [402,403,429].includes(res.status) ? 'Check your Tavus plan, access and remaining minutes.'
        : 'Tavus declined this request (' + res.status + '). Check your face and Echo access.';
      throw new TavusError(502, message);
    }
    return object(await res.json().catch(() => ({})));
  }

  private async finish(room: Room) {
    room.closing = true;
    if (!room.conversationId) return; // start() rechecks after each network operation.
    if (room.timer) clearTimeout(room.timer);
    try {
      await this.call('/conversations/' + room.conversationId + '/end', {});
    } catch {
      // Retain the lock until the provider duration cap. Never retry a billable creation.
      room.timer = setTimeout(() => {
        if (this.room === room) this.room = null;
      }, maxSeconds * 1000).unref();
      throw new TavusError(502, 'Could not verify room closure. Check your Tavus dashboard.');
    }
    if (this.room === room) this.room = null;
  }

  async close() { if (this.room) await this.finish(this.room); }

  async handle(action: string, input: unknown): Promise<Dict> {
    if (action === 'status') return { configured: !!this.key, maxSeconds };
    if (!this.key) throw new TavusError(503, 'Start MyTurn with your Tavus key first.');
    const body = object(input);
    if (action === 'faces') {
      const kind = body.kind === 'user' ? 'user' : 'system';
      const result = await this.call('/faces?face_type=' + kind + '&only_available=true&limit=100');
      const faces = (Array.isArray(result.data) ? result.data : []).flatMap(item => {
        const face = object(item);
        const faceId = id(face.face_id);
        if (!faceId || face.status !== 'completed') return [];
        this.faces.add(faceId);
        const sample = kind === 'system' && stockSample(face.thumbnail_video_url);
        return [{ id: faceId, name: String(face.face_name || faceId).slice(0, 100), ...(sample ? {sample} : {}) }];
      });
      return { faces };
    }

    const owner = id(body.owner);
    if (owner.length < 24) throw new TavusError(400, 'Missing room reference.');
    if (action === 'end') {
      if (this.room?.owner === owner) await this.finish(this.room);
      return { ended: true };
    }
    const faceId = id(body.faceId);
    if (action !== 'start' || !this.faces.has(faceId) || body.approved !== true) {
      throw new TavusError(400, 'Choose an available face and confirm starting Tavus.');
    }
    if (this.room) throw new TavusError(409, 'End the current Tavus session first.');
    const duration = body.trial === true ? 60 : maxSeconds;
    const room: Room = { owner, conversationId: '', closing: false };
    this.room = room;
    try {
      // Only use a PAL we created in Echo mode. Never reuse an autonomous interview agent.
      if (!this.echoId) {
        const pal = await this.call('/pals', {
          pal_name: 'MyTurn Echo', default_face_id: faceId,
          pipeline_mode: 'echo', greeting: '', dynamic_greeting: false,
        });
        this.echoId = id(pal.pal_id);
        if (!this.echoId) throw new TavusError(502, 'Tavus did not return an Echo profile.');
      }
      if (room.closing) throw new TavusError(409, 'Start cancelled.');
      const data = await this.call('/conversations', {
        pal_id: this.echoId, face_id: faceId, conversation_name: 'MyTurn Echo',
        require_auth: true, dynamic_greeting: false,
        properties: { max_call_duration: duration, participant_left_timeout: 10,
          participant_absent_timeout: 45, enable_recording: false, enable_closed_captions: false },
      });
      room.conversationId = id(data.conversation_id);
      const url = typeof data.conversation_url === 'string' ? data.conversation_url : '';
      if (room.closing || !room.conversationId || !/^https:\/\/[a-z0-9-]+\.daily\.co\/[\w-]+\/?$/i.test(url)
        || typeof data.meeting_token !== 'string' || !data.meeting_token) {
        throw new TavusError(502, 'Could not open a private Tavus room.');
      }
      room.timer = setTimeout(() => void this.finish(room).catch(() => {}), duration * 1000).unref();
      return { conversationId: room.conversationId, url, token: data.meeting_token, maxSeconds: duration };
    } catch (err) {
      if (room.conversationId) await this.finish(room);
      else if (this.room === room) this.room = null;
      throw err;
    }
  }
}
