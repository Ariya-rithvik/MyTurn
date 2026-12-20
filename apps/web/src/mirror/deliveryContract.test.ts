import { describe, expect, it } from 'vitest';
import { compareProtectedSpans, createTurnId, resolveDelivery } from './deliveryContract.js';

describe('deliveryContract', () => {
  it('never routes private preview to virtualMic even when hub is armed', () => {
    const res = resolveDelivery('preview', { callArmed: true, confirmed: true, presentationOpen: true });
    expect(res.destination).toBe('private');
    expect(res.allowPublicAudio).toBe(false);
    expect(res.allowPublicCaption).toBe(false);
    expect(res.allowPublicMotion).toBe(false);

    const draft = resolveDelivery('draft', { callArmed: true, confirmed: true });
    expect(draft.destination).toBe('private');
    expect(draft.allowPublicAudio).toBe(false);

    const pause = resolveDelivery('typing-pause', { callArmed: true, confirmed: true });
    expect(pause.destination).toBe('private');
    expect(pause.allowPublicAudio).toBe(false);
  });

  it('routes confirmed public send to virtualMic only when armed and confirmed', () => {
    const blockedDisarmed = resolveDelivery('call-send', { callArmed: false, confirmed: true });
    expect(blockedDisarmed.destination).toBe('private');
    expect(blockedDisarmed.allowPublicAudio).toBe(false);

    const blockedUnconfirmed = resolveDelivery('call-send', { callArmed: true, confirmed: false });
    expect(blockedUnconfirmed.destination).toBe('private');
    expect(blockedUnconfirmed.allowPublicAudio).toBe(false);

    const allowed = resolveDelivery('call-send', { callArmed: true, confirmed: true });
    expect(allowed.destination).toBe('virtualMic');
    expect(allowed.allowPublicAudio).toBe(true);
    expect(allowed.allowPublicCaption).toBe(true);
    expect(allowed.allowPublicMotion).toBe(true);

    const presentation = resolveDelivery('present', { callArmed: false, confirmed: true, presentationOpen: true });
    expect(presentation.destination).toBe('presentation');
    expect(presentation.allowPublicAudio).toBe(false);
    expect(presentation.allowPublicCaption).toBe(true);
  });

  it('generates distinct turn IDs', () => {
    const a = createTurnId();
    const b = createTurnId();
    expect(a).not.toBe(b);
    expect(a.startsWith('turn_')).toBe(true);
  });

  it('detects missing, duplicated, reordered, and negation-changed protected spans', () => {
    const clean = compareProtectedSpans(
      'Please give me a moment. I can deliver the Q3 proposal for $45,000 by October 15.',
      'Please give me a moment. I can deliver the Q3 proposal for $45,000 by October 15.',
    );
    expect(clean.ok).toBe(true);
    expect(clean.warnings).toEqual([]);

    const changedAmount = compareProtectedSpans('budget $45,000 by October 15', 'budget $15,000 by October 15');
    expect(changedAmount.ok).toBe(false);

    const droppedDuplicate = compareProtectedSpans('$45,000 and $45,000', '$45,000');
    expect(droppedDuplicate.ok).toBe(false);

    const reordered = compareProtectedSpans('phase 1 is $15,000, phase 2 is $45,000', 'phase 1 is $45,000, phase 2 is $15,000');
    expect(reordered.ok).toBe(false);

    const negationFlip = compareProtectedSpans('We do not confirm October 15.', 'We confirm October 15.');
    expect(negationFlip.ok).toBe(false);
  });
});
