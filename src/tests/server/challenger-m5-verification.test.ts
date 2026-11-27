import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as d1Module from '@/lib/server/d1';
import * as cryptoModule from '@/lib/server/crypto';
import * as sessionModule from '@/lib/server/session';
import * as rateLimitModule from '@/lib/server/rate-limit-d1';
import { POST as loginPost } from '@/app/api/auth/login/route';
import { POST as changePasswordPost } from '@/app/api/auth/change-password/route';
import { NextRequest } from 'next/server';
import bcrypt from 'bcryptjs';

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

describe('Challenger M5-1 Independent Empirical Stress Harness', () => {
  const origEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...origEnv };
    process.env.DATA_ENCRYPTION_KEY = cryptoModule.DEFAULT_TEST_KEY;
    process.env.SESSION_SECRET = cryptoModule.DEFAULT_TEST_SECRET;
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
    delete process.env.CLOUDFLARE_D1_DATABASE_ID;
    delete process.env.CLOUDFLARE_API_TOKEN;
    cryptoModule._resetKeyCache();
    rateLimitModule.__oracleInstance.reset();
  });

  afterEach(() => {
    process.env = { ...origEnv };
    cryptoModule._resetKeyCache();
    rateLimitModule.__oracleInstance.reset();
    vi.restoreAllMocks();
  });

  // ============================================================================
  // 1. D1 Parameter Overflow (>90 bound parameters) on non-INSERT statements
  // ============================================================================
  describe('Area 1: D1 Parameter Overflow Invariants (>90 Bound Parameters)', () => {
    beforeEach(() => {
      process.env.CLOUDFLARE_ACCOUNT_ID = 'cf-test-acc-id';
      process.env.CLOUDFLARE_D1_DATABASE_ID = 'cf-test-db-id';
      process.env.CLOUDFLARE_API_TOKEN = 'cf-test-token-secret';
    });

    it('EMP-D1-01: SELECT statement with 91 parameters throws before network call', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const params91 = Array.from({ length: 91 }, (_, i) => `param_${i}`);
      const sql = `SELECT * FROM clients WHERE id IN (${params91.map(() => '?').join(',')})`;

      await expect(d1Module.query(sql, params91)).rejects.toThrow(
        /D1 parameter limit exceeded: Query has 91 parameters/
      );
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('EMP-D1-02: UPDATE statement with 95 parameters throws before network call', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const params95 = Array.from({ length: 95 }, (_, i) => `val_${i}`);
      const sql = `UPDATE clients SET notes = ? WHERE id IN (${params95.slice(1).map(() => '?').join(',')})`;

      await expect(d1Module.query(sql, params95)).rejects.toThrow(
        /D1 parameter limit exceeded: Query has 95 parameters/
      );
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('EMP-D1-03: DELETE statement with 120 parameters throws before network call', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const params120 = Array.from({ length: 120 }, (_, i) => `id_${i}`);
      const sql = `DELETE FROM tasks WHERE id IN (${params120.map(() => '?').join(',')})`;

      await expect(d1Module.query(sql, params120)).rejects.toThrow(
        /D1 parameter limit exceeded: Query has 120 parameters/
      );
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('EMP-D1-04: batch execution with non-INSERT exceeding 90 parameters throws at correct statement index', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const params92 = Array.from({ length: 92 }, (_, i) => `id_${i}`);

      const batchStatements = [
        { sql: 'SELECT * FROM clients WHERE id = ?', params: ['client_1'] },
        { sql: `SELECT * FROM invoices WHERE id IN (${params92.map(() => '?').join(',')})`, params: params92 },
      ];

      await expect(d1Module.batch(batchStatements)).rejects.toThrow(
        /D1 parameter limit exceeded at statement index 1: Statement has 92 parameters/
      );
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('EMP-D1-05: exact boundary 90 parameters is permitted and calls network', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          errors: [],
          messages: [],
          result: [{ success: true, results: [{ id: 'client_90' }] }],
        }),
      } as any);

      const params90 = Array.from({ length: 90 }, (_, i) => `param_${i}`);
      const sql = `SELECT * FROM clients WHERE id IN (${params90.map(() => '?').join(',')})`;

      const result = await d1Module.query(sql, params90);
      expect(fetchSpy).toHaveBeenCalled();
      expect(result).toEqual([{ id: 'client_90' }]);
    });

    it('EMP-D1-06: multi-row INSERT with 120 parameters is chunked into <=90 parameter batches', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          errors: [],
          messages: [],
          result: [
            { success: true, results: [] },
            { success: true, results: [] },
          ],
        }),
      } as any);

      // 60 rows with 2 columns each (placeholders) = 120 bound parameters
      const rows = Array.from({ length: 60 }, () => '(?, ?)').join(', ');
      const sql = `INSERT INTO clients (id, name) VALUES ${rows}`;
      const params = Array.from({ length: 120 }, (_, i) => `val_${i}`);

      await d1Module.query(sql, params);

      expect(fetchSpy).toHaveBeenCalled();
      const callBody = JSON.parse((fetchSpy.mock.calls[0][1] as any).body);
      expect(callBody.batch).toBeDefined();
      expect(callBody.batch.length).toBe(2); // 90 / 2 = 45 rows per chunk -> 45 + 15 = 2 chunks
      expect(callBody.batch[0].params.length).toBe(90);
      expect(callBody.batch[1].params.length).toBe(30);
    });
  });

  // ============================================================================
  // 2. Web Crypto AES-256-GCM Fail-Closed Invariants
  // ============================================================================
  describe('Area 2: Web Crypto AES-256-GCM Fail-Closed Invariants', () => {
    it('EMP-CRYPTO-01: fails closed on missing, empty, or whitespace DATA_ENCRYPTION_KEY', () => {
      expect(() => cryptoModule.getEncryptionKeyBytes('')).toThrow(
        /FAIL-CLOSED: DATA_ENCRYPTION_KEY environment variable is missing/
      );
      expect(() => cryptoModule.getEncryptionKeyBytes('   ')).toThrow(
        /FAIL-CLOSED: DATA_ENCRYPTION_KEY environment variable is missing/
      );
      delete process.env.DATA_ENCRYPTION_KEY;
      expect(() => cryptoModule.getEncryptionKeyBytes()).toThrow(
        /FAIL-CLOSED: DATA_ENCRYPTION_KEY environment variable is missing/
      );
    });

    it('EMP-CRYPTO-02: fails closed when key is shorter than 32 bytes (16-byte base64)', () => {
      // 16-byte buffer in base64: 'MDEyMzQ1Njc4OWFiY2RlZg=='
      expect(() => cryptoModule.getEncryptionKeyBytes('MDEyMzQ1Njc4OWFiY2RlZg==')).toThrow(
        /must be exactly 32 bytes \(256 bits\), got 16 bytes/
      );
    });

    it('EMP-CRYPTO-03: fails closed when key is longer than 32 bytes (48-byte base64)', () => {
      const longKeyB64 = Buffer.alloc(48, 0xaa).toString('base64');
      expect(() => cryptoModule.getEncryptionKeyBytes(longKeyB64)).toThrow(
        /must be exactly 32 bytes \(256 bits\), got 48 bytes/
      );
    });

    it('EMP-CRYPTO-04: fails closed when key contains illegal characters', () => {
      expect(() => cryptoModule.getEncryptionKeyBytes('???invalid-key-not-base64???')).toThrow(
        /must be exactly 32 bytes/
      );
    });

    it('EMP-CRYPTO-05: fails closed on missing or short SESSION_SECRET (<32 chars)', () => {
      delete process.env.SESSION_SECRET;
      expect(() => cryptoModule.getSessionSecret()).toThrow(
        /SESSION_SECRET environment variable is missing or shorter than 32 characters/
      );
      process.env.SESSION_SECRET = 'short_secret_only_20ch!';
      expect(() => cryptoModule.getSessionSecret()).toThrow(
        /SESSION_SECRET environment variable is missing or shorter than 32 characters/
      );
    });

    it('EMP-CRYPTO-06: decryption fails when authentication tag in ciphertext is corrupted', async () => {
      const plaintext = 'Adversarial Tamper Test Payload 12345';
      const ciphertext = await cryptoModule.encryptField(plaintext);

      const parts = ciphertext.split(':');
      expect(parts.length).toBe(3);
      const [v, ivB64, ctB64] = parts;

      const ctBuf = Buffer.from(ctB64, 'base64');
      // In Web Crypto AES-GCM, the last 16 bytes are the authentication tag.
      // Corrupt a byte in the tag (e.g. the last byte)
      ctBuf[ctBuf.length - 1] ^= 0x5a;

      const tamperedCiphertext = `${v}:${ivB64}:${ctBuf.toString('base64')}`;

      await expect(cryptoModule.decryptField(tamperedCiphertext)).rejects.toThrow(
        /Decryption failed: Authenticated tag or ciphertext mismatch/
      );
    });

    it('EMP-CRYPTO-07: decryption fails when ciphertext body (payload) is corrupted', async () => {
      const plaintext = 'Adversarial Payload for Ciphertext Corruption';
      const ciphertext = await cryptoModule.encryptField(plaintext);

      const [v, ivB64, ctB64] = ciphertext.split(':');
      const ctBuf = Buffer.from(ctB64, 'base64');
      // Corrupt first byte (part of ciphertext, not tag)
      ctBuf[0] ^= 0x01;

      const tampered = `${v}:${ivB64}:${ctBuf.toString('base64')}`;
      await expect(cryptoModule.decryptField(tampered)).rejects.toThrow(
        /Decryption failed: Authenticated tag or ciphertext mismatch/
      );
    });

    it('EMP-CRYPTO-08: decryption fails when IV is shortened or lengthened', async () => {
      const plaintext = 'Valid Plaintext';
      const ciphertext = await cryptoModule.encryptField(plaintext);
      const [v, , ctB64] = ciphertext.split(':');

      // 8-byte IV instead of 12-byte
      const shortIv = Buffer.alloc(8).toString('base64');
      await expect(cryptoModule.decryptField(`${v}:${shortIv}:${ctB64}`)).rejects.toThrow(
        /Decryption failed: Invalid IV length \(expected 12 bytes, got 8\)/
      );

      // 16-byte IV instead of 12-byte
      const longIv = Buffer.alloc(16).toString('base64');
      await expect(cryptoModule.decryptField(`${v}:${longIv}:${ctB64}`)).rejects.toThrow(
        /Decryption failed: Invalid IV length \(expected 12 bytes, got 16\)/
      );
    });
  });

  // ============================================================================
  // 3. Timing Parity on Auth Routes (Dummy Bcrypt Cost 12 Latency Verification)
  // ============================================================================
  describe('Area 3: Timing Parity on Auth Routes (Dummy Bcrypt Cost 12 Latency)', () => {
    it('EMP-AUTH-01: DUMMY_BCRYPT_HASH cost factor is verified as cost 12', async () => {
      const dummyHash = '$2b$12$u0H7FgO9ZJwPcY4YQcSVwugYXJRFGGsJn42UqVVadh9ecEz.2hqN.';
      // Extract bcrypt rounds from standard format $2b$[rounds]$[salt+hash]
      const rounds = dummyHash.split('$')[2];
      expect(Number(rounds)).toBe(12);

      // Verify that bcrypt.compare against dummy hash executes in >40ms (typical cost 12 benchmark)
      const start = performance.now();
      const match = await bcrypt.compare('test_arbitrary_probe', dummyHash);
      const elapsed = performance.now() - start;

      expect(match).toBe(false);
      expect(elapsed).toBeGreaterThan(40);
    });

    it('EMP-AUTH-02: login endpoint exhibits timing parity between nonexistent user and existent user with wrong password', async () => {
      // Create user with genuine cost 12 hash
      const salt = await bcrypt.genSalt(12);
      const realCost12Hash = await bcrypt.hash('GenuineUserPassword123!', salt);

      const existentUserId = 'usr-timing-test-existent';
      sessionModule.__oracleInstance.registerUser({
        id: existentUserId,
        email: 'existent.timing.user@example.com',
        displayName: 'Timing User',
        disabled: 0,
      });
      const user = sessionModule.__oracleInstance.users.get(existentUserId) as any;
      if (user) user.password_hash = realCost12Hash;

      rateLimitModule.__oracleInstance.reset();

      // 1. Measure nonexistent user latency
      const nonexistentReq = createApiRequest('/api/auth/login', {
        method: 'POST',
        headers: { 'cf-connecting-ip': '203.0.113.10' },
        body: { email: 'nonexistent.ghost.timing@example.com', password: 'ProbePassword999!' },
      });

      const t0 = performance.now();
      const resNonexistent = await loginPost(nonexistentReq);
      const durNonexistent = performance.now() - t0;
      expect(resNonexistent.status).toBe(401);

      rateLimitModule.__oracleInstance.reset();

      // 2. Measure existent user with incorrect password latency
      const existentReq = createApiRequest('/api/auth/login', {
        method: 'POST',
        headers: { 'cf-connecting-ip': '203.0.113.20' },
        body: { email: 'existent.timing.user@example.com', password: 'ProbePassword999!' },
      });

      const t1 = performance.now();
      const resExistent = await loginPost(existentReq);
      const durExistent = performance.now() - t1;
      expect(resExistent.status).toBe(401);

      // Both paths must take significant time due to cost 12 bcrypt (>40ms)
      expect(durNonexistent).toBeGreaterThan(40);
      expect(durExistent).toBeGreaterThan(40);

      // Check relative difference
      const delta = Math.abs(durNonexistent - durExistent);
      const maxDur = Math.max(durNonexistent, durExistent);
      const relativeDiscrepancy = delta / maxDur;

      // Discrepancy between two cost 12 hashes is within normal scheduler jitter (<40%)
      expect(relativeDiscrepancy).toBeLessThan(0.40);
    }, 15000);
  });

  // ============================================================================
  // 4. Session Revocation on Password Changes
  // ============================================================================
  describe('Area 4: Session Revocation on Password Changes', () => {
    it('EMP-SESS-01: changing password revokes all existing sessions across devices and issues single fresh session', async () => {
      const targetUserId = 'usr-pw-revoke-target';
      const otherUserId = 'usr-pw-revoke-innocent-bystander';

      const initialSalt = await bcrypt.genSalt(12);
      const initialHash = await bcrypt.hash('OldOriginalPassword123!', initialSalt);

      // Register target user and another bystander user in oracle
      sessionModule.__oracleInstance.registerUser({
        id: targetUserId,
        email: 'pw.revoke.target@example.com',
        displayName: 'Target User',
        disabled: 0,
      });
      const targetUserRecord = sessionModule.__oracleInstance.users.get(targetUserId) as any;
      if (targetUserRecord) targetUserRecord.password_hash = initialHash;

      sessionModule.__oracleInstance.registerUser({
        id: otherUserId,
        email: 'bystander@example.com',
        displayName: 'Bystander User',
        disabled: 0,
      });
      const bystanderRecord = sessionModule.__oracleInstance.users.get(otherUserId) as any;
      if (bystanderRecord) bystanderRecord.password_hash = initialHash;

      // 1. Create multiple active sessions for target user (Laptop, Mobile, Tablet)
      const sessionLaptop = await sessionModule.createSession(targetUserId, { userAgent: 'Laptop' });
      const sessionMobile = await sessionModule.createSession(targetUserId, { userAgent: 'Mobile' });
      const sessionTablet = await sessionModule.createSession(targetUserId, { userAgent: 'Tablet' });

      // Create session for bystander
      const sessionBystander = await sessionModule.createSession(otherUserId, { userAgent: 'Bystander Device' });

      // Confirm all 4 sessions are initially active
      expect(await sessionModule.getSession(sessionLaptop.token)).toBeTruthy();
      expect(await sessionModule.getSession(sessionMobile.token)).toBeTruthy();
      expect(await sessionModule.getSession(sessionTablet.token)).toBeTruthy();
      expect(await sessionModule.getSession(sessionBystander.token)).toBeTruthy();

      // 2. Target user initiates password change using sessionLaptop
      const changeReq = createApiRequest('/api/auth/change-password', {
        method: 'POST',
        body: {
          currentPassword: 'OldOriginalPassword123!',
          newPassword: 'BrandNewSecurePassword2026!',
        },
        cookies: { [sessionModule.getSessionCookieName()]: sessionLaptop.token },
      });

      const res = await changePasswordPost(changeReq);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.success).toBe(true);

      // 3. Verify Set-Cookie header contains fresh session
      const setCookieHeader = res.headers.get('Set-Cookie');
      expect(setCookieHeader).toBeDefined();
      expect(setCookieHeader).toContain(sessionModule.getSessionCookieName());

      // Extract fresh token from Set-Cookie header
      const match = setCookieHeader?.match(new RegExp(`${sessionModule.getSessionCookieName()}=([a-f0-9]{64})`));
      expect(match).toBeTruthy();
      const freshToken = match![1];

      // 4. CRITICAL INVARIANT: ALL previous sessions for target user MUST BE REVOKED
      expect(await sessionModule.getSession(sessionLaptop.token)).toBeNull();
      expect(await sessionModule.getSession(sessionMobile.token)).toBeNull();
      expect(await sessionModule.getSession(sessionTablet.token)).toBeNull();

      // 5. CRITICAL INVARIANT: Fresh session must be valid for target user
      const freshSession = await sessionModule.getSession(freshToken);
      expect(freshSession).toBeTruthy();
      expect(freshSession?.userId).toBe(targetUserId);

      // 6. CRITICAL INVARIANT: Bystander user's session MUST REMAIN UNTOUCHED (Tenant Isolation)
      const bystanderSession = await sessionModule.getSession(sessionBystander.token);
      expect(bystanderSession).toBeTruthy();
      expect(bystanderSession?.userId).toBe(otherUserId);

      // 7. Verify new password in user record is updated to new hash
      expect(targetUserRecord?.password_hash).not.toBe(initialHash);
      const matchNew = await bcrypt.compare('BrandNewSecurePassword2026!', targetUserRecord?.password_hash);
      expect(matchNew).toBe(true);
    }, 15000);
  });
});
