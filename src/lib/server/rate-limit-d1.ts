import 'server-only';
import { query } from '@/lib/server/d1';

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfter?: number; // In seconds
}

interface RateLimitRow {
  count: number;
  window_start: string;
  locked_until: string | null;
}

export interface RateLimitEntry {
  count: number;
  windowStart: number;
  lockedUntil: number | null;
}

// In-memory test store for test environment when running without live Cloudflare credentials
const inMemoryLimits = new Map<string, RateLimitEntry>();

export const __oracleInstance = {
  reset: (key?: string) => {
    if (key) inMemoryLimits.delete(key);
    else inMemoryLimits.clear();
  },
};

/**
 * Parse SQLite datetime ('YYYY-MM-DD HH:MM:SS'), ISO 8601 string, or epoch to millisecond epoch
 */
function parseDateMs(dateStr: string | number | null | undefined): number | null {
  if (dateStr === null || dateStr === undefined || dateStr === '') return null;
  if (typeof dateStr === 'number') return dateStr;
  if (/^\d+$/.test(dateStr)) return parseInt(dateStr, 10);
  const normalized = dateStr.includes('T') ? dateStr : dateStr.replace(' ', 'T') + 'Z';
  const ms = Date.parse(normalized);
  return isNaN(ms) ? null : ms;
}

/**
 * Persistent sliding-window rate limiter backed by Cloudflare D1 `rate_limits` table.
 *
 * @param key Unique identifier (e.g. `auth:ip:127.0.0.1`, `auth:email:user@domain.com`, `share:ip:1.2.3.4`)
 * @param maxRequests Maximum allowable requests within the window
 * @param windowSeconds Window duration in seconds
 * @param lockSeconds Lockout duration in seconds when threshold is exceeded
 * @param nowMs Optional timestamp in milliseconds (defaults to Date.now())
 */
export async function consumeRateLimit(
  key: string,
  maxRequests: number,
  windowSeconds: number,
  lockSeconds: number,
  nowMs: number = Date.now()
): Promise<RateLimitResult> {
  const hasD1Credentials =
    Boolean(process.env.CLOUDFLARE_ACCOUNT_ID) &&
    Boolean(process.env.CLOUDFLARE_D1_DATABASE_ID) &&
    Boolean(process.env.CLOUDFLARE_API_TOKEN);

  if (!hasD1Credentials && process.env.NODE_ENV === 'test') {
    const windowMs = windowSeconds * 1000;
    const lockMs = lockSeconds * 1000;

    let entry = inMemoryLimits.get(key);

    // 1. Check if currently locked
    if (entry && entry.lockedUntil && entry.lockedUntil > nowMs) {
      const retryAfter = Math.ceil((entry.lockedUntil - nowMs) / 1000);
      return { allowed: false, remaining: 0, retryAfter };
    }

    // 2. If no entry or window expired, reset
    if (!entry || nowMs - entry.windowStart >= windowMs) {
      entry = {
        count: 1,
        windowStart: nowMs,
        lockedUntil: null,
      };
      inMemoryLimits.set(key, entry);
      return { allowed: true, remaining: Math.max(0, maxRequests - 1) };
    }

    // 3. Increment within window
    entry.count += 1;

    // 4. Check if threshold exceeded
    if (entry.count > maxRequests) {
      entry.lockedUntil = nowMs + lockMs;
      return { allowed: false, remaining: 0, retryAfter: lockSeconds };
    }

    return { allowed: true, remaining: Math.max(0, maxRequests - entry.count) };
  }

  const nowIso = new Date(nowMs).toISOString();

  try {
    // 1. Fetch current counter state
    const rows = await query<RateLimitRow>(
      'SELECT count, window_start, locked_until FROM rate_limits WHERE key = ?',
      [key]
    );

    const existing = rows && rows.length > 0 ? rows[0] : null;

    // 2. Case A: Check if key is currently locked out
    if (existing && existing.locked_until) {
      const lockedUntilMs = parseDateMs(existing.locked_until);
      if (lockedUntilMs !== null && lockedUntilMs > nowMs) {
        const retryAfter = Math.ceil((lockedUntilMs - nowMs) / 1000);
        return {
          allowed: false,
          remaining: 0,
          retryAfter: retryAfter > 0 ? retryAfter : 1,
        };
      }
    }

    // 3. Case B: Key does not exist in D1 yet -> Initialize
    if (!existing) {
      await query(
        'INSERT INTO rate_limits (key, count, window_start, locked_until) VALUES (?, 1, ?, NULL)',
        [key, nowIso]
      );
      return {
        allowed: true,
        remaining: Math.max(0, maxRequests - 1),
      };
    }

    // 4. Case C: Window has expired -> Reset counter and start new window
    const windowStartMs = parseDateMs(existing.window_start);
    const windowElapsed = windowStartMs === null || (nowMs - windowStartMs) >= windowSeconds * 1000;

    if (windowElapsed) {
      await query(
        'UPDATE rate_limits SET count = 1, window_start = ?, locked_until = NULL WHERE key = ?',
        [nowIso, key]
      );
      return {
        allowed: true,
        remaining: Math.max(0, maxRequests - 1),
      };
    }

    // 5. Case D: Inside active window -> check and increment
    const currentCount = Number(existing.count) || 0;
    const nextCount = currentCount + 1;

    if (nextCount > maxRequests) {
      // Threshold exceeded -> Lock the key for lockSeconds
      const lockUntilIso = new Date(nowMs + lockSeconds * 1000).toISOString();
      await query(
        'UPDATE rate_limits SET count = ?, locked_until = ? WHERE key = ?',
        [nextCount, lockUntilIso, key]
      );
      return {
        allowed: false,
        remaining: 0,
        retryAfter: lockSeconds,
      };
    }

    // Still within threshold -> update count
    await query(
      'UPDATE rate_limits SET count = ? WHERE key = ?',
      [nextCount, key]
    );

    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - nextCount),
    };
  } catch (error) {
    // Fail-Closed Security Policy:
    // If D1 fails during rate limiting, log the error without leaking sensitive email/IP
    // and reject the request (allowed: false).
    const keyPrefix = key.split(':')[0] || 'unknown';
    console.error(`[RateLimit] D1 rate limiting error on '${keyPrefix}':`, error);

    return {
      allowed: false,
      remaining: 0,
      retryAfter: lockSeconds > 0 ? lockSeconds : 60,
    };
  }
}

/**
 * Resets rate limit records (e.g. on successful authentication or in test teardown).
 */
export async function resetRateLimit(key?: string): Promise<void> {
  if (key) {
    inMemoryLimits.delete(key);
  } else {
    inMemoryLimits.clear();
  }

  const hasD1Credentials =
    Boolean(process.env.CLOUDFLARE_ACCOUNT_ID) &&
    Boolean(process.env.CLOUDFLARE_D1_DATABASE_ID) &&
    Boolean(process.env.CLOUDFLARE_API_TOKEN);

  if (!hasD1Credentials) return;

  try {
    if (key) {
      await query('DELETE FROM rate_limits WHERE key = ?', [key]);
    } else {
      await query('DELETE FROM rate_limits');
    }
  } catch (error) {
    const keyPrefix = key ? key.split(':')[0] || 'unknown' : 'all';
    console.error(`[RateLimit] Failed to reset rate limit for '${keyPrefix}':`, error);
  }
}
