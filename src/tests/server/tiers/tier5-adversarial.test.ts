import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import {
  loadCryptoModule,
  loadSchemaModule,
  loadSessionModule,
  loadRateLimitModule,
} from '../test-harness';
import * as d1Module from '@/lib/server/d1';
import { NextRequest } from 'next/server';
import bcrypt from 'bcryptjs';
import { POST as dataPost, GET as dataGet, DELETE as dataDelete } from '@/app/api/data/route';
import { POST as loginPost } from '@/app/api/auth/login/route';
import { POST as changePasswordPost } from '@/app/api/auth/change-password/route';
import { GET as shareGet } from '@/app/api/share/[id]/route';
import { POST as aiProxyPost } from '@/app/api/ai/proxy/route';
import { verifySecurityGate } from '../../../../scripts/create_test_account';
import { passwordPolicySchema } from '../../../../scripts/admin-set-password';
import { runMigration } from '../../../../scripts/migrate-supabase-to-d1';
import { __shareTestStore } from '@/lib/supabase-storage';

// Mock Supabase client for Seamless Auth Bridge & Migration ETL testing
vi.mock('@supabase/supabase-js', () => {
  return {
    createClient: vi.fn(() => ({
      auth: {
        admin: {
          listUsers: vi.fn(async () => ({ data: { users: [] }, error: null })),
        },
        signInWithPassword: vi.fn(async ({ email }) => {
          if (email === 'mismatch.bridge@example.com') {
            return {
              data: { user: { id: 'different-supabase-id-999', email } },
              error: null,
            };
          }
          return { data: { user: null }, error: { message: 'Invalid credentials' } };
        }),
      },
      from: vi.fn(() => {
        const builder: any = {
          select: vi.fn(() => builder),
          or: vi.fn(() => builder),
          range: vi.fn(() => builder),
          then: (resolve: any) => resolve({ data: [], error: null }),
        };
        return builder;
      }),
    })),
  };
});

