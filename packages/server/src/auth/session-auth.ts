import { hmacSha256Hex, timingSafeEqualStr } from '@true-autonomy/core';

export interface CockpitSessionPayload {
  userId: string;
  tenantId: string;
  email: string;
  role: 'owner' | 'core_ops';
  exp: number;
}

const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

export function signCockpitSession(
  payload: Omit<CockpitSessionPayload, 'exp'>,
  secret: string,
  ttlSeconds = SESSION_TTL_SECONDS,
): string {
  const full: CockpitSessionPayload = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(full), 'utf8').toString('base64url');
  const sig = hmacSha256Hex(secret, encoded);
  return `ta_sess_${encoded}.${sig}`;
}

export function verifyCockpitSession(
  token: string,
  secret: string,
): CockpitSessionPayload | null {
  if (!token.startsWith('ta_sess_')) return null;
  const body = token.slice('ta_sess_'.length);
  const dotIdx = body.lastIndexOf('.');
  if (dotIdx <= 0) return null;

  const encoded = body.slice(0, dotIdx);
  const providedSig = body.slice(dotIdx + 1);
  const expectedSig = hmacSha256Hex(secret, encoded);
  if (!timingSafeEqualStr(expectedSig, providedSig)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8'),
    ) as CockpitSessionPayload;
    if (!parsed.userId || !parsed.tenantId || !parsed.exp) return null;
    if (parsed.exp <= Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}
