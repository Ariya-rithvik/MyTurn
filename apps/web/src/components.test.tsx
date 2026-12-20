import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import { Garland } from './components/Garland.js';
import { StarCharacter } from './components/StarCharacter.js';
import {
  createFixtureSessions,
  createFixtureTransportWithControls,
  FIXTURE_EXAMPLE_EVENTS,
  MAX_LINE_CODEPOINTS,
  PROTOCOL_VERSION,
  type ServerEvent,
} from './transport/index.js';

describe('MyTurn UI components and flows', () => {
  it('renders original festive SVG star layers, all 6 mouth poses, static fallback, and garland', () => {
    const poses = ['rest', 'closed', 'open', 'rounded', 'wide', 'teeth'] as const;
    for (const pose of poses) {
      const { container, unmount } = render(
        <StarCharacter
          expression="smiling"
          mouthPose={pose}
          isTalking={pose !== 'rest'}
          hasTimedVisemes
          staticMode={false}
          reducedMotion={false}
        />,
      );
      expect(container.querySelector('#star-body')).toBeInTheDocument();
      expect(container.querySelector('#star-scarf')).toBeInTheDocument();
      expect(container.querySelector('#star-brows')).toBeInTheDocument();
      expect(container.querySelector('#star-eyes')).toBeInTheDocument();
      expect(container.querySelector('#star-mouth')).toBeInTheDocument();
      expect(container.querySelector('svg')).toHaveAttribute('data-mouth-pose', pose);
      unmount();
    }

    const { container: staticContainer } = render(
      <StarCharacter
        expression="neutral"
        mouthPose="open"
        isTalking
        hasTimedVisemes={false}
        staticMode
        reducedMotion
      />,
    );
    expect(staticContainer.querySelector('svg')).toHaveAttribute('data-mouth-pose', 'rest');
    expect(screen.getByText('Character speaking')).toBeInTheDocument();

    render(<Garland lightCount={3} reducedMotion={false} />);
    expect(screen.getByTestId('garland-count')).toHaveTextContent('3 lights lit');
  });

  it('starts host stage immediately, toggles QR, restores modal focus, and rejects stale events', async () => {
    const user = userEvent.setup();
    const fixture = createFixtureTransportWithControls();
    const createSpy = vi.spyOn(fixture.transport, 'createRoom');
    render(<App transport={fixture.transport} initialRoute="/" />);

    expect(screen.getByTestId('mode-badge')).toHaveTextContent('Fixture mode (demo)');
    const startBtn = screen.getByRole('button', { name: 'Start a Christmas toast' });
    await user.click(startBtn);

    expect(await screen.findByText('Invite guests')).toBeInTheDocument();
    const createdRoom = await createSpy.mock.results[0]!.value;
    await user.click(screen.getByRole('button', { name: 'Enable sound' }));
    // jsdom has no Web Audio. The stage must not claim a chime was heard.
    expect(await screen.findByText(/Browser blocked audio output/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Yes, sound works' })).toBeNull();
    const parameter = { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() };
    const start = vi.fn();
    vi.stubGlobal('AudioContext', class {
      currentTime = 0;
      createOscillator() { return { frequency: parameter, connect: vi.fn(), start, stop: vi.fn() }; }
      createGain() { return { gain: parameter, connect: vi.fn() }; }
      async close() {}
    });
    try {
      await user.click(screen.getByRole('button', { name: /Enable sound|Try sound again/i }));
      expect(start).toHaveBeenCalledTimes(2);
      await user.click(await screen.findByRole('button', { name: 'Yes, sound works' }));
    } finally {
      vi.unstubAllGlobals();
    }

    // Hide/show QR
    const qrToggle = screen.getByRole('button', { name: 'Hide QR' });
    await user.click(qrToggle);
    expect(screen.getByRole('button', { name: 'Show QR' })).toBeInTheDocument();

    // Open Close toast modal, close with Escape, confirm focus returns to trigger
    const closeTrigger = screen.getByRole('button', { name: 'Close toast' });
    await user.click(closeTrigger);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(closeTrigger);

    // Inject stale PLAYBACK event with revision 0 (< current revision) -> must be ignored
    const currentRooms = await fixture.transport.snapshot({
      roomId: createdRoom.roomId,
      role: 'stage',
      credential: createdRoom.displayCredential,
    });
    expect(currentRooms.state.revision).toBeGreaterThanOrEqual(1);
    const stalePlayback = FIXTURE_EXAMPLE_EVENTS.PLAYBACK as Extract<
      ServerEvent,
      { type: 'PLAYBACK' }
    >;
    act(() => {
      fixture.injectServerEvent(createdRoom.roomId, {
        ...stalePlayback,
        roomId: createdRoom.roomId,
        revision: 0,
        caption: 'STALE_SHOULD_NOT_APPEAR',
      });
    });
    expect(screen.queryByText('STALE_SHOULD_NOT_APPEAR')).not.toBeInTheDocument();

    const fetchMedia = vi.spyOn(fixture.transport, 'fetchMedia').mockImplementation(
      () => new Promise(() => {}),
    );
    const playback = {
      ...stalePlayback, roomId: createdRoom.roomId, revision: currentRooms.state.revision + 1,
      leaseExpiresAt: Date.now() + 3500, expiry: Date.now() + 30000,
    };
    act(() => fixture.injectServerEvent(createdRoom.roomId, playback));
    expect(fetchMedia).toHaveBeenCalledTimes(1);
    act(() => fixture.injectServerEvent(createdRoom.roomId, { ...playback }));
    expect(fetchMedia).toHaveBeenCalledTimes(1);
  });

  it('keeps drafts private in Myself mode, enforces 200-char limit, and handles slow edit + blocked speech fallback', async () => {
    const user = userEvent.setup();
    const fixture = createFixtureTransportWithControls({ prepareDelayMs: 180 });
    const sessions = await createFixtureSessions(fixture.transport);
    await fixture.transport.send(sessions.stageSession, {
      v: PROTOCOL_VERSION,
      requestId: 'sr-1',
      roomId: sessions.room.roomId,
      kind: 'STAGE_READY',
      payload: { audioEnabled: true },
    });

    const sendSpy = vi.spyOn(fixture.transport, 'send');
    const invite = `${sessions.room.roomId}.${sessions.room.guestInviteSecret}`;

    render(
      <App
        transport={fixture.transport}
        initialRoute="/join"
        initialInviteOverride={invite}
      />,
    );

    expect(await screen.findByTestId('invite-ready-pill')).toHaveTextContent(
      'Room: Christmas Toast',
    );
    await user.type(screen.getByLabelText('Your name'), 'Asha');
    await user.click(screen.getByRole('button', { name: 'Join toast' }));

    await user.click(await screen.findByRole('button', { name: 'Save my place' }));
    expect(await screen.findByTestId('turn-banner')).toHaveTextContent("It's your turn");

    // Type private line and reorder cards
    const card1 = screen.getByLabelText('Private line 1');
    await user.type(card1, 'Private spoken draft only');
    const card2 = screen.getByLabelText('Private line 2');
    await user.type(card2, 'Second line for avatar');

    // Myself mode sends zero draft text
    await user.click(screen.getByRole('button', { name: 'Use Line 1' }));
    await user.click(screen.getByRole('button', { name: "I'll say this" }));
    expect(screen.getByTestId('self-reading-card')).toHaveTextContent('Private spoken draft only');

    const saySelfCalls = sendSpy.mock.calls.filter(([, cmd]) => cmd.kind === 'SAY_SELF');
    expect(saySelfCalls).toHaveLength(1);
    expect(JSON.stringify(saySelfCalls[0]?.[1])).not.toContain('Private spoken draft only');

    // Next moves locally to Line 2
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByTestId('self-reading-card')).toHaveTextContent('Second line for avatar');

    // Add card and reorder cards with accessible buttons
    await user.click(screen.getByRole('button', { name: '+ Add cue card' }));
    expect(screen.getByLabelText('Private line 3')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Move line 2 up' }));
    expect(screen.getByLabelText('Private line 1')).toHaveValue('Second line for avatar');
    await user.click(screen.getByRole('button', { name: 'Use Line 1' }));

    // Switch to Avatar mode independently without losing card text
    await user.click(screen.getByRole('radio', { name: 'Avatar' }));
    expect(screen.getByTestId('confirm-exact-words')).toHaveTextContent('Second line for avatar');

    // Over 200 codepoints disables Speak & Text buttons
    const line1Again = screen.getByLabelText('Private line 1');
    fireEvent.change(line1Again, { target: { value: 'a'.repeat(MAX_LINE_CODEPOINTS + 1) } });
    expect(screen.getByRole('button', { name: 'Speak this line once' })).toBeDisabled();
    fireEvent.change(line1Again, { target: { value: 'My friends saved me a seat.' } });

    // Start slow PREPARE, rapid double-click blocked, then edit one word -> cancels and never calls PLAY
    const speakBtn = screen.getByRole('button', { name: 'Speak this line once' });
    await user.dblClick(speakBtn);
    expect(screen.getByTestId('speech-status')).toHaveTextContent('Preparing');
    const prepareCallsAfterDbl = sendSpy.mock.calls.filter(([, cmd]) => cmd.kind === 'PREPARE');
    expect(prepareCallsAfterDbl).toHaveLength(1);

    fireEvent.change(line1Again, { target: { value: 'My friends saved me two seats.' } });
    const preparation = sendSpy.mock.calls.findIndex(([, cmd]) => cmd.kind === 'PREPARE');
    await act(async () => { await sendSpy.mock.results[preparation]!.value; });
    await waitFor(() => {
      const playCalls = sendSpy.mock.calls.filter(([, cmd]) => cmd.kind === 'PLAY');
      expect(playCalls).toHaveLength(0);
    });

    // Simulate speech failure -> clear error + Share as text fallback works
    fixture.options.failNextPrepare = 'SPEECH_UNAVAILABLE';
    await user.click(screen.getByRole('button', { name: 'Speak this line once' }));
    const fallbackBtn = await screen.findByRole('button', { name: 'Share as text instead' });
    expect(fallbackBtn).toBeInTheDocument();

    await user.click(fallbackBtn);
    await waitFor(() => {
      const textCalls = sendSpy.mock.calls.filter(([, cmd]) => cmd.kind === 'SHOW_TEXT');
      expect(textCalls).toHaveLength(1);
    });
  });

  it('shows disconnected badge when transport reports disconnect', async () => {
    const user = userEvent.setup();
    const fixture = createFixtureTransportWithControls({ simulateDisconnect: true });
    const sessions = await createFixtureSessions(fixture.transport);

    render(
      <App
        transport={fixture.transport}
        initialRoute="/join"
        initialInviteOverride={`${sessions.room.roomId}.${sessions.room.guestInviteSecret}`}
      />,
    );
    await user.type(screen.getByLabelText('Your name'), 'Rohan');
    await user.click(screen.getByRole('button', { name: 'Join toast' }));

    expect(await screen.findByTestId('connection-badge')).toHaveTextContent('Offline');
  });
});
