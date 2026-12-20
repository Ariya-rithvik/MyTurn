import type { ConnectionStatus, TransportMode } from '@myturn/protocol';

export interface StatusBadgeProps {
  mode: TransportMode;
  connectionStatus?: ConnectionStatus;
  audioSource?: 'aws-polly' | 'browser-speech' | 'local-mock' | 'fixture-mock' | null;
}

export function StatusBadge({ mode, connectionStatus, audioSource }: StatusBadgeProps) {
  const modeLabel =
    mode === 'fixture'
      ? 'Fixture mode (demo)'
      : mode === 'local'
        ? 'Local server'
        : 'AWS';

  const statusLabel =
    connectionStatus === 'connected'
      ? 'Connected'
      : connectionStatus === 'connecting'
        ? 'Connecting'
        : connectionStatus === 'reconnecting'
          ? 'Reconnecting'
          : connectionStatus === 'closed'
            ? 'Toast closed'
            : 'Offline';

  const dotClass =
    connectionStatus === 'connected'
      ? 'status-dot'
      : connectionStatus === 'disconnected' || connectionStatus === 'closed'
        ? 'status-dot status-dot--danger'
        : 'status-dot status-dot--warn';

  const pillClass =
    connectionStatus === 'disconnected' || connectionStatus === 'closed'
      ? 'status-pill status-pill--danger'
      : mode === 'fixture' || mode === 'local' || connectionStatus !== 'connected'
        ? 'status-pill status-pill--warn'
        : 'status-pill';

  return (
    <div className="badge-row">
      <span className={pillClass} data-testid="mode-badge">
        {modeLabel}
      </span>
      {connectionStatus && <span className="status-pill" data-testid="connection-badge">
        <span className={dotClass} aria-hidden="true" />
        {statusLabel}
      </span>}
      {audioSource && <span className="status-pill">{audioSource === 'browser-speech'
        ? 'Device voice' : audioSource === 'aws-polly' ? 'Amazon Polly' : 'Test tone'}</span>}
    </div>
  );
}