function createApiRequest(
  urlPath: string,
  options: {
    method?: string;
    body?: any;
    headers?: Record<string, string>;
    cookies?: Record<string, string>;
  } = {}
): NextRequest {
  const method = options.method || 'GET';
  const headers = new Headers(options.headers || {});
  const host = headers.get('host') || 'app.freelanceflow.dev';
  headers.set('host', host);

  if (!headers.has('origin') && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase())) {
    headers.set('origin', `https://${host}`);
  }
  if (!headers.has('content-type') && options.body !== undefined) {
    headers.set('content-type', 'application/json');
  }
  if (options.cookies) {
    const cookieStr = Object.entries(options.cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
    headers.set('cookie', cookieStr);
  }

  const url = `https://${host}${urlPath}`;
  return new NextRequest(url, {
    method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

describe('Tier 5: Adversarial Stress-Testing & Empirical Security Verification Suite', () => {
  let sessionMod: any;
  let schemaMod: any;
  let rateLimitMod: any;
  let cryptoMod: any;

  beforeAll(async () => {
    sessionMod = await loadSessionModule();
    schemaMod = await loadSchemaModule();
    rateLimitMod = await loadRateLimitModule();
    cryptoMod = await loadCryptoModule();

    // Verify we are testing actual implementations, not fallback oracles
    expect(sessionMod.__isOracle, 'session.ts should be real implementation').toBeUndefined();
    expect(schemaMod.__isOracle, 'schema.ts should be real implementation').toBeUndefined();
    expect(rateLimitMod.__isOracle, 'rate-limit-d1.ts should be real implementation').toBeUndefined();
    expect(cryptoMod.__isOracle, 'crypto.ts should be real implementation').toBeUndefined();
  });

  // ==============================================================================
  // 1. Session Management & CSRF / Content-Type Guard Stress-Tests (session.ts)
  // ==============================================================================
  describe('Focus 1: session.ts Adversarial Stress-Tests', () => {
    const validUserId = 'usr-adv-challenger-001';
    const disabledUserId = 'usr-adv-disabled-002';
    const secondaryUserId = 'usr-adv-secondary-003';

    beforeEach(() => {
      if (sessionMod.__oracleInstance) {
        sessionMod.__oracleInstance.registerUser({
          id: validUserId,
          email: 'challenger@example.com',
          displayName: 'Challenger Active',
          disabled: 0,
        });
        sessionMod.__oracleInstance.registerUser({
          id: disabledUserId,
          email: 'disabled@example.com',
          displayName: 'Challenger Disabled',
          disabled: 1,
        });
        sessionMod.__oracleInstance.registerUser({
          id: secondaryUserId,
          email: 'secondary@example.com',
          displayName: 'Secondary User',
          disabled: 0,
        });
      }
    });

    describe('1.1 CSRF Origin Bypass Attacks', () => {
      it('ADV-CSRF-01: should reject mutating request when Origin header is "null"', () => {
        const req = new Request('https://app.freelanceflow.dev/api/data', {
          method: 'POST',
          headers: {
            host: 'app.freelanceflow.dev',
            origin: 'null', // Privacy-sensitive sandboxed iframe attack
            'content-type': 'application/json',
          },
        });
        expect(sessionMod.validateOrigin(req)).toBe(false);
      });

      it('ADV-CSRF-02: should reject Origin attempting malicious subdomain takeover', () => {
        const req = new Request('https://app.freelanceflow.dev/api/data', {
          method: 'POST',
          headers: {
            host: 'app.freelanceflow.dev',
            origin: 'https://evil.app.freelanceflow.dev',
            'content-type': 'application/json',
          },
        });
        expect(sessionMod.validateOrigin(req)).toBe(false);
      });

      it('ADV-CSRF-03: should reject Origin attempting prefix or suffix collision bypass', () => {
        const reqSuffix = new Request('https://app.freelanceflow.dev/api/data', {
          method: 'POST',
          headers: {
            host: 'app.freelanceflow.dev',
            origin: 'https://app.freelanceflow.dev.evil-domain.com',
            'content-type': 'application/json',
          },
        });
        expect(sessionMod.validateOrigin(reqSuffix)).toBe(false);

        const reqPrefix = new Request('https://app.freelanceflow.dev/api/data', {
          method: 'POST',
          headers: {
            host: 'app.freelanceflow.dev',
            origin: 'https://notapp.freelanceflow.dev',
            'content-type': 'application/json',
          },
        });
        expect(sessionMod.validateOrigin(reqPrefix)).toBe(false);
      });

      it('ADV-CSRF-04: should reject cross-port Origin headers', () => {
        const reqDifferentPort = new Request('https://app.freelanceflow.dev/api/data', {
          method: 'POST',
          headers: {
            host: 'app.freelanceflow.dev',
            origin: 'https://app.freelanceflow.dev:8443',
            'content-type': 'application/json',
          },
        });
        expect(sessionMod.validateOrigin(reqDifferentPort)).toBe(false);

        const reqLocalhostPortMismatch = new Request('http://localhost:3000/api/data', {
          method: 'POST',
          headers: {
            host: 'localhost:3000',
            origin: 'http://localhost:8080',
            'content-type': 'application/json',
          },
        });
        expect(sessionMod.validateOrigin(reqLocalhostPortMismatch)).toBe(false);
      });

      it('ADV-CSRF-05: should reject path traversal or invalid URI schemes in Origin', () => {
        const reqPathTraversal = new Request('https://app.freelanceflow.dev/api/data', {
          method: 'POST',
          headers: {
            host: 'app.freelanceflow.dev',
            origin: 'https://app.freelanceflow.dev/../attacker',
            'content-type': 'application/json',
          },
        });
        // Even if URL parser normalizes path, Origin should be scheme + host, and host must match
        const reqScript = new Request('https://app.freelanceflow.dev/api/data', {
          method: 'POST',
          headers: {
            host: 'app.freelanceflow.dev',
            origin: 'javascript:alert(1)',
            'content-type': 'application/json',
          },
        });
        expect(sessionMod.validateOrigin(reqScript)).toBe(false);

        const reqMalformed = new Request('https://app.freelanceflow.dev/api/data', {
          method: 'POST',
          headers: {
            host: 'app.freelanceflow.dev',
            origin: ':::not-a-valid-url:::',
            'content-type': 'application/json',
          },
        });
        expect(sessionMod.validateOrigin(reqMalformed)).toBe(false);
      });

      it('ADV-CSRF-06: should allow safe methods (GET, HEAD, OPTIONS) without Origin', () => {
        expect(sessionMod.validateOrigin(new Request('https://app.freelanceflow.dev/api/data', { method: 'GET' }))).toBe(true);
        expect(sessionMod.validateOrigin(new Request('https://app.freelanceflow.dev/api/data', { method: 'HEAD' }))).toBe(true);
        expect(sessionMod.validateOrigin(new Request('https://app.freelanceflow.dev/api/data', { method: 'OPTIONS' }))).toBe(true);
      });

      it('ADV-CSRF-07: should reject all mutating methods (POST, PUT, PATCH, DELETE) when Origin is missing', () => {
        for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
          const req = new Request('https://app.freelanceflow.dev/api/data', {
            method,
            headers: { host: 'app.freelanceflow.dev', 'content-type': 'application/json' },
          });
          expect(sessionMod.validateOrigin(req), `Method ${method} must require Origin`).toBe(false);
        }
      });

      it('ADV-CSRF-08: should parse multi-hop x-forwarded-host correctly', () => {
        const req = new Request('https://internal-cluster/api/data', {
          method: 'POST',
          headers: {
            host: 'internal-cluster',
            'x-forwarded-host': 'app.freelanceflow.dev, proxy1.edge.io, proxy2.edge.io',
            origin: 'https://app.freelanceflow.dev',
            'content-type': 'application/json',
          },
        });
        expect(sessionMod.validateOrigin(req)).toBe(true);
      });
    });

    describe('1.2 Content-Type Enforcement', () => {
      it('ADV-CT-01: should reject form-urlencoded, text/plain, and multipart on mutating methods', () => {
        const forbiddenTypes = [
          'application/x-www-form-urlencoded',
          'text/plain',
          'text/html',
          'multipart/form-data; boundary=----WebKitFormBoundary',
          'application/xml',
        ];

        for (const ct of forbiddenTypes) {
          const req = new Request('https://app.freelanceflow.dev/api/data', {
            method: 'POST',
            headers: {
              host: 'app.freelanceflow.dev',
              origin: 'https://app.freelanceflow.dev',
              'content-type': ct,
            },
          });
          expect(sessionMod.validateContentType(req), `Content-Type ${ct} should be rejected`).toBe(false);
        }
      });

      it('ADV-CT-02: should accept application/json and application/json with charset parameter', () => {
        const validTypes = [
          'application/json',
          'application/json; charset=utf-8',
          'application/json; charset=UTF-8',
          'APPLICATION/JSON',
        ];

        for (const ct of validTypes) {
          const req = new Request('https://app.freelanceflow.dev/api/data', {
            method: 'POST',
            headers: {
              host: 'app.freelanceflow.dev',
              origin: 'https://app.freelanceflow.dev',
              'content-type': ct,
            },
          });
          expect(sessionMod.validateContentType(req), `Content-Type ${ct} should be accepted`).toBe(true);
        }
      });

      it('ADV-CT-03: should reject POST with missing content-type header', () => {
        const req = new Request('https://app.freelanceflow.dev/api/data', {
          method: 'POST',
          headers: {
            host: 'app.freelanceflow.dev',
            origin: 'https://app.freelanceflow.dev',
          },
        });
        expect(sessionMod.validateContentType(req)).toBe(false);
      });

      it('ADV-CT-04: should allow DELETE without content-type header', () => {
        const req = new Request('https://app.freelanceflow.dev/api/data', {
          method: 'DELETE',
          headers: {
            host: 'app.freelanceflow.dev',
            origin: 'https://app.freelanceflow.dev',
          },
        });
        expect(sessionMod.validateContentType(req)).toBe(true);
      });
    });

    describe('1.3 User Disablement & Status Enforcement', () => {
      it('ADV-USR-01: should reject session creation for disabled user with 403 status', async () => {
        await expect(sessionMod.createSession(disabledUserId)).rejects.toMatchObject({
          statusCode: 403,
          message: expect.stringMatching(/disabled/i),
        });
      });

      it('ADV-USR-02: should reject active session immediately when user disabled flag becomes 1', async () => {
        // 1. Create valid session while active
        const { token } = await sessionMod.createSession(validUserId);
        const activeSession = await sessionMod.getSession(token);
        expect(activeSession?.userId).toBe(validUserId);

        // 2. Admin disables the account in storage
        const mockUser = sessionMod.__oracleInstance.users.get(validUserId);
        expect(mockUser).toBeDefined();
        mockUser.disabled = 1;

        // 3. Subsequent getSession check MUST reject with 403 Forbidden
        await expect(sessionMod.getSession(token)).rejects.toMatchObject({
          statusCode: 403,
          message: expect.stringMatching(/Account is disabled/i),
        });

        // 4. requireSession with this token MUST also reject with 403
        const req = new Request('https://app.freelanceflow.dev/api/data', {
          method: 'POST',
          headers: {
            host: 'app.freelanceflow.dev',
            origin: 'https://app.freelanceflow.dev',
            'content-type': 'application/json',
            cookie: `__Host-ff_session=${token}`,
          },
        });
        await expect(sessionMod.requireSession(req)).rejects.toMatchObject({
          statusCode: 403,
          message: expect.stringMatching(/Account is disabled/i),
        });

        // Restore user state for clean teardown
        mockUser.disabled = 0;
      });

      it('ADV-USR-03: should reject user with non-standard disabled value (e.g. disabled !== 0)', async () => {
        const { token } = await sessionMod.createSession(validUserId);
        const mockUser = sessionMod.__oracleInstance.users.get(validUserId);
        mockUser.disabled = 2; // Suspended / Investigation state

        await expect(sessionMod.getSession(token)).rejects.toMatchObject({
          statusCode: 403,
        });

        mockUser.disabled = 0;
      });
    });

    describe('1.4 Single & Multi-Device Session Destruction & Tenant Isolation', () => {
      it('ADV-REV-01: should destroy single session while keeping other devices and users intact', async () => {
        // User 1 creates 2 sessions (Laptop + Mobile)
        const user1SessionA = await sessionMod.createSession(validUserId, 'Laptop');
        const user1SessionB = await sessionMod.createSession(validUserId, 'Mobile');

        // User 2 creates 1 session
        const user2SessionC = await sessionMod.createSession(secondaryUserId, 'Desktop');

        // All 3 sessions active
        expect(await sessionMod.getSession(user1SessionA.token)).toBeTruthy();
        expect(await sessionMod.getSession(user1SessionB.token)).toBeTruthy();
        expect(await sessionMod.getSession(user2SessionC.token)).toBeTruthy();

        // User 1 logs out from Laptop only
        await sessionMod.destroySession(user1SessionA.token);

        // Verify: Session A destroyed
        expect(await sessionMod.getSession(user1SessionA.token)).toBeNull();

        // Verify: Session B (Mobile) STILL ALIVE
        const sessionB = await sessionMod.getSession(user1SessionB.token);
        expect(sessionB).toBeTruthy();
        expect(sessionB?.userId).toBe(validUserId);

        // Verify: User 2 Session C STILL ALIVE
        const sessionC = await sessionMod.getSession(user2SessionC.token);
        expect(sessionC).toBeTruthy();
        expect(sessionC?.userId).toBe(secondaryUserId);
      });

      it('ADV-REV-02: should destroy all sessions for target user without affecting other users', async () => {
        // User 1 creates 3 sessions
        const s1 = await sessionMod.createSession(validUserId, 'Device 1');
        const s2 = await sessionMod.createSession(validUserId, 'Device 2');
        const s3 = await sessionMod.createSession(validUserId, 'Device 3');

        // User 2 creates 1 session
        const sOther = await sessionMod.createSession(secondaryUserId, 'User 2 Device');

        // User 1 resets password -> revoke all sessions for User 1
        await sessionMod.destroyAllSessions(validUserId);

        // User 1 all sessions must be revoked
        expect(await sessionMod.getSession(s1.token)).toBeNull();
        expect(await sessionMod.getSession(s2.token)).toBeNull();
        expect(await sessionMod.getSession(s3.token)).toBeNull();

        // User 2 session MUST REMAIN ACTIVE (strict tenant isolation)
        const activeOther = await sessionMod.getSession(sOther.token);
        expect(activeOther).toBeTruthy();
        expect(activeOther?.userId).toBe(secondaryUserId);
      });
    });
  });

  // ==============================================================================
  // 2. Schema Whitelist, Tenant Isolation & Prototype Pollution (schema.ts)
  // ==============================================================================
  describe('Focus 2: schema.ts Adversarial Stress-Tests', () => {
    const authenticatedUserId = 'user-auth-session-uuid-777';
    const victimUserId = 'victim-target-uuid-999';

    describe('2.1 Tenant Isolation & user_id Spoofing Defense', () => {
      it('ADV-SCHEMA-01: stampRow must unconditionally strip forged user_id and stamp authenticated userId', () => {
        const testTables = ['clients', 'projects', 'tasks', 'quotes', 'notes', 'events'];

        for (const table of testTables) {
          const forgedPayload = {
            id: `item-${table}-1`,
            name: `Test ${table}`,
            title: `Test ${table} Title`,
            user_id: victimUserId, // Attacker attempts to inject into victim tenant
            client_id: 'client-1',
          };

          const stamped = schemaMod.stampRow(table, forgedPayload, authenticatedUserId);

          expect(stamped.user_id, `Table ${table} must be stamped with authenticated userId`).toBe(authenticatedUserId);
          expect(stamped.user_id, `Table ${table} must NOT keep spoofed victim user_id`).not.toBe(victimUserId);
        }
      });

      it('ADV-SCHEMA-02: should strip SQLite internal columns (rowid, _rowid_, oid)', () => {
        const maliciousRow = {
          id: 'task-internal-1',
          name: 'Task with internal rowid injection',
          rowid: 100,
          _rowid_: 200,
          oid: 300,
          user_id: victimUserId,
        };

        const stamped = schemaMod.stampRow('tasks', maliciousRow, authenticatedUserId);

        expect(stamped.rowid).toBeUndefined();
        expect(stamped._rowid_).toBeUndefined();
        expect(stamped.oid).toBeUndefined();
        expect(stamped.user_id).toBe(authenticatedUserId);
      });

      it('ADV-SCHEMA-03: should throw if stampRow is invoked without a valid session userId string', () => {
        expect(() => schemaMod.stampRow('tasks', { name: 'T1' }, '')).toThrow(/Valid session userId required/);
        expect(() => schemaMod.stampRow('tasks', { name: 'T1' }, null as any)).toThrow(/Valid session userId required/);
      });
    });

    describe('2.2 Prototype Pollution Defense', () => {
      it('ADV-SCHEMA-04: should neutralize prototype pollution vectors in stampRow and stripForbiddenFields', () => {
        const pollutionPayload = JSON.parse(
          '{"name": "Pollution Corp", "__proto__": {"polluted": true, "isAdmin": true}, "constructor": {"prototype": {"hacked": true}}, "prototype": {"injected": true}}'
        );

        // 1. Test stripForbiddenFields directly
        const clean = schemaMod.stripForbiddenFields(pollutionPayload);
        expect(clean.polluted).toBeUndefined();
        expect(clean.isAdmin).toBeUndefined();
        expect(Object.prototype.hasOwnProperty.call(clean, 'constructor')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(clean, 'prototype')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(clean, '__proto__')).toBe(false);

        // 2. Test stampRow
        const stamped = schemaMod.stampRow('clients', pollutionPayload, authenticatedUserId);
        expect(stamped.name).toBe('Pollution Corp');
        expect(stamped.polluted).toBeUndefined();
        expect(stamped.isAdmin).toBeUndefined();

        // 3. Verify global Object.prototype is completely untouched
        expect(({} as any).polluted).toBeUndefined();
        expect(({} as any).isAdmin).toBeUndefined();
        expect(({} as any).hacked).toBeUndefined();
        expect(({} as any).injected).toBeUndefined();
      });
    });

    describe('2.3 Strict Schema Validation & Unknown Column Rejection', () => {
      it('ADV-SCHEMA-05: strict mode (without userId) must reject unknown columns with ZodError', () => {
        const dirtyRow = {
          name: 'Acme Corp',
          unauthorized_column: 'data leak',
          secret_field: 12345,
        };

        expect(() => {
          schemaMod.validateRow('clients', dirtyRow);
        }).toThrow(); // Zod strict rejection
      });

      it('ADV-SCHEMA-06: batch payload validator must reject non-whitelisted collections', () => {
        const maliciousBatch = {
          collections: {
            clients: [{ name: 'Valid Client' }],
            sqlite_master: [{ sql: 'SELECT * FROM users' }],
          },
        };

        expect(() => {
          schemaMod.validateBatchPayload(maliciousBatch);
        }).toThrow(/Table 'sqlite_master' is not permitted/);
      });

      it('ADV-SCHEMA-07: isTableAllowed must strictly block system and auth tables', () => {
        const forbiddenTables = [
          'users',
          'sessions',
          'rate_limits',
          'sqlite_master',
          'sqlite_schema',
          'sqlite_temp_master',
          'admin_keys',
        ];

        for (const t of forbiddenTables) {
          expect(schemaMod.isTableAllowed(t), `Table ${t} must not be allowed in schema`).toBe(false);
          expect(() => schemaMod.validateRow(t, { id: '1' })).toThrow(/Forbidden table/);
        }
      });
    });
  });

  // ==============================================================================
  // 3. Persistent Rate Limiting Boundary & Fail-Closed Behavior (rate-limit-d1.ts)
  // ==============================================================================
  describe('Focus 3: rate-limit-d1.ts Adversarial Stress-Tests', () => {
    beforeEach(() => {
      if (rateLimitMod.__oracleInstance) {
        rateLimitMod.__oracleInstance.reset();
      }
    });

    describe('3.1 Exact Threshold Boundary Tests', () => {
      it('ADV-RL-01: exact threshold transition (allow 1..5, block at 6th request)', async () => {
        const key = 'auth:email:boundary@corp.com';
        const maxReq = 5;
        const windowSec = 60;
        const lockSec = 900;
        const t0 = 1750000000000;

        // Requests 1 through 5 must all be allowed
        for (let i = 1; i <= maxReq; i++) {
          const res = await rateLimitMod.consumeRateLimit(key, maxReq, windowSec, lockSec, t0 + i * 100);
          expect(res.allowed, `Request ${i} of ${maxReq} must be allowed`).toBe(true);
          expect(res.remaining, `Remaining after request ${i}`).toBe(maxReq - i);
          expect(res.retryAfter).toBeUndefined();
        }

        // Request 6 (N + 1): MUST BE REJECTED and lock initiated
        const res6 = await rateLimitMod.consumeRateLimit(key, maxReq, windowSec, lockSec, t0 + 600);
        expect(res6.allowed).toBe(false);
        expect(res6.remaining).toBe(0);
        expect(res6.retryAfter).toBe(lockSec);

        // Request 7: Still locked
        const res7 = await rateLimitMod.consumeRateLimit(key, maxReq, windowSec, lockSec, t0 + 700);
        expect(res7.allowed).toBe(false);
        expect(res7.remaining).toBe(0);
      });
    });

    describe('3.2 Lockout Timing & Countdown Behavior', () => {
      it('ADV-RL-02: verify lockout countdown and precedence over window expiration', async () => {
        const key = 'auth:ip:198.51.100.42';
        const maxReq = 2;
        const windowSec = 10; // Short window
        const lockSec = 100; // Long lockout
        const t0 = 1750000000000;

        // Exhaust limit (2 requests) + 1 exceeding request
        await rateLimitMod.consumeRateLimit(key, maxReq, windowSec, lockSec, t0);
        await rateLimitMod.consumeRateLimit(key, maxReq, windowSec, lockSec, t0);
        const lockInit = await rateLimitMod.consumeRateLimit(key, maxReq, windowSec, lockSec, t0);
        expect(lockInit.allowed).toBe(false);
        expect(lockInit.retryAfter).toBe(100);

        // At t0 + 20s: Window (10s) has expired, but Lockout (100s) is still active!
        // Lockout MUST take precedence over window expiration!
        const midLock = await rateLimitMod.consumeRateLimit(key, maxReq, windowSec, lockSec, t0 + 20 * 1000);
        expect(midLock.allowed, 'Request at t+20s must remain locked despite window elapsed').toBe(false);
        expect(midLock.remaining).toBe(0);
        expect(midLock.retryAfter).toBe(80); // 100 - 20 = 80s remaining

        // At t0 + 99s: 1 second before lock expires
        const nearEndLock = await rateLimitMod.consumeRateLimit(key, maxReq, windowSec, lockSec, t0 + 99 * 1000);
        expect(nearEndLock.allowed).toBe(false);
        expect(nearEndLock.retryAfter).toBe(1);

        // At t0 + 101s: Lockout has fully expired! New window initialized
        const unlocked = await rateLimitMod.consumeRateLimit(key, maxReq, windowSec, lockSec, t0 + 101 * 1000);
        expect(unlocked.allowed).toBe(true);
        expect(unlocked.remaining).toBe(maxReq - 1);
      });
    });

    describe('3.3 Fail-Closed Behavior on Mock Database Failure', () => {
      const origEnv = { ...process.env };

      afterEach(() => {
        process.env = { ...origEnv };
        vi.restoreAllMocks();
      });

      it('ADV-RL-03: must fail closed (allowed: false) when D1 database query throws', async () => {
        // Configure simulated live D1 environment credentials
        process.env.CLOUDFLARE_ACCOUNT_ID = 'cf-test-acc-id';
        process.env.CLOUDFLARE_D1_DATABASE_ID = 'cf-test-db-id';
        process.env.CLOUDFLARE_API_TOKEN = 'cf-test-token-secret';

        // Mock D1 query to throw an error (e.g. database network error, timeout, 500)
        vi.spyOn(d1Module, 'query').mockRejectedValue(new Error('Cloudflare D1 500: Database connection timeout'));

        // Spy on console.error to verify no leak of sensitive key data
        const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

        const key = 'auth:email:sensitive.executive@company.com';
        const res = await rateLimitMod.consumeRateLimit(key, 5, 60, 900);

        // VERIFY FAIL-CLOSED INVARIANT:
        expect(res.allowed, 'Must fail-closed (allowed: false) when database fails').toBe(false);
        expect(res.remaining).toBe(0);
        expect(res.retryAfter).toBe(900);

        // Verify sanitized error logging (prefix only, not full sensitive email)
        expect(consoleSpy).toHaveBeenCalled();
        const loggedCall = consoleSpy.mock.calls.find((call) =>
          call.some((arg) => typeof arg === 'string' && arg.includes('[RateLimit] D1 rate limiting error on'))
        );
        expect(loggedCall).toBeDefined();
        // Log must contain sanitized key prefix 'auth'
        expect(loggedCall?.[0]).toContain("'auth'");
        // Log must NOT expose the full email 'sensitive.executive@company.com'
        expect(loggedCall?.[0]).not.toContain('sensitive.executive@company.com');
      });
    });
  });

  // ==============================================================================
  // 4. Cloudflare D1 Client Resilience & Error Handling (d1.ts)
  // ==============================================================================
  describe('Focus 4: d1.ts Adversarial Stress-Tests', () => {
    const origEnv = { ...process.env };

    beforeEach(() => {
      process.env.CLOUDFLARE_ACCOUNT_ID = 'cf-test-acc-id';
      process.env.CLOUDFLARE_D1_DATABASE_ID = 'cf-test-db-id';
      process.env.CLOUDFLARE_API_TOKEN = 'cf-test-token-secret-xyz';
    });

    afterEach(() => {
      process.env = { ...origEnv };
      vi.restoreAllMocks();
    });

    it('ADV-D1-01: sanitized error masking on upstream HTTP 500 without leaking credentials or query params', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: false,
        status: 500,
        json: async () => ({
          success: false,
          errors: [{ code: 10001, message: 'Internal server error' }],
          messages: [],
          result: [],
        }),
      } as any);

      const sensitiveToken = 'cf-test-token-secret-xyz';
      const sensitiveParam = 'confidential.client.ssn@corp.internal';

      let thrownError: any = null;
      try {
        await d1Module.query('SELECT * FROM users WHERE email = ?', [sensitiveParam]);
      } catch (err: any) {
        thrownError = err;
      }

      expect(thrownError).toBeDefined();
      expect(thrownError.message).toContain('D1 query failed (HTTP 500): [Code 10001] Internal server error');
      expect(thrownError.message).not.toContain(sensitiveToken);
      expect(thrownError.message).not.toContain(sensitiveParam);
    });

    it('ADV-D1-02: network timeout or fetch abort wraps upstream failure cleanly', async () => {
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));

      await expect(d1Module.query('SELECT 1')).rejects.toThrow(
        /D1 network error during query execution: fetch failed/
      );
    });

    it('ADV-D1-03: malformed upstream HTML 502 Bad Gateway response handling', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: false,
        status: 502,
        json: async () => {
          throw new SyntaxError('Unexpected token < in JSON at position 0');
        },
      } as any);

      await expect(d1Module.query('SELECT 1')).rejects.toThrow(
        /D1 response parsing failed \(HTTP 502\)/
      );
    });

    it('ADV-D1-04: non-INSERT parameter limit exceeded (SELECT with 91 parameters fails closed)', async () => {
      const params91 = Array(91).fill('arg');
      await expect(
        d1Module.query(
          'SELECT * FROM clients WHERE id IN (' + params91.map(() => '?').join(',') + ')',
          params91
        )
      ).rejects.toThrow(/D1 parameter limit exceeded: Query has 91 parameters/);
    });

    it('ADV-D1-05: batch execution propagates statement failure cleanly', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: false,
        status: 400,
        json: async () => ({
          success: false,
          errors: [{ code: 19, message: 'UNIQUE constraint failed' }],
          result: [],
        }),
      } as any);

      await expect(
        d1Module.batch([{ sql: 'INSERT INTO clients (id) VALUES (?)', params: ['dup-id'] }])
      ).rejects.toThrow(/D1 batch failed \(HTTP 400\): \[Code 19\] UNIQUE constraint failed/);
    });
  });

  // ==============================================================================
  // 5. Cryptographic Edge Conditions & Wire Format Invariants (crypto.ts)
  // ==============================================================================
  describe('Focus 5: crypto.ts Adversarial Stress-Tests', () => {
    const origEnv = { ...process.env };

    beforeEach(() => {
      process.env.DATA_ENCRYPTION_KEY = cryptoMod.DEFAULT_TEST_KEY;
      process.env.SESSION_SECRET = cryptoMod.DEFAULT_TEST_SECRET;
      cryptoMod._resetKeyCache();
    });

    afterEach(() => {
      process.env = { ...origEnv };
      cryptoMod._resetKeyCache();
      vi.restoreAllMocks();
    });

    it('ADV-CRYPTO-01: key length gating & non-base64 fail-closed rejection', () => {
      expect(() => cryptoMod.getEncryptionKeyBytes('')).toThrow(
        /FAIL-CLOSED: DATA_ENCRYPTION_KEY environment variable is missing/
      );
      // 16-byte base64 key
      expect(() => cryptoMod.getEncryptionKeyBytes('MDEyMzQ1Njc4OWFiY2RlZg==')).toThrow(
        /must be exactly 32 bytes/
      );
      // Non-base64 characters
      expect(() => cryptoMod.getEncryptionKeyBytes('!@#$%^&*()_+')).toThrow(
        /must be exactly 32 bytes/
      );
      // Missing or short session secret
      delete process.env.SESSION_SECRET;
      expect(() => cryptoMod.getSessionSecret()).toThrow(
        /SESSION_SECRET environment variable is missing or shorter than 32 characters/
      );
    });

    it('ADV-CRYPTO-02: missing wire format version prefix rejects decryption', async () => {
      await expect(cryptoMod.decryptField('raw_plaintext_without_prefix')).rejects.toThrow(
        /Invalid ciphertext format \(expected v2 prefix\)/
      );
      await expect(cryptoMod.decryptField('v1:iv:ct')).rejects.toThrow(
        /Invalid ciphertext format \(expected v2 prefix\)/
      );
    });

    it('ADV-CRYPTO-03: single-bit IV tampering detection across IV bytes', async () => {
      const plaintext = 'High Security Wire Data - Project Freelance Flow';
      const encrypted = await cryptoMod.encryptField(plaintext);

      const [v, ivB64, ctB64] = encrypted.split(':');
      expect(v).toBe('v2');

      const ivBuf = Buffer.from(ivB64, 'base64');
      ivBuf[0] ^= 0x01; // flip 1 bit

      const tampered = `${v}:${ivBuf.toString('base64')}:${ctB64}`;
      await expect(cryptoMod.decryptField(tampered)).rejects.toThrow(
        /Decryption failed/i
      );
    });

    it('ADV-CRYPTO-04: ciphertext truncation & invalid base64 chunks rejection', async () => {
      // Ciphertext shorter than 16-byte auth tag
      await expect(cryptoMod.decryptField('v2:MDEyMzQ1Njc4OWFi:AQID')).rejects.toThrow(
        /Ciphertext too short to contain auth tag/
      );
      // Illegal base64 characters
      await expect(cryptoMod.decryptField('v2:MDEyMzQ1Njc4OWFi:invalid$$$base64')).rejects.toThrow(
        /Invalid base64 characters/
      );
    });

    it('ADV-CRYPTO-05: multibyte UTF-8 boundaries and astral plane surrogate pairs preserve integrity', async () => {
      const unicodePayload =
        'Dự án Freelance: Phát triển hệ thống bảo mật Zero-Trust 🛡️ 🚀 \u{1F4A5} \u{200D}';
      const ciphertext = await cryptoMod.encryptField(unicodePayload);
      const decrypted = await cryptoMod.decryptField(ciphertext);
      expect(decrypted).toBe(unicodePayload);
    });

    it('ADV-CRYPTO-06: token hashing incorporates SESSION_SECRET pepper and is collision-resistant', () => {
      const token = cryptoMod.randomToken();
      process.env.SESSION_SECRET = 'pepper-secret-number-one-32-chars-long!';
      const hash1 = cryptoMod.hashToken(token);

      process.env.SESSION_SECRET = 'pepper-secret-number-two-32-chars-long!';
      const hash2 = cryptoMod.hashToken(token);

      expect(hash1).not.toBe(hash2);
      expect(hash1).toMatch(/^[0-9a-f]{64}$/);
      expect(hash2).toMatch(/^[0-9a-f]{64}$/);
    });
  });

  // ==============================================================================
  // 6. Zero-Trust Data Proxy Edge Conditions (/api/data)
  // ==============================================================================
  describe('Focus 6: /api/data Adversarial Stress-Tests', () => {
    let testSessionToken: string;
    const testUserId = 'usr-adv-proxy-001';

    beforeAll(async () => {
      if (sessionMod.__oracleInstance) {
        sessionMod.__oracleInstance.registerUser({
          id: testUserId,
          email: 'proxy.adv@example.com',
          displayName: 'Proxy Adversarial User',
          disabled: 0,
        });
      }
      const session = await sessionMod.createSession(testUserId);
      testSessionToken = session.token;
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('ADV-DATA-01: invalid mode & disallowed collection rejection', async () => {
      // 1. Invalid sync mode
      const reqInvalidMode = createApiRequest('/api/data', {
        method: 'POST',
        body: { collections: { clients: [] }, mode: 'malicious_drop' },
        cookies: { [sessionMod.getSessionCookieName()]: testSessionToken },
      });
      const resMode = await dataPost(reqInvalidMode);
      expect(resMode.status).toBe(400);
      expect(await resMode.json()).toEqual({
        error: "Invalid mode: expected 'merge', 'replace', or 'restore'",
      });

      // 2. Disallowed system table
      const reqForbiddenTable = createApiRequest('/api/data', {
        method: 'POST',
        body: { collections: { users: [] } },
        cookies: { [sessionMod.getSessionCookieName()]: testSessionToken },
      });
      const resTable = await dataPost(reqForbiddenTable);
      expect(resTable.status).toBe(400);
      expect(await resTable.json()).toEqual({
        error: "Table 'users' is not permitted",
      });
    });

    it('ADV-DATA-02: leaf-to-root cascading deletion verification', async () => {
      const batchSpy = vi.spyOn(d1Module, 'batch').mockResolvedValue([]);
      const reqDelete = createApiRequest('/api/data', {
        method: 'DELETE',
        cookies: { [sessionMod.getSessionCookieName()]: testSessionToken },
      });
      const resDelete = await dataDelete(reqDelete);
      expect(resDelete.status).toBe(200);

      expect(batchSpy).toHaveBeenCalled();
      const deleteSqls: string[] = batchSpy.mock.calls[0][0].map((stmt: any) => stmt.sql);

      const quoteItemsIdx = deleteSqls.findIndex((s: string) => s.includes('"quote_items"'));
      const quotesIdx = deleteSqls.findIndex((s: string) => s.includes('"quotes"'));
      const tasksIdx = deleteSqls.findIndex((s: string) => s.includes('"tasks"'));
      const projectsIdx = deleteSqls.findIndex((s: string) => s.includes('"projects"'));
      const clientsIdx = deleteSqls.findIndex((s: string) => s.includes('"clients"'));
      const userSettingsIdx = deleteSqls.findIndex((s: string) => s.includes('"user_settings"'));

      expect(quoteItemsIdx).toBeGreaterThanOrEqual(0);
      expect(quotesIdx).toBeGreaterThanOrEqual(0);
      expect(tasksIdx).toBeGreaterThanOrEqual(0);
      expect(projectsIdx).toBeGreaterThanOrEqual(0);
      expect(clientsIdx).toBeGreaterThanOrEqual(0);
      expect(userSettingsIdx).toBeGreaterThanOrEqual(0);

      expect(quoteItemsIdx).toBeLessThan(quotesIdx);
      expect(tasksIdx).toBeLessThan(projectsIdx);
      expect(quotesIdx).toBeLessThan(clientsIdx);
      expect(projectsIdx).toBeLessThan(clientsIdx);
      expect(clientsIdx).toBeLessThan(userSettingsIdx);
    });

    it('ADV-DATA-03: corrupted ciphertext degrades gracefully in GET without crashing server (HTTP 200)', async () => {
      vi.spyOn(d1Module, 'query').mockResolvedValue([
        { id: 'c-1', user_id: testUserId, name: 'v2:corrupted:tag', email: 'test@corp.com' },
      ]);

      const reqGet = createApiRequest('/api/data?table=clients', {
        method: 'GET',
        cookies: { [sessionMod.getSessionCookieName()]: testSessionToken },
      });
      const res = await dataGet(reqGet);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.clients[0].name).toBe('v2:corrupted:tag');
    });
  });

  // ==============================================================================
  // 7. Auth Bridge & Timing Attack Hardening (/api/auth/*)
  // ==============================================================================
  describe('Focus 7: /api/auth/* Adversarial Stress-Tests', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('ADV-AUTH-01: timing attack mitigation executes dummy bcrypt on nonexistent account', async () => {
      const bcryptCompareSpy = vi.spyOn(bcrypt, 'compare');

      const req = createApiRequest('/api/auth/login', {
        method: 'POST',
        body: { email: 'nonexistent.ghost.adv@example.com', password: 'Password123!' },
      });

      const res = await loginPost(req);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'Invalid email or password' });
      expect(bcryptCompareSpy).toHaveBeenCalled();
    }, 15000);

    it('ADV-AUTH-02: seamless auth bridge UUID mismatch rejection (SEC-11)', async () => {
      const bridgeUserId = 'd1-target-uuid-111';
      if (sessionMod.__oracleInstance) {
        sessionMod.__oracleInstance.registerUser({
          id: bridgeUserId,
          email: 'mismatch.bridge@example.com',
          displayName: 'Bridge Mismatch',
          disabled: 0,
        });
        const user = sessionMod.__oracleInstance.users.get(bridgeUserId);
        if (user) user.password_hash = null;
      }

      process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://mock.supabase.co';
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'mock-anon-key';

      const req = createApiRequest('/api/auth/login', {
        method: 'POST',
        body: { email: 'mismatch.bridge@example.com', password: 'OldSupabasePass2024!' },
      });

      const res = await loginPost(req);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({
        error: 'Authentication bridge verification failed: UUID mismatch',
      });
    }, 15000);

    it('ADV-AUTH-03: change password identical password rejection', async () => {
      if (sessionMod.__oracleInstance) {
        sessionMod.__oracleInstance.registerUser({
          id: 'usr-chpass-adv-001',
          email: 'chpass.adv@example.com',
          displayName: 'Chpass User',
          disabled: 0,
        });
      }
      const session = await sessionMod.createSession('usr-chpass-adv-001');

      const req = createApiRequest('/api/auth/change-password', {
        method: 'POST',
        body: { currentPassword: 'IdenticalPassword123!', newPassword: 'IdenticalPassword123!' },
        cookies: { [sessionMod.getSessionCookieName()]: session.token },
      });

      const res = await changePasswordPost(req);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({
        error: 'New password must be different from current password',
      });
    });
  });

  // ==============================================================================
  // 8. Share & AI Quota Boundaries (/api/share/* & /api/ai/proxy)
  // ==============================================================================
  describe('Focus 8: Share & AI Quota Adversarial Stress-Tests', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('ADV-SHARE-01: public share rate limiting (60 req/min) returns HTTP 429 with Retry-After and lazy expiration cleanup returns 404', async () => {
      const clientIp = '198.51.100.99';

      // 1. Rate limiting check: exhaust 60 requests
      for (let i = 0; i < 60; i++) {
        await rateLimitMod.consumeRateLimit(`share:ip:${clientIp}`, 60, 60, 60);
      }

      const reqExhausted = createApiRequest('/api/share/test-share-123', {
        method: 'GET',
        headers: { 'x-forwarded-for': clientIp },
      });
      const resRateLimited = await shareGet(reqExhausted, {
        params: Promise.resolve({ id: 'test-share-123' }),
      });
      expect(resRateLimited.status).toBe(429);
      expect(resRateLimited.headers.get('Retry-After')).toBeDefined();

      // 2. Lazy cleanup of expired share returns 404
      const expiredShareId = 'expired-share-adv-uuid-001';
      __shareTestStore.shares.set(expiredShareId, {
        id: expiredShareId,
        user_id: 'usr-adv-share-001',
        title: 'Expired Share',
        kind: 'quote',
        data: JSON.stringify({ title: 'Expired Share' }),
        expires_at: new Date(Date.now() - 60000).toISOString(),
        view_count: 0,
        created_at: new Date().toISOString(),
      } as any);

      const freshIp = '198.51.100.100';
      const reqExpired = createApiRequest(`/api/share/${expiredShareId}`, {
        method: 'GET',
        headers: { 'x-forwarded-for': freshIp },
      });
      const resExpired = await shareGet(reqExpired, {
        params: Promise.resolve({ id: expiredShareId }),
      });
      expect(resExpired.status).toBe(404);
      expect(await resExpired.json()).toEqual({ error: 'Share link expired or not found' });
      expect(__shareTestStore.shares.has(expiredShareId)).toBe(false);
    });

    it('ADV-AI-01: daily AI quota enforcement against D1 ai_usage_logs returns HTTP 429', async () => {
      if (sessionMod.__oracleInstance) {
        sessionMod.__oracleInstance.registerUser({
          id: 'usr-ai-adv-001',
          email: 'ai.adv@example.com',
          displayName: 'AI User',
          disabled: 0,
        });
      }
      const session = await sessionMod.createSession('usr-ai-adv-001');

      // Mock D1 returning 100 usage logs today
      vi.spyOn(d1Module, 'query').mockImplementation(async (sql: string) => {
        if (sql.includes('COUNT(*) AS count FROM ai_usage_logs')) {
          return [{ count: 100 }];
        }
        return [];
      });

      process.env.AI_DAILY_QUOTA = '100';
      process.env.ENFORCE_DEV_AI_QUOTA = 'true';

      const req = createApiRequest('/api/ai/proxy', {
        method: 'POST',
        body: { messages: [{ role: 'user', content: 'Help me plan a project' }] },
        cookies: { [sessionMod.getSessionCookieName()]: session.token },
      });

      const res = await aiProxyPost(req);
      expect(res.status).toBe(429);
      expect(await res.json()).toEqual({
        error: 'Daily AI usage quota exceeded. Please try again tomorrow.',
      });
    });
  });

  // ==============================================================================
  // 9. CLI & Admin Tooling Boundaries (scripts/*)
  // ==============================================================================
  describe('Focus 9: scripts/* Adversarial Stress-Tests', () => {
    it('ADV-TOOL-01: test account creation fail-closed security gate (SEC-02)', () => {
      expect(() =>
        verifySecurityGate({ NODE_ENV: 'production', ALLOW_TEST_ACCOUNT: 'false' })
      ).toThrow(/SECURITY GATE ERROR: Test account creation is strictly forbidden/);

      expect(() =>
        verifySecurityGate({ NODE_ENV: 'production', ALLOW_TEST_ACCOUNT: undefined })
      ).toThrow(/SECURITY GATE ERROR: Test account creation is strictly forbidden/);

      expect(() =>
        verifySecurityGate({ NODE_ENV: 'production', ALLOW_TEST_ACCOUNT: 'true' })
      ).not.toThrow();
      expect(() =>
        verifySecurityGate({ NODE_ENV: 'development', ALLOW_TEST_ACCOUNT: 'false' })
      ).not.toThrow();
    });

    it('ADV-TOOL-02: admin password policy boundary enforcement (10 to 72 chars) (SEC-15)', () => {
      // 9 characters (boundary under)
      expect(passwordPolicySchema.safeParse('123456789').success).toBe(false);
      // 10 characters (exact minimum boundary)
      expect(passwordPolicySchema.safeParse('1234567890').success).toBe(true);
      // 72 characters (exact maximum boundary)
      expect(passwordPolicySchema.safeParse('a'.repeat(72)).success).toBe(true);
      // 73 characters (boundary over)
      expect(passwordPolicySchema.safeParse('a'.repeat(73)).success).toBe(false);
    });

    it('ADV-TOOL-03: dry-run migration dispatches zero mutating SQL statements (SEC-18)', async () => {
      const origEnv = { ...process.env };
      process.env.DATA_ENCRYPTION_KEY = cryptoMod.DEFAULT_TEST_KEY;
      process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://mock.supabase.co';
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-service-role-key';

      const d1BatchSpy = vi.spyOn(d1Module, 'batch').mockResolvedValue([]);
      const d1QuerySpy = vi.spyOn(d1Module, 'query').mockImplementation(async (sql: string) => {
        if (sql.includes('SELECT COUNT(*)')) return [{ count: 0 }];
        return [];
      });

      // Silence console output during test
      const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await runMigration({ dryRun: true });

      // In dryRun, batch mutations MUST NEVER be called
      expect(d1BatchSpy).not.toHaveBeenCalled();

      // Any query must only be read-only (SELECT)
      for (const call of d1QuerySpy.mock.calls) {
        const sql = String(call[0]).trim().toUpperCase();
        expect(sql.startsWith('SELECT')).toBe(true);
        expect(sql.startsWith('INSERT')).toBe(false);
        expect(sql.startsWith('UPDATE')).toBe(false);
        expect(sql.startsWith('DELETE')).toBe(false);
      }

      consoleLogSpy.mockRestore();
      process.env = { ...origEnv };
      vi.restoreAllMocks();
    });
  });
});

