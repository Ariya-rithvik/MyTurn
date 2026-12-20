import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PROTOCOL_VERSION,
  neutral,
  type LiveAvatarState,
  type Motion,
} from '@myturn/protocol';
import { App } from '../App.js';
import { createFixtureSessions, createFixtureTransportWithControls } from '../transport/index.js';
import { AgentSwarmPanel } from './AgentSwarmPanel.js';
import { LiveTypingBuffer } from './liveSpeech.js';
import Mirror from './Mirror.js';
import { MouthPredictor } from './mouthPredictor.js';

// jsdom lacks WebGL and Canvas2D. mirror.spec.ts exercises the real renderers in Chrome.
vi.mock('./HumanAvatar.js', () => ({
  default: ({ live }: { live?: LiveAvatarState }) => <canvas aria-label="3D winter avatar"
    data-source={live?.inputSource} data-speaking={String(live?.speaking)}
    data-expression={live?.expression} data-mouth={live?.mouthPose} />,
}));
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mockVisionSource(video: HTMLVideoElement) {
  const track = { stop: vi.fn() };
  vi.stubGlobal('navigator', {
    userAgent: navigator.userAgent,
    mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track], getVideoTracks: () => [track] }) },
  });
  vi.stubGlobal('isSecureContext', true);
  const bitmap = vi.fn(async () => ({ close: vi.fn() }));
  vi.stubGlobal('createImageBitmap', bitmap);
  const post = vi.fn();
  const terminate = vi.fn();
  const worker = { onmessage: null as null | ((event: { data: unknown }) => void), postMessage: post, terminate };
  vi.stubGlobal('Worker', class { constructor() { return worker; } });
  Object.defineProperties(video, {
    videoWidth: { value: 1080 },
    videoHeight: { value: 1920 },
    readyState: { value: 4 },
    currentTime: { value: 0, writable: true },
    seeking: { value: false, writable: true },
    paused: { value: true },
  });
  const message = (data: unknown) => act(() => { worker.onmessage?.({ data }); });
  const ready = async () => {
    await waitFor(() => expect(worker.onmessage).toBeTypeOf('function'));
    message({ ready: true });
    await waitFor(() => expect(post).toHaveBeenCalled());
  };
  return { ready, message, post, terminate, track, bitmap };
}

