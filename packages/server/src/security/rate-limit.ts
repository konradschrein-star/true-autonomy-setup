import type { Context, MiddlewareHandler } from 'hono';

interface Bucket {
  count: number;
  resetAtMs: number;
}

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
}

function clientKey(c: Context, prefix: string): string {
  const fwd = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
  const realIp = c.req.header('x-real-ip')?.trim();
  const ip = fwd || realIp || 'local';
  return `${prefix}:${ip}`;
}

/**
 * Lightweight fixed-window in-memory rate limiter for auth and public portal routes.
 */
export function createRateLimiter(options: RateLimitOptions): MiddlewareHandler {
  const buckets = new Map<string, Bucket>();
  let ops = 0;

  return async (c, next) => {
    const now = Date.now();
    if (++ops % 200 === 0) {
      for (const [k, b] of buckets.entries()) {
        if (b.resetAtMs <= now) buckets.delete(k);
      }
    }

    const key = clientKey(c, options.keyPrefix);
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAtMs <= now) {
      bucket = { count: 0, resetAtMs: now + options.windowMs };
      buckets.set(key, bucket);
    }

    bucket.count += 1;
    const remaining = Math.max(0, options.maxRequests - bucket.count);
    c.header('X-RateLimit-Limit', String(options.maxRequests));
    c.header('X-RateLimit-Remaining', String(remaining));

    if (bucket.count > options.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAtMs - now) / 1000));
      c.header('Retry-After', String(retryAfterSec));
      return c.json({ error: 'Too many requests. Please slow down and try again shortly.' }, 429);
    }

    await next();
  };
}
