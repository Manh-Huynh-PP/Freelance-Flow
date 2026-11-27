// @vitest-environment node
/**
 * src/tests/server/adversarial-stress-m4-tools.test.ts
 *
 * Empirical Adversarial Stress Test Suite for Milestone M4 Admin Tooling:
 * 1. Security Gating Bypass Resistance (SEC-02): Fail-closed production gating, CLI exit code 1
 * 2. Cascade Delete Prevention on Upsert: True SQLite foreign-key cascade testing on composite PK tables
 * 3. Password Policy Boundary Testing (SEC-15 & SEC-14): Zod 10-72 char boundaries, bcrypt cost 12
 * 4. Immediate Multi-Device Session Invalidation (SEC-05): D1 sessions table purge across multiple sessions
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
import { DatabaseSync } from 'node:sqlite';
import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import bcrypt from 'bcryptjs';

// Setup environment variables before module imports
process.env.DATA_ENCRYPTION_KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';
process.env.SESSION_SECRET = 'freelance-flow-test-session-secret-pepper-32b!';

// Admin Tooling modules
import {
  createTestAccount,
  verifySecurityGate,
  testAccountSchema,
  DEFAULT_TEST_EMAIL,
  DEFAULT_TEST_PASSWORD,
} from '../../../scripts/create_test_account';

import {
  adminSetPassword,
  passwordPolicySchema,
  emailSchema,
} from '../../../scripts/admin-set-password';

import * as d1Client from '../../lib/server/d1';
import {
  __oracleInstance as sessionOracle,
  createSession,
  getSession,
  destroyAllSessions,
} from '../../lib/server/session';

describe('Milestone M4: Adversarial Admin Tooling Stress Suite', () => {
  let sqliteDb: any;
  const authoritativeSchemaPath = path.resolve(process.cwd(), 'cloudflare/d1-schema.sql');
  const authoritativeSchemaSql = fs.readFileSync(authoritativeSchemaPath, 'utf8');

  // Intercept d1Client.query and d1Client.batch to execute on a real SQLite in-memory database
  // with strict PRAGMA foreign_keys = ON;
  beforeEach(() => {
    vi.restoreAllMocks();

    sqliteDb = new DatabaseSync(':memory:');
    sqliteDb.exec('PRAGMA foreign_keys = ON;');
    sqliteDb.exec(authoritativeSchemaSql);

    // Spy on d1Client.query to route to sqliteDb
    vi.spyOn(d1Client, 'query').mockImplementation(async (sql: string, params: any[] = []) => {
      const trimmed = sql.trim();
      const isSelect = /^SELECT\b/i.test(trimmed);
      try {
        const stmt = sqliteDb.prepare(sql);
        if (isSelect) {
          return stmt.all(...params) as any[];
        } else {
          stmt.run(...params);
          return [];
        }
      } catch (err: any) {
        throw new Error(`D1 SQLite Execution Failure: ${err?.message || err} | SQL: ${sql}`);
      }
    });

    // Spy on d1Client.batch to route to sqliteDb
    vi.spyOn(d1Client, 'batch').mockImplementation(async (statements: Array<{ sql: string; params?: any[] }>) => {
      const results: any[][] = [];
      for (const s of statements) {
        if (s.params && s.params.length > d1Client.D1_MAX_PARAMS_PER_STATEMENT) {
          throw new Error(`D1 parameter limit exceeded: ${s.params.length}`);
        }
        const trimmed = s.sql.trim();
        const isSelect = /^SELECT\b/i.test(trimmed);
        const stmt = sqliteDb.prepare(s.sql);
        if (isSelect) {
          results.push(stmt.all(...(s.params || [])) as any[]);
        } else {
          stmt.run(...(s.params || []));
          results.push([]);
        }
      }
      return results;
    });

    // Clear session memory cache
    sessionOracle.sessions.clear();
    sessionOracle.users.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    try {
      sqliteDb.close();
    } catch {
      // Ignore
    }
  });

  // ============================================================================
  // 1. Security Gating Bypass Resistance (SEC-02)
  // ============================================================================
  describe('1. Security Gating Bypass Resistance (SEC-02)', () => {
    it('TC-M4-ADV-GATE-01: verifySecurityGate fails closed when NODE_ENV=production and ALLOW_TEST_ACCOUNT is undefined', () => {
      expect(() => {
        verifySecurityGate({ NODE_ENV: 'production', ALLOW_TEST_ACCOUNT: undefined });
      }).toThrow(/SECURITY GATE ERROR/i);
    });

    it('TC-M4-ADV-GATE-02: verifySecurityGate fails closed when NODE_ENV=production and ALLOW_TEST_ACCOUNT="false"', () => {
      expect(() => {
        verifySecurityGate({ NODE_ENV: 'production', ALLOW_TEST_ACCOUNT: 'false' });
      }).toThrow(/SECURITY GATE ERROR/i);
    });

    it('TC-M4-ADV-GATE-03: verifySecurityGate rejects exhaustive matrix of pseudo-truthy bypass values in production', () => {
      const bypassAttempts = [
        '0',
        '1',
        'True',
        'TRUE',
        'yes',
        'YES',
        'allow',
        'enabled',
        'null',
        'undefined',
        '',
        ' ',
        'true ',
        ' true',
        'false',
      ];

      for (const val of bypassAttempts) {
        expect(
          () => verifySecurityGate({ NODE_ENV: 'production', ALLOW_TEST_ACCOUNT: val }),
          `Expected bypass attempt "${val}" to be rejected`
        ).toThrow(/SECURITY GATE ERROR/i);
      }
    });

    it('TC-M4-ADV-GATE-04: verifySecurityGate rejects across non-development environments unless ALLOW_TEST_ACCOUNT="true"', () => {
      const nonDevEnvs = ['staging', 'prod', 'production', 'test', 'qa', 'preview', '', undefined];

      for (const envName of nonDevEnvs) {
        expect(() => {
          verifySecurityGate({ NODE_ENV: envName, ALLOW_TEST_ACCOUNT: undefined });
        }).toThrow(/SECURITY GATE ERROR/i);

        expect(() => {
          verifySecurityGate({ NODE_ENV: envName, ALLOW_TEST_ACCOUNT: 'false' });
        }).toThrow(/SECURITY GATE ERROR/i);

        // Strict opt-in must succeed
        expect(() => {
          verifySecurityGate({ NODE_ENV: envName, ALLOW_TEST_ACCOUNT: 'true' });
        }).not.toThrow();
      }
    });

    it('TC-M4-ADV-GATE-05: createTestAccount programmatic call rejects immediately in production without opt-in', async () => {
      await expect(
        createTestAccount({
          email: 'adversary@flow.dev',
          password: 'ValidPassword123!',
          env: { NODE_ENV: 'production', ALLOW_TEST_ACCOUNT: 'false' },
        })
      ).rejects.toThrow(/SECURITY GATE ERROR/i);

      await expect(
        createTestAccount({
          email: 'adversary@flow.dev',
          password: 'ValidPassword123!',
          env: { NODE_ENV: 'production' },
        })
      ).rejects.toThrow(/SECURITY GATE ERROR/i);
    });

    it('TC-M4-ADV-GATE-06: CLI subprocess execution terminates with exit code 1 and outputs security gate error', () => {
      const result = spawnSync('npx', ['tsx', 'scripts/create_test_account.ts'], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          NODE_ENV: 'production',
          ALLOW_TEST_ACCOUNT: 'false',
        },
        encoding: 'utf8',
        shell: true,
      });

      expect(result.status).toBe(1);
      const output = (result.stderr || '') + (result.stdout || '');
      expect(output).toContain('TEST ACCOUNT CREATION FAILED');
      expect(output).toContain('SECURITY GATE ERROR');
      expect(output).toContain('strictly forbidden in non-development environments');
    }, 20000);

    it('TC-M4-ADV-GATE-07: verifySecurityGate permits execution when NODE_ENV=development', () => {
      expect(() => {
        verifySecurityGate({ NODE_ENV: 'development' });
      }).not.toThrow();
    });
  });

  // ============================================================================
  // 2. Cascade Delete Prevention on Upsert (Relational Integrity)
  // ============================================================================
  describe('2. Cascade Delete Prevention on Upsert (Relational Integrity)', () => {
    it('TC-M4-ADV-CASCADE-01: createTestAccount inserts new user with 122-bit UUID v4 and active status', async () => {
      const result = await createTestAccount({
        email: 'founder@example.com',
        password: 'Password12345!',
        displayName: 'Founder Account',
        env: { ALLOW_TEST_ACCOUNT: 'true' },
      });

      expect(result.success).toBe(true);
      expect(result.isNewUser).toBe(true);
      expect(result.userId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);

      // Verify row in SQLite
      const userRow = sqliteDb.prepare('SELECT * FROM users WHERE id = ?').get(result.userId) as any;
      expect(userRow).toBeTruthy();
      expect(userRow.email).toBe('founder@example.com');
      expect(userRow.disabled).toBe(0);
    });

    it('TC-M4-ADV-CASCADE-02: Preserves child records in clients, projects, tasks, and fixed_costs upon re-run', async () => {
      // Step 1: Create initial user
      const initial = await createTestAccount({
        email: 'lead.dev@company.com',
        password: 'InitialPassword123!',
        displayName: 'Lead Developer',
        env: { ALLOW_TEST_ACCOUNT: 'true' },
      });

      const userId = initial.userId;
      expect(initial.isNewUser).toBe(true);

      // Step 2: Attach multiple child records across 4 business tables referencing userId
      // With SQLite PRAGMA foreign_keys = ON, any deletion of userId will trigger cascade deletion
      sqliteDb.prepare(`
        INSERT INTO clients (id, user_id, name, email, company)
        VALUES ('client-001', ?, 'Acme Corp', 'contact@acme.com', 'Acme Inc'),
               ('client-002', ?, 'Beta LLC', 'beta@beta.com', 'Beta Corp'),
               ('client-003', ?, 'Gamma Studio', 'gamma@studio.com', 'Gamma Design')
      `).run(userId, userId, userId);

      sqliteDb.prepare(`
        INSERT INTO projects (id, user_id, client_id, name, status)
        VALUES ('proj-001', ?, 'client-001', 'Acme Redesign', 'active'),
               ('proj-002', ?, 'client-002', 'Beta Migration', 'in_progress')
      `).run(userId, userId);

      sqliteDb.prepare(`
        INSERT INTO tasks (id, user_id, project_id, client_id, name, status, priority)
        VALUES ('task-001', ?, 'proj-001', 'client-001', 'Create Wireframes', 'todo', 'high'),
               ('task-002', ?, 'proj-001', 'client-001', 'Design UI System', 'in_progress', 'urgent'),
               ('task-003', ?, 'proj-002', 'client-002', 'Setup D1 Schema', 'done', 'normal'),
               ('task-004', ?, 'proj-002', 'client-002', 'Implement Auth Routes', 'todo', 'high'),
               ('task-005', ?, 'proj-002', 'client-002', 'Deploy to Cloudflare', 'todo', 'low')
      `).run(userId, userId, userId, userId, userId);

      sqliteDb.prepare(`
        INSERT INTO fixed_costs (id, user_id, name, amount, frequency, is_active)
        VALUES ('cost-001', ?, 'Cloudflare Pro', 25.0, 'monthly', 1),
               ('cost-002', ?, 'GitHub Enterprise', 42.0, 'monthly', 1)
      `).run(userId, userId);

      // Verify baseline counts before upsert
      const countBeforeClients = (sqliteDb.prepare('SELECT count(*) as c FROM clients WHERE user_id = ?').get(userId) as any).c;
      const countBeforeProjects = (sqliteDb.prepare('SELECT count(*) as c FROM projects WHERE user_id = ?').get(userId) as any).c;
      const countBeforeTasks = (sqliteDb.prepare('SELECT count(*) as c FROM tasks WHERE user_id = ?').get(userId) as any).c;
      const countBeforeCosts = (sqliteDb.prepare('SELECT count(*) as c FROM fixed_costs WHERE user_id = ?').get(userId) as any).c;

      expect(countBeforeClients).toBe(3);
      expect(countBeforeProjects).toBe(2);
      expect(countBeforeTasks).toBe(5);
      expect(countBeforeCosts).toBe(2);

      // Step 3: Re-run createTestAccount with identical email
      const upsertResult = await createTestAccount({
        email: 'lead.dev@company.com',
        password: 'UpdatedPassword999!',
        displayName: 'Lead Developer (Promoted)',
        env: { ALLOW_TEST_ACCOUNT: 'true' },
      });

      // Step 4: Verify idempotency semantics
      expect(upsertResult.success).toBe(true);
      expect(upsertResult.isNewUser).toBe(false);
      expect(upsertResult.userId).toBe(userId); // Exact UUID preserved

      // Step 5: Verify that all child records remain completely intact in SQLite
      const countAfterClients = (sqliteDb.prepare('SELECT count(*) as c FROM clients WHERE user_id = ?').get(userId) as any).c;
      const countAfterProjects = (sqliteDb.prepare('SELECT count(*) as c FROM projects WHERE user_id = ?').get(userId) as any).c;
      const countAfterTasks = (sqliteDb.prepare('SELECT count(*) as c FROM tasks WHERE user_id = ?').get(userId) as any).c;
      const countAfterCosts = (sqliteDb.prepare('SELECT count(*) as c FROM fixed_costs WHERE user_id = ?').get(userId) as any).c;

      expect(countAfterClients).toBe(3);
      expect(countAfterProjects).toBe(2);
      expect(countAfterTasks).toBe(5);
      expect(countAfterCosts).toBe(2);

      // Verify exact record identity preserved
      const task1 = sqliteDb.prepare('SELECT * FROM tasks WHERE id = ?').get('task-001') as any;
      expect(task1).toBeTruthy();
      expect(task1.name).toBe('Create Wireframes');
      expect(task1.user_id).toBe(userId);
    });

    it('TC-M4-ADV-CASCADE-03: Negative Proof: Naive INSERT OR REPLACE would destroy child records via SQLite cascade', () => {
      const testUid = 'user-cascade-victim-001';
      sqliteDb.prepare('INSERT INTO users (id, email) VALUES (?, ?)').run(testUid, 'victim@example.com');
      sqliteDb.prepare('INSERT INTO clients (id, user_id, name) VALUES (?, ?, ?)').run('c-victim', testUid, 'Victim Client');
      sqliteDb.prepare('INSERT INTO tasks (id, user_id, name) VALUES (?, ?, ?)').run('t-victim', testUid, 'Victim Task');

      expect((sqliteDb.prepare('SELECT count(*) as c FROM tasks WHERE user_id = ?').get(testUid) as any).c).toBe(1);

      // Naive destructive replace simulation
      sqliteDb.prepare('INSERT OR REPLACE INTO users (id, email) VALUES (?, ?)').run(testUid, 'victim@example.com');

      // In SQLite with foreign keys enabled, INSERT OR REPLACE deletes and recreates, wiping out child tables!
      const tasksAfterReplace = (sqliteDb.prepare('SELECT count(*) as c FROM tasks WHERE user_id = ?').get(testUid) as any).c;
      const clientsAfterReplace = (sqliteDb.prepare('SELECT count(*) as c FROM clients WHERE user_id = ?').get(testUid) as any).c;

      expect(tasksAfterReplace).toBe(0);
      expect(clientsAfterReplace).toBe(0);
      // This negative control proves that createTestAccount's UPDATE logic is essential and verified!
    });

    it('TC-M4-ADV-CASCADE-04: Upsert handles case-insensitive email matching and preserves child records', async () => {
      const initial = await createTestAccount({
        email: 'alice.freelance@domain.io',
        password: 'SecurePassword123!',
        env: { ALLOW_TEST_ACCOUNT: 'true' },
      });

      const userId = initial.userId;
      sqliteDb.prepare('INSERT INTO clients (id, user_id, name) VALUES (?, ?, ?)').run('cl-alice', userId, 'Alice Client');

      // Call again with uppercase email
      const upperResult = await createTestAccount({
        email: 'ALICE.FREELANCE@DOMAIN.IO',
        password: 'NewPassword999!',
        env: { ALLOW_TEST_ACCOUNT: 'true' },
      });

      expect(upperResult.isNewUser).toBe(false);
      expect(upperResult.userId).toBe(userId);

      const clientCount = (sqliteDb.prepare('SELECT count(*) as c FROM clients WHERE user_id = ?').get(userId) as any).c;
      expect(clientCount).toBe(1);
    });
  });

  // ============================================================================
  // 3. Password Policy Boundary Testing (SEC-15 & SEC-14)
  // ============================================================================
  describe('3. Password Policy Boundary Testing (SEC-15 & SEC-14)', () => {
    it('TC-M4-ADV-PWD-01: passwordPolicySchema rejects lengths 0, 1, 8, 9 (< 10 chars)', () => {
      expect(passwordPolicySchema.safeParse('').success).toBe(false);
      expect(passwordPolicySchema.safeParse('1').success).toBe(false);
      expect(passwordPolicySchema.safeParse('12345678').success).toBe(false);
      expect(passwordPolicySchema.safeParse('123456789').success).toBe(false); // 9 chars
    });

    it('TC-M4-ADV-PWD-02: passwordPolicySchema strictly accepts length 10 (exact minimum boundary)', () => {
      const min10 = '1234567890';
      expect(min10.length).toBe(10);
      const res = passwordPolicySchema.safeParse(min10);
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data).toBe(min10);
      }
    });

    it('TC-M4-ADV-PWD-03: passwordPolicySchema strictly accepts length 72 (exact maximum boundary)', () => {
      const max72 = 'K'.repeat(72);
      expect(max72.length).toBe(72);
      const res = passwordPolicySchema.safeParse(max72);
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data).toBe(max72);
      }
    });

    it('TC-M4-ADV-PWD-04: passwordPolicySchema rejects lengths 73, 74, 100, 1000 (> 72 chars)', () => {
      expect(passwordPolicySchema.safeParse('K'.repeat(73)).success).toBe(false);
      expect(passwordPolicySchema.safeParse('K'.repeat(74)).success).toBe(false);
      expect(passwordPolicySchema.safeParse('K'.repeat(100)).success).toBe(false);
      expect(passwordPolicySchema.safeParse('K'.repeat(1000)).success).toBe(false);
    });

    it('TC-M4-ADV-PWD-05: adminSetPassword rejects short password (< 10 chars) with exact error', async () => {
      sqliteDb.prepare('INSERT INTO users (id, email) VALUES (?, ?)').run('usr-pwd-1', 'admin.pwd@flow.dev');

      await expect(
        adminSetPassword({
          email: 'admin.pwd@flow.dev',
          password: 'shortpass', // 9 characters
        })
      ).rejects.toThrow(/Password policy violation: Password must be at least 10 characters/i);
    });

    it('TC-M4-ADV-PWD-06: adminSetPassword rejects long password (> 72 chars), preventing silent bcrypt 72-byte truncation', async () => {
      sqliteDb.prepare('INSERT INTO users (id, email) VALUES (?, ?)').run('usr-pwd-2', 'admin.long@flow.dev');

      const password73 = 'Z'.repeat(73);
      await expect(
        adminSetPassword({
          email: 'admin.long@flow.dev',
          password: password73,
        })
      ).rejects.toThrow(/Password policy violation: Password must not exceed 72 characters/i);
    });

    it('TC-M4-ADV-PWD-07: adminSetPassword accepts 10-char boundary password, computes bcrypt cost 12 hash, and verifies', async () => {
      const userId = 'usr-pwd-boundary-10';
      const email = 'boundary10@flow.dev';
      sqliteDb.prepare('INSERT INTO users (id, email) VALUES (?, ?)').run(userId, email);

      const pass10 = 'P@ssword10';
      expect(pass10.length).toBe(10);

      const result = await adminSetPassword({ email, password: pass10 });
      expect(result.success).toBe(true);
      expect(result.passwordHash).toMatch(/^\$2[aby]\$12\$/);
      expect(bcrypt.getRounds(result.passwordHash)).toBe(12);

      const matches = await bcrypt.compare(pass10, result.passwordHash);
      expect(matches).toBe(true);

      const updatedUser = sqliteDb.prepare('SELECT password_hash FROM users WHERE id = ?').get(userId) as any;
      expect(updatedUser.password_hash).toBe(result.passwordHash);
    });

    it('TC-M4-ADV-PWD-08: adminSetPassword accepts 72-char boundary password, computes bcrypt cost 12 hash, and verifies', async () => {
      const userId = 'usr-pwd-boundary-72';
      const email = 'boundary72@flow.dev';
      sqliteDb.prepare('INSERT INTO users (id, email) VALUES (?, ?)').run(userId, email);

      const pass72 = 'A1!b2@c3#d4$' + 'X'.repeat(60);
      expect(pass72.length).toBe(72);

      const result = await adminSetPassword({ email, password: pass72 });
      expect(result.success).toBe(true);
      expect(result.passwordHash).toMatch(/^\$2[aby]\$12\$/);
      expect(bcrypt.getRounds(result.passwordHash)).toBe(12);

      const matches = await bcrypt.compare(pass72, result.passwordHash);
      expect(matches).toBe(true);
    });

    it('TC-M4-ADV-PWD-09: CLI subprocess execution of admin-set-password.ts rejects 9-char and 73-char passwords with exit code 1', () => {
      // Test 9-char password
      const res9 = spawnSync('npx', ['tsx', 'scripts/admin-set-password.ts', 'nobody@flow.dev', '--password', '123456789'], {
        cwd: process.cwd(),
        env: process.env,
        encoding: 'utf8',
        shell: true,
      });
      expect(res9.status).toBe(1);
      const out9 = (res9.stderr || '') + (res9.stdout || '');
      expect(out9).toContain('Password must be at least 10 characters');

      // Test 73-char password
      const res73 = spawnSync('npx', ['tsx', 'scripts/admin-set-password.ts', 'nobody@flow.dev', '--password', 'W'.repeat(73)], {
        cwd: process.cwd(),
        env: process.env,
        encoding: 'utf8',
        shell: true,
      });
      expect(res73.status).toBe(1);
      const out73 = (res73.stderr || '') + (res73.stdout || '');
      expect(out73).toContain('Password must not exceed 72 characters');
    }, 25000);
  });

  // ============================================================================
  // 4. Immediate Multi-Device Session Invalidation (SEC-05)
  // ============================================================================
  describe('4. Immediate Multi-Device Session Invalidation (SEC-05)', () => {
    it('TC-M4-ADV-SESS-01: createTestAccount purges all active D1 sessions across multiple devices for target user', async () => {
      const email = 'multidevice.test@example.com';
      const initial = await createTestAccount({
        email,
        password: 'InitialPassword123!',
        env: { ALLOW_TEST_ACCOUNT: 'true' },
      });

      const targetUserId = initial.userId;

      // Seed 6 active sessions across multiple devices in D1 sessions table
      const devices = [
        'Chrome Windows 11',
        'Safari macOS Sonoma',
        'Firefox Linux Ubuntu',
        'iOS Mobile Safari',
        'Android Chrome 122',
        'iPadOS Tablet',
      ];

      for (let i = 0; i < devices.length; i++) {
        sqliteDb.prepare(`
          INSERT INTO sessions (id_hash, user_id, expires_at, created_at, user_agent)
          VALUES (?, ?, datetime('now', '+30 days'), datetime('now'), ?)
        `).run(`hash-device-${i}-${targetUserId}`, targetUserId, devices[i]);
      }

      // Also seed sessions for an unrelated user (cross-tenant isolation check)
      const otherUserId = 'usr-unrelated-tenant-999';
      sqliteDb.prepare('INSERT INTO users (id, email) VALUES (?, ?)').run(otherUserId, 'other@tenant.com');
      sqliteDb.prepare(`
        INSERT INTO sessions (id_hash, user_id, expires_at, created_at, user_agent)
        VALUES ('hash-other-1', ?, datetime('now', '+30 days'), datetime('now'), 'Other Device 1'),
               ('hash-other-2', ?, datetime('now', '+30 days'), datetime('now'), 'Other Device 2')
      `).run(otherUserId, otherUserId);

      // Verify sessions exist in DB
      const countTargetBefore = (sqliteDb.prepare('SELECT count(*) as c FROM sessions WHERE user_id = ?').get(targetUserId) as any).c;
      const countOtherBefore = (sqliteDb.prepare('SELECT count(*) as c FROM sessions WHERE user_id = ?').get(otherUserId) as any).c;
      expect(countTargetBefore).toBe(6);
      expect(countOtherBefore).toBe(2);

      // Run createTestAccount again for target user
      await createTestAccount({
        email,
        password: 'NewDevicePassword456!',
        env: { ALLOW_TEST_ACCOUNT: 'true' },
      });

      // Verify all target user sessions in D1 are completely purged
      const countTargetAfter = (sqliteDb.prepare('SELECT count(*) as c FROM sessions WHERE user_id = ?').get(targetUserId) as any).c;
      const countOtherAfter = (sqliteDb.prepare('SELECT count(*) as c FROM sessions WHERE user_id = ?').get(otherUserId) as any).c;

      expect(countTargetAfter).toBe(0); // All 6 purged immediately
      expect(countOtherAfter).toBe(2); // Unrelated user sessions completely preserved
    });

    it('TC-M4-ADV-SESS-02: adminSetPassword purges all active D1 sessions across multiple devices for target user', async () => {
      const userId = 'usr-admin-revoke-target';
      const email = 'ceo@corporation.com';

      sqliteDb.prepare('INSERT INTO users (id, email) VALUES (?, ?)').run(userId, email);

      // Seed 8 active multi-device sessions for CEO
      for (let i = 0; i < 8; i++) {
        sqliteDb.prepare(`
          INSERT INTO sessions (id_hash, user_id, expires_at, created_at, user_agent)
          VALUES (?, ?, datetime('now', '+30 days'), datetime('now'), ?)
        `).run(`ceo-session-hash-${i}`, userId, `Executive Device ${i + 1}`);
      }

      // Seed 3 sessions for another user
      const otherUid = 'usr-worker-555';
      sqliteDb.prepare('INSERT INTO users (id, email) VALUES (?, ?)').run(otherUid, 'worker@corporation.com');
      for (let i = 0; i < 3; i++) {
        sqliteDb.prepare(`
          INSERT INTO sessions (id_hash, user_id, expires_at, created_at, user_agent)
          VALUES (?, ?, datetime('now', '+30 days'), datetime('now'), ?)
        `).run(`worker-session-hash-${i}`, otherUid, `Workstation ${i + 1}`);
      }

      expect((sqliteDb.prepare('SELECT count(*) as c FROM sessions WHERE user_id = ?').get(userId) as any).c).toBe(8);
      expect((sqliteDb.prepare('SELECT count(*) as c FROM sessions WHERE user_id = ?').get(otherUid) as any).c).toBe(3);

      // Execute admin password reset
      const result = await adminSetPassword({
        email,
        password: 'FreshAdminPassword2026!',
      });

      expect(result.success).toBe(true);
      expect(result.sessionsRevoked).toBe(true);

      // Verify CEO sessions are 0, and worker sessions remain 3
      const ceoSessionsAfter = (sqliteDb.prepare('SELECT count(*) as c FROM sessions WHERE user_id = ?').get(userId) as any).c;
      const workerSessionsAfter = (sqliteDb.prepare('SELECT count(*) as c FROM sessions WHERE user_id = ?').get(otherUid) as any).c;

      expect(ceoSessionsAfter).toBe(0);
      expect(workerSessionsAfter).toBe(3);
    });

    it('TC-M4-ADV-SESS-03: Session revocation is idempotent and succeeds cleanly when 0 active sessions exist', async () => {
      const userId = 'usr-zero-session-target';
      const email = 'zero.session@flow.dev';
      sqliteDb.prepare('INSERT INTO users (id, email) VALUES (?, ?)').run(userId, email);

      // Verify 0 sessions exist
      expect((sqliteDb.prepare('SELECT count(*) as c FROM sessions WHERE user_id = ?').get(userId) as any).c).toBe(0);

      // Should succeed without error
      const res = await adminSetPassword({
        email,
        password: 'ValidPassword123!',
      });
      expect(res.success).toBe(true);
      expect(res.sessionsRevoked).toBe(true);
    });

    it('TC-M4-ADV-SESS-04: Case-insensitive email lookup still revokes all sessions belonging to target user', async () => {
      const userId = 'usr-case-insensitive-rev';
      const email = 'user.casing@example.org';
      sqliteDb.prepare('INSERT INTO users (id, email) VALUES (?, ?)').run(userId, email);

      sqliteDb.prepare(`
        INSERT INTO sessions (id_hash, user_id, expires_at, created_at, user_agent)
        VALUES ('hash-case-1', ?, datetime('now', '+30 days'), datetime('now'), 'Laptop'),
               ('hash-case-2', ?, datetime('now', '+30 days'), datetime('now'), 'Phone')
      `).run(userId, userId);

      expect((sqliteDb.prepare('SELECT count(*) as c FROM sessions WHERE user_id = ?').get(userId) as any).c).toBe(2);

      // Admin resets password using mixed uppercase
      await adminSetPassword({
        email: 'USER.CASING@EXAMPLE.ORG',
        password: 'NewPassword999!',
      });

      const remaining = (sqliteDb.prepare('SELECT count(*) as c FROM sessions WHERE user_id = ?').get(userId) as any).c;
      expect(remaining).toBe(0);
    });
  });
});
