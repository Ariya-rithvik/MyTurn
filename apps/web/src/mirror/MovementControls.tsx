import type { Portrait } from './PhotoAvatar.js';
import { defaults } from './expressiveMotion.js';

export function MovementControls({
  photo,
  set,
  locked = false,
}: {
  photo: Portrait;
  locked?: boolean;
  set: (photo: Portrait) => void;
}) {
  const sliders = [
    ['gain', 'Small movement boost', 1, 3, 0.1],
    ['browGain', 'Brow sensitivity', 0.5, 5, 0.1],
    ['smileGain', 'Smile sensitivity', 0.5, 5, 0.1],
    ['speechGain', 'Speech movement', 0.35, 1.25, 0.05],
  ] as const;
  return (
    <div className="movement-controls">
      {sliders.map(([key, label, min, max, step]) => {
        const value = photo[key] ?? defaults[key];
        return (
          <label key={key}>
            {label}
            <input
              disabled={locked}
              aria-label={label}
              type="range"
              min={min}
              max={max}
              step={step}
              value={value}
              onChange={(e) => set({ ...photo, [key]: e.currentTarget.valueAsNumber })}
            />
            <b>{value.toFixed(key === 'speechGain' ? 2 : 1)}×</b>
          </label>
        );
      })}
    </div>
  );
}
