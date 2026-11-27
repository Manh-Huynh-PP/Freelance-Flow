// @vitest-environment node
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { NextRequest } from 'next/server';
import bcrypt from 'bcryptjs';

import { POST as loginHandler } from '../../app/api/auth/login/route';
import { POST as logoutHandler } from '../../app/api/auth/logout/route';
import { GET as meHandler } from '../../app/api/auth/me/route';
import { POST as changePasswordHandler } from '../../app/api/auth/change-password/route';

import {
  __oracleInstance as sessionOracle,
  createSession,
  getSessionCookieName,
} from '../../lib/server/session';
import {
  __oracleInstance as rateLimitOracle,
  consumeRateLimit,
} from '../../lib/server/rate-limit-d1';

/**
 * ==============================================================================
 * ADVERSARIAL STRESS TEST SUITE: Milestone M2 (Authentication Layer Migration)
 * Target: Authentication Handlers, Rate Limiting, CSRF, Media Type & Timing Attack
 * ==============================================================================
 */

// Mock Supabase client for Seamless Auth Bridge fallback testing (SEC-11)
vi.mock('@supabase/supabase-js', () => {
  return {
    createClient: vi.fn(() => ({
      auth: {
        signInWithPassword: vi.fn(async ({ email, password }) => {
          if (email === 'legacy.user@example.com' && password === 'LegacySupabasePassword2024!') {
            return {
              data: { user: { id: 'usr-legacy-valid-111', email } },
              error: null,
            };
          }
          return {
            data: { user: null },
            error: { message: 'Invalid login credentials' },
          };
        }),
      },
    })),
  };
});

interface MakeRequestOptions {
  method?: string;
  body?: any;
  rawBody?: string;
  headers?: Record<string, string>;
  cookies?: Record<string, string>;
  omitDefaultOrigin?: boolean;
  omitDefaultContentType?: boolean;
}

function makeRequest(url: string, options: MakeRequestOptions = {}): NextRequest {
  const method = options.method || 'GET';
  const headers = new Headers(options.headers || {});

  const parsed = new URL(url);
  if (!headers.has('host')) {
    headers.set('host', parsed.host);
  }

  // Mutating methods default to same-origin unless explicitly omitted or overridden
  if (
    !options.omitDefaultOrigin &&
    !headers.has('origin') &&
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase())
  ) {
    headers.set('origin', parsed.origin);
  }

  // Default to application/json for body-carrying requests unless omitted
  if (
    !options.omitDefaultContentType &&
    (options.body !== undefined || options.rawBody !== undefined) &&
    !headers.has('content-type')
  ) {
    headers.set('content-type', 'application/json');
  }

  if (options.cookies) {
    const cookieStr = Object.entries(options.cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
    headers.set('cookie', cookieStr);
  }

  const isBodyAllowed = !['GET', 'HEAD'].includes(method.toUpperCase());
  let finalBody: BodyInit | undefined = undefined;

  if (isBodyAllowed) {
    if (options.rawBody !== undefined) {
      finalBody = options.rawBody;
    } else if (options.body !== undefined) {
      finalBody = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
    }
  }

  return new NextRequest(url, {
    method,
    headers,
    body: finalBody,
  });
}

