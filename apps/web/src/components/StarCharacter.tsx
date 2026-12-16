import type { ExpressionId, MouthPose } from '@myturn/protocol';

export interface StarCharacterProps {
  expression: ExpressionId;
  mouthPose: MouthPose;
  isTalking: boolean;
  hasTimedVisemes: boolean;
  staticMode: boolean;
  reducedMotion: boolean;
}

function renderMouthPath(pose: MouthPose) {
  switch (pose) {
    case 'closed':
      return (
        <path
          d="M 88 106 Q 100 107 112 106"
          fill="none"
          stroke="#4b2416"
          strokeWidth="3.5"
          strokeLinecap="round"
        />
      );
    case 'open':
      return (
        <ellipse
          cx="100"
          cy="108"
          rx="10.5"
          ry="8.5"
          fill="#5c1f24"
          stroke="#4b2416"
          strokeWidth="2.5"
        />
      );
    case 'rounded':
      return (
        <ellipse
          cx="100"
          cy="108"
          rx="6.5"
          ry="8"
          fill="#5c1f24"
          stroke="#4b2416"
          strokeWidth="2.5"
        />
      );
    case 'wide':
      return (
        <path
          d="M 85 104 Q 100 116 115 104 Q 100 108 85 104 Z"
          fill="#5c1f24"
          stroke="#4b2416"
          strokeWidth="2.5"
          strokeLinejoin="round"
        />
      );
    case 'teeth':
      return (
        <g>
          <rect
            x="87"
            y="103"
            width="26"
            height="9"
            rx="4"
            fill="#5c1f24"
            stroke="#4b2416"
            strokeWidth="2.2"
          />
          <rect x="90" y="104" width="20" height="3.5" rx="1.5" fill="#fffaf0" />
        </g>
      );
    case 'rest':
    default:
      return (
        <path
          d="M 88 104 Q 100 113 112 104"
          fill="none"
          stroke="#4b2416"
          strokeWidth="3.2"
          strokeLinecap="round"
        />
      );
  }
}

export function StarCharacter({
  expression,
  mouthPose,
  isTalking,
  hasTimedVisemes,
  staticMode,
  reducedMotion,
}: StarCharacterProps) {
  const effectivePose: MouthPose =
    staticMode && isTalking ? 'rest' : mouthPose;

  const animateFloat = !staticMode && !reducedMotion;

  return (
    <div className="stage-character-zone">
      <svg
        viewBox="0 0 200 195"
        role="img"
        aria-label={
          isTalking
            ? `Winter star character speaking with ${expression} expression`
            : `Winter star character resting with ${expression} expression`
        }
        className={animateFloat ? 'star-svg star-float' : 'star-svg'}
        data-mouth-pose={effectivePose}
        data-expression={expression}
      >
        <defs>
          <radialGradient id="starWarmFill" cx="45%" cy="38%" r="65%">
            <stop offset="0%" stopColor="#ffe58f" />
            <stop offset="65%" stopColor="#f4b942" />
            <stop offset="100%" stopColor="#d88f24" />
          </radialGradient>
        </defs>

        {/* Restrained warm light halo */}
        <circle
          cx="100"
          cy="95"
          r="76"
          fill={isTalking ? 'rgba(244, 185, 66, 0.16)' : 'rgba(244, 185, 66, 0.08)'}
        />

        {/* Star body layer */}
        <g id="star-body">
          <path
            d="M100 16 L122 61 L171 67 L135 101 L144 150 L100 126 L56 150 L65 101 L29 67 L78 61 Z"
            fill="url(#starWarmFill)"
            stroke="#ffecb8"
            strokeWidth="3"
            strokeLinejoin="round"
          />
          <circle cx="76" cy="98" r="6" fill="rgba(214, 96, 84, 0.28)" />
          <circle cx="124" cy="98" r="6" fill="rgba(214, 96, 84, 0.28)" />
        </g>

        {/* Brows layer */}
        <g id="star-brows">
          {expression === 'smiling' ? (
            <>
              <path
                d="M 74 75 Q 82 69 90 74"
                fill="none"
                stroke="#4b2416"
                strokeWidth="2.8"
                strokeLinecap="round"
              />
              <path
                d="M 110 74 Q 118 69 126 75"
                fill="none"
                stroke="#4b2416"
                strokeWidth="2.8"
                strokeLinecap="round"
              />
            </>
          ) : (
            <>
              <path
                d="M 75 76 L 89 76"
                fill="none"
                stroke="#4b2416"
                strokeWidth="2.8"
                strokeLinecap="round"
              />
              <path
                d="M 111 76 L 125 76"
                fill="none"
                stroke="#4b2416"
                strokeWidth="2.8"
                strokeLinecap="round"
              />
            </>
          )}
        </g>

        {/* Eyes layer */}
        <g id="star-eyes">
          <circle cx="82" cy="87" r="4.8" fill="#2d170f" />
          <circle cx="118" cy="87" r="4.8" fill="#2d170f" />
          <circle cx="83.6" cy="85.2" r="1.5" fill="#fffaf0" />
          <circle cx="119.6" cy="85.2" r="1.5" fill="#fffaf0" />
        </g>

        {/* Mouth layer */}
        <g id="star-mouth">{renderMouthPath(effectivePose)}</g>

        {/* Winter scarf layer */}
        <g id="star-scarf">
          <path
            d="M 67 120 Q 100 133 133 120 L 138 134 Q 100 148 62 134 Z"
            fill="#b83242"
            stroke="#f7d7d9"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <path
            d="M 111 131 L 126 168 L 108 171 L 99 135 Z"
            fill="#9e2433"
            stroke="#f7d7d9"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <line x1="78" y1="126" x2="76" y2="136" stroke="#f4b942" strokeWidth="2.5" strokeLinecap="round" />
          <line x1="94" y1="129" x2="94" y2="140" stroke="#f4b942" strokeWidth="2.5" strokeLinecap="round" />
          <line x1="112" y1="128" x2="114" y2="138" stroke="#f4b942" strokeWidth="2.5" strokeLinecap="round" />
          <line x1="113" y1="168" x2="112" y2="176" stroke="#f7d7d9" strokeWidth="2" strokeLinecap="round" />
          <line x1="120" y1="168" x2="121" y2="176" stroke="#f7d7d9" strokeWidth="2" strokeLinecap="round" />
        </g>
      </svg>

      {isTalking && (staticMode || !hasTimedVisemes) && (
        <span className="status-pill" aria-live="polite">
          Character speaking
        </span>
      )}
    </div>
  );
}
