// @vitest-environment node
/**
 * src/tests/server/adversarial-stress-m4-migration.test.ts
 *
 * EMPIRICAL ADVERSARIAL STRESS TEST SUITE: Milestone M4
 * Evaluates scripts/migrate-supabase-to-d1.ts, scripts/admin-set-password.ts,
 * and scripts/create_test_account.ts under adversarial inputs, stress conditions,
 * boundary anomalies, and safety invariants.
 *
 * Challenge Invariants:
 * 1. Non-Destructive --dry-run Invariant: Zero SQL mutation statements to D1, exit code 0, match matrix.
 * 2. D1 Parameter Chunking Stress: <= 90 bound parameters strictly enforced for large datasets (500+ rows, 21 cols).
 * 3. Cryptographic Transform Integrity: Legacy CryptoJS, wrong keys, idempotency (no v2 double-encryption), corrupt ciphertext.
 * 4. Pagination Stress: > 1,000 rows across PostgREST chunks without silent row drop or duplicate emission.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import CryptoJS from 'crypto-js';
import bcrypt from 'bcryptjs';

// Setup environment before imports
process.env.DATA_ENCRYPTION_KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';
process.env.SESSION_SECRET = 'freelance-flow-test-session-secret-pepper-32b!';
if (!process.env.NEXT_PUBLIC_SUPABASE_URL) {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://snznioeqtqrcgqntpngy.supabase.co';
}
if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-service-role-key';
}

import {
  decryptLegacyValue,
  reencryptValue,
  transformRow,
  extractSupabaseTable,
  extractSupabaseUsers,
  runMigration,
} from '../../../scripts/migrate-supabase-to-d1';

import {
  passwordPolicySchema,
  emailSchema,
  adminSetPassword,
} from '../../../scripts/admin-set-password';

import {
  createTestAccount,
  verifySecurityGate,
} from '../../../scripts/create_test_account';

import {
  encryptField,
  decryptField,
  getEncryptionKeyBytes,
  DEFAULT_TEST_KEY,
  _resetKeyCache,
} from '../../lib/server/crypto';

import {
  buildChunkedInsert,
  tryChunkMultiRowInsert,
  D1_MAX_PARAMS_PER_STATEMENT,
} from '../../lib/server/d1';
import * as d1Client from '../../lib/server/d1';

import { TABLE_CONFIG, TableName } from '../../lib/server/schema';
import { __oracleInstance as sessionOracle } from '../../lib/server/session';

describe('Empirical Adversarial Stress Suite: Milestone M4 Migration & Tooling', () => {
  const LEGACY_SECRET = 'c43dce4e73437d00243f70eb1c00c54c102ba71464d9cec40533e66b795134e67';
  const WRONG_SECRET = 'completely-wrong-encryption-key-for-attack-testing';

  beforeEach(() => {
    vi.restoreAllMocks();
    _resetKeyCache();
    process.env.DATA_ENCRYPTION_KEY = DEFAULT_TEST_KEY;
    sessionOracle.users.clear();
    sessionOracle.sessions.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    _resetKeyCache();
  });

  // ============================================================================
  // INVARIANT 1: Non-Destructive --dry-run & Zero-Mutation Invariant
  // ============================================================================
  describe('Invariant 1: Non-Destructive --dry-run Safety', () => {
    it('ADV-M4-DRY-01: strictly dispatches ZERO SQL mutation statements to Cloudflare D1 in dryRun mode', async () => {
      const batchSpy = vi.spyOn(d1Client, 'batch');
      const querySpy = vi.spyOn(d1Client, 'query');

      const summary = await runMigration({ dryRun: true, table: 'categories' });

      expect(summary.dryRun).toBe(true);
      expect(summary.success).toBe(true);

      // Verify ZERO calls to d1.batch()
      expect(batchSpy).not.toHaveBeenCalled();

      // Verify ZERO mutating queries executed via d1.query()
      for (const call of querySpy.mock.calls) {
        const sql = (call[0] as string).toUpperCase();
        expect(sql).not.toMatch(/INSERT/);
        expect(sql).not.toMatch(/UPDATE/);
        expect(sql).not.toMatch(/DELETE/);
        expect(sql).not.toMatch(/REPLACE/);
        expect(sql).not.toMatch(/DROP/);
      }
    });

    it('ADV-M4-DRY-02: generates 100% MATCH and diff 0 across all tables in reconciliation matrix', async () => {
      const summary = await runMigration({ dryRun: true });

      expect(summary.success).toBe(true);
      expect(summary.totalSourceRows).toBe(summary.totalTargetRows);
      expect(summary.tables.length).toBeGreaterThan(0);

      for (const table of summary.tables) {
        expect(table.status).toBe('MATCH');
        expect(table.diff).toBe(0);
        expect(table.targetCount).toBe(table.sourceCount);
      }
    });

    it('ADV-M4-DRY-03: succeeds in dryRun even when Cloudflare credentials are unset', async () => {
      const oldAccountId = process.env.CLOUDFLARE_ACCOUNT_ID;
      const oldDbId = process.env.CLOUDFLARE_D1_DATABASE_ID;
      const oldToken = process.env.CLOUDFLARE_API_TOKEN;

      delete process.env.CLOUDFLARE_ACCOUNT_ID;
      delete process.env.CLOUDFLARE_D1_DATABASE_ID;
      delete process.env.CLOUDFLARE_API_TOKEN;

      try {
        const summary = await runMigration({ dryRun: true, table: 'categories' });
        expect(summary.dryRun).toBe(true);
        expect(summary.success).toBe(true);
      } finally {
        if (oldAccountId) process.env.CLOUDFLARE_ACCOUNT_ID = oldAccountId;
        if (oldDbId) process.env.CLOUDFLARE_D1_DATABASE_ID = oldDbId;
        if (oldToken) process.env.CLOUDFLARE_API_TOKEN = oldToken;
      }
    });

    it('ADV-M4-DRY-04: safely falls back to simulation key if DATA_ENCRYPTION_KEY is unset during dryRun', async () => {
      const oldKey = process.env.DATA_ENCRYPTION_KEY;
      delete process.env.DATA_ENCRYPTION_KEY;
      _resetKeyCache();

      try {
        const summary = await runMigration({ dryRun: true, table: 'categories' });
        expect(summary.dryRun).toBe(true);
        expect(summary.success).toBe(true);
      } finally {
        process.env.DATA_ENCRYPTION_KEY = oldKey;
        _resetKeyCache();
      }
    });
  });

  // ============================================================================
  // INVARIANT 2: D1 Parameter Chunking Stress (Bound Params <= 90)
  // ============================================================================
  describe('Invariant 2: D1 Parameter Chunking Stress (<= 90 params/statement)', () => {
    it('ADV-M4-CHUNK-01: chunks 500 rows with 21 columns (tasks schema, 10,500 total params) <= 90 params', () => {
      const columns = [
        'id', 'user_id', 'project_id', 'client_id', 'category_id', 'quote_id',
        'name', 'description', 'status', 'priority', 'start_date', 'deadline',
        'estimated_hours', 'actual_hours', 'eisenhower_quadrant', 'tags',
        'vector', 'deleted_at', 'task_data', 'created_at', 'updated_at',
      ];
      expect(columns.length).toBe(21);

      // 500 rows of 21 columns
      const rows: any[][] = [];
      for (let r = 0; r < 500; r++) {
        rows.push(columns.map((c, i) => `val_${r}_${i}`));
      }

      const chunks = buildChunkedInsert('tasks', columns, rows);

      // 21 columns => Math.floor(90 / 21) = 4 rows per chunk
      // 500 / 4 = exactly 125 chunks
      expect(chunks.length).toBe(125);

      let totalParams = 0;
      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        expect(chunk.params.length).toBeLessThanOrEqual(D1_MAX_PARAMS_PER_STATEMENT);
        expect(chunk.params.length).toBeLessThanOrEqual(90);
        expect(chunk.params.length).toBe(4 * 21); // 84 parameters

        // Placeholders in SQL string match parameter length exactly
        const placeholdersCount = (chunk.sql.match(/\?/g) || []).length;
        expect(placeholdersCount).toBe(chunk.params.length);

        totalParams += chunk.params.length;
      }

      // Assert zero parameter drop
      expect(totalParams).toBe(500 * 21);
    });

    it('ADV-M4-CHUNK-02: handles prime / odd row count (503 rows with 21 cols) without losing remainder rows', () => {
      const columns = Array.from({ length: 21 }, (_, i) => `col_${i}`);
      const rows: any[][] = [];
      for (let r = 0; r < 503; r++) {
        rows.push(columns.map((_, i) => `r${r}_c${i}`));
      }

      const chunks = buildChunkedInsert('tasks', columns, rows);

      // 503 rows: 125 chunks of 4 rows (84 params) + 1 chunk of 3 rows (63 params) = 126 chunks
      expect(chunks.length).toBe(126);

      for (const chunk of chunks) {
        expect(chunk.params.length).toBeLessThanOrEqual(90);
      }

      // Last chunk has 3 rows * 21 columns = 63 params
      expect(chunks[125].params.length).toBe(3 * 21);

      const totalParams = chunks.reduce((sum, c) => sum + c.params.length, 0);
      expect(totalParams).toBe(503 * 21);

      // Verify parameter fidelity of the very last parameter
      expect(chunks[125].params[chunks[125].params.length - 1]).toBe('r502_c20');
    });

    it('ADV-M4-CHUNK-03: single-column table with 500 rows partitions at 90 params/chunk', () => {
      const columns = ['single_col'];
      const rows = Array.from({ length: 500 }, (_, i) => [`value_${i}`]);

      const chunks = buildChunkedInsert('single_test', columns, rows);

      // Math.floor(90 / 1) = 90 rows per chunk
      // 500 / 90 = 5 chunks of 90 + 1 chunk of 50 = 6 chunks
      expect(chunks.length).toBe(6);

      for (let i = 0; i < 5; i++) {
        expect(chunks[i].params.length).toBe(90);
      }
      expect(chunks[5].params.length).toBe(50);

      const totalParams = chunks.reduce((sum, c) => sum + c.params.length, 0);
      expect(totalParams).toBe(500);
    });

    it('ADV-M4-CHUNK-04: boundary table with 90 columns strictly allocates 1 row per chunk', () => {
      const columns = Array.from({ length: 90 }, (_, i) => `field_${i}`);
      const rows = [
        Array.from({ length: 90 }, (_, i) => `row0_${i}`),
        Array.from({ length: 90 }, (_, i) => `row1_${i}`),
        Array.from({ length: 90 }, (_, i) => `row2_${i}`),
      ];

      const chunks = buildChunkedInsert('wide_table', columns, rows);
      expect(chunks.length).toBe(3);

      for (const chunk of chunks) {
        expect(chunk.params.length).toBe(90);
        expect(chunk.params.length).toBeLessThanOrEqual(D1_MAX_PARAMS_PER_STATEMENT);
      }
    });

    it('ADV-M4-CHUNK-05: handles boundary edge cases: 0 rows, 1 row, and 0 columns', () => {
      expect(buildChunkedInsert('empty', ['id', 'name'], [])).toEqual([]);

      const single = buildChunkedInsert('single', ['id', 'name'], [['1', 'alpha']]);
      expect(single.length).toBe(1);
      expect(single[0].params).toEqual(['1', 'alpha']);

      expect(() => buildChunkedInsert('err', [], [['1']])).toThrow('Cannot build INSERT with zero columns');
    });

    it('ADV-M4-CHUNK-06: verifies exact 1:1 parameter alignment without row transposition', () => {
      const columns = ['c0', 'c1', 'c2'];
      const rows = [
        ['0,0', '0,1', '0,2'],
        ['1,0', '1,1', '1,2'],
        ['2,0', '2,1', '2,2'],
        ['3,0', '3,1', '3,2'],
      ];

      const chunks = buildChunkedInsert('grid', columns, rows);
      const flattened = chunks.flatMap(c => c.params);
      expect(flattened).toEqual([
        '0,0', '0,1', '0,2',
        '1,0', '1,1', '1,2',
        '2,0', '2,1', '2,2',
        '3,0', '3,1', '3,2',
      ]);
    });

    it('ADV-M4-CHUNK-07: tryChunkMultiRowInsert automatically splits multi-row SQL string exceeding 90 params', () => {
      // 50 rows of 3 columns = 150 params
      const placeholders = Array.from({ length: 50 }, () => '(?, ?, ?)').join(', ');
      const sql = `INSERT INTO "test_table" ("c1", "c2", "c3") VALUES ${placeholders};`;
      const params = Array.from({ length: 150 }, (_, i) => `val_${i}`);

      const chunks = tryChunkMultiRowInsert(sql, params);
      expect(chunks).not.toBeNull();
      expect(chunks!.length).toBeGreaterThan(1);

      for (const chunk of chunks!) {
        expect(chunk.params.length).toBeLessThanOrEqual(90);
      }
      const totalParams = chunks!.reduce((sum, c) => sum + c.params.length, 0);
      expect(totalParams).toBe(150);
    });
  });

  // ============================================================================
  // INVARIANT 3: Cryptographic Transform Integrity & Error Handling
  // ============================================================================
  describe('Invariant 3: Cryptographic Transform Integrity', () => {
    it('ADV-M4-CRYPTO-01: cleanly decrypts legacy CryptoJS and produces valid v2:iv:ct verified by decryptField', async () => {
      const plaintexts = [
        'Client Budget: $150,000 USD',
        'Hợp đồng thiết kế hệ thống Freelance-flow 2026',
        'Special chars: \t\n\r"\'`\\/<>{}[]!@#$%^&*()_+=~',
        'Emoji payload: 🚀🔐✨💎🔥⚡️',
        '{"nested":{"json":true,"items":[1,2,3]}}',
      ];

      for (const pt of plaintexts) {
        const legacyCt = CryptoJS.AES.encrypt(pt, LEGACY_SECRET).toString();
        const v2Encrypted = await reencryptValue(legacyCt, LEGACY_SECRET);

        // Assert wire format
        expect(v2Encrypted).toMatch(/^v2:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);

        // Decrypt using server decryptField
        const recovered = await decryptField(v2Encrypted);
        expect(recovered).toBe(pt);
      }
    });

    it('ADV-M4-CRYPTO-02: handles legacy ciphertext with incorrect/bad secret gracefully without uncaught exception', async () => {
      const plaintext = 'Top Secret NDA Data';
      const legacyCt = CryptoJS.AES.encrypt(plaintext, LEGACY_SECRET).toString();

      // Attempt decrypting with WRONG_SECRET
      const fallbackResult = decryptLegacyValue(legacyCt, WRONG_SECRET);

      // When decryption fails in CryptoJS, it falls back to the original string
      expect(fallbackResult).toBe(legacyCt);

      // Re-encryption must still cleanly produce a valid v2:iv:ct payload without throwing
      const reencrypted = await reencryptValue(legacyCt, WRONG_SECRET);
      expect(reencrypted).toMatch(/^v2:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);

      // Decrypting that v2 returns the fallback ciphertext cleanly
      const decrypted = await decryptField(reencrypted);
      expect(decrypted).toBe(legacyCt);
    });

    it('ADV-M4-CRYPTO-03: IDEMPOTENCY: pre-existing v2: ciphertexts are NEVER double-encrypted', async () => {
      const originalPlaintext = 'Pre-existing Web Crypto v2 Ciphertext';
      const initialV2 = await encryptField(originalPlaintext);

      expect(initialV2.startsWith('v2:')).toBe(true);

      // Run through reencryptValue 5 successive times
      let current = initialV2;
      for (let pass = 1; pass <= 5; pass++) {
        current = await reencryptValue(current, LEGACY_SECRET);
        expect(current).toBe(initialV2); // Exact string equality, zero mutation
      }

      // Final decrypt must still yield original plaintext
      const recovered = await decryptField(current);
      expect(recovered).toBe(originalPlaintext);
    });

    it('ADV-M4-CRYPTO-04: plaintext inputs are cleanly converted directly to v2:iv:ct', async () => {
      const plain = 'Direct Plaintext Value Without Legacy Encryption';
      const v2Encrypted = await reencryptValue(plain, LEGACY_SECRET);

      expect(v2Encrypted).toMatch(/^v2:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
      const recovered = await decryptField(v2Encrypted);
      expect(recovered).toBe(plain);
    });

    it('ADV-M4-CRYPTO-05: corrupt / malformed ciphertext strings do not crash the transform engine', async () => {
      const corruptInputs = [
        'U2FsdGVkX19NOT_VALID_AES_BASE64_GARBAGE',
        '!!!MalformedNonBase64!!!',
        'v2:truncated',
        'v2:only:two:colons:extra:parts',
        ' ',
        '\n\t',
      ];

      for (const input of corruptInputs) {
        const fallback = decryptLegacyValue(input, LEGACY_SECRET);
        expect(typeof fallback).toBe('string');

        // reencryptValue should produce a string without throwing unhandled exception
        const reenc = await reencryptValue(input, LEGACY_SECRET);
        expect(typeof reenc).toBe('string');
      }
    });

    it('ADV-M4-CRYPTO-06: decryptField fails closed on tampered v2 ciphertext authentication tag', async () => {
      const valid = await encryptField('High Security Document');
      const parts = valid.split(':');
      expect(parts.length).toBe(3);

      // Corrupt the tag/ciphertext part
      const tamperedBytes = Buffer.from(parts[2], 'base64');
      tamperedBytes[tamperedBytes.length - 1] ^= 0x01; // flip last byte of tag
      const tamperedV2 = `v2:${parts[1]}:${tamperedBytes.toString('base64')}`;

      await expect(decryptField(tamperedV2)).rejects.toThrow(/Decryption failed/i);
    });

    it('ADV-M4-CRYPTO-07: getEncryptionKeyBytes fails closed if key is missing or invalid length', () => {
      expect(() => getEncryptionKeyBytes('')).toThrow(/FAIL-CLOSED: DATA_ENCRYPTION_KEY.*is missing/);
      
      // 31 bytes base64 (248 bits instead of 256 bits)
      const key31b = Buffer.alloc(31, 'a').toString('base64');
      expect(() => getEncryptionKeyBytes(key31b)).toThrow(/must be exactly 32 bytes/);

      // 33 bytes base64 (264 bits instead of 256 bits)
      const key33b = Buffer.alloc(33, 'a').toString('base64');
      expect(() => getEncryptionKeyBytes(key33b)).toThrow(/must be exactly 32 bytes/);

      // Valid 32 bytes
      const key32b = Buffer.alloc(32, 'a').toString('base64');
      expect(getEncryptionKeyBytes(key32b).length).toBe(32);
    });
  });

  // ============================================================================
  // INVARIANT 4: Pagination Stress (> 1,000 Rows Without Silent Row Drop)
  // ============================================================================
  describe('Invariant 4: Supabase Pagination Stress (> 1,000 Rows)', () => {
    it('ADV-M4-PAGE-01: extracts 2,500 rows across 3 pagination chunks with ZERO row drops and ZERO duplicates', async () => {
      const TOTAL_ROWS = 2500;
      const allSyntheticRows = Array.from({ length: TOTAL_ROWS }, (_, i) => ({
        id: `row-${i.toString().padStart(5, '0')}`,
        index: i,
        name: `Item #${i}`,
      }));

      const rangesQueried: Array<{ from: number; to: number }> = [];

      // Create mock Supabase client simulating PostgREST range slicing
      const mockSupabase = {
        from: (table: string) => ({
          select: (cols: string) => ({
            range: (from: number, to: number) => {
              rangesQueried.push({ from, to });
              const slice = allSyntheticRows.slice(from, to + 1);
              const resultPromise = Promise.resolve({ data: slice, error: null });
              (resultPromise as any).or = () => resultPromise;
              return resultPromise;
            },
          }),
        }),
      } as any;

      const extracted = await extractSupabaseTable(mockSupabase, 'quote_items');

      // Assert total rows count matches exactly
      expect(extracted.length).toBe(TOTAL_ROWS);

      // Assert exact range queries:
      // Page 1: 0 to 999 (1000 items)
      // Page 2: 1000 to 1999 (1000 items)
      // Page 3: 2000 to 2999 (500 items returned -> length < 1000 -> stops)
      expect(rangesQueried).toEqual([
        { from: 0, to: 999 },
        { from: 1000, to: 1999 },
        { from: 2000, to: 2999 },
      ]);

      // Verify no duplicates and exact ordering
      for (let i = 0; i < TOTAL_ROWS; i++) {
        expect(extracted[i].index).toBe(i);
        expect(extracted[i].id).toBe(`row-${i.toString().padStart(5, '0')}`);
      }
    });

    it('ADV-M4-PAGE-02: handles exact boundary of 1,000 rows correctly', async () => {
      const TOTAL_ROWS = 1000;
      const syntheticRows = Array.from({ length: TOTAL_ROWS }, (_, i) => ({ id: `id-${i}`, val: i }));
      const rangesQueried: Array<{ from: number; to: number }> = [];

      const mockSupabase = {
        from: () => ({
          select: () => ({
            range: (from: number, to: number) => {
              rangesQueried.push({ from, to });
              const slice = syntheticRows.slice(from, to + 1);
              const resultPromise = Promise.resolve({ data: slice, error: null });
              (resultPromise as any).or = () => resultPromise;
              return resultPromise;
            },
          }),
        }),
      } as any;

      const extracted = await extractSupabaseTable(mockSupabase, 'tasks');
      expect(extracted.length).toBe(1000);

      // Page 1: 0 to 999 (1000 rows returned)
      // Page 2: 1000 to 1999 (0 rows returned -> loop terminates)
      expect(rangesQueried).toEqual([
        { from: 0, to: 999 },
        { from: 1000, to: 1999 },
      ]);
    });

    it('ADV-M4-PAGE-03: handles boundary of 1,001 rows correctly', async () => {
      const TOTAL_ROWS = 1001;
      const syntheticRows = Array.from({ length: TOTAL_ROWS }, (_, i) => ({ id: `id-${i}` }));
      const rangesQueried: Array<{ from: number; to: number }> = [];

      const mockSupabase = {
        from: () => ({
          select: () => ({
            range: (from: number, to: number) => {
              rangesQueried.push({ from, to });
              const slice = syntheticRows.slice(from, to + 1);
              const resultPromise = Promise.resolve({ data: slice, error: null });
              (resultPromise as any).or = () => resultPromise;
              return resultPromise;
            },
          }),
        }),
      } as any;

      const extracted = await extractSupabaseTable(mockSupabase, 'clients');
      expect(extracted.length).toBe(1001);

      // Page 1: 0 to 999 (1000 rows)
      // Page 2: 1000 to 1999 (1 row returned -> < 1000 -> loop terminates)
      expect(rangesQueried).toEqual([
        { from: 0, to: 999 },
        { from: 1000, to: 1999 },
      ]);
    });

    it('ADV-M4-PAGE-04: handles empty table (0 rows) gracefully in single iteration', async () => {
      const rangesQueried: Array<{ from: number; to: number }> = [];
      const mockSupabase = {
        from: () => ({
          select: () => ({
            range: (from: number, to: number) => {
              rangesQueried.push({ from, to });
              const resultPromise = Promise.resolve({ data: [], error: null });
              (resultPromise as any).or = () => resultPromise;
              return resultPromise;
            },
          }),
        }),
      } as any;

      const extracted = await extractSupabaseTable(mockSupabase, 'notes');
      expect(extracted).toEqual([]);
      expect(rangesQueried).toEqual([{ from: 0, to: 999 }]);
    });

    it('ADV-M4-PAGE-05: catches PostgREST missing table errors (PGRST205 / 42P01) and returns empty array', async () => {
      const mockSupabase = {
        from: () => ({
          select: () => ({
            range: () => {
              const resultPromise = Promise.resolve({
                data: null,
                error: {
                  code: 'PGRST205',
                  message: "Could not find the table 'public.shares' in the schema cache",
                },
              });
              (resultPromise as any).or = () => resultPromise;
              return resultPromise;
            },
          }),
        }),
      } as any;

      const extracted = await extractSupabaseTable(mockSupabase, 'shares');
      expect(extracted).toEqual([]);
    });

    it('ADV-M4-PAGE-06: extracts 350 Supabase Auth users across paginated listUsers (100/page)', async () => {
      const TOTAL_USERS = 350;
      const allUsers = Array.from({ length: TOTAL_USERS }, (_, i) => ({
        id: `usr-uuid-${i}`,
        email: `user${i}@example.com`,
      }));

      const pagesRequested: number[] = [];

      const mockSupabase = {
        auth: {
          admin: {
            listUsers: async ({ page, perPage }: { page: number; perPage: number }) => {
              pagesRequested.push(page);
              const start = (page - 1) * perPage;
              const users = allUsers.slice(start, start + perPage);
              return { data: { users }, error: null };
            },
          },
        },
      } as any;

      const extractedUsers = await extractSupabaseUsers(mockSupabase);

      expect(extractedUsers.length).toBe(TOTAL_USERS);
      expect(pagesRequested).toEqual([1, 2, 3, 4]);

      // Verify no duplicates
      const ids = new Set(extractedUsers.map(u => u.id));
      expect(ids.size).toBe(TOTAL_USERS);
    });
  });

  // ============================================================================
  // INVARIANT 5: TransformRow Whitelist & Schema Sanitization Stress
  // ============================================================================
  describe('Invariant 5: TransformRow Whitelist & Schema Sanitization Stress', () => {
    it('ADV-M4-TRANS-01: purges unwhitelisted and SQL injection payload columns completely', async () => {
      const rawMaliciousTask = {
        id: 'task-vuln-01',
        user_id: 'usr-target',
        name: 'Normal Task Name',
        description: 'Normal Description',
        status: 'todo',
        priority: 'medium',
        // Injected fields attempting prototype pollution and unauthorized mutation
        __proto__: { isAdmin: true },
        constructor: { evil: true },
        DROP_TABLE: 'DROP TABLE users;',
        is_admin: 1,
        password_hash: '$2a$12$maliciousHashValue',
        extra_secret: 'leaked_data',
      };

      const cleanRow = await transformRow('tasks', rawMaliciousTask, LEGACY_SECRET);

      // Verify legitimate fields are present
      expect(cleanRow.id).toBe('task-vuln-01');
      expect(cleanRow.user_id).toBe('usr-target');

      // Verify malicious injected fields are absent
      expect((cleanRow as any).DROP_TABLE).toBeUndefined();
      expect((cleanRow as any).is_admin).toBeUndefined();
      expect((cleanRow as any).password_hash).toBeUndefined();
      expect((cleanRow as any).extra_secret).toBeUndefined();

      // Only TABLE_CONFIG['tasks'].allowedColumns should be keys
      const config = TABLE_CONFIG['tasks'];
      for (const key of Object.keys(cleanRow)) {
        expect(config.allowedColumns.has(key)).toBe(true);
      }
    });

    it('ADV-M4-TRANS-02: serializes JSON columns for SQLite TEXT compatibility', async () => {
      const rawTask = {
        id: 'task-json-01',
        user_id: 'usr-target',
        name: 'Website Redesign',
        tags: ['frontend', 'urgent'],
        task_data: { customField: 42, subtasks: ['a', 'b'] },
      };

      const transformed = await transformRow('tasks', rawTask, LEGACY_SECRET);

      expect(typeof transformed.tags).toBe('string');
      expect(JSON.parse(transformed.tags)).toEqual(rawTask.tags);

      expect(typeof transformed.task_data).toBe('string');
      expect(JSON.parse(transformed.task_data)).toEqual(rawTask.task_data);
    });

    it('ADV-M4-TRANS-03: preserves already stringified JSON columns without double-stringifying', async () => {
      const rawTask = {
        id: 'task-json-02',
        user_id: 'usr-target',
        name: 'Already Stringified Task',
        tags: '["alpha","beta"]',
      };

      const transformed = await transformRow('tasks', rawTask, LEGACY_SECRET);
      expect(transformed.tags).toBe('["alpha","beta"]');
      expect(JSON.parse(transformed.tags)).toEqual(['alpha', 'beta']);
    });

    it('ADV-M4-TRANS-04: ensures all encryptedColumns defined in TABLE_CONFIG are encrypted to v2:', async () => {
      // Test across multiple business tables
      const tablesToTest: TableName[] = ['clients', 'quotes', 'tasks', 'notes', 'collaborators'];

      for (const table of tablesToTest) {
        const config = TABLE_CONFIG[table];
        if (!config || config.encryptedColumns.size === 0) continue;

        const raw: Record<string, any> = {
          id: `${table}-id-1`,
          user_id: 'usr-test-enc',
        };

        for (const col of config.encryptedColumns) {
          raw[col] = `Sensitive value for ${table}.${col}`;
        }

        const transformed = await transformRow(table, raw, LEGACY_SECRET);

        for (const col of config.encryptedColumns) {
          expect(transformed[col]).toMatch(/^v2:/);
          const decrypted = await decryptField(transformed[col]);
          expect(decrypted).toBe(`Sensitive value for ${table}.${col}`);
        }
      }
    });
  });

  // ============================================================================
  // INVARIANT 6: Tooling Security & Validation Gating (Admin & Test Account)
  // ============================================================================
  describe('Invariant 6: Tooling Security & Validation Gating', () => {
    it('ADV-M4-TOOL-01: passwordPolicySchema enforces strict length boundaries [10, 72]', () => {
      expect(passwordPolicySchema.safeParse('123456789').success).toBe(false); // 9 chars
      expect(passwordPolicySchema.safeParse('1234567890').success).toBe(true); // 10 chars
      expect(passwordPolicySchema.safeParse('a'.repeat(72)).success).toBe(true); // 72 chars
      expect(passwordPolicySchema.safeParse('a'.repeat(73)).success).toBe(false); // 73 chars
    });

    it('ADV-M4-TOOL-02: verifySecurityGate fails closed in production without explicit opt-in', () => {
      expect(() => {
        verifySecurityGate({
          NODE_ENV: 'production',
          ALLOW_TEST_ACCOUNT: 'false',
        });
      }).toThrow(/SECURITY GATE ERROR/);

      expect(() => {
        verifySecurityGate({
          NODE_ENV: 'production',
          ALLOW_TEST_ACCOUNT: undefined,
        });
      }).toThrow(/SECURITY GATE ERROR/);

      // Allowed when explicitly opt-in
      expect(() => {
        verifySecurityGate({
          NODE_ENV: 'production',
          ALLOW_TEST_ACCOUNT: 'true',
        });
      }).not.toThrow();

      // Allowed in development
      expect(() => {
        verifySecurityGate({
          NODE_ENV: 'development',
        });
      }).not.toThrow();
    });

    it('ADV-M4-TOOL-03: adminSetPassword generates bcrypt hash with cost factor 12 ($2a$12$ or $2b$12$)', async () => {
      const email = 'admin.target@flow.dev';
      const userId = 'usr-admin-test-01';

      sessionOracle.registerUser({
        id: userId,
        email,
        displayName: 'Target Admin',
        disabled: 0,
      });

      vi.spyOn(d1Client, 'query').mockImplementation(async (sql: string) => {
        if (sql.includes('FROM users')) {
          return [{ id: userId, email, disabled: 0 }];
        }
        return [];
      });

      const res = await adminSetPassword({
        email,
        password: 'ValidSuperPassword2026!',
        confirmPassword: 'ValidSuperPassword2026!',
        silent: true,
      });

      expect(res.success).toBe(true);
      expect(res.passwordHash).toMatch(/^\$2[aby]\$12\$/);

      const isValid = await bcrypt.compare('ValidSuperPassword2026!', res.passwordHash);
      expect(isValid).toBe(true);
    });

    it('ADV-M4-TOOL-04: adminSetPassword rejects password confirmation mismatch', async () => {
      await expect(
        adminSetPassword({
          email: 'admin.target@flow.dev',
          password: 'PasswordAlpha123!',
          confirmPassword: 'PasswordBeta456!',
          silent: true,
        })
      ).rejects.toThrow(/passwords do not match/i);
    });
  });
});
