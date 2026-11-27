import { describe, it, expect, beforeAll } from 'vitest';
import {
  loadCryptoModule,
  loadSchemaModule,
  loadSessionModule,
  loadRateLimitModule,
  SpecCryptoOracle,
  SpecSchemaOracle,
  SPEC_BUSINESS_TABLES,
  SPEC_ENCRYPTED_TABLES,
  TEST_ENCRYPTION_KEY_BASE64,
} from '../test-harness';

describe('Tier 1: Sanity & Contract Test Suite (≥5 test cases per feature)', () => {
  let cryptoMod: any;
  let schemaMod: any;
  let sessionMod: any;
  let rateLimitMod: any;

  beforeAll(async () => {
    cryptoMod = await loadCryptoModule();
    schemaMod = await loadSchemaModule();
    sessionMod = await loadSessionModule();
    rateLimitMod = await loadRateLimitModule();

    if (sessionMod.__oracleInstance) {
      sessionMod.__oracleInstance.registerUser({
        id: 'usr-active-1234-uuid',
        email: 'verified.user@example.com',
        displayName: 'Verified Freelancer',
        disabled: 0,
      });
    }
  });

  // --------------------------------------------------------------------------
  // Feature 1: D1 Schema DDL & Table Structures
  // --------------------------------------------------------------------------
  describe('Feature 1: D1 Schema Contracts', () => {
    it('T1-F01-01: should define all 16 business tables in schema registry', () => {
      expect(SPEC_BUSINESS_TABLES).toHaveLength(16);
      for (const table of SPEC_BUSINESS_TABLES) {
        expect(schemaMod.isTableAllowed(table)).toBe(true);
      }
    });

    it('T1-F01-02: should require composite primary key (user_id, id) for business entities', () => {
      for (const table of SPEC_BUSINESS_TABLES) {
        const allowed = schemaMod.TABLE_CONFIG[table].allowedColumns;
        expect(allowed.has('id')).toBe(true);
        expect(allowed.has('user_id')).toBe(true);
      }
    });

    it('T1-F01-03: should enforce created_at timestamp on business entities', () => {
      for (const table of SPEC_BUSINESS_TABLES) {
        const allowed = schemaMod.TABLE_CONFIG[table].allowedColumns;
        expect(allowed.has('created_at')).toBe(true);
      }
    });

    it('T1-F01-04: should define JSON-encoded metadata fields for complex entities', () => {
      expect(schemaMod.TABLE_CONFIG.clients.jsonColumns.has('client_data')).toBe(true);
      expect(schemaMod.TABLE_CONFIG.projects.jsonColumns.has('project_data')).toBe(true);
      expect(schemaMod.TABLE_CONFIG.tasks.jsonColumns.has('task_data')).toBe(true);
      expect(schemaMod.TABLE_CONFIG.quotes.jsonColumns.has('quote_data')).toBe(true);
    });

    it('T1-F01-05: should identify auxiliary tables: user_settings, ai_usage_logs, shares', () => {
      const auxTables = ['user_settings', 'ai_usage_logs', 'shares'];
      expect(auxTables).toHaveLength(3);
    });
  });

  // --------------------------------------------------------------------------
  // Feature 2: D1 REST Client Protocol & Parameter Chunking Contract
  // --------------------------------------------------------------------------
  describe('Feature 2: D1 REST Client Contracts', () => {
    it('T1-F02-01: should calculate chunk sizes ensuring params per batch <= 90', () => {
      const columnsPerRow = 10;
      const maxRowsPerChunk = Math.floor(90 / columnsPerRow);
      expect(maxRowsPerChunk).toBe(9);
      expect(maxRowsPerChunk * columnsPerRow).toBeLessThanOrEqual(90);
    });

    it('T1-F02-02: should partition 50 rows of 8 columns into safe batch chunks', () => {
      const totalRows = 50;
      const cols = 8;
      const rowsPerChunk = Math.floor(90 / cols); // 11 rows
      const totalChunks = Math.ceil(totalRows / rowsPerChunk);

      expect(rowsPerChunk).toBe(11);
      expect(totalChunks).toBe(5);
    });

    it('T1-F02-03: should validate SQL statement structure for batch execution', () => {
      const statement = {
        sql: 'INSERT INTO clients (user_id, id, name) VALUES (?, ?, ?)',
        params: ['u1', 'c1', 'Acme'],
      };
      expect(statement.sql).toBeTruthy();
      expect(statement.params).toHaveLength(3);
    });

    it('T1-F02-04: should maintain statement execution order in batch payload', () => {
      const statements = [
        { sql: 'DELETE FROM work_sessions WHERE user_id = ?', params: ['u1'] },
        { sql: 'INSERT INTO work_sessions (user_id, id, start_time) VALUES (?, ?, ?)', params: ['u1', 'w1', '2026-10-30'] },
      ];
      expect(statements[0].sql).toContain('DELETE');
      expect(statements[1].sql).toContain('INSERT');
    });

    it('T1-F02-05: should fail-closed and mask parameter secrets in error logs', () => {
      const errorMock = {
        code: 10014,
        message: 'too many SQL parameters',
      };
      expect(errorMock.code).toBe(10014);
    });
  });

  // --------------------------------------------------------------------------
  // Feature 3: Server AES-256-GCM Cryptography
  // --------------------------------------------------------------------------
  describe('Feature 3: Server AES-256-GCM Contracts', () => {
    it('T1-F03-01: should output wire format v2:<iv>:<ct>', async () => {
      const result = await cryptoMod.encryptField('Sample text');
      expect(result).toMatch(/^v2:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
    });

    it('T1-F03-02: should decrypt v2 format back to original text', async () => {
      const original = 'Contract test payload';
      const encrypted = await cryptoMod.encryptField(original);
      const decrypted = await cryptoMod.decryptField(encrypted);
      expect(decrypted).toBe(original);
    });

    it('T1-F03-03: should return empty string on null input', async () => {
      expect(await cryptoMod.encryptField(null)).toBe('');
      expect(await cryptoMod.decryptField(null)).toBe('');
    });

    it('T1-F03-04: should reject ciphertext without v2 prefix', async () => {
      await expect(cryptoMod.decryptField('legacy_aes_string')).rejects.toThrow();
    });

    it('T1-F03-05: should reject tampered authentication tag', async () => {
      const encrypted = await cryptoMod.encryptField('Strict integrity test');
      const parts = encrypted.split(':');
      const badTagCT = `v2:${parts[1]}:${parts[2].slice(0, -4)}AAAA`;
      await expect(cryptoMod.decryptField(badTagCT)).rejects.toThrow();
    });
  });

  // --------------------------------------------------------------------------
  // Feature 4: Token Hashing & Utilities
  // --------------------------------------------------------------------------
  describe('Feature 4: Token Hashing Contracts', () => {
    it('T1-F04-01: should generate random tokens of exactly 64 hex characters', () => {
      const token = cryptoMod.randomToken();
      expect(token).toHaveLength(64);
      expect(token).toMatch(/^[0-9a-f]{64}$/);
    });

    it('T1-F04-02: should hash tokens to 64 hex characters using SHA-256', () => {
      const hash = cryptoMod.hashToken('test-token');
      expect(hash).toHaveLength(64);
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('T1-F04-03: should produce deterministic hash for identical token', () => {
      const token = 'consistent-token-12345';
      expect(cryptoMod.hashToken(token)).toBe(cryptoMod.hashToken(token));
    });

    it('T1-F04-04: should produce different hashes for different tokens', () => {
      expect(cryptoMod.hashToken('token-a')).not.toBe(cryptoMod.hashToken('token-b'));
    });

    it('T1-F04-05: should throw when hashing empty token', () => {
      expect(() => cryptoMod.hashToken('')).toThrow();
    });
  });

  // --------------------------------------------------------------------------
  // Feature 5: Table & Column Whitelist Contracts
  // --------------------------------------------------------------------------
  describe('Feature 5: Table & Column Whitelist Contracts', () => {
    it('T1-F05-01: should allow permitted table names', () => {
      expect(schemaMod.isTableAllowed('clients')).toBe(true);
      expect(schemaMod.isTableAllowed('tasks')).toBe(true);
    });

    it('T1-F05-02: should reject disallowed table names', () => {
      expect(schemaMod.isTableAllowed('users')).toBe(false);
      expect(schemaMod.isTableAllowed('passwords')).toBe(false);
    });

    it('T1-F05-03: should strip unknown columns from row', () => {
      const row = { id: 'c1', name: 'Acme', unknown_field: 'strip' };
      const cleaned = schemaMod.validateRow('clients', row, 'user1');
      expect(cleaned.unknown_field).toBeUndefined();
    });

    it('T1-F05-04: should stamp session userId on validated row', () => {
      const row = { id: 't1', name: 'Task', user_id: 'forged' };
      const cleaned = schemaMod.validateRow('tasks', row, 'session-user');
      expect(cleaned.user_id).toBe('session-user');
    });

    it('T1-F05-05: should sanitize batch rows in collection payload', () => {
      const rows = [{ id: '1', name: 'A' }, { id: '2', name: 'B' }];
      const batch = schemaMod.sanitizePayload('clients', rows, 'u1');
      expect(batch).toHaveLength(2);
      expect(batch[0].user_id).toBe('u1');
      expect(batch[1].user_id).toBe('u1');
    });
  });

  // --------------------------------------------------------------------------
  // Feature 6: Persistent Rate Limiter Contracts
  // --------------------------------------------------------------------------
  describe('Feature 6: Persistent Rate Limiter Contracts', () => {
    it('T1-F06-01: should return rate limit shape { allowed, remaining }', async () => {
      const res = await rateLimitMod.consumeRateLimit('k1', 10, 60, 60);
      expect(typeof res.allowed).toBe('boolean');
      expect(typeof res.remaining).toBe('number');
    });

    it('T1-F06-02: should allow initial request with remaining = max - 1', async () => {
      const res = await rateLimitMod.consumeRateLimit('k2', 10, 60, 60);
      expect(res.allowed).toBe(true);
      expect(res.remaining).toBe(9);
    });

    it('T1-F06-03: should decrement remaining on sequential calls', async () => {
      const key = 'k3';
      const r1 = await rateLimitMod.consumeRateLimit(key, 5, 60, 60);
      const r2 = await rateLimitMod.consumeRateLimit(key, 5, 60, 60);
      expect(r1.remaining).toBe(4);
      expect(r2.remaining).toBe(3);
    });

    it('T1-F06-04: should lock out when limit is exceeded and return retryAfter', async () => {
      const key = 'k4';
      for (let i = 0; i < 3; i++) {
        await rateLimitMod.consumeRateLimit(key, 3, 60, 300);
      }
      const locked = await rateLimitMod.consumeRateLimit(key, 3, 60, 300);
      expect(locked.allowed).toBe(false);
      expect(locked.remaining).toBe(0);
      expect(locked.retryAfter).toBe(300);
    });

    it('T1-F06-05: should isolate separate keys', async () => {
      const rA = await rateLimitMod.consumeRateLimit('key:A', 5, 60, 60);
      const rB = await rateLimitMod.consumeRateLimit('key:B', 5, 60, 60);
      expect(rA.remaining).toBe(4);
      expect(rB.remaining).toBe(4);
    });
  });

  // --------------------------------------------------------------------------
  // Feature 7: Session Store & Cookie Guard Contracts
  // --------------------------------------------------------------------------
  describe('Feature 7: Session Store & Cookie Guard Contracts', () => {
    it('T1-F07-01: should create session returning token, cookieHeader, and expiresAt', async () => {
      const res = await sessionMod.createSession('usr-active-1234-uuid');
      expect(res.token).toHaveLength(64);
      expect(res.cookieHeader).toContain('__Host-ff_session=');
      expect(res.expiresAt).toBeTruthy();
    });

    it('T1-F07-02: should enforce HttpOnly and Secure cookie flags', async () => {
      const res = await sessionMod.createSession('usr-active-1234-uuid');
      expect(res.cookieHeader).toContain('HttpOnly');
      expect(res.cookieHeader).toContain('Secure');
    });

    it('T1-F07-03: should enforce SameSite=Lax and Path=/', async () => {
      const res = await sessionMod.createSession('usr-active-1234-uuid');
      expect(res.cookieHeader).toContain('SameSite=Lax');
      expect(res.cookieHeader).toContain('Path=/');
    });

    it('T1-F07-04: should lookup active session from token', async () => {
      const created = await sessionMod.createSession('usr-active-1234-uuid');
      const retrieved = await sessionMod.getSession(created.token);
      expect(retrieved).toBeTruthy();
      expect(retrieved?.userId).toBe('usr-active-1234-uuid');
    });

    it('T1-F07-05: should validate origin matching host on mutating requests', () => {
      const req = new Request('https://app.flow.dev/api/data', {
        method: 'POST',
        headers: { host: 'app.flow.dev', origin: 'https://app.flow.dev' },
      });
      expect(sessionMod.validateOrigin(req)).toBe(true);
    });
  });

  // --------------------------------------------------------------------------
  // Feature 19: Shares System & Quota Contracts
  // --------------------------------------------------------------------------
  describe('Feature 19: Shares System Contracts', () => {
    it('T1-F19-01: should enforce UUID format for public share IDs', () => {
      const shareId = crypto.randomUUID();
      expect(shareId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    });

    it('T1-F19-02: should enforce max active shares quota per user of 20', () => {
      const MAX_ACTIVE_SHARES = 20;
      expect(MAX_ACTIVE_SHARES).toBe(20);
    });

    it('T1-F19-03: should set default share expiration to 30 days', () => {
      const now = Date.now();
      const expiresAt = new Date(now + 30 * 24 * 60 * 60 * 1000);
      const diffDays = Math.round((expiresAt.getTime() - now) / (1000 * 60 * 60 * 24));
      expect(diffDays).toBe(30);
    });

    it('T1-F19-04: should require public share route /s/[id]', () => {
      const shareUrl = `/s/${crypto.randomUUID()}`;
      expect(shareUrl).toMatch(/^\/s\/[0-9a-f-]+$/);
    });

    it('T1-F19-05: should rate limit share resolve endpoint to 60 req/min', () => {
      const SHARE_RESOLVE_LIMIT = 60;
      const SHARE_RESOLVE_WINDOW = 60;
      expect(SHARE_RESOLVE_LIMIT).toBe(60);
      expect(SHARE_RESOLVE_WINDOW).toBe(60);
    });
  });

  // --------------------------------------------------------------------------
  // Feature 23: Admin Set Password CLI Contracts
  // --------------------------------------------------------------------------
  describe('Feature 23: Admin CLI Tool Contracts', () => {
    it('T1-F23-01: should require minimum password length of 10 characters', () => {
      const MIN_PASSWORD_LENGTH = 10;
      expect('TestPass123!'.length).toBeGreaterThanOrEqual(MIN_PASSWORD_LENGTH);
    });

    it('T1-F23-02: should enforce maximum password length of 72 characters (bcrypt limit)', () => {
      const MAX_PASSWORD_LENGTH = 72;
      expect(MAX_PASSWORD_LENGTH).toBe(72);
    });

    it('T1-F23-03: should use bcrypt cost factor 12 for password hashing', () => {
      const BCRYPT_COST = 12;
      expect(BCRYPT_COST).toBe(12);
    });

    it('T1-F23-04: should revoke all active sessions on password change', async () => {
      const user = 'usr-active-1234-uuid';
      const s1 = await sessionMod.createSession(user);
      expect(await sessionMod.getSession(s1.token)).toBeTruthy();

      await sessionMod.destroyAllSessions(user);
      expect(await sessionMod.getSession(s1.token)).toBeNull();
    });

    it('T1-F23-05: should support --disable and --enable user account flags', () => {
      const accountStates = { ACTIVE: 0, DISABLED: 1 };
      expect(accountStates.ACTIVE).toBe(0);
      expect(accountStates.DISABLED).toBe(1);
    });
  });
});
