import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { cases, example } from './fixtures.js';
import { ObservationPanel } from './dashboard/ObservationPanel.js';
import { AdjustmentPanel } from './dashboard/AdjustmentPanel.js';

afterEach(cleanup);

it.each(cases)('renders both panels with synthetic inputs for %s', scene => {
  const {observation, adjustment} = example(scene);
  const tracked = observation.status === 'tracking';
  expect(observation.signals).toHaveLength(tracked ? 51 : 0);
  expect(observation.overview).toHaveLength(tracked ? 8 : 0);
  const panel = render(<ObservationPanel {...observation}/>);
  expect(panel.container.textContent?.trim()).toBeTruthy();
  panel.rerender(<AdjustmentPanel {...adjustment}/>);
  expect(panel.container.textContent?.trim()).toBeTruthy();
});
