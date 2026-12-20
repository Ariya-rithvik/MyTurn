import type { DailyCall } from '@daily-co/daily-js';

export type Face = { id: string; name: string; sample?: string };
export type Room = { conversationId: string; url: string; token: string; maxSeconds: number };
export type Phase = 'joining' | 'ready' | 'waiting' | 'speaking';
export const MAX_LINE = 500;

class SetupError extends Error {}
export const problem = (err: unknown) => err instanceof SetupError ? err.message
  : 'Could not connect. Check the local server and Tavus dashboard.';

export async function tavus<T>(action: 'status' | 'faces' | 'start' | 'end', data: object = {}): Promise<T> {
  const response = await fetch('/api/tavus/' + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MyTurn-Avatar': '1' },
    body: JSON.stringify(data), cache: 'no-store', credentials: 'omit', redirect: 'error',
    keepalive: action === 'end', signal: AbortSignal.timeout(action === 'start' ? 36000 : 17000),
  });
  const result = await response.json();
  if (!response.ok) throw new SetupError(result.message || 'Tavus is unavailable.');
  return result as T;
}

type Hooks = {
  stream: (value: MediaStream) => void;
  phase: (value: Phase) => void;
  ended: (reason: string) => void;
  expires: (time: number) => void;
};

async function daily() {
  const { default: Daily } = await import('@daily-co/daily-js');
  return Daily.createCallObject({
    audioSource: false, videoSource: false, startAudioOff: true, startVideoOff: true,
  });
}

// Only this object's speak method can transmit a line. No local tracks or draft listeners.
export class EchoSession {
  private readonly owner = crypto.randomUUID();
  private call: DailyCall | null = null;
  private room: Room | null = null;
  private closed = false;
  private starting = false;
  private stage: Phase = 'joining';
  private deadline = 0;
  private joinTimeout = 0;
  private speechTimeout = 0;
  private media: MediaStream | null = null;

  constructor(private hooks: Hooks, private createCall = daily) {}

  async start(faceId: string, trial = false) {
    if (this.closed || this.starting) return;
    this.starting = true;
    try {
      // Load the SDK before creating a metered room.
      const call = await this.createCall();
      if (this.closed) { await call.destroy(); return; }
      this.call = call;
      const room = await tavus<Room>('start', { owner: this.owner, faceId, approved: true, trial });
      if (this.closed) { await tavus('end', { owner: this.owner }); return; }
      this.room = room;
      this.hooks.expires(Date.now() + room.maxSeconds * 1000);
      this.deadline = window.setTimeout(() => this.hooks.ended('The session time limit was reached.'), room.maxSeconds * 1000);
      this.joinTimeout = window.setTimeout(() => this.hooks.ended('No avatar feed arrived. Check your face and plan.'), 38000);
      const sync = () => {
        if (this.closed) return;
        const remote = Object.values(call.participants()).filter(p => !p.local);
        if (remote.length > 1) { this.hooks.ended('Unexpected participant. Ending the session.'); return; }
        const tracks = remote[0]?.tracks;
        const video = tracks?.video.persistentTrack ?? tracks?.video.track;
        const audio = tracks?.audio.persistentTrack ?? tracks?.audio.track;
        if (!video || !audio || video.readyState === 'ended' || audio.readyState === 'ended') return;
        clearTimeout(this.joinTimeout);
        if (this.media?.getVideoTracks()[0] !== video || this.media.getAudioTracks()[0] !== audio) {
          this.media = new MediaStream([video, audio]);
          this.hooks.stream(this.media);
        }
        if (this.stage === 'joining') this.setPhase('ready');
      };
      call.on('participant-joined', sync).on('participant-updated', sync).on('track-started', sync)
        .on('left-meeting', () => { if (!this.closed) this.hooks.ended('Room closed.'); })
        .on('participant-left', () => { if (!this.closed) this.hooks.ended('The avatar disconnected.'); })
        .on('error', () => { if (!this.closed) this.hooks.ended('Video connection failed.'); })
        .on('app-message', ({data}) => {
          if (this.closed || (data?.conversation_id && data.conversation_id !== room.conversationId)) return;
          if (!['pal', 'replica'].includes(data?.properties?.role)) return;
          if (data.event_type === 'conversation.started_speaking' && this.stage === 'waiting') {
            clearTimeout(this.speechTimeout);
            this.setPhase('speaking');
          }
          if (data.event_type === 'conversation.stopped_speaking' && this.stage === 'speaking') {
            this.setPhase('ready');
          }
        });
      await call.join({ url: room.url, token: room.token, audioSource: false, videoSource: false,
        startVideoOff: true, startAudioOff: true, userName: 'MyTurn' });
      sync();
    } catch (err) {
      if (!this.closed) this.hooks.ended(problem(err));
    }
  }

  private setPhase(value: Phase) {
    this.stage = value;
    this.hooks.phase(value);
  }

  private send(event_type: string, properties: object) {
    if (this.closed || !this.call || !this.room) return false;
    try {
      this.call.sendAppMessage({
        message_type: 'conversation', conversation_id: this.room.conversationId, event_type, properties,
      }, '*');
      return true;
    } catch {
      this.hooks.ended('Message could not be delivered. No automatic retry.');
      return false;
    }
  }

  speak(approved: string) {
    if (this.stage !== 'ready' || this.closed || !approved.trim() || approved.length > MAX_LINE) return false;
    this.setPhase('waiting');
    this.speechTimeout = window.setTimeout(() => {
      if (!this.closed && this.stage === 'waiting') this.hooks.ended('No speech confirmation. Check your Tavus session before retrying.');
    }, 18000);
    return this.send('conversation.echo', { modality: 'text', text: approved, inference_id: crypto.randomUUID(), done: true });
  }

  stop() {
    if (this.closed || (this.stage !== 'waiting' && this.stage !== 'speaking')) return;
    clearTimeout(this.speechTimeout);
    if (this.send('conversation.interrupt', {})) this.setPhase('ready');
  }

  async close() {
    if (this.closed) return;
    this.stop();
    this.closed = true;
    clearTimeout(this.deadline);
    clearTimeout(this.joinTimeout);
    clearTimeout(this.speechTimeout);
    const call = this.call;
    this.call = null;
    this.media = null;
    if (call) {
      void call.destroy().catch(() => {});
      await tavus('end', { owner: this.owner });
    }
  }
}