describe('Adversarial Stress Test: Milestone M2 Authentication Layer', () => {
  const primaryCookieName = getSessionCookieName();
  let testCost12User: any;
  let testDisabledUser: any;
  let testLegacyUser: any;

  beforeAll(async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://mock-supabase.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'mock-anon-key';

    // Generate authoritative cost 12 bcrypt hash (SEC-15) matching DUMMY_BCRYPT_HASH cost
    const salt = await bcrypt.genSalt(12);
    const cost12PasswordHash = await bcrypt.hash('CorrectSecretPassword123!', salt);

    testCost12User = {
      id: 'usr-cost12-verified-999',
      email: 'target.victim@example.com',
      password_hash: cost12PasswordHash,
      displayName: 'Target Victim User',
      avatarUrl: 'https://example.com/victim.png',
      disabled: 0,
    };

    testDisabledUser = {
      id: 'usr-disabled-adversarial-888',
      email: 'disabled.account@example.com',
      password_hash: cost12PasswordHash,
      displayName: 'Disabled Account',
      disabled: 1,
    };

    testLegacyUser = {
      id: 'usr-legacy-valid-111',
      email: 'legacy.user@example.com',
      password_hash: null, // Null hash triggers Seamless Auth Bridge
      displayName: 'Legacy User',
      disabled: 0,
    };
  });

  beforeEach(() => {
    rateLimitOracle.reset();
    sessionOracle.users.clear();
    sessionOracle.sessions.clear();

    sessionOracle.registerUser(testCost12User);
    sessionOracle.registerUser(testDisabledUser);
    sessionOracle.registerUser(testLegacyUser);
  });

  // ============================================================================
  // SECTION 1: TIMING ATTACK EMPIRICAL VERIFICATION (SEC-14)
  // ============================================================================
  describe('1. Timing Attack Empirical Verification (SEC-14)', () => {
    it('ADV-AUTH-TIME-01: should exhibit comparable execution latency for existing vs nonexistent email accounts', async () => {
      // Warm up bcrypt engine and JIT to stabilize thread pool
      await bcrypt.compare('warmup', '$2b$12$u0H7FgO9ZJwPcY4YQcSVwugYXJRFGGsJn42UqVVadh9ecEz.2hqN.');

      const NONEXISTENT_EMAIL = 'nonexistent.ghost.attacker.probe@example.com';
      const EXISTENT_EMAIL = testCost12User.email;
      const WRONG_PASSWORD = 'CompletelyWrongPasswordProbe999!';

      const trialsCount = 3;
      const nonexistentTimings: number[] = [];
      const existentTimings: number[] = [];

      // 1. Measure trials for nonexistent email (triggers DUMMY_BCRYPT_HASH cost 12)
      for (let i = 0; i < trialsCount; i++) {
        rateLimitOracle.reset(); // Isolate timing from rate limiting
        const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
          method: 'POST',
          headers: { 'cf-connecting-ip': `192.0.2.${10 + i}` },
          body: { email: NONEXISTENT_EMAIL, password: WRONG_PASSWORD },
        });

        const start = performance.now();
        const res = await loginHandler(req);
        const duration = performance.now() - start;

        expect(res.status).toBe(401);
        const json = await res.json();
        expect(json.error).toBe('Invalid email or password');
        nonexistentTimings.push(duration);
      }

      // 2. Measure trials for existent email with wrong password (triggers user.password_hash cost 12)
      for (let i = 0; i < trialsCount; i++) {
        rateLimitOracle.reset(); // Isolate timing from rate limiting
        const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
          method: 'POST',
          headers: { 'cf-connecting-ip': `192.0.2.${20 + i}` },
          body: { email: EXISTENT_EMAIL, password: WRONG_PASSWORD },
        });

        const start = performance.now();
        const res = await loginHandler(req);
        const duration = performance.now() - start;

        expect(res.status).toBe(401);
        const json = await res.json();
        expect(json.error).toBe('Invalid email or password');
        existentTimings.push(duration);
      }

      const meanNonexistent =
        nonexistentTimings.reduce((acc, t) => acc + t, 0) / nonexistentTimings.length;
      const meanExistent =
        existentTimings.reduce((acc, t) => acc + t, 0) / existentTimings.length;

      // Assert that both paths execute full cost 12 bcrypt calculations (> 100ms on modern CPUs)
      expect(meanNonexistent).toBeGreaterThan(100);
      expect(meanExistent).toBeGreaterThan(100);

      // Verify that timing delta between existent and nonexistent is minimal and cannot reliably leak user presence
      const absDiff = Math.abs(meanNonexistent - meanExistent);
      const maxMean = Math.max(meanNonexistent, meanExistent);
      const relativeDiscrepancy = absDiff / maxMean;

      // Discrepancy should be within standard scheduler variance (< 35%), not an order-of-magnitude difference (e.g. 5ms vs 300ms)
      expect(relativeDiscrepancy).toBeLessThan(0.35);
    }, 15000);

    it('ADV-AUTH-TIME-02: should execute dummy bcrypt and maintain timing parity when disabled account is targeted', async () => {
      rateLimitOracle.reset();
      const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        headers: { 'cf-connecting-ip': '192.0.2.77' },
        body: {
          email: testDisabledUser.email,
          password: 'SomeRandomAttemptPassword123!',
        },
      });

      const start = performance.now();
      const res = await loginHandler(req);
      const duration = performance.now() - start;

      // Must execute full bcrypt check (> 100ms) to prevent timing-based status probing
      expect(duration).toBeGreaterThan(100);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error).toContain('disabled');
    });

    it('ADV-AUTH-TIME-03: should execute dummy bcrypt and maintain timing parity when legacy user Supabase bridge verification fails', async () => {
      rateLimitOracle.reset();
      const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        headers: { 'cf-connecting-ip': '192.0.2.88' },
        body: {
          email: testLegacyUser.email,
          password: 'IncorrectLegacyPassword999!',
        },
      });

      const start = performance.now();
      const res = await loginHandler(req);
      const duration = performance.now() - start;

      // Supabase verification fails, fallback dummy bcrypt cost 12 executes
      expect(duration).toBeGreaterThan(100);
      expect(res.status).toBe(401);
      const json = await res.json();
      expect(json.error).toBe('Invalid email or password');
    });

    it('ADV-AUTH-TIME-04: should maintain uniform 401 error message across all failed login variations', async () => {
      const probes = [
        { email: 'nonexistent1@example.com', password: 'Short' },
        { email: 'nonexistent2@example.com', password: 'A'.repeat(72) },
        { email: testCost12User.email, password: 'WrongPasswordSingleChar' },
        { email: testLegacyUser.email, password: 'WrongLegacyPasswordAttempt' },
      ];

      for (const probe of probes) {
        rateLimitOracle.reset();
        const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
          method: 'POST',
          body: probe,
        });

        const res = await loginHandler(req);
        expect(res.status).toBe(401);
        const json = await res.json();
        // Error message must not differentiate between existing, nonexistent, or legacy accounts
        expect(json.error).toBe('Invalid email or password');
      }
    });
  });

  // ============================================================================
  // SECTION 2: RATE LIMITING SLIDING WINDOW & LOCKOUT (SEC-01)
  // ============================================================================
  describe('2. Rate Limiting Sliding Window & Lockout (SEC-01)', () => {
    it('ADV-AUTH-RATE-01: should enforce IP rate limiting strictly at 20 requests / 15 min with HTTP 429 and Retry-After', async () => {
      const fixedIp = '198.51.100.100';

      // First 20 requests from this IP must be allowed through to credential verification
      for (let i = 1; i <= 20; i++) {
        const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
          method: 'POST',
          headers: { 'cf-connecting-ip': fixedIp },
          body: {
            email: `spray.target.${i}@example.com`,
            password: 'RandomPassword123!',
          },
        });

        const res = await loginHandler(req);
        expect(res.status).toBe(401); // Failed credentials, but allowed through rate limiter
      }

      // The 21st request from the same IP MUST trigger HTTP 429 Too Many Requests
      const blockedReq = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        headers: { 'cf-connecting-ip': fixedIp },
        body: {
          email: 'spray.target.21@example.com',
          password: 'RandomPassword123!',
        },
      });

      const blockedRes = await loginHandler(blockedReq);
      expect(blockedRes.status).toBe(429);
      expect(blockedRes.headers.get('Retry-After')).toBe('900');
      const body = await blockedRes.json();
      expect(body.error).toContain('Too many requests from this IP');
    }, 20000);

    it('ADV-AUTH-RATE-02: should prevent bypass of email rate limiting via distributed IP rotation (5 requests / 15 min)', async () => {
      const targetedEmail = testCost12User.email;

      // Attacker uses 5 distinct IPs to attempt password guessing on the same account
      for (let i = 1; i <= 5; i++) {
        const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
          method: 'POST',
          headers: { 'cf-connecting-ip': `203.0.113.${i}` }, // IP rotation
          body: {
            email: targetedEmail,
            password: `GuessedPasswordAttempt${i}!`,
          },
        });

        const res = await loginHandler(req);
        expect(res.status).toBe(401);
      }

      // 6th attempt on the same email from a brand new IP (203.0.113.99) MUST be blocked by account lockout
      const distributedBlockedReq = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        headers: { 'cf-connecting-ip': '203.0.113.99' },
        body: {
          email: targetedEmail,
          password: 'CorrectSecretPassword123!', // Even with correct password, account is locked!
        },
      });

      const blockedRes = await loginHandler(distributedBlockedReq);
      expect(blockedRes.status).toBe(429);
      expect(blockedRes.headers.get('Retry-After')).toBe('900');
      const body = await blockedRes.json();
      expect(body.error).toContain('Account temporarily locked');
    });

    it('ADV-AUTH-RATE-03: should enforce IP rate limit when an attacker sprays 20 different emails from single IP', async () => {
      const attackerIp = '192.0.2.222';

      // 20 requests to 20 different emails (each email only hit once)
      for (let i = 1; i <= 20; i++) {
        const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
          method: 'POST',
          headers: { 'cf-connecting-ip': attackerIp },
          body: {
            email: `credential.stuffing.${i}@example.com`,
            password: 'Password123!',
          },
        });

        const res = await loginHandler(req);
        expect(res.status).toBe(401);
      }

      // 21st attempt hits IP rate limit despite target email having zero previous attempts
      const req21 = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        headers: { 'cf-connecting-ip': attackerIp },
        body: {
          email: 'fresh.uncontacted.user@example.com',
          password: 'Password123!',
        },
      });

      const res21 = await loginHandler(req21);
      expect(res21.status).toBe(429);
      expect(res21.headers.get('Retry-After')).toBe('900');
    }, 20000);

    it('ADV-AUTH-RATE-04: should reset email rate limit counter upon successful authentication', async () => {
      const email = testCost12User.email;

      // 4 failed attempts (1 attempt remaining before lockout)
      for (let i = 1; i <= 4; i++) {
        const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
          method: 'POST',
          headers: { 'cf-connecting-ip': `10.100.1.${i}` },
          body: { email, password: 'WrongPassword' },
        });
        const res = await loginHandler(req);
        expect(res.status).toBe(401);
      }

      // 5th attempt: Successful authentication with valid password
      const successReq = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        headers: { 'cf-connecting-ip': '10.100.1.5' },
        body: { email, password: 'CorrectSecretPassword123!' },
      });
      const successRes = await loginHandler(successReq);
      expect(successRes.status).toBe(200);

      // Now attempt another failed login from a new IP: should NOT be locked out because counter was reset
      const nextFailReq = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        headers: { 'cf-connecting-ip': '10.100.1.6' },
        body: { email, password: 'WrongPasswordAgain' },
      });
      const nextFailRes = await loginHandler(nextFailReq);
      // Returns 401 instead of 429, proving resetRateLimit cleared the email key
      expect(nextFailRes.status).toBe(401);
    }, 15000);

    it('ADV-AUTH-RATE-05: should advance sliding window and release lockout after lockout duration expires', async () => {
      const key = 'auth:email:test.sliding.window@example.com';
      const t0 = 1_700_000_000_000; // Arbitrary epoch ms

      // Consume 5 requests at t0
      for (let i = 0; i < 5; i++) {
        const r = await consumeRateLimit(key, 5, 900, 900, t0);
        expect(r.allowed).toBe(true);
      }

      // 6th attempt triggers 900-second lockout
      const lockResult = await consumeRateLimit(key, 5, 900, 900, t0);
      expect(lockResult.allowed).toBe(false);
      expect(lockResult.retryAfter).toBe(900);

      // Halfway through lockout (t0 + 450s): still locked
      const midway = await consumeRateLimit(key, 5, 900, 900, t0 + 450_000);
      expect(midway.allowed).toBe(false);
      expect(midway.retryAfter).toBe(450);

      // After lockout expires (t0 + 901s): lockout released and fresh window started
      const expired = await consumeRateLimit(key, 5, 900, 900, t0 + 901_000);
      expect(expired.allowed).toBe(true);
      expect(expired.remaining).toBe(4);
    });

    it('ADV-AUTH-RATE-06: should normalize email casing to prevent rate limit evasion through case variations', async () => {
      const variations = [
        'Victim.Target@example.com',
        'VICTIM.TARGET@EXAMPLE.COM',
        'victim.target@example.com',
        'vIcTiM.tArGeT@ExAmPlE.CoM',
        'victim.TARGET@example.com',
      ];

      for (let i = 0; i < 5; i++) {
        const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
          method: 'POST',
          headers: { 'cf-connecting-ip': `10.200.1.${i}` },
          body: {
            email: variations[i],
            password: 'WrongPassword',
          },
        });
        const res = await loginHandler(req);
        expect(res.status).toBe(401);
      }

      // 6th variation MUST hit lockout because email is lowercased
      const lockReq = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        headers: { 'cf-connecting-ip': '10.200.1.6' },
        body: {
          email: 'VICTIM.TARGET@EXAMPLE.COM',
          password: 'WrongPassword',
        },
      });
      const lockRes = await loginHandler(lockReq);
      expect(lockRes.status).toBe(429);
      expect(lockRes.headers.get('Retry-After')).toBe('900');
    });

    it('ADV-AUTH-RATE-07: should reject emails with outer whitespace via schema validation before rate limit consumption', async () => {
      const whitespaceEmailReq = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        body: {
          email: '   victim.target@example.com   ',
          password: 'WrongPassword',
        },
      });
      const res = await loginHandler(whitespaceEmailReq);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe('Invalid credentials format');
    });
  });

  // ============================================================================
  // SECTION 3: CSRF ORIGIN TAMPERING (SEC-09)
  // ============================================================================
  describe('3. CSRF Origin Tampering (SEC-09)', () => {
    it('ADV-AUTH-CSRF-01: should reject POST /api/auth/login when Origin host is spoofed, untrusted, or mismatched', async () => {
      const spoofedOrigins = [
        'https://evil-attacker.com',
        'https://app.freelanceflow.dev.attacker.net', // Subdomain affix trick
        'https://evil-freelanceflow.dev',
        'https://app.freelanceflow.dev:8080', // Port mismatch
        'https://subdomain.freelanceflow.dev', // Subdomain mismatch
      ];

      for (const evilOrigin of spoofedOrigins) {
        const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
          method: 'POST',
          headers: {
            host: 'app.freelanceflow.dev',
            origin: evilOrigin,
          },
          body: {
            email: testCost12User.email,
            password: 'CorrectSecretPassword123!',
          },
        });

        const res = await loginHandler(req);
        expect(res.status).toBe(403);
        const json = await res.json();
        expect(json.error).toContain('CSRF');
      }
    });

    it('ADV-AUTH-CSRF-02: should reject POST /api/auth/logout when Origin is spoofed', async () => {
      const req = makeRequest('https://app.freelanceflow.dev/api/auth/logout', {
        method: 'POST',
        headers: {
          host: 'app.freelanceflow.dev',
          origin: 'https://malicious-site.org',
        },
      });

      const res = await logoutHandler(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error).toContain('CSRF');
    });

    it('ADV-AUTH-CSRF-03: should reject POST /api/auth/change-password when Origin is spoofed', async () => {
      const { token } = await createSession(testCost12User.id);

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        headers: {
          host: 'app.freelanceflow.dev',
          origin: 'https://phishing-site.com',
        },
        cookies: { [primaryCookieName]: token },
        body: {
          currentPassword: 'CorrectSecretPassword123!',
          newPassword: 'BrandNewSecurePassword2026!',
        },
      });

      const res = await changePasswordHandler(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error).toContain('CSRF');
    });

    it('ADV-AUTH-CSRF-04: should reject mutating auth requests when Origin header is completely missing', async () => {
      // 1. Missing Origin on POST /api/auth/login
      const loginReq = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        omitDefaultOrigin: true,
        body: {
          email: testCost12User.email,
          password: 'CorrectSecretPassword123!',
        },
      });
      const loginRes = await loginHandler(loginReq);
      expect(loginRes.status).toBe(403);

      // 2. Missing Origin on POST /api/auth/logout
      const logoutReq = makeRequest('https://app.freelanceflow.dev/api/auth/logout', {
        method: 'POST',
        omitDefaultOrigin: true,
      });
      const logoutRes = await logoutHandler(logoutReq);
      expect(logoutRes.status).toBe(403);

      // 3. Missing Origin on POST /api/auth/change-password
      const { token } = await createSession(testCost12User.id);
      const chpassReq = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        omitDefaultOrigin: true,
        cookies: { [primaryCookieName]: token },
        body: {
          currentPassword: 'CorrectSecretPassword123!',
          newPassword: 'BrandNewSecurePassword2026!',
        },
      });
      const chpassRes = await changePasswordHandler(chpassReq);
      expect(chpassRes.status).toBe(403);
    });

    it('ADV-AUTH-CSRF-05: should reject Origin header set to "null" string or empty value', async () => {
      const nullOrigins = ['null', 'NULL', ''];

      for (const nullOrigin of nullOrigins) {
        const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
          method: 'POST',
          headers: {
            host: 'app.freelanceflow.dev',
            origin: nullOrigin,
          },
          body: {
            email: testCost12User.email,
            password: 'CorrectSecretPassword123!',
          },
        });

        const res = await loginHandler(req);
        expect(res.status).toBe(403);
      }
    });

    it('ADV-AUTH-CSRF-06: should permit non-mutating safe methods (GET /api/auth/me) with external origin per RFC 7231', async () => {
      const { token } = await createSession(testCost12User.id);

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/me', {
        method: 'GET',
        headers: {
          host: 'app.freelanceflow.dev',
          origin: 'https://third-party-aggregator.com',
        },
        cookies: { [primaryCookieName]: token },
      });

      const res = await meHandler(req);
      // Safe methods must NOT be rejected by CSRF origin validation
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.user.email).toBe(testCost12User.email);
    });
  });

  // ============================================================================
  // SECTION 4: MALFORMED JSON & MEDIA TYPE REJECTION (415 / 400)
  // ============================================================================
  describe('4. Malformed JSON & Media Type Rejection (415 / 400)', () => {
    it('ADV-AUTH-MEDIA-01: should reject non-JSON Content-Types with HTTP 415 on POST /api/auth/login', async () => {
      const invalidContentTypes = [
        'text/plain',
        'text/html',
        'application/xml',
        'application/x-www-form-urlencoded',
        'multipart/form-data; boundary=----WebKitFormBoundary7MA4YWxkTrZu0gW',
        'application/octet-stream',
      ];

      for (const cType of invalidContentTypes) {
        const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
          method: 'POST',
          headers: { 'content-type': cType },
          omitDefaultContentType: true,
          rawBody: 'email=target%40example.com&password=pass',
        });

        const res = await loginHandler(req);
        expect(res.status).toBe(415);
        const json = await res.json();
        expect(json.error).toContain('Content-Type');
      }
    });

    it('ADV-AUTH-MEDIA-02: should reject missing Content-Type header on POST /api/auth/login with HTTP 415', async () => {
      const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        omitDefaultContentType: true,
        rawBody: '{"email":"test@example.com","password":"pwd"}',
      });

      const res = await loginHandler(req);
      expect(res.status).toBe(415);
      const json = await res.json();
      expect(json.error).toContain('Content-Type');
    });

    it('ADV-AUTH-MEDIA-03: should accept valid application/json variants (parameters and uppercase)', async () => {
      const validVariants = [
        'application/json; charset=utf-8',
        'application/json; charset=UTF-8',
        'APPLICATION/JSON',
        'application/json; boundary=something',
      ];

      for (const cType of validVariants) {
        rateLimitOracle.reset();
        const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
          method: 'POST',
          headers: { 'content-type': cType },
          omitDefaultContentType: true,
          body: {
            email: testCost12User.email,
            password: 'CorrectSecretPassword123!',
          },
        });

        const res = await loginHandler(req);
        // Valid content-type should not be rejected with 415; authentication succeeds with 200
        expect(res.status).toBe(200);
      }
    });

    it('ADV-AUTH-JSON-01: should reject malformed JSON syntax with HTTP 400 on POST /api/auth/login', async () => {
      const malformedPayloads = [
        '{"email": "valid@example.com", "password":', // Truncated JSON
        "{'email': 'valid@example.com', 'password': 'pwd'}", // Single quotes (invalid JSON)
        '{email: "valid@example.com", password: "pwd"}', // Unquoted keys
        '{"email": "valid@example.com", "password": "pwd"} trailing text', // Trailing garbage
        '   ', // Whitespace string
        '', // Empty body
      ];

      for (const payload of malformedPayloads) {
        rateLimitOracle.reset();
        const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          omitDefaultContentType: true,
          rawBody: payload,
        });

        const res = await loginHandler(req);
        expect(res.status).toBe(400);
        const json = await res.json();
        expect(json.error).toBe('Invalid JSON payload');
      }
    });

    it('ADV-AUTH-JSON-02: should reject malformed JSON syntax with HTTP 400 on POST /api/auth/change-password', async () => {
      const { token } = await createSession(testCost12User.id);

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        omitDefaultContentType: true,
        cookies: { [primaryCookieName]: token },
        rawBody: '{"currentPassword": "CorrectSecretPassword123!", "newPassword": ',
      });

      const res = await changePasswordHandler(req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe('Invalid JSON payload');
    });

    it('ADV-AUTH-JSON-03: should reject non-object JSON payloads with HTTP 400', async () => {
      const nonObjectPayloads = [
        '[{"email": "valid@example.com", "password": "pwd"}]', // Array
        '"raw-string-literal"', // String literal
        '123456789', // Number
        'true', // Boolean
        'null', // Null literal
      ];

      for (const payload of nonObjectPayloads) {
        rateLimitOracle.reset();
        const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          omitDefaultContentType: true,
          rawBody: payload,
        });

        const res = await loginHandler(req);
        expect(res.status).toBe(400);
        const json = await res.json();
        expect(json.error).toBeTruthy();
      }
    });

    it('ADV-AUTH-JSON-04: should reject invalid schema structures and type confusion attacks', async () => {
      const invalidSchemaBodies = [
        { email: 12345, password: 'Password123!' }, // Number for email
        { email: 'valid@example.com', password: 12345 }, // Number for password
        { email: 'valid@example.com', password: true }, // Boolean for password
        { email: 'not-an-email-address', password: 'Password123!' }, // Invalid email format
        { email: 'valid@example.com', password: '' }, // Empty password
        { email: 'valid@example.com' }, // Missing password field
        { password: 'Password123!' }, // Missing email field
        {}, // Completely empty object
      ];

      for (const body of invalidSchemaBodies) {
        rateLimitOracle.reset();
        const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
          method: 'POST',
          body,
        });

        const res = await loginHandler(req);
        expect(res.status).toBe(400);
        const json = await res.json();
        expect(json.error).toBe('Invalid credentials format');
        expect(json.details).toBeDefined();
      }
    });

    it('ADV-AUTH-JSON-05: should remain resilient against Prototype Pollution attempts without object prototype corruption', async () => {
      const pollutionBody = JSON.parse(
        '{"__proto__": {"polluted": "yes"}, "constructor": {"prototype": {"admin": true}}, "email": "pollute@example.com", "password": "TestPassword123!"}'
      );

      rateLimitOracle.reset();
      const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        body: pollutionBody,
      });

      const res = await loginHandler(req);
      // Request fails authentication gracefully
      expect(res.status).toBe(401);

      // Verify global Object prototype is untainted
      expect((Object.prototype as any).polluted).toBeUndefined();
      expect((Object.prototype as any).admin).toBeUndefined();
      expect(({} as any).polluted).toBeUndefined();
      expect(({} as any).admin).toBeUndefined();
    });
  });

  // ============================================================================
  // SECTION 5: PASSWORD CHANGE ADVERSARIAL POLICY & SESSION REVOCATION (SEC-15, SEC-05)
  // ============================================================================
  describe('5. Password Change Adversarial Policy & Session Revocation (SEC-15, SEC-05)', () => {
    it('ADV-AUTH-CHPASS-01: should enforce password length boundary conditions (10 to 72 chars)', async () => {
      const { token } = await createSession(testCost12User.id);

      // Boundary: 9 chars (too short)
      const shortReq = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        cookies: { [primaryCookieName]: token },
        body: {
          currentPassword: 'CorrectSecretPassword123!',
          newPassword: 'Short123!', // 9 chars
        },
      });
      const shortRes = await changePasswordHandler(shortReq);
      expect(shortRes.status).toBe(400);
      const shortJson = await shortRes.json();
      expect(shortJson.error).toContain('between 10 and 72 characters');

      // Boundary: 73 chars (too long)
      const longReq = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        cookies: { [primaryCookieName]: token },
        body: {
          currentPassword: 'CorrectSecretPassword123!',
          newPassword: 'A'.repeat(73),
        },
      });
      const longRes = await changePasswordHandler(longReq);
      expect(longRes.status).toBe(400);
      const longJson = await longRes.json();
      expect(longJson.error).toContain('between 10 and 72 characters');
    });

    it('ADV-AUTH-CHPASS-02: should reject setting new password identical to current password', async () => {
      const { token } = await createSession(testCost12User.id);

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        cookies: { [primaryCookieName]: token },
        body: {
          currentPassword: 'CorrectSecretPassword123!',
          newPassword: 'CorrectSecretPassword123!',
        },
      });

      const res = await changePasswordHandler(req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toContain('different from current password');
    });

    it('ADV-AUTH-CHPASS-03: should reject change-password with wrong current password and execute dummy timing mitigation', async () => {
      const { token } = await createSession(testCost12User.id);

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        cookies: { [primaryCookieName]: token },
        body: {
          currentPassword: 'IncorrectCurrentPassword!',
          newPassword: 'NewValidPassword12345!',
        },
      });

      const start = performance.now();
      const res = await changePasswordHandler(req);
      const duration = performance.now() - start;

      expect(duration).toBeGreaterThan(100); // Full bcrypt verification occurred
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe('Invalid current password');
    });

    it('ADV-AUTH-CHPASS-04: should successfully update password, revoke all old sessions, and issue fresh session cookie', async () => {
      // 1. Create two active sessions for the user (representing two devices)
      const sessionA = await createSession(testCost12User.id);
      const sessionB = await createSession(testCost12User.id);

      // Verify both sessions currently exist and are valid
      const meReqA = makeRequest('https://app.freelanceflow.dev/api/auth/me', {
        cookies: { [primaryCookieName]: sessionA.token },
      });
      const meResA = await meHandler(meReqA);
      expect(meResA.status).toBe(200);

      // 2. Change password using sessionA
      const changeReq = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        cookies: { [primaryCookieName]: sessionA.token },
        body: {
          currentPassword: 'CorrectSecretPassword123!',
          newPassword: 'SuperBrandNewPassword2026!',
        },
      });

      const changeRes = await changePasswordHandler(changeReq);
      expect(changeRes.status).toBe(200);
      const newCookieHeader = changeRes.headers.get('Set-Cookie');
      expect(newCookieHeader).toBeTruthy();
      expect(newCookieHeader).toContain(primaryCookieName);

      // Extract new session token from Set-Cookie header
      const match = newCookieHeader?.match(new RegExp(`${primaryCookieName}=([^;]+)`));
      const newSessionToken = match ? match[1] : null;
      expect(newSessionToken).toBeTruthy();
      expect(newSessionToken).not.toBe(sessionA.token);
      expect(newSessionToken).not.toBe(sessionB.token);

      // 3. Verify old sessions (sessionA and sessionB) are immediately REVOKED
      const oldReqA = makeRequest('https://app.freelanceflow.dev/api/auth/me', {
        cookies: { [primaryCookieName]: sessionA.token },
      });
      const oldResA = await meHandler(oldReqA);
      expect(oldResA.status).toBe(401);

      const oldReqB = makeRequest('https://app.freelanceflow.dev/api/auth/me', {
        cookies: { [primaryCookieName]: sessionB.token },
      });
      const oldResB = await meHandler(oldReqB);
      expect(oldResB.status).toBe(401);

      // 4. Verify new session token works
      const freshReq = makeRequest('https://app.freelanceflow.dev/api/auth/me', {
        cookies: { [primaryCookieName]: newSessionToken! },
      });
      const freshRes = await meHandler(freshReq);
      expect(freshRes.status).toBe(200);
    });
  });
});
