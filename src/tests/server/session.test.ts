import { describe, it, expect, beforeEach } from 'vitest';
import {
  loadSessionModule,
  SpecSessionOracle,
  UserRecord,
} from './test-harness';

describe('Server Session & CSRF Guard Suite (src/tests/server/session.test.ts)', () => {
  let sessionMod: any;
  let testUser: UserRecord;
  let disabledUser: UserRecord;

  beforeEach(async () => {
    sessionMod = await loadSessionModule();

    testUser = {
      id: 'usr-active-1234-uuid',
      email: 'verified.user@example.com',
      displayName: 'Verified Freelancer',
      avatarUrl: 'https://example.com/avatar.png',
      disabled: 0,
    };

    disabledUser = {
      id: 'usr-disabled-5678-uuid',
      email: 'banned.user@example.com',
      displayName: 'Banned Account',
      disabled: 1,
    };

    if (sessionMod.__oracleInstance) {
      sessionMod.__oracleInstance.registerUser(testUser);
      sessionMod.__oracleInstance.registerUser(disabledUser);
    }
  });

  describe('Session Creation & Cookie Flag Enforcement (SEC-06)', () => {
    it('TC-SESSION-01: should create session with opaque 256-bit token and __Host- cookie header', async () => {
      const { token, cookieHeader, expiresAt } = await sessionMod.createSession(testUser.id, 'Mozilla/5.0 Unit-Test');

      expect(token).toMatch(/^[a-f0-9]{64}$/);
      expect(expiresAt).toBeTruthy();

      // In production, cookie must carry the __Host- prefix and required security flags
      expect(cookieHeader).toContain('__Host-ff_session=');
      expect(cookieHeader).toContain('HttpOnly');
      expect(cookieHeader).toContain('Secure');
      expect(cookieHeader).toContain('SameSite=Lax');
      expect(cookieHeader).toContain('Path=/');
    });

    it('TC-SESSION-02: should prevent session creation for disabled or non-existent users', async () => {
      await expect(sessionMod.createSession(disabledUser.id)).rejects.toThrow();
      await expect(sessionMod.createSession('non-existent-user-id')).rejects.toThrow();
    });
  });

  describe('Session Lookup & Expiration Handling (SEC-05)', () => {
    it('TC-SESSION-03: should retrieve active session by token', async () => {
      const { token } = await sessionMod.createSession(testUser.id);
      const session = await sessionMod.getSession(token);

      expect(session).toBeTruthy();
      expect(session?.userId).toBe(testUser.id);
      expect(session?.email).toBe(testUser.email);
      expect(session?.displayName).toBe(testUser.displayName);
    });

    it('TC-SESSION-04: should return null for invalid or non-existent session token', async () => {
      const fakeToken = '0'.repeat(64);
      const session = await sessionMod.getSession(fakeToken);
      expect(session).toBeNull();
    });

    it('TC-SESSION-05: should reject and prune expired sessions', async () => {
      const { token } = await sessionMod.createSession(testUser.id);

      // Force session expiry in oracle store
      if (sessionMod.__oracleInstance) {
        for (const record of sessionMod.__oracleInstance.sessions.values()) {
          record.expiresAt = new Date(Date.now() - 1000).toISOString(); // 1s in the past
        }
      }

      const session = await sessionMod.getSession(token);
      expect(session).toBeNull();
    });
  });

  describe('requireSession Request Extraction', () => {
    it('TC-SESSION-06: should extract session from incoming HTTP Request cookie', async () => {
      const { token } = await sessionMod.createSession(testUser.id);

      const request = new Request('https://app.freelanceflow.dev/api/data', {
        headers: {
          cookie: `__Host-ff_session=${token}; other_cookie=xyz`,
        },
      });

      const session = await sessionMod.requireSession(request);
      expect(session.userId).toBe(testUser.id);
      expect(session.email).toBe(testUser.email);
    });

    it('TC-SESSION-07: should throw UNAUTHORIZED when session cookie is absent or malformed', async () => {
      const reqNoCookie = new Request('https://app.freelanceflow.dev/api/data');
      await expect(sessionMod.requireSession(reqNoCookie)).rejects.toThrow(/UNAUTHORIZED/);

      const reqBadCookie = new Request('https://app.freelanceflow.dev/api/data', {
        headers: { cookie: '__Host-ff_session=short_malformed_token' },
      });
      await expect(sessionMod.requireSession(reqBadCookie)).rejects.toThrow(/UNAUTHORIZED/);
    });
  });

  describe('Session Revocation (Single & Multi-Device Logout)', () => {
    it('TC-SESSION-08: should revoke a single session on logout', async () => {
      const { token } = await sessionMod.createSession(testUser.id);
      expect(await sessionMod.getSession(token)).toBeTruthy();

      await sessionMod.destroySession(token);
      expect(await sessionMod.getSession(token)).toBeNull();
    });

    it('TC-SESSION-09: should revoke all active sessions for a user on password reset', async () => {
      const session1 = await sessionMod.createSession(testUser.id, 'Device 1');
      const session2 = await sessionMod.createSession(testUser.id, 'Device 2');
      const session3 = await sessionMod.createSession(testUser.id, 'Device 3');

      expect(await sessionMod.getSession(session1.token)).toBeTruthy();
      expect(await sessionMod.getSession(session2.token)).toBeTruthy();
      expect(await sessionMod.getSession(session3.token)).toBeTruthy();

      // Admin or user password reset triggers global revocation
      await sessionMod.destroyAllSessions(testUser.id);

      expect(await sessionMod.getSession(session1.token)).toBeNull();
      expect(await sessionMod.getSession(session2.token)).toBeNull();
      expect(await sessionMod.getSession(session3.token)).toBeNull();
    });
  });

  describe('CSRF Origin Guard (SEC-09)', () => {
    it('TC-SESSION-10: should allow safe read methods (GET, HEAD, OPTIONS) without origin header', () => {
      const getReq = new Request('https://app.freelanceflow.dev/api/data', { method: 'GET' });
      expect(sessionMod.validateOrigin(getReq)).toBe(true);

      const headReq = new Request('https://app.freelanceflow.dev/api/data', { method: 'HEAD' });
      expect(sessionMod.validateOrigin(headReq)).toBe(true);
    });

    it('TC-SESSION-11: should allow mutating request when Origin matches Host', () => {
      const postReq = new Request('https://app.freelanceflow.dev/api/data', {
        method: 'POST',
        headers: {
          host: 'app.freelanceflow.dev',
          origin: 'https://app.freelanceflow.dev',
          'content-type': 'application/json',
        },
      });

      expect(sessionMod.validateOrigin(postReq)).toBe(true);
    });

    it('TC-SESSION-12: should reject cross-origin mutating requests or missing Origin headers', () => {
      // Cross-origin attack
      const attackerReq = new Request('https://app.freelanceflow.dev/api/data', {
        method: 'POST',
        headers: {
          host: 'app.freelanceflow.dev',
          origin: 'https://evil-hacker.com',
          'content-type': 'application/json',
        },
      });
      expect(sessionMod.validateOrigin(attackerReq)).toBe(false);

      // Missing origin on mutating request
      const missingOriginReq = new Request('https://app.freelanceflow.dev/api/data', {
        method: 'DELETE',
        headers: {
          host: 'app.freelanceflow.dev',
        },
      });
      expect(sessionMod.validateOrigin(missingOriginReq)).toBe(false);
    });
  });
});
