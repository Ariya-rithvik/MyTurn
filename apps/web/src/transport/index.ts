import type { Transport, TransportMode } from '@myturn/protocol';
import {
  createFixtureSessions,
  createFixtureTransportWithControls,
  FIXTURE_EXAMPLE_EVENTS,
  type FixtureBehaviorOptions,
  type FixtureControlHandle,
} from './fixtureTransport.js';
import { createHttpWsTransport } from './httpWsTransport.js';

export * from '@myturn/protocol';
export {
  createFixtureSessions,
  createFixtureTransportWithControls,
  FIXTURE_EXAMPLE_EVENTS,
  type FixtureBehaviorOptions,
  type FixtureControlHandle,
};

export interface CreateTransportOptions {
  mode?: TransportMode;
  apiBaseUrl?: string;
  wsUrl?: string;
  fixtureOptions?: FixtureBehaviorOptions;
}

export function resolveTransportMode(explicit?: TransportMode): TransportMode {
  if (explicit) return explicit;
  const envMode =
    typeof import.meta !== 'undefined' && import.meta.env
      ? (import.meta.env.VITE_TRANSPORT_MODE as string | undefined)
      : undefined;
  if (envMode === 'fixture' || envMode === 'local' || envMode === 'aws') {
    return envMode;
  }
  return 'local';
}

export function createTransport(options?: CreateTransportOptions): Transport {
  const mode = resolveTransportMode(options?.mode);
  if (mode === 'fixture') {
    return createFixtureTransportWithControls(options?.fixtureOptions).transport;
  }
  const envApi =
    options?.apiBaseUrl ??
    (typeof import.meta !== 'undefined' && import.meta.env
      ? (import.meta.env.VITE_API_BASE_URL as string | undefined)
      : undefined);
  const envWs =
    options?.wsUrl ??
    (typeof import.meta !== 'undefined' && import.meta.env
      ? (import.meta.env.VITE_WS_URL as string | undefined)
      : undefined);

  return createHttpWsTransport({
    mode,
    ...(envApi ? { apiBaseUrl: envApi } : {}),
    ...(envWs ? { wsUrl: envWs } : {}),
  });
}
