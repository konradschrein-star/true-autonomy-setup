import { hmacSha256Hex, timingSafeEqualStr } from '@true-autonomy/core';

export interface CockpitSessionPayload {
  userId: string;
  tenantId: string;
  email: string;
  role: 'owner' | 'core_ops';
  sv?: number;
  exp: number;
}

export interface TwoFactorChallengePayload {
  userId: string;
  tenantId: string;
  email: string;
  role: 'owner' | 'core_ops';
  sv: number;
  exp: number;
}

export const COCKPIT_COOKIE_NAME = 'ta_session';
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const CHALLENGE_TTL_SECONDS = 5 * 60;

export function signCockpitSession(
  payload: Omit<CockpitSessionPayload, 'exp'>,
  secret: string,
  ttlSeconds = SESSION_TTL_SECONDS,
): string {
  const full: CockpitSessionPayload = {
    ...payload,
    sv: payload.sv ?? 1,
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

export function signTwoFactorChallenge(
  payload: Omit<TwoFactorChallengePayload, 'exp'>,
  secret: string,
): string {
  const full: TwoFactorChallengePayload = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + CHALLENGE_TTL_SECONDS,
  };
  const encoded = Buffer.from(JSON.stringify(full), 'utf8').toString('base64url');
  const sig = hmacSha256Hex(secret, `2fa:${encoded}`);
  return `ta_2fa_${encoded}.${sig}`;
}

export function verifyTwoFactorChallenge(
  token: string,
  secret: string,
): TwoFactorChallengePayload | null {
  if (!token.startsWith('ta_2fa_')) return null;
  const body = token.slice('ta_2fa_'.length);
  const dotIdx = body.lastIndexOf('.');
  if (dotIdx <= 0) return null;

  const encoded = body.slice(0, dotIdx);
  const providedSig = body.slice(dotIdx + 1);
  const expectedSig = hmacSha256Hex(secret, `2fa:${encoded}`);
  if (!timingSafeEqualStr(expectedSig, providedSig)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8'),
    ) as TwoFactorChallengePayload;
    if (!parsed.userId || !parsed.tenantId || !parsed.exp) return null;
    if (parsed.exp <= Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookieValue(
  cookieHeader: string | undefined,
  name: string,
): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      const raw = part.slice(idx + 1).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  return null;
}

export function buildSessionCookie(token: string, isSecure: boolean): string {
  const attrs = [
    `${COCKPIT_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (isSecure) attrs.push('Secure');
  return attrs.join('; ');
}

export function buildClearSessionCookie(isSecure: boolean): string {
  const attrs = [
    `${COCKPIT_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isSecure) attrs.push('Secure');
  return attrs.join('; ');
}