describe('Mirroring scheduler and local speech overlays', () => {
  it('preserves a real smile and jaw, allowing explicit speech and manual expressions', async () => {
    const send = vi.fn(() => true);
    render(<Mirror turnId="test" send={send} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mirror my face and hands' }));
    const source = mockVisionSource(screen.getByLabelText('Private camera preview'));
    fireEvent.click(screen.getByRole('button', { name: 'Start camera' }));
    await source.ready();
    expect(source.bitmap).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      resizeWidth: 360, resizeHeight: 640,
    }));
    const request = source.post.mock.calls[0]![0];
    const pose = { face: { ...neutral, jaw: 0.46, smile: 0.74 }, hands: [] };
    source.message({ ...request, pose });
    const avatar = await screen.findByLabelText('3D winter avatar');
    expect(avatar).toHaveAttribute('data-source', 'camera');
    expect(avatar).toHaveAttribute('data-speaking', 'false');
    expect(avatar).toHaveAttribute('data-mouth', 'rest');
    fireEvent.click(screen.getByRole('button', { name: 'Share avatar on stage' }));
    const input = screen.getByLabelText(/Live Type/);
    fireEvent.change(input, { target: { value: 'Private happy' } });
    expect(avatar).toHaveAttribute('data-expression', 'neutral');
    expect(avatar).toHaveAttribute('data-source', 'camera');
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(avatar).toHaveAttribute('data-source', 'hybrid');
    expect(avatar).toHaveAttribute('data-speaking', 'true');
    expect(avatar).toHaveAttribute('data-expression', 'smiling');
    fireEvent.change(input, { target: { value: 'private sad' } });
    expect(avatar).toHaveAttribute('data-expression', 'smiling');
    fireEvent.click(screen.getByRole('button', { name: /^Stop$/ }));
    expect(avatar).toHaveAttribute('data-source', 'camera');
    fireEvent.click(screen.getByRole('button', { name: 'frowning' }));
    await waitFor(() => expect(send).toHaveBeenLastCalledWith(expect.objectContaining({
      pose: expect.objectContaining({ face: expect.objectContaining({ jaw: 0.46, smile: 0.74 }) }),
      live: expect.objectContaining({ speaking: false, expression: 'frowning', inputSource: 'camera' }),
    })));
    expect(JSON.stringify(send.mock.calls)).not.toMatch(/private/i);
    fireEvent.click(screen.getByRole('button', { name: 'Stop camera' }));
    expect(source.track.stop).toHaveBeenCalledOnce();
    expect(source.terminate).toHaveBeenCalledOnce();
    source.message({ ...request, pose });
    expect(avatar).not.toHaveAttribute('data-source', 'camera');
  });

  it('waits for the decoded frame when seeking a paused local clip', async () => {
    render(<Mirror standalone />);
    const clip = screen.getByLabelText<HTMLVideoElement>('Local video clip preview');
    const source = mockVisionSource(clip);
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', class extends URL {
      static override createObjectURL = () => 'blob:test-clip';
      static override revokeObjectURL = revokeObjectURL;
    });
    fireEvent.change(screen.getByLabelText('Choose local video clip'), {
      target: { files: [new File(['synthetic'], 'clip.webm', { type: 'video/webm' })] },
    });
    await source.ready();
    const first = source.post.mock.calls[0]![0];
    source.message({ ...first, pose: { face: neutral, hands: [] } });
    Object.assign(clip, { seeking: true, currentTime: 2 });
    fireEvent.seeking(clip);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
    expect(source.post).toHaveBeenCalledOnce();
    Object.assign(clip, { seeking: false });
    fireEvent.seeked(clip);
    await waitFor(() => expect(source.post).toHaveBeenCalledTimes(2));
    const second = source.post.mock.calls[1]![0];
    expect(second.epoch).toBeGreaterThan(first.epoch);
    expect(second.frameTimeMs).toBe(2000);
    source.message({ ...second, pose: { face: { ...neutral, jaw: 0.9 }, hands: [] } });
    expect(screen.getByText(/Video tracked/)).toBeVisible();
    expect(screen.queryByTestId('observable-cue-log')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Stop video' }));
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:test-clip');
  });
});

