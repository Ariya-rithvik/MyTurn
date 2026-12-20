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
        viewBox="0 0 200 194"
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
          <radialGradient id="starWarmFill" cx="42%" cy="32%" r="72%">
            <stop offset="0%" stopColor="#fff1ae" />
            <stop offset="65%" stopColor="#ffcd52" />
            <stop offset="100%" stopColor="#ff9124" />
          </radialGradient>
        </defs>

        <g className="stardust" fill="#ffe6a0">
          <path d="M36 23q1 10 8 11-7 1-8 11-1-10-8-11 7-1 8-11M165 7q1 14 10 15-9 1-10 15-1-14-10-15 9-1 10-15M188 106q1 9 7 10-6 1-7 10-1-9-7-10 6-1 7-10M11 124q1 6 5 7-4 1-5 7-1-6-5-7 4-1 5-7"/>
          <circle cx="47" cy="13" r="1.4"/><circle cx="177" cy="43" r="2"/><circle cx="26" cy="110" r="2"/>
        </g>
        <g id="star-body">
          <path
            d="M86 24 Q100 -1 114 24 L132 55 L171 61 Q195 65 178 85 L149 112 L155 153 Q157 179 134 167 L100 148 L64 168 Q43 177 45 154 L52 113 L23 85 Q4 65 31 61 L69 55 Z"
            fill="url(#starWarmFill)"
            stroke="#ffe891"
            strokeWidth="3"
            strokeLinejoin="round"
          />
          <path d="M78 52L92 27Q98 17 104 20M56 64L32 68Q22 70 27 79" fill="none" stroke="#fff8d8" strokeWidth="4" strokeLinecap="round" opacity=".8"/>
          <ellipse cx="68" cy="102" rx="10" ry="6.5" fill="#ff8765" opacity=".72"/>
          <ellipse cx="132" cy="102" rx="10" ry="6.5" fill="#ff8765" opacity=".72"/>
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
        <g id="star-eyes" transform="translate(0 -1)">
          <circle cx="82" cy="87" r="6.1" fill="#2d170f" />
          <circle cx="118" cy="87" r="6.1" fill="#2d170f" />
          <circle cx="83.6" cy="85.2" r="1.9" fill="#fffaf0" />
          <circle cx="119.6" cy="85.2" r="1.9" fill="#fffaf0" />
        </g>

        {/* Mouth layer */}
        <g id="star-mouth">{renderMouthPath(effectivePose)}</g>

        {/* Winter scarf layer */}
        <g id="star-scarf">
          <path d="M132 124Q159 126 173 145L163 161Q151 145 130 144Z" fill="#96223c"/>
          <path d="M127 135Q148 152 177 132L186 149Q153 173 122 148Z" fill="#da3742"/>
          <path d="M162 140l9 16m-4-18 9 16m4-21 6-4m-3 9 6-4m-3 9 6-4m-4 9 6-4" stroke="#fff1cc" strokeWidth="2.5"/>
          <path d="M51 116Q101 135 149 116Q159 116 155 135Q153 142 141 144Q94 158 47 139Q39 136 43 123Q44 115 51 116" fill="#b32038"/>
          <path d="M50 115Q100 133 149 115Q158 114 154 130Q98 152 44 133Q40 117 50 115" fill="#eb4342"/>
          <path d="M65 120l-5 23m11-21-5 23m24-20-2 23m8-23-1 24m22-26 4 24m2-25 5 24" stroke="#fff0cf" strokeWidth="3"/>
          <path d="M134 118q21-10 21 12t-20 17q-9-2-8-14t7-15" fill="#c72738"/>
          <path d="M131 125q12-6 20-1" stroke="#fe7460" fill="none" strokeWidth="3" strokeLinecap="round"/>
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
