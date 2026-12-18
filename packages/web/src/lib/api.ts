export function resolveApiBase(): string {
  if (typeof window !== 'undefined') {
    const envUrl = process.env.NEXT_PUBLIC_API_URL?.trim();
    if (envUrl) return envUrl;
    // Same-origin behind nginx reverse proxy in production (e.g. https://autonomy.schreinercontentsystems.com)
    if (window.location.port !== '7941' && window.location.port !== '3000') {
      return window.location.origin;
    }
    return 'http://localhost:7940';
  }
  return process.env.API_INTERNAL_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:7940';
}

export const API_BASE =
  process.env.NEXT_PUBLIC_API_URL?.trim() || 'http://localhost:7940';

const TOKEN_STORAGE_KEY = 'ta_cockpit_token';

export function getStoredToken(): string | null {
  if (typeof window === 'undefined') return null;
  return window.localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setStoredToken(token: string): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
}

export function clearStoredToken(): void {
  if (typeof window === 'undefined') return;
  window.localStorage.removeItem(TOKEN_STORAGE_KEY);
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
    const token = getStoredToken();
    if (token) {
      reqHeaders.Authorization = `Bearer ${token}`;
    }
  }

  let res: Response;
  try {
    res = await fetch(`${resolveApiBase().replace(/\/$/, '')}${path}`, {
      ...rest,
      headers: reqHeaders,
    });
  } catch (err) {
    throw new Error(
      err instanceof Error ? `Network error: ${err.message}` : 'Unable to reach control plane',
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
    const errMsg =
      (data as { error?: unknown } | null)?.error &&
      typeof (data as { error?: unknown }).error === 'string'
        ? String((data as { error?: unknown }).error)
        : `Request failed with HTTP ${res.status}`;
    throw new Error(errMsg);
  }

  return data as T;
}

export function formatCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}
