export interface ParsedInvite {
  roomId: string;
  inviteSecret: string;
}

export function buildInviteFragment(roomId: string, inviteSecret: string): string {
  return `#invite=${encodeURIComponent(roomId)}.${encodeURIComponent(inviteSecret)}`;
}

export function buildJoinUrl(origin: string, roomId: string, inviteSecret: string): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  return `${cleanOrigin}/join${buildInviteFragment(roomId, inviteSecret)}`;
}

export function parseInviteString(raw: string): ParsedInvite | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let token = trimmed;
  const hashIndex = trimmed.indexOf('#');
  if (hashIndex >= 0) {
    const fragment = trimmed.slice(hashIndex + 1);
    const params = new URLSearchParams(fragment);
    const inviteParam = params.get('invite');
    if (inviteParam) {
      token = inviteParam;
    } else if (fragment.startsWith('invite=')) {
      token = decodeURIComponent(fragment.slice('invite='.length));
    }
  } else if (trimmed.startsWith('invite=')) {
    token = decodeURIComponent(trimmed.slice('invite='.length));
  }

  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx >= token.length - 1) {
    return null;
  }

  try {
    const roomId = decodeURIComponent(token.slice(0, dotIdx)).trim();
    const inviteSecret = decodeURIComponent(token.slice(dotIdx + 1)).trim();
    if (!roomId || !inviteSecret || roomId.length > 64 || inviteSecret.length > 128) {
      return null;
    }
    return { roomId, inviteSecret };
  } catch {
    return null;
  }
}
