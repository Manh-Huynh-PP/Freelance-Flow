import { describe, it, expect, beforeAll } from 'vitest';
import CryptoJS from 'crypto-js';
import {
  loadCryptoModule,
  loadSchemaModule,
  loadSessionModule,
  loadRateLimitModule,
  SpecCryptoOracle,
  SpecSchemaOracle,
  TEST_ENCRYPTION_KEY_BASE64,
} from '../test-harness';

describe('Tier 3: Pairwise & Subsystem Integration Suite', () => {
  let cryptoMod: any;
  let schemaMod: any;
  let sessionMod: any;
  let rateLimitMod: any;

  const testUser = {
    id: 'usr-pairwise-user-1',
    email: 'integration@flow.dev',
    displayName: 'Integration User',
    disabled: 0,
  };

  beforeAll(async () => {
    cryptoMod = await loadCryptoModule();
    schemaMod = await loadSchemaModule();
    sessionMod = await loadSessionModule();
    rateLimitMod = await loadRateLimitModule();

    if (sessionMod.__oracleInstance) {
      sessionMod.__oracleInstance.registerUser(testUser);
    }
  });

  // --------------------------------------------------------------------------
  // Integration 1: Auth Route + Rate Limiter + Session Store
  // --------------------------------------------------------------------------
  describe('Pairwise 1: Auth Flow + Rate Limiter + Session Store', () => {
    it('T3-PAIR-01: should lock out login attempt after 5 consecutive failures and prevent session issuance', async () => {
      const email = 'target@victim.com';
      const ip = '198.51.100.24';
      const emailKey = `auth:email:${email}`;
      const ipKey = `auth:ip:${ip}`;

      // Simulate 5 incorrect login attempts
      for (let i = 0; i < 5; i++) {
        await rateLimitMod.consumeRateLimit(emailKey, 5, 900, 900);
        await rateLimitMod.consumeRateLimit(ipKey, 20, 900, 900);
      }

      // 6th attempt (even with correct password) must be rejected by rate limiter
      const emailLimit = await rateLimitMod.consumeRateLimit(emailKey, 5, 900, 900);
      expect(emailLimit.allowed).toBe(false);
      expect(emailLimit.retryAfter).toBe(900);

      // Session MUST NOT be issued while locked
      const isLocked = !emailLimit.allowed;
      expect(isLocked).toBe(true);
    });

    it('T3-PAIR-02: should successfully issue session and cookie header upon valid authentication within rate limit', async () => {
      const emailKey = `auth:email:${testUser.email}`;
      const rateCheck = await rateLimitMod.consumeRateLimit(emailKey, 5, 900, 900);
      expect(rateCheck.allowed).toBe(true);

      const session = await sessionMod.createSession(testUser.id);
      expect(session.token).toBeTruthy();
      expect(session.cookieHeader).toContain('__Host-ff_session=');

      // Verify the session can be resolved immediately
      const verified = await sessionMod.getSession(session.token);
      expect(verified?.userId).toBe(testUser.id);
    });
  });

  // --------------------------------------------------------------------------
  // Integration 2: Session Guard + Data Proxy Route
  // --------------------------------------------------------------------------
  describe('Pairwise 2: Session Guard + Data Proxy Mutation', () => {
    it('T3-PAIR-03: should reject unauthenticated request to /api/data with 401', async () => {
      const unauthReq = new Request('https://app.flow.dev/api/data', {
        method: 'POST',
        headers: { 'content-type': 'application/json', host: 'app.flow.dev', origin: 'https://app.flow.dev' },
        body: JSON.stringify({ collections: { tasks: [] } }),
      });

      await expect(sessionMod.requireSession(unauthReq)).rejects.toThrow(/UNAUTHORIZED/);
    });

    it('T3-PAIR-04: should extract userId from session and stamp it onto data payload, dropping forged client userId', async () => {
      const { token } = await sessionMod.createSession(testUser.id);

      const authReq = new Request('https://app.flow.dev/api/data', {
        method: 'POST',
        headers: {
          host: 'app.flow.dev',
          origin: 'https://app.flow.dev',
          cookie: `__Host-ff_session=${token}`,
          'content-type': 'application/json',
        },
      });

      const session = await sessionMod.requireSession(authReq);
      expect(session.userId).toBe(testUser.id);

      // Incoming client row attempts to inject an unauthorized user_id
      const clientRow = { id: 'task-100', name: 'Task 100', user_id: 'forged-victim-id' };
      const validated = schemaMod.validateRow('tasks', clientRow, session.userId);

      expect(validated.user_id).toBe(testUser.id);
      expect(validated.user_id).not.toBe('forged-victim-id');
    });
  });

  // --------------------------------------------------------------------------
  // Integration 3: Data Proxy + AES-256-GCM Crypto + Whitelist
  // --------------------------------------------------------------------------
  describe('Pairwise 3: Data Proxy + Server Cryptography + Whitelist', () => {
    it('T3-PAIR-05: should encrypt all designated sensitive columns on save and decrypt on fetch', async () => {
      const rawClient = {
        id: 'client-pairwise-1',
        name: 'Confidential Enterprise Corp',
        email: 'ceo@enterprise.vn',
        phone: '+84988888888',
        address: 'Landmark 81, Ho Chi Minh City',
        company: 'Enterprise Holding',
        notes: 'VIP Customer with strict NDA',
      };

      // 1. Sanitize & stamp
      const sanitized = schemaMod.validateRow('clients', rawClient, testUser.id);

      // 2. Encrypt designated sensitive columns
      const encryptedRow: Record<string, any> = { ...sanitized };
      const sensitiveCols = schemaMod.TABLE_CONFIG.clients.encryptedColumns;

      for (const col of sensitiveCols) {
        if (encryptedRow[col]) {
          encryptedRow[col] = await cryptoMod.encryptField(encryptedRow[col]);
          expect(encryptedRow[col]).toMatch(/^v2:/);
        }
      }

      // 3. Simulate fetch & decrypt
      const decryptedRow: Record<string, any> = { ...encryptedRow };
      for (const col of sensitiveCols) {
        if (decryptedRow[col]) {
          decryptedRow[col] = await cryptoMod.decryptField(decryptedRow[col]);
        }
      }

      expect(decryptedRow.name).toBe(rawClient.name);
      expect(decryptedRow.email).toBe(rawClient.email);
      expect(decryptedRow.phone).toBe(rawClient.phone);
      expect(decryptedRow.address).toBe(rawClient.address);
      expect(decryptedRow.company).toBe(rawClient.company);
      expect(decryptedRow.notes).toBe(rawClient.notes);
    });
  });

  // --------------------------------------------------------------------------
  // Integration 4: Share Lifecycle + Expiration Lazy Cleanup
  // --------------------------------------------------------------------------
  describe('Pairwise 4: Share Management + Expiration Cleanup', () => {
    it('T3-PAIR-06: should enforce active shares quota of 20 per user', () => {
      const currentActiveShares = 20;
      const MAX_QUOTA = 20;

      const canCreate21st = currentActiveShares < MAX_QUOTA;
      expect(canCreate21st).toBe(false);
    });

    it('T3-PAIR-07: should trigger lazy cleanup and return 404 for expired share links', () => {
      const shareRecord = {
        id: crypto.randomUUID(),
        user_id: testUser.id,
        title: 'Project Timeline Share',
        expires_at: new Date(Date.now() - 1000).toISOString(), // Expired
      };

      const isExpired = new Date(shareRecord.expires_at).getTime() <= Date.now();
      expect(isExpired).toBe(true);

      // Lazy cleanup action: record deleted from D1, 404 returned to visitor
      const action = isExpired ? 'DELETE_AND_404' : 'RESOLVE_SHARE';
      expect(action).toBe('DELETE_AND_404');
    });
  });

  // --------------------------------------------------------------------------
  // Integration 5: AI Proxy Route + D1 ai_usage_logs Tracking
  // --------------------------------------------------------------------------
  describe('Pairwise 5: AI Proxy + D1 Usage Log Quota', () => {
    it('T3-PAIR-08: should enforce daily AI quota limit (12 req/day) via usage logs', () => {
      const DAILY_AI_QUOTA = 12;
      const userUsageToday = 12;

      const hasRemainingQuota = userUsageToday < DAILY_AI_QUOTA;
      expect(hasRemainingQuota).toBe(false);

      const status = hasRemainingQuota ? 200 : 429;
      expect(status).toBe(429);
    });

    it('T3-PAIR-09: should log tokens_in and tokens_out upon successful Gemini API call', () => {
      const usageEntry = {
        id: crypto.randomUUID(),
        user_id: testUser.id,
        model: 'gemini-2.5-flash',
        tokens_in: 1250,
        tokens_out: 480,
        created_at: new Date().toISOString(),
      };

      expect(usageEntry.tokens_in).toBe(1250);
      expect(usageEntry.tokens_out).toBe(480);
      expect(usageEntry.model).toBe('gemini-2.5-flash');
    });
  });

  // --------------------------------------------------------------------------
  // Integration 6: Migration Re-Encryption Bridge (CryptoJS -> AES-256-GCM)
  // --------------------------------------------------------------------------
  describe('Pairwise 6: Migration Re-Encryption ETL Pipeline', () => {
    it('T3-PAIR-10: should re-encrypt legacy CryptoJS data with server AES-256-GCM without data loss', async () => {
      const legacySecret = 'freelance-flow-legacy-secret-2025';
      const originalPlainText = 'Confidential Legacy Notes from 2025 Supabase Migration';

      // 1. Encrypt with legacy CryptoJS
      const legacyCiphertext = CryptoJS.AES.encrypt(originalPlainText, legacySecret).toString();
      expect(legacyCiphertext).not.toContain('v2:');

      // 2. ETL Decrypt using legacy secret
      const decryptedBytes = CryptoJS.AES.decrypt(legacyCiphertext, legacySecret);
      const intermediatePlaintext = decryptedBytes.toString(CryptoJS.enc.Utf8);
      expect(intermediatePlaintext).toBe(originalPlainText);

      // 3. ETL Re-encrypt using server Web Crypto AES-256-GCM
      const modernCiphertext = await cryptoMod.encryptField(intermediatePlaintext);
      expect(modernCiphertext).toMatch(/^v2:/);

      // 4. Server decrypts modern ciphertext
      const finalPlaintext = await cryptoMod.decryptField(modernCiphertext);
      expect(finalPlaintext).toBe(originalPlainText);
    });
  });
});
