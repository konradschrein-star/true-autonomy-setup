export function resolveApiBase(): string {
  if (typeof window !== 'undefined') {
    const envUrl = process.env.NEXT_PUBLIC_API_URL?.trim();
    if (envUrl) return envUrl;
    if (window.location.port === '7941' || window.location.port === '3000') {
      return `${window.location.protocol}//${window.location.hostname}:7940`;
    }
    return window.location.origin;
  }
  return process.env.API_INTERNAL_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:7940';
}

export const API_BASE =
  process.env.NEXT_PUBLIC_API_URL?.trim() || 'http://localhost:7940';

const TOKEN_STORAGE_KEY = 'ta_cockpit_token';

/**
 * Legacy token helpers kept only for backward compatibility with cross-origin local dev
 * where browsers may block third-party cookies. Production uses HttpOnly `ta_session` cookies.
 */
export function getStoredToken(): string | null {
  if (typeof window === 'undefined') return null;
  return window.localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setStoredToken(_token: string): void {
  // Primary session transport is now HttpOnly `ta_session` cookie set by the server.
  // Clear any legacy localStorage token to eliminate XSS token exposure.
  clearStoredToken();
}

export function clearStoredToken(): void {
  if (typeof window === 'undefined') return;
  window.localStorage.removeItem(TOKEN_STORAGE_KEY);
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

function formatErrorPayload(errorVal: unknown, status: number): string {
  if (typeof errorVal === 'string' && errorVal.trim()) {
    return errorVal;
  }
  if (errorVal && typeof errorVal === 'object') {
    const obj = errorVal as {
      formErrors?: unknown;
      fieldErrors?: Record<string, unknown>;
    };
    const parts: string[] = [];
    if (Array.isArray(obj.formErrors)) {
      for (const msg of obj.formErrors) {
        if (typeof msg === 'string' && msg) parts.push(msg);
      }
    }
    if (obj.fieldErrors && typeof obj.fieldErrors === 'object') {
      for (const [field, msgs] of Object.entries(obj.fieldErrors)) {
        if (Array.isArray(msgs) && msgs.length > 0) {
          parts.push(`${field}: ${msgs.filter((m) => typeof m === 'string').join(', ')}`);
        }
      }
    }
    if (parts.length > 0) return parts.join('; ');
  }
  return `Request failed with HTTP ${status}`;
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { auth?: boolean } = {},
): Promise<T> {
  const { auth = true, headers, ...rest } = options;
  const reqHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(headers as Record<string, string> | undefined),
  };

  if (auth) {
    const legacyToken = getStoredToken();
    if (legacyToken) {
      reqHeaders.Authorization = `Bearer ${legacyToken}`;
    }
  }

  let res: Response;
  try {
    res = await fetch(`${resolveApiBase().replace(/\/$/, '')}${path}`, {
      ...rest,
      credentials: 'include',
      headers: reqHeaders,
    });
  } catch (err) {
    throw new ApiError(
      err instanceof Error ? `Network error: ${err.message}` : 'Unable to reach control plane',
      0,
    );
  }

  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }

  if (!res.ok) {
    const errMsg = formatErrorPayload((data as { error?: unknown } | null)?.error, res.status);
    throw new ApiError(errMsg, res.status);
  }

  return data as T;
}

export function formatCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}
