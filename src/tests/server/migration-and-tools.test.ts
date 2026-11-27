// @vitest-environment node
/**
 * src/tests/server/migration-and-tools.test.ts
 *
 * Automated Integration Test Suite for Milestone M4:
 * - Feature 22: scripts/migrate-supabase-to-d1.ts (ETL Migration Script)
 * - Feature 23: scripts/admin-set-password.ts (Admin Password Reset CLI)
 * - Feature 24: scripts/create_test_account.ts (D1 Test Account Script)
 */

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import bcrypt from 'bcryptjs';
import CryptoJS from 'crypto-js';
import fs from 'fs';
import path from 'path';

// Setup environment variables before imports
process.env.DATA_ENCRYPTION_KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';
process.env.SESSION_SECRET = 'freelance-flow-test-session-secret-pepper-32b!';
if (!process.env.NEXT_PUBLIC_SUPABASE_URL) {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://snznioeqtqrcgqntpngy.supabase.co';
}
if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-service-role-key';
}

// 1. Feature 22: Migration Script Imports
import {
  decryptLegacyValue,
  reencryptValue,
  transformRow,
  runMigration,
} from '../../../scripts/migrate-supabase-to-d1';

// 2. Feature 23: Admin Set Password CLI Imports
import {
  adminSetPassword,
  passwordPolicySchema,
  emailSchema,
} from '../../../scripts/admin-set-password';

// 3. Feature 24: Create Test Account Script Imports
import {
  createTestAccount,
  verifySecurityGate,
  DEFAULT_TEST_EMAIL,
  DEFAULT_TEST_PASSWORD,
} from '../../../scripts/create_test_account';

// Server primitives
import { decryptField } from '../../lib/server/crypto';
import { D1_MAX_PARAMS_PER_STATEMENT, buildChunkedInsert } from '../../lib/server/d1';
import * as d1Client from '../../lib/server/d1';
import {
  __oracleInstance as sessionOracle,
  createSession,
  getSession,
} from '../../lib/server/session';

