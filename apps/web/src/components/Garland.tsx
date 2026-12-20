export interface GarlandProps {
  lightCount: number;
  reducedMotion: boolean;
}

const BULB_PALETTE = ['#ffd27d', '#ff8b7b', '#7be0b4', '#f4b942'];

export function Garland({ lightCount, reducedMotion }: GarlandProps) {
  const visibleBulbs = Math.max(0, Math.min(24, lightCount));
  const width = 520;
  const span = width - 48;

  return (
    <div className="garland-bar" aria-label={`Festive garland with ${lightCount} lit ${lightCount === 1 ? 'bulb' : 'bulbs'}`}>
      {visibleBulbs > 0 && <svg className="garland-svg" viewBox="0 0 520 44" aria-hidden="true">
        <path
          d="M 12 10 Q 130 28 260 12 Q 390 28 508 10"
          fill="none"
          stroke="#61a294"
          strokeWidth="3.5"
          strokeLinecap="round"
        />
        {Array.from({ length: visibleBulbs }, (_, index) => {
          const t = (index + 1) / (visibleBulbs + 1);
          const x = 24 + t * span;
          const wave = Math.abs(Math.sin(t * Math.PI * 2));
          const y = 19 + wave * 8;
          const color = BULB_PALETTE[index % BULB_PALETTE.length]!;
          return (
            <g key={index}>
              <line x1={x} y1={y - 8} x2={x} y2={y - 3} stroke="#8ea99f" strokeWidth="2" />
              <circle
                cx={x}
                cy={y + 4}
                r="6.5"
                fill={color}
                className={reducedMotion ? undefined : 'garland-bulb-glow'}
              />
            </g>
          );
        })}
      </svg>}
      <span className="status-pill" data-testid="garland-count">
        {lightCount} {lightCount === 1 ? 'light lit' : 'lights lit'}
      </span>
    </div>
  );
}
