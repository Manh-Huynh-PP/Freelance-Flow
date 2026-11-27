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
import { __oracleInstance as rateLimitOracle } from '../../lib/server/rate-limit-d1';

// Mock Supabase client for Seamless Auth Bridge testing (SEC-11)
vi.mock('@supabase/supabase-js', () => {
  return {
    createClient: vi.fn(() => ({
      auth: {
        signInWithPassword: vi.fn(async ({ email, password }) => {
          if (email === 'legacy.bridge@example.com' && password === 'OldSupabasePass2024!') {
            return {
              data: { user: { id: 'usr-legacy-uuid-777', email } },
              error: null,
            };
          }
          if (email === 'mismatch.bridge@example.com' && password === 'OldSupabasePass2024!') {
            return {
              data: { user: { id: 'different-supabase-id-999', email } },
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

function makeRequest(
  url: string,
  options: {
    method?: string;
    body?: any;
    headers?: Record<string, string>;
    cookies?: Record<string, string>;
  } = {}
): NextRequest {
  const method = options.method || 'GET';
  const headers = new Headers(options.headers || {});

  const parsed = new URL(url);
  if (!headers.has('host')) {
    headers.set('host', parsed.host);
  }
  if (!headers.has('origin') && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase())) {
    headers.set('origin', parsed.origin);
  }
  if (options.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  if (options.cookies) {
    const cookieStr = Object.entries(options.cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
    headers.set('cookie', cookieStr);
  }

  return new NextRequest(url, {
    method,
    headers,
    body:
      options.body !== undefined
        ? typeof options.body === 'string'
          ? options.body
          : JSON.stringify(options.body)
        : undefined,
  });
}

describe('Authentication Route Handlers Integration Suite (src/tests/server/auth-routes.test.ts)', () => {
  const primaryCookieName = getSessionCookieName();
  let testStandardUser: any;
  let testDisabledUser: any;
  let testLegacyUser: any;
  let testMismatchUser: any;

  beforeAll(async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://mock-supabase.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'mock-anon-key';

    const standardPasswordHash = await bcrypt.hash('StandardPassword123!', 10);

    testStandardUser = {
      id: 'usr-standard-1234',
      email: 'standard.user@example.com',
      password_hash: standardPasswordHash,
      displayName: 'Standard User',
      avatarUrl: 'https://example.com/standard.png',
      disabled: 0,
    };

    testDisabledUser = {
      id: 'usr-disabled-4321',
      email: 'disabled.user@example.com',
      password_hash: standardPasswordHash,
      displayName: 'Disabled User',
      disabled: 1,
    };

    testLegacyUser = {
      id: 'usr-legacy-uuid-777',
      email: 'legacy.bridge@example.com',
      password_hash: null, // Null hash triggers Seamless Auth Bridge
      displayName: 'Legacy Veteran',
      disabled: 0,
    };

    testMismatchUser = {
      id: 'usr-mismatch-uuid-888',
      email: 'mismatch.bridge@example.com',
      password_hash: null,
      displayName: 'Mismatched User',
      disabled: 0,
    };
  });

  beforeEach(() => {
    rateLimitOracle.reset();
    sessionOracle.users.clear();
    sessionOracle.sessions.clear();

    sessionOracle.registerUser(testStandardUser);
    sessionOracle.registerUser(testDisabledUser);
    sessionOracle.registerUser(testLegacyUser);
    sessionOracle.registerUser(testMismatchUser);
  });

  // ==========================================================================
  // 1. POST /api/auth/login
  // ==========================================================================
  describe('POST /api/auth/login', () => {
    it('TC-LOGIN-01: should reject mutating request failing CSRF origin check (SEC-09)', async () => {
      const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        headers: {
          host: 'app.freelanceflow.dev',
          origin: 'https://evil-attacker.com',
        },
        body: { email: 'standard.user@example.com', password: 'StandardPassword123!' },
      });

      const res = await loginHandler(req);
      expect(res.status).toBe(403);
      const data = await res.json();
      expect(data.error).toContain('CSRF');
    });

    it('TC-LOGIN-02: should reject request without application/json Content-Type', async () => {
      const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        headers: {
          'content-type': 'text/plain',
        },
        body: 'email=standard.user@example.com',
      });

      const res = await loginHandler(req);
      expect(res.status).toBe(415);
      const data = await res.json();
      expect(data.error).toContain('Content-Type');
    });

    it('TC-LOGIN-03: should reject malformed JSON or invalid schema format', async () => {
      const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        body: { email: 'not-an-email', password: '' },
      });

      const res = await loginHandler(req);
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toBeTruthy();
    });

    it('TC-LOGIN-04: should enforce IP rate limiting after 20 attempts (SEC-01)', async () => {
      const testIp = '198.51.100.42';

      for (let i = 0; i < 20; i++) {
        const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
          method: 'POST',
          headers: { 'cf-connecting-ip': testIp },
          body: { email: `random${i}@example.com`, password: 'WrongPassword123!' },
        });
        const res = await loginHandler(req);
        expect(res.status).toBe(401);
      }

      // 21st attempt from same IP must be rate limited
      const blockedReq = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        headers: { 'cf-connecting-ip': testIp },
        body: { email: 'standard.user@example.com', password: 'StandardPassword123!' },
      });
      const blockedRes = await loginHandler(blockedReq);
      expect(blockedRes.status).toBe(429);
      expect(blockedRes.headers.get('Retry-After')).toBeTruthy();
      const data = await blockedRes.json();
      expect(data.error).toContain('Too many requests');
    }, 15000);

    it('TC-LOGIN-05: should enforce email rate limiting after 5 attempts on targeted account (SEC-01)', async () => {
      const targetEmail = 'standard.user@example.com';

      for (let i = 0; i < 5; i++) {
        const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
          method: 'POST',
          headers: { 'cf-connecting-ip': `10.0.0.${i + 1}` },
          body: { email: targetEmail, password: 'WrongPassword123!' },
        });
        const res = await loginHandler(req);
        expect(res.status).toBe(401);
      }

      // 6th attempt on the same email must trigger lockout
      const lockedReq = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        headers: { 'cf-connecting-ip': '10.0.0.99' },
        body: { email: targetEmail, password: 'StandardPassword123!' },
      });
      const lockedRes = await loginHandler(lockedReq);
      expect(lockedRes.status).toBe(429);
      expect(lockedRes.headers.get('Retry-After')).toBeTruthy();
      const data = await lockedRes.json();
      expect(data.error).toContain('locked');
    });

    it('TC-LOGIN-06: should mitigate timing attack and return generic 401 for nonexistent account (SEC-14)', async () => {
      const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        body: { email: 'nonexistent.ghost@example.com', password: 'RandomPassword123!' },
      });

      const res = await loginHandler(req);
      expect(res.status).toBe(401);
      const data = await res.json();
      expect(data.error).toBe('Invalid email or password');
    });

    it('TC-LOGIN-07: should reject login for disabled accounts with 403', async () => {
      const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        body: { email: 'disabled.user@example.com', password: 'StandardPassword123!' },
      });

      const res = await loginHandler(req);
      expect(res.status).toBe(403);
      const data = await res.json();
      expect(data.error).toContain('disabled');
    });

    it('TC-LOGIN-08: should authenticate existing user and issue HttpOnly session cookie', async () => {
      const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        body: { email: 'standard.user@example.com', password: 'StandardPassword123!', remember: true },
      });

      const res = await loginHandler(req);
      expect(res.status).toBe(200);

      const data = await res.json();
      expect(data.user.id).toBe(testStandardUser.id);
      expect(data.user.email).toBe(testStandardUser.email);

      const setCookie = res.headers.get('Set-Cookie');
      expect(setCookie).toBeTruthy();
      expect(setCookie).toContain(primaryCookieName);
      expect(setCookie).toContain('HttpOnly');
    });

    it('TC-LOGIN-09: should execute Seamless Auth Bridge for legacy user with null password_hash (SEC-11)', async () => {
      expect(testLegacyUser.password_hash).toBeNull();

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        body: { email: 'legacy.bridge@example.com', password: 'OldSupabasePass2024!' },
      });

      const res = await loginHandler(req);
      expect(res.status).toBe(200);

      const data = await res.json();
      expect(data.user.id).toBe(testLegacyUser.id);

      // Verify bcrypt hash was generated and saved to D1 / oracle
      const updatedUser = sessionOracle.users.get(testLegacyUser.id) as any;
      expect(updatedUser.password_hash).toBeTruthy();
      expect(updatedUser.password_hash.startsWith('$2')).toBe(true);

      // Verify subsequent direct login uses bcrypt hash
      const isMatch = await bcrypt.compare('OldSupabasePass2024!', updatedUser.password_hash);
      expect(isMatch).toBe(true);
    });

    it('TC-LOGIN-10: should reject Seamless Auth Bridge when Supabase user ID mismatches D1 UUID (SEC-11)', async () => {
      const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        body: { email: 'mismatch.bridge@example.com', password: 'OldSupabasePass2024!' },
      });

      const res = await loginHandler(req);
      expect(res.status).toBe(401);
      const data = await res.json();
      expect(data.error).toContain('UUID mismatch');
    });
  });

  // ==========================================================================
  // 2. POST /api/auth/logout
  // ==========================================================================
  describe('POST /api/auth/logout', () => {
    it('TC-LOGOUT-01: should reject CSRF origin mismatch on logout', async () => {
      const req = makeRequest('https://app.freelanceflow.dev/api/auth/logout', {
        method: 'POST',
        headers: {
          host: 'app.freelanceflow.dev',
          origin: 'https://attacker.site',
        },
      });

      const res = await logoutHandler(req);
      expect(res.status).toBe(403);
    });

    it('TC-LOGOUT-02: should revoke active session and return clear cookie header', async () => {
      const { token } = await createSession(testStandardUser.id);

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/logout', {
        method: 'POST',
        cookies: { [primaryCookieName]: token },
      });

      const res = await logoutHandler(req);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);

      const setCookie = res.headers.get('Set-Cookie');
      expect(setCookie).toBeTruthy();
      expect(setCookie).toContain('Max-Age=0');

      // Subsequent session check must fail
      const checkReq = makeRequest('https://app.freelanceflow.dev/api/auth/me', {
        method: 'GET',
        cookies: { [primaryCookieName]: token },
      });
      const checkRes = await meHandler(checkReq);
      expect(checkRes.status).toBe(401);
    });
  });

  // ==========================================================================
  // 3. GET /api/auth/me
  // ==========================================================================
  describe('GET /api/auth/me', () => {
    it('TC-ME-01: should return 401 when session cookie is absent', async () => {
      const req = makeRequest('https://app.freelanceflow.dev/api/auth/me', {
        method: 'GET',
      });

      const res = await meHandler(req);
      expect(res.status).toBe(401);
    });

    it('TC-ME-02: should return 401 when token is invalid or expired', async () => {
      const req = makeRequest('https://app.freelanceflow.dev/api/auth/me', {
        method: 'GET',
        cookies: { [primaryCookieName]: 'fake-expired-or-invalid-token-12345678901234567890' },
      });

      const res = await meHandler(req);
      expect(res.status).toBe(401);
    });

    it('TC-ME-03: should return user profile when session is valid', async () => {
      const { token } = await createSession(testStandardUser.id);

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/me', {
        method: 'GET',
        cookies: { [primaryCookieName]: token },
      });

      const res = await meHandler(req);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.user.id).toBe(testStandardUser.id);
      expect(data.user.email).toBe(testStandardUser.email);
    });
  });

  // ==========================================================================
  // 4. POST /api/auth/change-password
  // ==========================================================================
  describe('POST /api/auth/change-password', () => {
    it('TC-CHPASS-01: should return 401 when unauthenticated', async () => {
      const req = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        body: { currentPassword: 'Old', newPassword: 'NewPassword123!' },
      });

      const res = await changePasswordHandler(req);
      expect(res.status).toBe(401);
    });

    it('TC-CHPASS-02: should reject passwords shorter than 10 characters (SEC-15)', async () => {
      const { token } = await createSession(testStandardUser.id);

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        cookies: { [primaryCookieName]: token },
        body: { currentPassword: 'StandardPassword123!', newPassword: 'short9' },
      });

      const res = await changePasswordHandler(req);
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toContain('10');
    });

    it('TC-CHPASS-03: should reject passwords longer than 72 characters (SEC-15)', async () => {
      const { token } = await createSession(testStandardUser.id);
      const longPassword = 'A'.repeat(73);

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        cookies: { [primaryCookieName]: token },
        body: { currentPassword: 'StandardPassword123!', newPassword: longPassword },
      });

      const res = await changePasswordHandler(req);
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toContain('72');
    });

    it('TC-CHPASS-04: should reject when new password is identical to current password', async () => {
      const { token } = await createSession(testStandardUser.id);

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        cookies: { [primaryCookieName]: token },
        body: { currentPassword: 'StandardPassword123!', newPassword: 'StandardPassword123!' },
      });

      const res = await changePasswordHandler(req);
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toContain('different');
    });

    it('TC-CHPASS-05: should reject wrong current password', async () => {
      const { token } = await createSession(testStandardUser.id);

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        cookies: { [primaryCookieName]: token },
        body: { currentPassword: 'IncorrectOldPassword!', newPassword: 'BrandNewPassword2026!' },
      });

      const res = await changePasswordHandler(req);
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toContain('Invalid current password');
    });

    it('TC-CHPASS-06: should successfully update password, revoke old sessions, and issue fresh session', async () => {
      const sessionOld1 = await createSession(testStandardUser.id, 'Device 1');
      const sessionOld2 = await createSession(testStandardUser.id, 'Device 2');

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        cookies: { [primaryCookieName]: sessionOld1.token },
        body: {
          currentPassword: 'StandardPassword123!',
          newPassword: 'BrandNewSecurePassword2026!',
        },
      });

      const res = await changePasswordHandler(req);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);

      // Fresh cookie issued
      const setCookie = res.headers.get('Set-Cookie');
      expect(setCookie).toBeTruthy();
      expect(setCookie).toContain(primaryCookieName);

      // Previous sessions revoked
      const oldCheckReq1 = makeRequest('https://app.freelanceflow.dev/api/auth/me', {
        method: 'GET',
        cookies: { [primaryCookieName]: sessionOld1.token },
      });
      expect((await meHandler(oldCheckReq1)).status).toBe(401);

      const oldCheckReq2 = makeRequest('https://app.freelanceflow.dev/api/auth/me', {
        method: 'GET',
        cookies: { [primaryCookieName]: sessionOld2.token },
      });
      expect((await meHandler(oldCheckReq2)).status).toBe(401);

      // Verify login with new password succeeds
      const newLoginReq = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        body: {
          email: 'standard.user@example.com',
          password: 'BrandNewSecurePassword2026!',
        },
      });
      expect((await loginHandler(newLoginReq)).status).toBe(200);

      // Verify login with old password fails
      const oldLoginReq = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        body: {
          email: 'standard.user@example.com',
          password: 'StandardPassword123!',
        },
      });
      expect((await loginHandler(oldLoginReq)).status).toBe(401);
    });
  });
});
