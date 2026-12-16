import { useEffect, useMemo, useState } from 'react';
import { createTransport, type Transport } from './transport/index.js';
import { HostStageView } from './views/HostStageView.js';
import { GuestPhoneView } from './views/GuestPhoneView.js';

export interface AppProps {
  transport?: Transport;
  initialRoute?: '/' | '/join';
  initialInviteOverride?: string;
}

function getSystemReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function getInitialRoute(): '/' | '/join' {
  if (typeof window !== 'undefined' && window.location.pathname.startsWith('/join')) {
    return '/join';
  }
  return '/';
}

export function App({ transport: providedTransport, initialRoute, initialInviteOverride }: AppProps) {
  const transport = useMemo(() => providedTransport ?? createTransport(), [providedTransport]);
  const [route, setRoute] = useState<'/' | '/join'>(() => initialRoute ?? getInitialRoute());
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => getSystemReducedMotion());

  useEffect(() => {
    const onPopState = () => {
      setRoute(getInitialRoute());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (!providedTransport) {
      return () => transport.close();
    }
    return undefined;
  }, [providedTransport, transport]);

  const navigate = (next: '/' | '/join') => {
    if (typeof window !== 'undefined') {
      window.history.pushState(null, '', next);
    }
    setRoute(next);
  };

  return (
    <div className={reducedMotion ? 'reduced-motion' : undefined}>
      {route === '/join' ? (
        <GuestPhoneView
          transport={transport}
          onNavigateHome={() => navigate('/')}
          {...(initialInviteOverride !== undefined ? { initialInviteOverride } : {})}
        />
      ) : (
        <HostStageView
          transport={transport}
          reducedMotion={reducedMotion}
          onToggleReducedMotion={() => setReducedMotion((v) => !v)}
          onNavigateJoin={() => navigate('/join')}
        />
      )}
    </div>
  );
}