describe('Multimodal mouth prediction, live speech, and 200-agent observer system', () => {
  it('holds matching suggestions briefly during a pause and then releases them', () => {
    const predictor = new MouthPredictor();

    expect(predictor.predictFromSequence(['open', 'wide', 'rounded'], 'smiling')[0]?.word).toBe('hello');
    expect(predictor.predictFromSequence(['rounded', 'open', 'rounded'], 'surprised')[0]?.word).toBe('wow');
    expect(predictor.predictFromSequence(['teeth', 'open', 'wide', 'rounded'], 'smiling')[0]?.word).toBe('thank you');

    predictor.pushViseme('open', 'smiling', 100);
    predictor.pushViseme('wide', 'smiling', 220);
    predictor.pushViseme('rounded', 'smiling', 340);
    const restingStart = predictor.pushViseme('rest', 'smiling', 450);
    expect(restingStart.predictions[0]).toEqual({ word: 'hello' });
    const paused = predictor.pushViseme('rest', 'neutral', 1900);
    expect(paused.predictions).toEqual(restingStart.predictions);
    const expired = predictor.pushViseme('rest', 'neutral', 4700);
    expect(expired.predictions).toEqual([]);
    expect(expired.sequence).toEqual([]);
  });

  it('rejects identical poses, rest, isolated jitter and stale patterns', () => {
    const predictor = new MouthPredictor();
    expect(predictor.predictFromSequence(['rest', 'rest'])).toEqual([]);
    expect(predictor.predictFromSequence(['open', 'rest', 'open'])).toEqual([]);
    for (const ms of [0, 100, 200, 1300, 1800]) {
      expect(predictor.pushViseme('open', 'neutral', ms).predictions).toEqual([]);
    }
    expect(predictor.pushViseme('wide', 'neutral', 1900).predictions).toEqual([]);
    predictor.reset();
    predictor.updateFromSignals(null, { ...neutral, jaw: 0.5 }, 10);
    expect(predictor.updateFromSignals(null, neutral, 60).sequence).toEqual([]);
    predictor.pushViseme('rounded', 'neutral', 100);
    predictor.pushViseme('open', 'neutral', 200);
    expect(predictor.pushViseme('rounded', 'surprised', 300).predictions[0]?.word).toBe('wow');
    expect(predictor.updateFromSignals(null, undefined, 400).predictions).toEqual([]);
    expect(predictor.pushViseme('wide', 'neutral', 500).sequence).toEqual(['wide']);
    expect(predictor.pushViseme('open', 'neutral', 10).sequence).toEqual(['open']);
  });

  it('tracks live keyboard typing, emits word segments, and infers expressions', () => {
    const buffer = new LiveTypingBuffer();

    const step1 = buffer.onTextChange('H', 'auto', true);
    expect(step1.previewPose).toBe('open');
    expect(step1.segment).toBeNull();

    const step2 = buffer.onTextChange('Hello! ', 'auto', true);
    expect(step2.expression).toBe('smiling');
    expect(step2.segment?.spokenWord).toBe('Hello!');
    expect(step2.segment?.visemes.length).toBeGreaterThan(1);

    const step3 = buffer.onTextChange('Hello! Really?', 'auto', true);
    expect(step3.expression).toBe('surprised');
    const flushed = buffer.flush('Hello! Really?', 'auto', false);
    expect(step3.segment?.spokenWord).toBe('Really?');
    expect(flushed).toBeNull();
  });

  it('streams live keyboard speech, mouth prediction, and expression to 200 agents without leaking private cards', async () => {
    const user = userEvent.setup();
    const speakMock = vi.fn();
    vi.stubGlobal(
      'SpeechSynthesisUtterance',
      class {
        text: string;
        rate = 1;
        lang = 'en-US';
        voice: unknown = null;
        onend: (() => void) | null = null;
        onerror: (() => void) | null = null;
        constructor(text: string) {
          this.text = text;
        }
      },
    );
    vi.stubGlobal('speechSynthesis', {
      speak: speakMock,
      cancel: vi.fn(),
      getVoices: () => [{lang:'en-US', localService:true, name:'Test'}],
    });

    try {
      const fixture = createFixtureTransportWithControls();
      const sessions = await createFixtureSessions(fixture.transport);
      await fixture.transport.send(sessions.stageSession, {
        v: PROTOCOL_VERSION,
        requestId: 'sr-live',
        roomId: sessions.room.roomId,
        kind: 'STAGE_READY',
        payload: { audioEnabled: true },
      });

      const receivedFrames: Motion[] = [];
      const unsubStage = fixture.transport.connect(
        sessions.stageSession,
        () => {},
        undefined,
        (frame) => receivedFrames.push(frame),
      );

      render(
        <App
          transport={fixture.transport}
          initialRoute="/join"
          initialInviteOverride={`${sessions.room.roomId}.${sessions.room.guestInviteSecret}`}
        />,
      );

      await user.type(screen.getByLabelText('Your name'), 'Aria');
      await user.click(screen.getByRole('button', { name: 'Join toast' }));
      await user.click(await screen.findByRole('button', { name: 'Save my place' }));

      // Keep private card strictly separate
      await user.type(screen.getByLabelText('Private line 1'), 'SECRET_CARD_ONLY');

      // Open Live Avatar & type in Live Type & Speak
      await user.click(screen.getByRole('button', { name: 'Mirror my face and hands' }));
      const liveInput = screen.getByLabelText(/Live Type/i);
      await user.type(liveInput, 'Cheers! ');
      expect(speakMock).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Preview' }));

      await waitFor(() => {
        expect(speakMock).toHaveBeenCalled();
      });
      expect(screen.getByTestId('mirror-live-telemetry')).toHaveTextContent(/smiling/);

      // Starting to share must never replay private preview speech.
      await user.click(screen.getByRole('button', { name: 'Share avatar on stage' }));
      expect(JSON.stringify(receivedFrames)).not.toContain('Cheers!');
      await user.click(screen.getByRole('button', { name: 'Send line to stage' }));
      await waitFor(() => {
        expect(receivedFrames.some((f) => f.live?.text?.includes('Cheers!') && f.live.expression === 'smiling')).toBe(true);
      });
      expect(JSON.stringify(receivedFrames)).not.toContain('SECRET_CARD_ONLY');

      // Render 200-agent observer panel & verify live socket fan-out
      render(
        <AgentSwarmPanel
          pose={null}
          live={receivedFrames[receivedFrames.length - 1]?.live ?? null}
          transport={fixture.transport}
          roomId={sessions.room.roomId}
          credential={sessions.room.displayCredential}
          speakerAlias="Aria"
        />,
      );
      expect(screen.getByTestId('agent-swarm-summary')).toHaveTextContent('Local preview of 200 observers');
      expect(screen.getByTestId('agent-inspector')).toHaveTextContent('Cheers!');

      await user.click(screen.getByRole('button', { name: /Connect 200 live sockets/i }));
      await waitFor(() => {
        expect(screen.getByTestId('agent-swarm-summary')).toHaveTextContent('200/200 agents observing');
      }, { timeout: 4000 });

      // Trigger another motion frame and confirm all 200 fixture sockets deliver
      act(() => {
        fireEvent.change(liveInput, { target: { value: 'Cheers! Hello ' } });
      });
      await waitFor(() => {
        expect(screen.getByText(/Delivered: 200\/200/)).toBeInTheDocument();
      }, { timeout: 3000 });

      expect(JSON.stringify(receivedFrames)).not.toContain('Hello');
      await user.click(screen.getByRole('button', { name: 'Stop sharing' }));
      receivedFrames.length = 0;
      await user.click(screen.getByRole('button', { name: 'Share avatar on stage' }));
      expect(JSON.stringify(receivedFrames)).not.toContain('Cheers!');
      unsubStage();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('adds a suggestion to a private draft and waits for a deliberate speech action', async () => {
    const user = userEvent.setup();
    const speak = vi.fn();
    vi.stubGlobal('SpeechSynthesisUtterance', class {});
    vi.stubGlobal('speechSynthesis', {
      speak, cancel: vi.fn(), getVoices: () => [{ lang: 'en-US', localService: true, name: 'Test' }],
    });
    render(<Mirror standalone />);

    await user.click(screen.getByText('Voice and microphone settings'));
    const voice=screen.getByLabelText('Local voice');
    expect(voice).toHaveValue('neural');
    await user.selectOptions(voice,'');
    await user.click(screen.getByRole('button', { name: 'Yes' }));
    await user.click(screen.getByLabelText('Read completed words'));
    await user.click(screen.getByText('Try mouth patterns'));
    expect(screen.queryByLabelText('Preview guesses aloud')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Mouth “hello”' }));
    const suggestion = await screen.findByRole('button', { name: 'Add “hello” to private draft' }, { timeout: 2000 });
    expect(screen.getByTestId('mouth-prediction-chips')).not.toHaveTextContent('%');
    await user.click(suggestion);
    expect(screen.getByLabelText(/Live Type/i)).toHaveValue('Yes hello');
    expect(screen.queryByTestId('mouth-prediction-chips')).toBeNull();
    expect(speak).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(speak).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: /^Stop$/ }));
  });
});
