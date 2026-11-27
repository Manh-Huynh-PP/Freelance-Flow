// @vitest-environment node
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { NextRequest } from 'next/server';
import bcrypt from 'bcryptjs';

import { POST as loginHandler } from '../../app/api/auth/login/route';
import { POST as changePasswordHandler } from '../../app/api/auth/change-password/route';
import { GET as meHandler } from '../../app/api/auth/me/route';

import {
  __oracleInstance as sessionOracle,
  createSession,
  getSessionCookieName,
} from '../../lib/server/session';
import { __oracleInstance as rateLimitOracle } from '../../lib/server/rate-limit-d1';

/**
 * ==============================================================================
 * ADVERSARIAL STRESS TEST SUITE: Milestone M2
 * Target 1: Seamless Auth Bridge Edge Cases & Spoofing (SEC-11, SEC-14)
 * Target 2: Multi-Device Session Invalidation (SEC-05)
 * Target 3: Bcrypt Password Policy Boundary Limits (SEC-15)
 * ==============================================================================
 */

// Dynamic Mock for @supabase/supabase-js
export const mockSignInWithPassword = vi.fn();

vi.mock('@supabase/supabase-js', () => {
  return {
    createClient: vi.fn(() => ({
      auth: {
        signInWithPassword: (...args: any[]) => mockSignInWithPassword(...args),
      },
    })),
  };
});

// Dummy bcrypt hash (cost 12) from login route for timing attack mitigation check
const EXPECTED_DUMMY_BCRYPT_HASH =
  '$2b$12$u0H7FgO9ZJwPcY4YQcSVwugYXJRFGGsJn42UqVVadh9ecEz.2hqN.';

