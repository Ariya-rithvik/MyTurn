import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FACE_DETAIL_KEYS, neutral, type FaceDetails, type Pose } from '@myturn/protocol';
import HumanAvatar, { hasDocumentedRigRights, resolveRigStyle } from './HumanAvatar.js';

describe('HumanAvatar rig qualification and Studio fallback', () => {
  it('requires documented rights for modification, redistribution, meeting use, texture rights, and attribution', () => {
    expect(hasDocumentedRigRights({
      modification: true,
      redistribution: true,
      meetingUse: true,
      textureRightsVerified: true,
      attribution: 'CC-BY-4.0 verified test asset',
    })).toBe(true);

    expect(hasDocumentedRigRights({
      modification: true,
      redistribution: false,
      meetingUse: true,
      textureRightsVerified: true,
      attribution: 'Missing redistribution rights',
    })).toBe(false);

    expect(hasDocumentedRigRights({
      modification: true,
      redistribution: true,
      meetingUse: true,
      textureRightsVerified: false,
      attribution: '',
    })).toBe(false);
  });

  it('retains Studio and Winter and falls back to Studio when rights or asset load fail', () => {
    expect(resolveRigStyle('studio', null, false)).toEqual({ style: 'studio', fallbackReason: 'none' });
    expect(resolveRigStyle('winter', null, false)).toEqual({ style: 'winter', fallbackReason: 'none' });

    const unverified = {
      url: '/assets/unverified.glb',
      license: {
        modification: true,
        redistribution: true,
        meetingUse: false,
        textureRightsVerified: true,
        attribution: 'Blocked meeting use',
      },
    };
    expect(resolveRigStyle('winter', unverified, false)).toEqual({ style: 'studio', fallbackReason: 'rights' });

    const verifiedMissing = {
      url: '/assets/missing.glb',
      license: {
        modification: true,
        redistribution: true,
        meetingUse: true,
        textureRightsVerified: true,
        attribution: 'Verified attribution',
      },
    };
    expect(resolveRigStyle('winter', verifiedMissing, false)).toEqual({ style: 'winter', fallbackReason: 'none' });
    expect(resolveRigStyle('winter', verifiedMissing, true)).toEqual({ style: 'studio', fallbackReason: 'load' });
  });

  it('falls back safely when WebGL is absent and attempts asset load only when rights are verified', async () => {
    const details = Object.fromEntries(FACE_DETAIL_KEYS.map((k, i) => [k, i % 2 === 0 ? 0.35 : 0.1])) as FaceDetails;
    const crossedLeft = Array.from({ length: 63 }, (_, i) => (i % 3 === 0 ? 0.45 : 0.2));
    const crossedRight = Array.from({ length: 63 }, (_, i) => (i % 3 === 0 ? -0.45 : 0.2));
    const pose: Pose = {
      face: { ...neutral, jaw: 0.45, yaw: 0.22, pitch: -0.1, roll: 0.08, lookX: 0.3, lookY: -0.2 },
      details,
      hands: [crossedLeft, crossedRight],
      handSides: ['left', 'right'],
    };

    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const deniedLoad = vi.fn(async () => true);
      const { rerender } = render(
        <HumanAvatar
          pose={pose}
          live={{ style: 'winter', expression: 'smiling', mouthPose: 'wide', speaking: true }}
          externalRig={{
            url: '/assets/blocked.glb',
            license: {
              modification: true,
              redistribution: true,
              meetingUse: false,
              textureRightsVerified: true,
              attribution: 'No meeting rights',
            },
            load: deniedLoad,
          }}
        />,
      );
      expect(deniedLoad).not.toHaveBeenCalled();

      const missingLoad = vi.fn(async () => false);
      rerender(
        <HumanAvatar
          pose={pose}
          live={{ style: 'winter', expression: 'smiling', mouthPose: 'wide', speaking: true }}
          externalRig={{
            url: '/assets/missing.glb',
            license: {
              modification: true,
              redistribution: true,
              meetingUse: true,
              textureRightsVerified: true,
              attribution: 'Test Artist',
            },
            load: missingLoad,
          }}
        />,
      );

      await waitFor(() => {
        expect(missingLoad).toHaveBeenCalledTimes(1);
      });
      const fallbackText = await screen.findByRole('alert');
      expect(fallbackText).toHaveTextContent('3D rendering is unavailable');
    } finally {
      consoleErrorSpy.mockRestore();
      getContextSpy.mockRestore();
    }
  });
});