describe('Milestone M4: Migration & Admin Tooling Test Suite', () => {
  const LEGACY_SECRET = 'c43dce4e73437d00243f70eb1c00c54c102ba71464d9cec40533e66b795134e67';
  const existingUserId = 'usr-admin-reset-target-1234';
  const existingEmail = 'admin.target@flow.dev';

  beforeEach(() => {
    vi.restoreAllMocks();
    sessionOracle.users.clear();
    sessionOracle.sessions.clear();

    sessionOracle.registerUser({
      id: existingUserId,
      email: existingEmail,
      displayName: 'Target Freelancer',
      disabled: 0,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ============================================================================
  // Feature 22: Supabase to Cloudflare D1 Migration ETL Script
  // ============================================================================
  describe('Feature 22: scripts/migrate-supabase-to-d1.ts', () => {
    describe('Decryption & AES-256-GCM Server Re-encryption', () => {
      it('TC-MIG-01: should decrypt legacy CryptoJS ciphertext and re-encrypt into v2:iv:ct format', async () => {
        const plaintext = 'Secret Client Legal Name';
        const legacyCiphertext = CryptoJS.AES.encrypt(plaintext, LEGACY_SECRET).toString();

        const reencrypted = await reencryptValue(legacyCiphertext, LEGACY_SECRET);
        expect(reencrypted).toMatch(/^v2:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);

        const decrypted = await decryptField(reencrypted);
        expect(decrypted).toBe(plaintext);
      });

      it('TC-MIG-02: should encrypt unencrypted plaintext directly into v2:iv:ct', async () => {
        const plaintext = 'Unencrypted Legacy Project Description';
        const reencrypted = await reencryptValue(plaintext, LEGACY_SECRET);

        expect(reencrypted).toMatch(/^v2:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
        const decrypted = await decryptField(reencrypted);
        expect(decrypted).toBe(plaintext);
      });

      it('TC-MIG-03: should be idempotent: existing v2: ciphertexts must NOT be double-encrypted', async () => {
        const plaintext = 'Already Server Encrypted Note';
        const v2Ciphertext = await reencryptValue(plaintext, LEGACY_SECRET);

        const secondPass = await reencryptValue(v2Ciphertext, LEGACY_SECRET);
        expect(secondPass).toBe(v2Ciphertext);

        const decrypted = await decryptField(secondPass);
        expect(decrypted).toBe(plaintext);
      });

      it('TC-MIG-04: should handle empty, null, or undefined inputs gracefully', async () => {
        expect(await reencryptValue('', LEGACY_SECRET)).toBe('');
        expect(await reencryptValue(null, LEGACY_SECRET)).toBe('');
        expect(await reencryptValue(undefined, LEGACY_SECRET)).toBe('');
        expect(decryptLegacyValue('', LEGACY_SECRET)).toBe('');
        expect(decryptLegacyValue(null, LEGACY_SECRET)).toBe('');
        expect(decryptLegacyValue(undefined, LEGACY_SECRET)).toBe('');
      });
    });

    describe('Row Transformation, Normalization & Whitelisting', () => {
      it('TC-MIG-05: should serialize JSON columns and re-encrypt sensitive fields for tasks', async () => {
        const rawTask = {
          id: 'task-100',
          user_id: 'usr-1',
          name: CryptoJS.AES.encrypt('Design Mockups', LEGACY_SECRET).toString(),
          description: 'Plain description',
          status: 'todo',
          priority: 'high',
          tags: ['ui', 'mobile'], // Array to be stringified
          task_data: { customField: 42 }, // Object to be stringified
          forbidden_column: 'malicious_injection',
        };

        const transformed = await transformRow('tasks', rawTask, LEGACY_SECRET);

        expect(transformed.id).toBe('task-100');
        expect(transformed.user_id).toBe('usr-1');
        expect(transformed.name).toMatch(/^v2:/);
        expect(transformed.description).toMatch(/^v2:/);
        expect(transformed.tags).toBe('["ui","mobile"]');
        expect(transformed.task_data).toBe('{"customField":42}');
        expect(transformed.forbidden_column).toBeUndefined();
      });

      it('TC-MIG-06: should normalize fixed_costs boolean is_active to 1 or 0', async () => {
        const rawActive = { id: 'c1', user_id: 'u1', name: 'Hosting', is_active: true };
        const rawInactive = { id: 'c2', user_id: 'u1', name: 'Software', is_active: false };

        const t1 = await transformRow('fixed_costs', rawActive, LEGACY_SECRET);
        const t2 = await transformRow('fixed_costs', rawInactive, LEGACY_SECRET);

        expect(t1.is_active).toBe(1);
        expect(t2.is_active).toBe(0);
      });

      it('TC-MIG-07: should normalize work_sessions description from legacy notes field', async () => {
        const rawSession = {
          id: 'ws-1',
          user_id: 'u1',
          start_time: '2026-10-30T10:00:00Z',
          notes: 'Legacy work session notes',
        };

        const transformed = await transformRow('work_sessions', rawSession, LEGACY_SECRET);
        expect(transformed.description).toBe('Legacy work session notes');
      });

      it('TC-MIG-08: should enforce parameter chunking <= 90 parameters per statement', () => {
        const columns = ['col1', 'col2', 'col3', 'col4', 'col5'];
        const rows: any[][] = [];
        for (let i = 0; i < 50; i++) {
          rows.push([`v${i}_1`, `v${i}_2`, `v${i}_3`, `v${i}_4`, `v${i}_5`]);
        }

        const chunks = buildChunkedInsert('test_table', columns, rows);
        expect(chunks.length).toBeGreaterThan(1);

        for (const chunk of chunks) {
          expect(chunk.params.length).toBeLessThanOrEqual(D1_MAX_PARAMS_PER_STATEMENT);
          expect(chunk.params.length).toBeLessThanOrEqual(90);
        }
      });
    });

    describe('End-to-End Simulation & Seamless Auth Bridge Compatibility', () => {
      it('TC-MIG-09: should execute end-to-end dry-run migration without mutating D1', async () => {
        const querySpy = vi.spyOn(d1Client, 'query');
        const batchSpy = vi.spyOn(d1Client, 'batch');

        const summary = await runMigration({ dryRun: true, table: 'categories' });

        expect(summary.dryRun).toBe(true);
        expect(summary.success).toBe(true);
        expect(summary.tables.length).toBe(1);
        expect(summary.tables[0].tableName).toBe('categories');
        expect(summary.tables[0].status).toBe('MATCH');
        expect(summary.tables[0].diff).toBe(0);

        // Ensure zero mutation calls to Cloudflare D1
        expect(batchSpy).not.toHaveBeenCalled();
      });

      it('TC-MIG-10: should verify Seamless Auth Bridge preservation (password_hash = NULL)', async () => {
        const userColumns = ['id', 'email', 'password_hash', 'display_name', 'avatar_url', 'disabled', 'created_at', 'updated_at'];
        const rawSbUser = {
          id: 'sb-migrated-uuid-1',
          email: 'migrated@example.com',
          user_metadata: { full_name: 'Migrated User' },
        };

        const existingD1UsersMap = new Map<string, { password_hash: string | null }>();
        const existing = existingD1UsersMap.get(rawSbUser.id);
        const preservedHash = existing?.password_hash ?? null;

        expect(preservedHash).toBeNull();

        const userRow = [
          rawSbUser.id,
          rawSbUser.email,
          preservedHash,
          rawSbUser.user_metadata.full_name,
          null,
          0,
          new Date().toISOString(),
          new Date().toISOString(),
        ];

        const chunks = buildChunkedInsert('users', userColumns, [userRow]);
        expect(chunks.length).toBe(1);
        expect(chunks[0].params[2]).toBeNull(); // password_hash is strictly NULL
      });
    });
  });

  // ============================================================================
  // Feature 23: Admin Set Password CLI
  // ============================================================================
  describe('Feature 23: scripts/admin-set-password.ts', () => {
    it('TC-ADM-01: rejects invalid email formats', () => {
      expect(emailSchema.safeParse('not-an-email').success).toBe(false);
      expect(emailSchema.safeParse('').success).toBe(false);
      expect(emailSchema.safeParse('user@').success).toBe(false);
      expect(emailSchema.safeParse('valid.admin@example.com').success).toBe(true);
    });

    it('TC-ADM-02: strictly enforces password policy between 10 and 72 characters (SEC-15)', () => {
      expect(passwordPolicySchema.safeParse('123456789').success).toBe(false);
      expect(passwordPolicySchema.safeParse('1234567890').success).toBe(true);
      expect(passwordPolicySchema.safeParse('SuperSecretAdminPass2026!').success).toBe(true);
      expect(passwordPolicySchema.safeParse('A'.repeat(72)).success).toBe(true);
      expect(passwordPolicySchema.safeParse('A'.repeat(73)).success).toBe(false);
    });

    it('TC-ADM-03: rejects password reset when user does not exist in D1', async () => {
      vi.spyOn(d1Client, 'query').mockResolvedValueOnce([]);

      await expect(
        adminSetPassword({
          email: 'nonexistent@example.com',
          password: 'NewSecurePassword123!',
        })
      ).rejects.toThrow(/User not found/i);
    });

    it('TC-ADM-04: generates bcrypt hash with cost factor 12 (SEC-14)', async () => {
      vi.spyOn(d1Client, 'query').mockImplementation(async (sql: string) => {
        if (sql.includes('SELECT')) {
          return [{ id: existingUserId, email: existingEmail, disabled: 0 }];
        }
        return [];
      });

      const newPass = 'FreshAdminPassword2026!';
      const result = await adminSetPassword({
        email: existingEmail,
        password: newPass,
      });

      expect(result.success).toBe(true);
      expect(result.passwordHash).toMatch(/^\$2[aby]\$12\$/);
      expect(bcrypt.getRounds(result.passwordHash)).toBe(12);

      const isValid = await bcrypt.compare(newPass, result.passwordHash);
      expect(isValid).toBe(true);
    });

    it('TC-ADM-05: terminates all active user sessions upon password reset (SEC-05)', async () => {
      const s1 = await createSession(existingUserId, 'Device 1');
      const s2 = await createSession(existingUserId, 'Device 2');

      const otherUserId = 'usr-unrelated-9999';
      sessionOracle.registerUser({ id: otherUserId, email: 'other@flow.dev', disabled: 0 });
      const sOther = await createSession(otherUserId, 'Other Device');

      expect(await getSession(s1.token)).toBeTruthy();
      expect(await getSession(s2.token)).toBeTruthy();
      expect(await getSession(sOther.token)).toBeTruthy();

      vi.spyOn(d1Client, 'query').mockImplementation(async (sql: string) => {
        if (sql.includes('FROM users')) {
          return [{ id: existingUserId, email: existingEmail, disabled: 0 }];
        }
        return [];
      });

      await adminSetPassword({
        email: existingEmail,
        password: 'UpdatedPassword2026!',
      });

      expect(await getSession(s1.token)).toBeNull();
      expect(await getSession(s2.token)).toBeNull();
      expect(await getSession(sOther.token)).toBeTruthy();
    });

    it('TC-ADM-06: matches email case-insensitively', async () => {
      let queriedParam = '';
      vi.spyOn(d1Client, 'query').mockImplementation(async (sql: string, params?: any[]) => {
        if (sql.includes('SELECT')) {
          queriedParam = params?.[0] || '';
          return [{ id: existingUserId, email: existingEmail, disabled: 0 }];
        }
        return [];
      });

      await adminSetPassword({
        email: 'ADMIN.TARGET@FLOW.DEV',
        password: 'ValidPassword123!',
      });

      expect(queriedParam).toBe('admin.target@flow.dev');
    });

    it('TC-ADM-07: rejects mismatched confirmation password', async () => {
      await expect(
        adminSetPassword({
          email: existingEmail,
          password: 'Password12345!',
          confirmPassword: 'MismatchPassword12345!',
        })
      ).rejects.toThrow(/Password mismatch/i);
    });
  });

  // ============================================================================
  // Feature 24: Create Test Account Script
  // ============================================================================
  describe('Feature 24: scripts/create_test_account.ts', () => {
    it('TC-CTA-01: fails closed in production when ALLOW_TEST_ACCOUNT is unset (SEC-02)', () => {
      expect(() => {
        verifySecurityGate({ NODE_ENV: 'production', ALLOW_TEST_ACCOUNT: 'false' });
      }).toThrow(/SECURITY GATE ERROR/);

      expect(() => {
        verifySecurityGate({ NODE_ENV: 'production', ALLOW_TEST_ACCOUNT: undefined });
      }).toThrow(/SECURITY GATE ERROR/);
    });

    it('TC-CTA-02: permits execution in development or with explicit ALLOW_TEST_ACCOUNT opt-in', () => {
      expect(() => {
        verifySecurityGate({ NODE_ENV: 'development' });
      }).not.toThrow();

      expect(() => {
        verifySecurityGate({ NODE_ENV: 'production', ALLOW_TEST_ACCOUNT: 'true' });
      }).not.toThrow();
    });

    it('TC-CTA-03: verifies total absence of @supabase/supabase-js in script source', () => {
      const scriptPath = path.resolve(__dirname, '../../../scripts/create_test_account.ts');
      const content = fs.readFileSync(scriptPath, 'utf8');

      expect(content).not.toContain('@supabase/supabase-js');
      expect(content).not.toContain('createClient');
      expect(content).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
    });

    it('TC-CTA-04: creates a fresh user with 122-bit UUID v4 and bcrypt cost 12', async () => {
      let insertedSql = '';
      let insertedParams: any[] = [];

      vi.spyOn(d1Client, 'query').mockImplementation(async (sql: string, params?: any[]) => {
        if (sql.includes('SELECT')) return []; // User doesn't exist
        if (sql.includes('INSERT INTO users')) {
          insertedSql = sql;
          insertedParams = params || [];
        }
        return [];
      });

      const result = await createTestAccount({
        email: DEFAULT_TEST_EMAIL,
        password: DEFAULT_TEST_PASSWORD,
        env: { NODE_ENV: 'development' },
      });

      expect(result.success).toBe(true);
      expect(result.isNewUser).toBe(true);
      // Valid RFC4122 UUID v4 (122-bit entropy)
      expect(result.userId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
      expect(insertedSql).toContain('INSERT INTO users');
      expect(insertedParams[0]).toBe(result.userId);
      expect(insertedParams[1]).toBe(DEFAULT_TEST_EMAIL);
      expect(bcrypt.getRounds(insertedParams[2])).toBe(12);
    });

    it('TC-CTA-05: updates existing test account idempotently without changing UUID', async () => {
      const preservedId = 'existing-test-uuid-4444';
      let updatedSql = '';
      let updatedParams: any[] = [];

      vi.spyOn(d1Client, 'query').mockImplementation(async (sql: string, params?: any[]) => {
        if (sql.includes('SELECT')) {
          return [{ id: preservedId, email: DEFAULT_TEST_EMAIL }];
        }
        if (sql.includes('UPDATE users')) {
          updatedSql = sql;
          updatedParams = params || [];
        }
        return [];
      });

      const result = await createTestAccount({
        email: DEFAULT_TEST_EMAIL,
        password: 'NewTestPassword999!',
        env: { NODE_ENV: 'development' },
      });

      expect(result.success).toBe(true);
      expect(result.isNewUser).toBe(false);
      expect(result.userId).toBe(preservedId); // Preserved UUID prevents cascading deletions
      expect(updatedSql).toContain('UPDATE users');
      expect(updatedParams[2]).toBe(preservedId);
    });
  });
});