function makeRequest(
  url: string,
  options: {
    method?: string;
    body?: any;
    headers?: Record<string, string>;
    cookies?: Record<string, string>;
    clientIp?: string;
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
  if (options.clientIp) {
    headers.set('cf-connecting-ip', options.clientIp);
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

function extractTokenFromResponse(res: Response): string | null {
  const setCookie = res.headers.get('Set-Cookie');
  if (!setCookie) return null;
  const match = setCookie.match(/(?:__Host-ff_session|ff_session)=([^;]+)/);
  return match ? match[1] : null;
}

describe('Adversarial Stress Test: Milestone M2 Auth Bridge, Multi-Session & Boundaries', () => {
  const primaryCookieName = getSessionCookieName();

  beforeAll(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://mock-adversarial.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'mock-anon-key-adversarial';
  });

  beforeEach(() => {
    rateLimitOracle.reset();
    sessionOracle.users.clear();
    sessionOracle.sessions.clear();
    mockSignInWithPassword.mockReset();
  });

  // ============================================================================
  // SECTION 1: Seamless Auth Bridge Edge Cases & Attack Vectors (SEC-11, SEC-14)
  // ============================================================================
  describe('1. Seamless Auth Bridge Edge Cases (SEC-11)', () => {
    it('ADV-BRIDGE-01: should execute bridge, store cost 12 bcrypt hash, and issue session for legacy user', async () => {
      const legacyUser = {
        id: 'usr-legacy-001',
        email: 'legacy.veteran@example.com',
        password_hash: null,
        displayName: 'Legacy Veteran',
        disabled: 0,
      };
      sessionOracle.registerUser({ ...legacyUser });

      mockSignInWithPassword.mockResolvedValueOnce({
        data: { user: { id: legacyUser.id, email: legacyUser.email } },
        error: null,
      });

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        clientIp: '198.51.100.10',
        body: { email: legacyUser.email, password: 'LegacyPassword2024!' },
      });

      const res = await loginHandler(req);
      expect(res.status).toBe(200);

      const data = await res.json();
      expect(data.user.id).toBe(legacyUser.id);
      expect(data.user.email).toBe(legacyUser.email);

      // Verify Set-Cookie header issued
      const token = extractTokenFromResponse(res);
      expect(token).toBeTruthy();

      // Verify Supabase was called exactly once
      expect(mockSignInWithPassword).toHaveBeenCalledTimes(1);
      expect(mockSignInWithPassword).toHaveBeenCalledWith({
        email: legacyUser.email,
        password: 'LegacyPassword2024!',
      });

      // Verify D1 user password_hash was updated with bcrypt cost 12
      const updatedUser = sessionOracle.users.get(legacyUser.id) as any;
      expect(updatedUser.password_hash).toBeTruthy();
      expect(updatedUser.password_hash).toMatch(/^\$2[ab]\$12\$/);

      // Verify hash accurately verifies the password
      const isValid = await bcrypt.compare('LegacyPassword2024!', updatedUser.password_hash);
      expect(isValid).toBe(true);
    });

    it('ADV-BRIDGE-02: should NEVER contact Supabase on subsequent logins once user is migrated', async () => {
      const legacyUser = {
        id: 'usr-legacy-002',
        email: 'migrated.user@example.com',
        password_hash: null,
        displayName: 'Migrated User',
        disabled: 0,
      };
      sessionOracle.registerUser({ ...legacyUser });

      // First login: executes bridge
      mockSignInWithPassword.mockResolvedValueOnce({
        data: { user: { id: legacyUser.id, email: legacyUser.email } },
        error: null,
      });

      const req1 = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        clientIp: '198.51.100.11',
        body: { email: legacyUser.email, password: 'MigratedPassword2024!' },
      });

      const res1 = await loginHandler(req1);
      expect(res1.status).toBe(200);
      expect(mockSignInWithPassword).toHaveBeenCalledTimes(1);

      // Clear mock call history
      mockSignInWithPassword.mockClear();

      // Second login: D1 now holds password_hash, Supabase must NOT be contacted
      const req2 = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        clientIp: '198.51.100.12',
        body: { email: legacyUser.email, password: 'MigratedPassword2024!' },
      });

      const res2 = await loginHandler(req2);
      expect(res2.status).toBe(200);

      // Crucial assertion: Supabase was NEVER called on subsequent login
      expect(mockSignInWithPassword).toHaveBeenCalledTimes(0);

      const data2 = await res2.json();
      expect(data2.user.id).toBe(legacyUser.id);
    });

    it('ADV-BRIDGE-03: should strictly reject mismatched UUID between Supabase and D1 (SEC-11)', async () => {
      const legitimateD1Id = 'usr-d1-legit-uuid-7777';
      const spoofedSupabaseId = 'usr-sb-malicious-uuid-9999';

      const victimUser = {
        id: legitimateD1Id,
        email: 'victim.user@example.com',
        password_hash: null, // Legacy unmigrated
        displayName: 'Victim User',
        disabled: 0,
      };
      sessionOracle.registerUser({ ...victimUser });

      // Supabase returns a user with a DIFFERENT UUID
      mockSignInWithPassword.mockResolvedValueOnce({
        data: { user: { id: spoofedSupabaseId, email: victimUser.email } },
        error: null,
      });

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        clientIp: '198.51.100.13',
        body: { email: victimUser.email, password: 'AttackerGuessedPassword1!' },
      });

      const res = await loginHandler(req);
      expect(res.status).toBe(401);

      const data = await res.json();
      expect(data.error).toContain('UUID mismatch');

      // Crucial assertion: D1 user's password_hash was NOT overwritten and remains null
      const userInD1 = sessionOracle.users.get(legitimateD1Id) as any;
      expect(userInD1.password_hash).toBeNull();

      // Crucial assertion: No session was created
      expect(sessionOracle.sessions.size).toBe(0);
      expect(res.headers.get('Set-Cookie')).toBeNull();
    });

    it('ADV-BRIDGE-04: should fail closed and execute timing attack mitigation on Supabase network failure', async () => {
      const legacyUser = {
        id: 'usr-legacy-network-err',
        email: 'network.err@example.com',
        password_hash: null,
        displayName: 'Network Failure User',
        disabled: 0,
      };
      sessionOracle.registerUser({ ...legacyUser });

      // Supabase throws network timeout exception
      mockSignInWithPassword.mockRejectedValueOnce(
        new Error('Supabase gateway connection timeout: ETIMEDOUT (504)')
      );

      // Spy on bcrypt.compare to verify dummy comparison executed for timing mitigation
      const compareSpy = vi.spyOn(bcrypt, 'compare');

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        clientIp: '198.51.100.14',
        body: { email: legacyUser.email, password: 'AnyPasswordAttempt123!' },
      });

      const res = await loginHandler(req);
      expect(res.status).toBe(401);

      const data = await res.json();
      expect(data.error).toBe('Invalid email or password');

      // Verify timing attack mitigation was triggered with constant-time dummy hash
      expect(compareSpy).toHaveBeenCalledWith(
        'AnyPasswordAttempt123!',
        EXPECTED_DUMMY_BCRYPT_HASH
      );

      // Password hash in D1 must remain null (fail-closed)
      const userInD1 = sessionOracle.users.get(legacyUser.id) as any;
      expect(userInD1.password_hash).toBeNull();

      compareSpy.mockRestore();
    });

    it('ADV-BRIDGE-05: should fail closed and execute timing attack mitigation on Supabase 500 error', async () => {
      const legacyUser = {
        id: 'usr-legacy-500-err',
        email: 'supabase500@example.com',
        password_hash: null,
        displayName: 'Supabase 500 User',
        disabled: 0,
      };
      sessionOracle.registerUser({ ...legacyUser });

      mockSignInWithPassword.mockResolvedValueOnce({
        data: { user: null },
        error: { message: 'Supabase internal server error', status: 500 },
      });

      const compareSpy = vi.spyOn(bcrypt, 'compare');

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        clientIp: '198.51.100.15',
        body: { email: legacyUser.email, password: 'AnyPasswordAttempt123!' },
      });

      const res = await loginHandler(req);
      expect(res.status).toBe(401);

      const data = await res.json();
      expect(data.error).toBe('Invalid email or password');

      expect(compareSpy).toHaveBeenCalledWith(
        'AnyPasswordAttempt123!',
        EXPECTED_DUMMY_BCRYPT_HASH
      );

      const userInD1 = sessionOracle.users.get(legacyUser.id) as any;
      expect(userInD1.password_hash).toBeNull();

      compareSpy.mockRestore();
    });

    it('ADV-BRIDGE-06: should fail closed if Supabase returns null user without error object', async () => {
      const legacyUser = {
        id: 'usr-legacy-null-user',
        email: 'nulluser@example.com',
        password_hash: null,
        displayName: 'Null User',
        disabled: 0,
      };
      sessionOracle.registerUser({ ...legacyUser });

      mockSignInWithPassword.mockResolvedValueOnce({
        data: { user: null },
        error: null,
      });

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        clientIp: '198.51.100.16',
        body: { email: legacyUser.email, password: 'AnyPasswordAttempt123!' },
      });

      const res = await loginHandler(req);
      expect(res.status).toBe(401);

      const data = await res.json();
      expect(data.error).toBe('Invalid email or password');

      const userInD1 = sessionOracle.users.get(legacyUser.id) as any;
      expect(userInD1.password_hash).toBeNull();
    });

    it('ADV-BRIDGE-07: should fail closed if Supabase environment variables are missing', async () => {
      const legacyUser = {
        id: 'usr-legacy-no-env',
        email: 'noenv@example.com',
        password_hash: null,
        displayName: 'No Env User',
        disabled: 0,
      };
      sessionOracle.registerUser({ ...legacyUser });

      const originalUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const originalKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

      try {
        delete process.env.NEXT_PUBLIC_SUPABASE_URL;
        delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

        const compareSpy = vi.spyOn(bcrypt, 'compare');

        const req = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
          method: 'POST',
          clientIp: '198.51.100.17',
          body: { email: legacyUser.email, password: 'AnyPasswordAttempt123!' },
        });

        const res = await loginHandler(req);
        expect(res.status).toBe(401);

        const data = await res.json();
        expect(data.error).toBe('Invalid email or password');

        expect(compareSpy).toHaveBeenCalledWith(
          'AnyPasswordAttempt123!',
          EXPECTED_DUMMY_BCRYPT_HASH
        );

        compareSpy.mockRestore();
      } finally {
        process.env.NEXT_PUBLIC_SUPABASE_URL = originalUrl;
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = originalKey;
      }
    });
  });

  // ============================================================================
  // SECTION 2: Multi-Device Session Invalidation (SEC-05)
  // ============================================================================
  describe('2. Multi-Device Session Invalidation (SEC-05)', () => {
    it('ADV-SESS-01: should invalidate all concurrent sessions across N devices on password change', async () => {
      const initialPassword = 'InitialSecurePassword2026!';
      const initialHash = await bcrypt.hash(initialPassword, 10);

      const testUser = {
        id: 'usr-multidevice-001',
        email: 'multidevice@example.com',
        password_hash: initialHash,
        displayName: 'Multi-Device User',
        disabled: 0,
      };
      sessionOracle.registerUser({ ...testUser });

      // Simulate 5 distinct client devices
      const devices = [
        { name: 'macOS Chrome', ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/120' },
        { name: 'iOS Safari', ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1' },
        { name: 'Windows Firefox', ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:122.0) Firefox/122' },
        { name: 'Android Chrome', ua: 'Mozilla/5.0 (Linux; Android 14; SM-S918B) Chrome/121 Mobile' },
        { name: 'Desktop App', ua: 'FreelanceFlowDesktop/1.2.0 Electron/28.1.0' },
      ];

      const activeSessions: Array<{ name: string; token: string }> = [];

      for (const dev of devices) {
        const { token } = await createSession(testUser.id, { userAgent: dev.ua });
        activeSessions.push({ name: dev.name, token });

        // Verify each session works on /api/auth/me before change
        const verifyReq = makeRequest('https://app.freelanceflow.dev/api/auth/me', {
          method: 'GET',
          cookies: { [primaryCookieName]: token },
        });
        const verifyRes = await meHandler(verifyReq);
        expect(verifyRes.status).toBe(200);
        const meData = await verifyRes.json();
        expect(meData.user.id).toBe(testUser.id);
      }

      expect(activeSessions).toHaveLength(5);

      // Now change password from Device 0 (macOS Chrome)
      const newPassword = 'BrandNewRotatedPassword2026!';
      const changePasswordReq = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        headers: {
          'user-agent': devices[0].ua,
        },
        cookies: { [primaryCookieName]: activeSessions[0].token },
        body: {
          currentPassword: initialPassword,
          newPassword,
        },
      });

      const changeRes = await changePasswordHandler(changePasswordReq);
      expect(changeRes.status).toBe(200);

      const changeData = await changeRes.json();
      expect(changeData.success).toBe(true);

      // Extract fresh session token issued to the calling client
      const freshToken = extractTokenFromResponse(changeRes);
      expect(freshToken).toBeTruthy();
      expect(activeSessions.map((s) => s.token)).not.toContain(freshToken);

      // 1. ALL 5 original sessions MUST now be rejected with 401 on /api/auth/me
      for (const sess of activeSessions) {
        const checkReq = makeRequest('https://app.freelanceflow.dev/api/auth/me', {
          method: 'GET',
          cookies: { [primaryCookieName]: sess.token },
        });
        const checkRes = await meHandler(checkReq);
        expect(
          checkRes.status,
          `Session from ${sess.name} should have been revoked`
        ).toBe(401);
      }

      // 2. The fresh session issued to caller MUST be active and valid
      const freshReq = makeRequest('https://app.freelanceflow.dev/api/auth/me', {
        method: 'GET',
        cookies: { [primaryCookieName]: freshToken! },
      });
      const freshRes = await meHandler(freshReq);
      expect(freshRes.status).toBe(200);
      const freshData = await freshRes.json();
      expect(freshData.user.id).toBe(testUser.id);

      // 3. Login with OLD password must be rejected
      const oldLoginReq = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        clientIp: '198.51.100.20',
        body: { email: testUser.email, password: initialPassword },
      });
      const oldLoginRes = await loginHandler(oldLoginReq);
      expect(oldLoginRes.status).toBe(401);

      // 4. Login with NEW password must succeed
      const newLoginReq = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        clientIp: '198.51.100.21',
        body: { email: testUser.email, password: newPassword },
      });
      const newLoginRes = await loginHandler(newLoginReq);
      expect(newLoginRes.status).toBe(200);
    });

    it('ADV-SESS-02: should NOT invalidate other users sessions when one user changes password (user isolation)', async () => {
      const userA = {
        id: 'usr-isolation-a',
        email: 'usera@example.com',
        password_hash: await bcrypt.hash('PasswordUserA123!', 10),
        displayName: 'User A',
        disabled: 0,
      };
      const userB = {
        id: 'usr-isolation-b',
        email: 'userb@example.com',
        password_hash: await bcrypt.hash('PasswordUserB123!', 10),
        displayName: 'User B',
        disabled: 0,
      };

      sessionOracle.registerUser({ ...userA });
      sessionOracle.registerUser({ ...userB });

      const sessionA1 = await createSession(userA.id, 'UserA Dev 1');
      const sessionA2 = await createSession(userA.id, 'UserA Dev 2');
      const sessionB = await createSession(userB.id, 'UserB Dev 1');

      // User A changes password
      const changeReq = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        cookies: { [primaryCookieName]: sessionA1.token },
        body: {
          currentPassword: 'PasswordUserA123!',
          newPassword: 'BrandNewUserAPassword2026!',
        },
      });
      const changeRes = await changePasswordHandler(changeReq);
      expect(changeRes.status).toBe(200);

      // User A's sessions are revoked
      const reqA1 = makeRequest('https://app.freelanceflow.dev/api/auth/me', {
        method: 'GET',
        cookies: { [primaryCookieName]: sessionA1.token },
      });
      expect((await meHandler(reqA1)).status).toBe(401);

      const reqA2 = makeRequest('https://app.freelanceflow.dev/api/auth/me', {
        method: 'GET',
        cookies: { [primaryCookieName]: sessionA2.token },
      });
      expect((await meHandler(reqA2)).status).toBe(401);

      // User B's session remains active and completely untouched!
      const reqB = makeRequest('https://app.freelanceflow.dev/api/auth/me', {
        method: 'GET',
        cookies: { [primaryCookieName]: sessionB.token },
      });
      const resB = await meHandler(reqB);
      expect(resB.status).toBe(200);
      const dataB = await resB.json();
      expect(dataB.user.id).toBe(userB.id);
    });

    it('ADV-SESS-03: should NOT invalidate active sessions if password change fails with wrong current password', async () => {
      const user = {
        id: 'usr-failed-change',
        email: 'failedchange@example.com',
        password_hash: await bcrypt.hash('OriginalCorrectPass123!', 10),
        displayName: 'Failed Change User',
        disabled: 0,
      };
      sessionOracle.registerUser({ ...user });

      const session = await createSession(user.id);

      const failedReq = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        cookies: { [primaryCookieName]: session.token },
        body: {
          currentPassword: 'WrongOldPassword!',
          newPassword: 'AttemptedNewPassword123!',
        },
      });

      const failedRes = await changePasswordHandler(failedReq);
      expect(failedRes.status).toBe(400);

      // Existing session must still be valid
      const meReq = makeRequest('https://app.freelanceflow.dev/api/auth/me', {
        method: 'GET',
        cookies: { [primaryCookieName]: session.token },
      });
      expect((await meHandler(meReq)).status).toBe(200);
    });
  });

  // ============================================================================
  // SECTION 3: Password Policy Boundary Testing (SEC-15)
  // ============================================================================
  describe('3. Password Policy Boundary Testing (SEC-15)', () => {
    let policyUser: any;
    let initialPassword = 'ValidInitialPass123!';

    beforeEach(async () => {
      policyUser = {
        id: 'usr-policy-001',
        email: 'policy@example.com',
        password_hash: await bcrypt.hash(initialPassword, 10),
        displayName: 'Policy User',
        disabled: 0,
      };
      sessionOracle.registerUser({ ...policyUser });
    });

    it('ADV-POLICY-01: should REJECT password with length 9 (one below minimum 10) with HTTP 400', async () => {
      const { token } = await createSession(policyUser.id);
      const len9Pass = '123456789'; // exactly 9 chars
      expect(len9Pass.length).toBe(9);

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        cookies: { [primaryCookieName]: token },
        body: {
          currentPassword: initialPassword,
          newPassword: len9Pass,
        },
      });

      const res = await changePasswordHandler(req);
      expect(res.status).toBe(400);

      const data = await res.json();
      expect(data.error).toMatch(/10.*72/);

      // Verify D1 password_hash remains unchanged
      const userInD1 = sessionOracle.users.get(policyUser.id) as any;
      const isOriginal = await bcrypt.compare(initialPassword, userInD1.password_hash);
      expect(isOriginal).toBe(true);
    });

    it('ADV-POLICY-02: should ACCEPT password with length 10 (exact minimum boundary) with HTTP 200', async () => {
      const { token } = await createSession(policyUser.id);
      const len10Pass = 'P@ssw0rd10'; // exactly 10 chars
      expect(len10Pass.length).toBe(10);

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        cookies: { [primaryCookieName]: token },
        body: {
          currentPassword: initialPassword,
          newPassword: len10Pass,
        },
      });

      const res = await changePasswordHandler(req);
      expect(res.status).toBe(200);

      const data = await res.json();
      expect(data.success).toBe(true);

      // Verify D1 password_hash was updated to cost 12
      const userInD1 = sessionOracle.users.get(policyUser.id) as any;
      expect(userInD1.password_hash).toMatch(/^\$2[ab]\$12\$/);

      // Verify new 10-char password authenticates successfully on login
      const loginReq = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        clientIp: '198.51.100.30',
        body: { email: policyUser.email, password: len10Pass },
      });
      const loginRes = await loginHandler(loginReq);
      expect(loginRes.status).toBe(200);
    });

    it('ADV-POLICY-03: should ACCEPT password with length 72 (exact maximum boundary) with HTTP 200', async () => {
      const { token } = await createSession(policyUser.id);
      // Bcrypt accepts up to 72 bytes. Exactly 72 ASCII characters:
      const len72Pass = 'A1#b' + 'x'.repeat(64) + 'Z9$!';
      expect(len72Pass.length).toBe(72);

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        cookies: { [primaryCookieName]: token },
        body: {
          currentPassword: initialPassword,
          newPassword: len72Pass,
        },
      });

      const res = await changePasswordHandler(req);
      expect(res.status).toBe(200);

      const data = await res.json();
      expect(data.success).toBe(true);

      // Verify D1 password_hash was updated to cost 12
      const userInD1 = sessionOracle.users.get(policyUser.id) as any;
      expect(userInD1.password_hash).toMatch(/^\$2[ab]\$12\$/);

      // Verify new 72-char password authenticates successfully on login
      const loginReq = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        clientIp: '198.51.100.31',
        body: { email: policyUser.email, password: len72Pass },
      });
      const loginRes = await loginHandler(loginReq);
      expect(loginRes.status).toBe(200);
    });

    it('ADV-POLICY-04: should REJECT password with length 73 (one above maximum 72) with HTTP 400', async () => {
      const { token } = await createSession(policyUser.id);
      const len73Pass = 'A1#b' + 'x'.repeat(65) + 'Z9$!'; // exactly 73 chars
      expect(len73Pass.length).toBe(73);

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        cookies: { [primaryCookieName]: token },
        body: {
          currentPassword: initialPassword,
          newPassword: len73Pass,
        },
      });

      const res = await changePasswordHandler(req);
      expect(res.status).toBe(400);

      const data = await res.json();
      expect(data.error).toMatch(/10.*72/);

      // Verify D1 password_hash remains unchanged
      const userInD1 = sessionOracle.users.get(policyUser.id) as any;
      const isOriginal = await bcrypt.compare(initialPassword, userInD1.password_hash);
      expect(isOriginal).toBe(true);
    });

    it('ADV-POLICY-05: should reject identical new password as current password with HTTP 400', async () => {
      const { token } = await createSession(policyUser.id);

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        cookies: { [primaryCookieName]: token },
        body: {
          currentPassword: initialPassword,
          newPassword: initialPassword,
        },
      });

      const res = await changePasswordHandler(req);
      expect(res.status).toBe(400);

      const data = await res.json();
      expect(data.error).toContain('different from current password');
    });

    it('ADV-POLICY-06: should accept complex multibyte UTF-8 password within 10-72 chars', async () => {
      const { token } = await createSession(policyUser.id);
      // Vietnamese UTF-8 string: 20 characters
      const utf8Pass = 'MậtKhẩuBảoMật2026!#$';
      expect(utf8Pass.length).toBeGreaterThanOrEqual(10);
      expect(utf8Pass.length).toBeLessThanOrEqual(72);

      const req = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        cookies: { [primaryCookieName]: token },
        body: {
          currentPassword: initialPassword,
          newPassword: utf8Pass,
        },
      });

      const res = await changePasswordHandler(req);
      expect(res.status).toBe(200);

      // Verify login with UTF-8 password
      const loginReq = makeRequest('https://app.freelanceflow.dev/api/auth/login', {
        method: 'POST',
        clientIp: '198.51.100.32',
        body: { email: policyUser.email, password: utf8Pass },
      });
      const loginRes = await loginHandler(loginReq);
      expect(loginRes.status).toBe(200);
    });

    it('ADV-POLICY-07: should reject missing or empty password fields with HTTP 400', async () => {
      const { token } = await createSession(policyUser.id);

      // Empty newPassword
      const reqEmpty = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        cookies: { [primaryCookieName]: token },
        body: { currentPassword: initialPassword, newPassword: '' },
      });
      expect((await changePasswordHandler(reqEmpty)).status).toBe(400);

      // Missing newPassword
      const reqMissing = makeRequest('https://app.freelanceflow.dev/api/auth/change-password', {
        method: 'POST',
        cookies: { [primaryCookieName]: token },
        body: { currentPassword: initialPassword },
      });
      expect((await changePasswordHandler(reqMissing)).status).toBe(400);
    });
  });
});
