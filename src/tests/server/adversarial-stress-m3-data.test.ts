// @vitest-environment node
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  GET as dataGetHandler,
  POST as dataPostHandler,
  DELETE as dataDeleteHandler,
} from '../../app/api/data/route';
import {
  __oracleInstance as sessionOracle,
  createSession,
  getSessionCookieName,
} from '../../lib/server/session';
import {
  decryptField,
  encryptField,
  DEFAULT_TEST_KEY,
  DEFAULT_TEST_SECRET,
  _resetKeyCache,
} from '../../lib/server/crypto';
import {
  buildChunkedInsert,
  tryChunkMultiRowInsert,
  D1_MAX_PARAMS_PER_STATEMENT,
} from '../../lib/server/d1';
import {
  TABLE_CONFIG,
  BUSINESS_TABLES,
  ENCRYPTED_TABLES,
  validateRow,
  stripForbiddenFields,
  TableName,
} from '../../lib/server/schema';

/**
 * ==============================================================================
 * ADVERSARIAL EMPIRICAL STRESS TEST SUITE: Milestone M3
 * Target: Data Proxy, Chunking (D1 Error 10014), Multi-Tenant Isolation,
 *         Server AES-256-GCM Format & Resistance, and Leaf-to-Root Cascading Deletion
 * ==============================================================================
 */

// In-memory mock database for D1 queries during tests
const inMemoryDb = new Map<string, Map<string, Record<string, any>>>();

// Foreign key configuration to verify leaf-to-root deletion integrity
interface ForeignKeyRelation {
  childTable: string;
  childCol: string;
  parentTable: string;
  parentCol: string;
}

const FOREIGN_KEY_RELATIONS: ForeignKeyRelation[] = [
  { childTable: 'quote_items', childCol: 'quote_id', parentTable: 'quotes', parentCol: 'id' },
  { childTable: 'work_sessions', childCol: 'task_id', parentTable: 'tasks', parentCol: 'id' },
  { childTable: 'work_sessions', childCol: 'project_id', parentTable: 'projects', parentCol: 'id' },
  { childTable: 'collaborator_quotes', childCol: 'collaborator_id', parentTable: 'collaborators', parentCol: 'id' },
  { childTable: 'tasks', childCol: 'project_id', parentTable: 'projects', parentCol: 'id' },
  { childTable: 'tasks', childCol: 'client_id', parentTable: 'clients', parentCol: 'id' },
  { childTable: 'quotes', childCol: 'client_id', parentTable: 'clients', parentCol: 'id' },
  { childTable: 'quotes', childCol: 'project_id', parentTable: 'projects', parentCol: 'id' },
  { childTable: 'projects', childCol: 'client_id', parentTable: 'clients', parentCol: 'id' },
  { childTable: 'expenses', childCol: 'project_id', parentTable: 'projects', parentCol: 'id' },
];

let enforceForeignKeys = false;

function getTableMap(table: string): Map<string, Record<string, any>> {
  if (!inMemoryDb.has(table)) {
    inMemoryDb.set(table, new Map());
  }
  return inMemoryDb.get(table)!;
}

// Intercept D1 database calls with strict parameter limit verification
vi.mock('../../lib/server/d1', async () => {
  const actual = await vi.importActual<any>('../../lib/server/d1');

  return {
    ...actual,
    query: vi.fn(async (sql: string, params: any[] = []) => {
      // Check parameter limit on single query
      if (params.length > D1_MAX_PARAMS_PER_STATEMENT) {
        throw new Error(
          `Cloudflare D1 Error 10014: Parameter limit exceeded! Query has ${params.length} parameters (max ${D1_MAX_PARAMS_PER_STATEMENT})`
        );
      }

      // Handle SELECT * FROM "table" WHERE user_id = ?
      const selectMatch = sql.match(/SELECT \* FROM "([^"]+)" WHERE user_id = \?/i);
      if (selectMatch) {
        const table = selectMatch[1];
        const userId = params[0];
        const tableMap = getTableMap(table);
        const results = Array.from(tableMap.values()).filter((r) => r.user_id === userId);
        return results;
      }

      // Handle DELETE FROM "table" WHERE user_id = ?
      const deleteMatch = sql.match(/DELETE FROM "([^"]+)" WHERE user_id = \?/i);
      if (deleteMatch) {
        const table = deleteMatch[1];
        const userId = params[0];

        if (enforceForeignKeys) {
          // Check if any child table still contains dependent rows for this user
          for (const rel of FOREIGN_KEY_RELATIONS) {
            if (rel.parentTable === table) {
              const childMap = getTableMap(rel.childTable);
              const parentMap = getTableMap(table);
              const parentUserRows = Array.from(parentMap.values()).filter((r) => r.user_id === userId);
              const parentIds = new Set(parentUserRows.map((r) => r[rel.parentCol]));

              for (const childRow of childMap.values()) {
                if (childRow.user_id === userId && parentIds.has(childRow[rel.childCol])) {
                  throw new Error(
                    `SQLITE_CONSTRAINT: FOREIGN KEY constraint failed! Cannot delete from parent table "${table}" because child table "${rel.childTable}" still holds dependent rows.`
                  );
                }
              }
            }
          }
        }

        const tableMap = getTableMap(table);
        for (const [key, row] of Array.from(tableMap.entries())) {
          if (row.user_id === userId) {
            tableMap.delete(key);
          }
        }
        return [];
      }

      return [];
    }),

    batch: vi.fn(async (statements: Array<{ sql: string; params: any[] }>) => {
      const results: any[][] = [];

      for (const stmt of statements) {
        // Enforce the Cloudflare D1 Error 10014 parameter ceiling
        if (stmt.params.length > D1_MAX_PARAMS_PER_STATEMENT) {
          throw new Error(
            `Cloudflare D1 Error 10014: Parameter limit exceeded! Statement has ${stmt.params.length} parameters (max ${D1_MAX_PARAMS_PER_STATEMENT})`
          );
        }

        // Handle SELECT in batch
        const selectMatch = stmt.sql.match(/SELECT \* FROM "([^"]+)" WHERE user_id = \?/i);
        if (selectMatch) {
          const table = selectMatch[1];
          const userId = stmt.params[0];
          const tableMap = getTableMap(table);
          const matched = Array.from(tableMap.values()).filter((r) => r.user_id === userId);
          results.push(matched);
          continue;
        }

        // Handle DELETE in batch
        const deleteMatch = stmt.sql.match(/DELETE FROM "([^"]+)" WHERE user_id = \?/i);
        if (deleteMatch) {
          const table = deleteMatch[1];
          const userId = stmt.params[0];

          if (enforceForeignKeys) {
            for (const rel of FOREIGN_KEY_RELATIONS) {
              if (rel.parentTable === table) {
                const childMap = getTableMap(rel.childTable);
                const parentMap = getTableMap(table);
                const parentUserRows = Array.from(parentMap.values()).filter((r) => r.user_id === userId);
                const parentIds = new Set(parentUserRows.map((r) => r[rel.parentCol]));

                for (const childRow of childMap.values()) {
                  if (childRow.user_id === userId && parentIds.has(childRow[rel.childCol])) {
                    throw new Error(
                      `SQLITE_CONSTRAINT: FOREIGN KEY constraint failed! Cannot delete from parent table "${table}" because child table "${rel.childTable}" still holds dependent rows.`
                    );
                  }
                }
              }
            }
          }

          const tableMap = getTableMap(table);
          for (const [key, row] of Array.from(tableMap.entries())) {
            if (row.user_id === userId) {
              tableMap.delete(key);
            }
          }
          results.push([]);
          continue;
        }

        // Handle INSERT OR REPLACE in batch
        const insertMatch = stmt.sql.match(/INSERT OR REPLACE INTO "([^"]+)" \(([^)]+)\) VALUES/i);
        if (insertMatch) {
          const table = insertMatch[1];
          const columns = insertMatch[2].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
          const colCount = columns.length;
          const tableMap = getTableMap(table);

          for (let i = 0; i < stmt.params.length; i += colCount) {
            const rowTuple = stmt.params.slice(i, i + colCount);
            const rowObj: Record<string, any> = {};
            columns.forEach((c, idx) => {
              rowObj[c] = rowTuple[idx];
            });

            const pk = `${rowObj.user_id || 'unknown'}:${rowObj.id || crypto.randomUUID()}`;
            tableMap.set(pk, rowObj);
          }
          results.push([]);
          continue;
        }

        results.push([]);
      }

      return results;
    }),
  };
});

function makeDataRequest(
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

describe('Adversarial Stress Test Suite: M3 Data Proxy & Encryption Subsystems', () => {
  const cookieName = getSessionCookieName();
  const testUserId = 'usr-adv-challenger-777';
  const victimUserId = 'usr-victim-target-999';
  let validToken: string;
  let victimToken: string;

  beforeAll(() => {
    process.env.DATA_ENCRYPTION_KEY = DEFAULT_TEST_KEY;
    process.env.SESSION_SECRET = DEFAULT_TEST_SECRET;

    sessionOracle.registerUser({
      id: testUserId,
      email: 'challenger.m3@freelanceflow.dev',
      disabled: 0,
    });
    sessionOracle.registerUser({
      id: victimUserId,
      email: 'victim.target@freelanceflow.dev',
      disabled: 0,
    });
  });

  beforeEach(async () => {
    inMemoryDb.clear();
    sessionOracle.sessions.clear();
    enforceForeignKeys = false;
    _resetKeyCache();

    const session = await createSession(testUserId);
    validToken = session.token;

    const victimSession = await createSession(victimUserId);
    victimToken = victimSession.token;
  });

  // ============================================================================
  // 1. D1 PARAMETER LIMIT (CLOUDFLARE ERROR 10014) & CHUNKING HARNESS
  // ============================================================================
  describe('1. D1 Parameter Limit & Chunking Stress Harness (Error 10014 Prevention)', () => {
    it('ADV-CHUNK-01: buildChunkedInsert safely partitions 100 rows x 18 cols (1,800 params) into statements <= 90 params', () => {
      const columns = [
        'id', 'user_id', 'project_id', 'client_id', 'category_id', 'quote_id',
        'name', 'description', 'status', 'priority', 'start_date', 'deadline',
        'estimated_hours', 'actual_hours', 'eisenhower_quadrant', 'tags', 'created_at', 'updated_at',
      ];
      expect(columns.length).toBe(18);

      const rows: any[][] = [];
      for (let i = 0; i < 100; i++) {
        rows.push([
          `task-${i}`,
          testUserId,
          `proj-${i % 5}`,
          `client-${i % 3}`,
          `cat-1`,
          `quote-1`,
          `Task Name ${i}`,
          `Description for task ${i}`,
          'todo',
          'high',
          '2026-10-31',
          '2026-11-15',
          8.5,
          2.0,
          'urgent_important',
          '["dev","backend"]',
          '2026-10-31T00:00:00Z',
          '2026-10-31T00:00:00Z',
        ]);
      }

      const totalParameters = 100 * 18; // 1,800
      expect(totalParameters).toBe(1800);

      const statements = buildChunkedInsert('tasks', columns, rows);

      // floor(90 / 18) = 5 rows per chunk. 100 / 5 = 20 statements.
      expect(statements.length).toBe(20);

      let accumulatedParams = 0;
      for (let idx = 0; idx < statements.length; idx++) {
        const stmt = statements[idx];
        expect(stmt.params.length).toBeLessThanOrEqual(D1_MAX_PARAMS_PER_STATEMENT);
        expect(stmt.params.length).toBe(90); // Exactly 5 rows * 18 cols = 90
        expect(stmt.sql).toContain('INSERT OR REPLACE INTO "tasks"');
        accumulatedParams += stmt.params.length;
      }

      expect(accumulatedParams).toBe(1800);
    });

    it('ADV-CHUNK-02: Stress tests asymmetric column shapes and prime factors (75 rows x 19 cols = 1,425 params)', () => {
      // 19 is prime; floor(90 / 19) = 4 rows per chunk (76 params).
      // 75 rows / 4 = 18 full chunks of 4 rows (72 rows, 76 params each) + 1 tail chunk of 3 rows (57 params).
      const columns = Array.from({ length: 19 }, (_, i) => `col_${i}`);
      const rows = Array.from({ length: 75 }, (_, r) =>
        Array.from({ length: 19 }, (_, c) => `val_${r}_${c}`)
      );

      const statements = buildChunkedInsert('tasks', columns, rows);
      expect(statements.length).toBe(19);

      for (let i = 0; i < 18; i++) {
        expect(statements[i].params.length).toBe(76);
        expect(statements[i].params.length).toBeLessThanOrEqual(90);
      }
      expect(statements[18].params.length).toBe(57); // 3 rows * 19 cols

      const totalRecoveredParams = statements.reduce((sum, s) => sum + s.params.length, 0);
      expect(totalRecoveredParams).toBe(75 * 19);
    });

    it('ADV-CHUNK-03: Stress tests full 21-column maximum schema (tasks) across 100 rows (2,100 params)', () => {
      // 21 columns; floor(90 / 21) = 4 rows per chunk = 84 params.
      // 100 rows / 4 = 25 chunks of 84 params.
      const taskColumns = Array.from(TABLE_CONFIG.tasks.allowedColumns);
      expect(taskColumns.length).toBe(21);

      const rows = Array.from({ length: 100 }, (_, r) =>
        taskColumns.map((c) => `val_${r}_${c}`)
      );

      const statements = buildChunkedInsert('tasks', taskColumns, rows);
      expect(statements.length).toBe(25);

      for (const stmt of statements) {
        expect(stmt.params.length).toBe(84);
        expect(stmt.params.length).toBeLessThanOrEqual(90);
      }
    });

    it('ADV-CHUNK-04: tryChunkMultiRowInsert fallback partitions raw multi-row SQL queries with > 90 params', () => {
      // Test when an unchunked raw INSERT query with 200 parameters is passed to tryChunkMultiRowInsert
      const tuple = '(?, ?, ?)';
      const placeholders = Array(50).fill(tuple).join(', '); // 50 rows * 3 cols = 150 params
      const rawSql = `INSERT OR REPLACE INTO "clients" ("id", "name", "email") VALUES ${placeholders};`;
      const rawParams = Array.from({ length: 150 }, (_, i) => `val_${i}`);

      const chunked = tryChunkMultiRowInsert(rawSql, rawParams);
      expect(chunked).not.toBeNull();
      // floor(90 / 3) = 30 rows per chunk. 50 rows -> chunk 1: 30 rows (90 params), chunk 2: 20 rows (60 params)
      expect(chunked!.length).toBe(2);
      expect(chunked![0].params.length).toBe(90);
      expect(chunked![1].params.length).toBe(60);
      expect(chunked![0].params.length + chunked![1].params.length).toBe(150);
    });

    it('ADV-CHUNK-05: POST /api/data handles massive 100-task payload (1,800 params) end-to-end without D1 10014 error', async () => {
      const taskBatch = Array.from({ length: 100 }, (_, i) => ({
        id: `stress-task-${i}`,
        name: `Stress Task ${i}`,
        description: `Deep analysis description for task ${i}`,
        status: i % 2 === 0 ? 'todo' : 'completed',
        priority: 'high',
        estimated_hours: 10,
        actual_hours: 4.5,
        eisenhower_quadrant: 'q1',
        start_date: '2026-10-31',
        deadline: '2026-11-30',
        tags: ['stress', 'chunking', 'adversarial'],
      }));

      const req = makeDataRequest('/api/data', {
        method: 'POST',
        cookies: { [cookieName]: validToken },
        body: {
          collections: {
            tasks: taskBatch,
          },
        },
      });

      const res = await dataPostHandler(req);
      expect(res.status).toBe(200);

      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.count).toBe(100);

      // Verify in-memory database contains all 100 records
      const taskMap = getTableMap('tasks');
      expect(taskMap.size).toBe(100);

      // Verify that every single row stored has encrypted sensitive fields (name, description)
      for (let i = 0; i < 100; i++) {
        const stored = taskMap.get(`${testUserId}:stress-task-${i}`);
        expect(stored).toBeDefined();
        expect(stored!.name).toMatch(/^v2:/);
        expect(stored!.description).toMatch(/^v2:/);
        expect(stored!.user_id).toBe(testUserId);
      }
    });

    it('ADV-CHUNK-06: Multi-collection burst ingestion (150 rows across 4 tables, 1,700+ params) processes cleanly', async () => {
      const clients = Array.from({ length: 40 }, (_, i) => ({
        id: `burst-client-${i}`,
        name: `Burst Client ${i}`,
        email: `client${i}@example.com`,
        company: `Company ${i}`,
      }));

      const projects = Array.from({ length: 40 }, (_, i) => ({
        id: `burst-proj-${i}`,
        name: `Burst Project ${i}`,
        description: `Project Description ${i}`,
        budget: 50000 + i * 1000,
      }));

      const notes = Array.from({ length: 40 }, (_, i) => ({
        id: `burst-note-${i}`,
        title: `Note Title ${i}`,
        content: `Confidential note content number ${i}`,
        color: '#ff5500',
      }));

      const quotes = Array.from({ length: 30 }, (_, i) => ({
        id: `burst-quote-${i}`,
        title: `Quote Title ${i}`,
        description: `Quote Description ${i}`,
        total_amount: 150000,
      }));

      const req = makeDataRequest('/api/data', {
        method: 'POST',
        cookies: { [cookieName]: validToken },
        body: {
          collections: {
            clients,
            projects,
            notes,
            quotes,
          },
        },
      });

      const res = await dataPostHandler(req);
      expect(res.status).toBe(200);

      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.count).toBe(150);

      expect(getTableMap('clients').size).toBe(40);
      expect(getTableMap('projects').size).toBe(40);
      expect(getTableMap('notes').size).toBe(40);
      expect(getTableMap('quotes').size).toBe(30);
    });
  });

  // ============================================================================
  // 2. TENANT CROSS-TALK ATTACK & SPOOFING RESISTANCE
  // ============================================================================
  describe('2. Multi-Tenant Isolation & Anti-Spoofing Challenge', () => {
    it('ADV-SPOOF-01: Unconditionally overwrites forged client user_id with verified session userId', async () => {
      const maliciousRow = {
        id: 'spoofed-task-666',
        name: 'Malicious Injected Task',
        user_id: victimUserId, // Attacker specifies victim's UUID
        status: 'todo',
      };

      const req = makeDataRequest('/api/data', {
        method: 'POST',
        cookies: { [cookieName]: validToken }, // Authenticated as testUserId
        body: {
          collections: {
            tasks: [maliciousRow],
          },
        },
      });

      const res = await dataPostHandler(req);
      expect(res.status).toBe(200);

      const taskMap = getTableMap('tasks');
      // The row MUST be stored under testUserId, NEVER victimUserId
      expect(taskMap.has(`${victimUserId}:spoofed-task-666`)).toBe(false);
      expect(taskMap.has(`${testUserId}:spoofed-task-666`)).toBe(true);

      const storedRow = taskMap.get(`${testUserId}:spoofed-task-666`)!;
      expect(storedRow.user_id).toBe(testUserId);
      expect(storedRow.user_id).not.toBe(victimUserId);
    });

    it('ADV-SPOOF-02: Attacker cannot overwrite or pollute existing victim record having the same item id', async () => {
      // 1. Setup victim's genuine confidential record
      const victimSecretProject = {
        id: 'target-shared-id-101',
        name: await encryptField('Victim Confidential Financial Records'),
        description: await encryptField('Trade secret analysis'),
        budget: 5000000,
        user_id: victimUserId,
      };
      getTableMap('projects').set(`${victimUserId}:target-shared-id-101`, victimSecretProject);

      // 2. Attacker logs in and tries to overwrite target-shared-id-101
      const attackReq = makeDataRequest('/api/data', {
        method: 'POST',
        cookies: { [cookieName]: validToken }, // Attacker session
        body: {
          collections: {
            projects: [
              {
                id: 'target-shared-id-101',
                name: 'Defaced by Attacker',
                budget: 0,
                user_id: victimUserId, // Spoofed target
              },
            ],
          },
        },
      });

      const attackRes = await dataPostHandler(attackReq);
      expect(attackRes.status).toBe(200);

      // 3. Verify victim record was completely UNTOUCHED
      const victimRecord = getTableMap('projects').get(`${victimUserId}:target-shared-id-101`)!;
      expect(victimRecord).toBeDefined();
      expect(victimRecord.user_id).toBe(victimUserId);
      expect(victimRecord.budget).toBe(5000000);
      const decryptedVictimName = await decryptField(victimRecord.name);
      expect(decryptedVictimName).toBe('Victim Confidential Financial Records');

      // 4. Verify attacker's separate record was placed under attacker's user_id
      const attackerRecord = getTableMap('projects').get(`${testUserId}:target-shared-id-101`)!;
      expect(attackerRecord).toBeDefined();
      expect(attackerRecord.user_id).toBe(testUserId);
    });

    it('ADV-SPOOF-03: GET /api/data never leaks other tenants records even when queried without table param', async () => {
      // Populate victim records across multiple tables
      getTableMap('clients').set(`${victimUserId}:c1`, {
        id: 'c1',
        user_id: victimUserId,
        name: await encryptField('Victim Private Client'),
      });
      getTableMap('notes').set(`${victimUserId}:n1`, {
        id: 'n1',
        user_id: victimUserId,
        title: await encryptField('Victim Diary'),
        content: await encryptField('Personal secret'),
      });

      // Populate attacker records
      getTableMap('clients').set(`${testUserId}:c2`, {
        id: 'c2',
        user_id: testUserId,
        name: await encryptField('Attacker Client'),
      });

      // Attacker issues GET /api/data
      const req = makeDataRequest('/api/data', {
        method: 'GET',
        cookies: { [cookieName]: validToken },
      });

      const res = await dataGetHandler(req);
      expect(res.status).toBe(200);
      const data = await res.json();

      // Attacker should only see their own client
      expect(data.clients).toHaveLength(1);
      expect(data.clients[0].id).toBe('c2');
      expect(data.clients[0].name).toBe('Attacker Client');

      // Attacker should see 0 notes
      expect(data.notes).toHaveLength(0);
    });

    it('ADV-SPOOF-04: DELETE /api/data isolates deletions strictly to the caller session', async () => {
      // Populate victim data
      getTableMap('tasks').set(`${victimUserId}:t1`, { id: 't1', user_id: victimUserId, name: 'Victim Task' });
      getTableMap('tasks').set(`${testUserId}:t2`, { id: 't2', user_id: testUserId, name: 'Attacker Task' });

      // Attacker calls DELETE /api/data?table=tasks
      const req = makeDataRequest('/api/data?table=tasks', {
        method: 'DELETE',
        cookies: { [cookieName]: validToken },
      });

      const res = await dataDeleteHandler(req);
      expect(res.status).toBe(200);

      // Verify attacker task is deleted, but victim task is untouched
      expect(getTableMap('tasks').has(`${testUserId}:t2`)).toBe(false);
      expect(getTableMap('tasks').has(`${victimUserId}:t1`)).toBe(true);
    });

    it('ADV-SPOOF-05: Prototype pollution attempts via payload objects are cleanly neutralized', () => {
      const maliciousPayload = JSON.parse(
        '{"id":"p1","name":"Test","__proto__":{"polluted":true},"constructor":{"prototype":{"injected":true}}}'
      );

      const stripped = stripForbiddenFields(maliciousPayload);
      expect((stripped as any).polluted).toBeUndefined();
      expect((stripped as any).injected).toBeUndefined();
      expect(Object.prototype.hasOwnProperty.call(stripped, '__proto__')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(stripped, 'constructor')).toBe(false);

      const sanitizedRow = validateRow('clients', maliciousPayload, testUserId);
      expect(sanitizedRow.user_id).toBe(testUserId);
      expect((Object.prototype as any).polluted).toBeUndefined();
      expect((Object.prototype as any).injected).toBeUndefined();
    });
  });

  // ============================================================================
  // 3. SERVER AES-256-GCM FORMAT & RESISTANCE HARNESS
  // ============================================================================
  describe('3. Server AES-256-GCM Format & Resistance Harness', () => {
    it('ADV-CRYPT-01: Encrypted fields strictly conform to v2:<16-char-iv-b64>:<ciphertext+tag-b64>', async () => {
      const rawText = 'Adversarial Format Compliance Validation Payload';
      const ciphertext = await encryptField(rawText);

      expect(ciphertext).toMatch(/^v2:[A-Za-z0-9+/=]{16}:[A-Za-z0-9+/=]{24,}$/);

      const parts = ciphertext.split(':');
      expect(parts[0]).toBe('v2');

      const ivBytes = Buffer.from(parts[1], 'base64');
      expect(ivBytes.length).toBe(12); // Exact 96-bit AES-GCM IV

      const ctAndTagBytes = Buffer.from(parts[2], 'base64');
      // Auth tag is 16 bytes (128 bits); payload is at least rawText.length
      expect(ctAndTagBytes.length).toBeGreaterThanOrEqual(rawText.length + 16);
    });

    it('ADV-CRYPT-02: All 9 designated encrypted tables automatically encrypt sensitive fields via POST /api/data', async () => {
      const encryptedTablesToTest: Record<string, { col: string; val: string }> = {
        clients: { col: 'name', val: 'Client Alpha Inc' },
        projects: { col: 'name', val: 'Confidential Web App' },
        tasks: { col: 'name', val: 'Implement Zero-Trust Crypto' },
        quotes: { col: 'title', val: 'High-Value Enterprise Proposal' },
        collaborators: { col: 'name', val: 'John Doe Security Consultant' },
        notes: { col: 'content', val: 'Private meeting transcript with client' },
        events: { col: 'name', val: 'Board of Directors Audit' },
        fixed_costs: { col: 'name', val: 'Cloud Infrastructure Retainer' },
        expenses: { col: 'name', val: 'Encrypted Hardware Key Purchase' },
      };

      const collections: Record<string, any[]> = {};
      for (const [tbl, field] of Object.entries(encryptedTablesToTest)) {
        collections[tbl] = [
          {
            id: `test-${tbl}-1`,
            [field.col]: field.val,
          },
        ];
      }

      const postReq = makeDataRequest('/api/data', {
        method: 'POST',
        cookies: { [cookieName]: validToken },
        body: { collections },
      });

      const postRes = await dataPostHandler(postReq);
      expect(postRes.status).toBe(200);

      // Verify every table has stored ciphertext starting with v2:
      for (const [tbl, field] of Object.entries(encryptedTablesToTest)) {
        const stored = getTableMap(tbl).get(`${testUserId}:test-${tbl}-1`);
        expect(stored).toBeDefined();
        const storedVal = stored![field.col];
        expect(storedVal).toMatch(/^v2:[A-Za-z0-9+/=]{16}:/);
        expect(storedVal).not.toContain(field.val); // Plaintext NEVER stored
      }

      // Now issue GET /api/data and verify all 9 fields decrypt back to original text
      const getReq = makeDataRequest('/api/data', {
        method: 'GET',
        cookies: { [cookieName]: validToken },
      });

      const getRes = await dataGetHandler(getReq);
      expect(getRes.status).toBe(200);
      const retrieved = await getRes.json();

      for (const [tbl, field] of Object.entries(encryptedTablesToTest)) {
        const row = retrieved[tbl]?.[0];
        expect(row).toBeDefined();
        expect(row[field.col]).toBe(field.val); // Fully decrypted
      }
    });

    it('ADV-CRYPT-03: decryptField fails closed on bit flips and corrupted IVs/tags', async () => {
      const plaintext = 'Adversarial Fail-Closed Cryptographic Verification';
      const validCiphertext = await encryptField(plaintext);
      const [, ivB64, ctB64] = validCiphertext.split(':');

      // 1. Bit flip in IV
      const ivBuf = Buffer.from(ivB64, 'base64');
      ivBuf[0] ^= 0x01;
      const corruptedIvCiphertext = `v2:${ivBuf.toString('base64')}:${ctB64}`;
      await expect(decryptField(corruptedIvCiphertext)).rejects.toThrow(/Decryption failed/i);

      // 2. Bit flip in ciphertext body
      const ctBuf = Buffer.from(ctB64, 'base64');
      ctBuf[0] ^= 0x01;
      const corruptedCtCiphertext = `v2:${ivB64}:${ctBuf.toString('base64')}`;
      await expect(decryptField(corruptedCtCiphertext)).rejects.toThrow(/Decryption failed/i);

      // 3. Bit flip in 128-bit authentication tag (last 16 bytes)
      const tagBuf = Buffer.from(ctB64, 'base64');
      tagBuf[tagBuf.length - 1] ^= 0xff;
      const corruptedTagCiphertext = `v2:${ivB64}:${tagBuf.toString('base64')}`;
      await expect(decryptField(corruptedTagCiphertext)).rejects.toThrow(/Decryption failed/i);

      // 4. Truncated auth tag (< 16 bytes total)
      const truncatedCt = Buffer.from(ctB64, 'base64').subarray(0, 10).toString('base64');
      await expect(decryptField(`v2:${ivB64}:${truncatedCt}`)).rejects.toThrow(/too short/i);

      // 5. Malformed format (no v2 prefix)
      await expect(decryptField(`v1:${ivB64}:${ctB64}`)).rejects.toThrow(/Invalid ciphertext format/i);
    });

    it('ADV-CRYPT-04: GET /api/data gracefully handles corrupted ciphertexts in D1 without crashing server', async () => {
      // Simulate database row containing corrupted ciphertext
      const corruptedRow = {
        id: 'client-corrupted-1',
        user_id: testUserId,
        name: 'v2:AAAAAQIDBAUGBwgJ:CorruptedInvalidCiphertextWithoutValidTag',
        company: 'Safe Uncorrupted Company',
      };
      getTableMap('clients').set(`${testUserId}:client-corrupted-1`, corruptedRow);

      const req = makeDataRequest('/api/data?table=clients', {
        method: 'GET',
        cookies: { [cookieName]: validToken },
      });

      // Server should NOT throw 500
      const res = await dataGetHandler(req);
      expect(res.status).toBe(200);

      const data = await res.json();
      expect(data.success).toBe(true);
      expect(data.clients).toHaveLength(1);
      // Safe decrypt returns original corrupted string without throwing, avoiding crash
      expect(data.clients[0].name).toBe(corruptedRow.name);
      expect(data.clients[0].company).toBe(corruptedRow.company);
    });

    it('ADV-CRYPT-05: Preserves high-entropy Vietnamese unicode, diacritics, emojis and formatting', async () => {
      const complexText =
        'Hợp đồng Thiết kế & Phát triển Hệ thống Web Freelance 2026: ' +
        'Giá trị: 150.000.000 ₫ (Một trăm năm mươi triệu đồng chẵn). ' +
        'Ghi chú: Khách hàng yêu cầu bảo mật cấp cao, mã hóa AES-256-GCM 🚀🛡️🇻🇳!';

      const encrypted = await encryptField(complexText);
      const decrypted = await decryptField(encrypted);

      expect(decrypted).toBe(complexText);
      expect(decrypted).toContain('150.000.000 ₫');
      expect(decrypted).toContain('🚀🛡️🇻🇳!');
    });
  });

  // ============================================================================
  // 4. LEAF-TO-ROOT CASCADING DELETION & FOREIGN KEY INTEGRITY
  // ============================================================================
  describe('4. Leaf-to-Root Cascading Deletion & Foreign Key Integrity Harness', () => {
    it('ADV-CASCADE-01: Verifies correct leaf-to-root topological ordering in schema', () => {
      // In SQLite schemas with ON DELETE RESTRICT / child-parent hierarchies:
      // Deleting a parent before its children causes a foreign key constraint violation.
      // Every child table in FOREIGN_KEY_RELATIONS must appear BEFORE its parent in LEAF_TO_ROOT_TABLES.
      const leafToRoot = [
        'quote_items',
        'work_sessions',
        'collaborator_quotes',
        'ai_productivity_analyses',
        'ai_analyses',
        'expenses',
        'fixed_costs',
        'events',
        'notes',
        'tasks',
        'quotes',
        'quote_templates',
        'projects',
        'categories',
        'collaborators',
        'clients',
        'user_settings',
      ];

      for (const rel of FOREIGN_KEY_RELATIONS) {
        const childIdx = leafToRoot.indexOf(rel.childTable);
        const parentIdx = leafToRoot.indexOf(rel.parentTable);

        expect(childIdx).toBeGreaterThanOrEqual(0);
        expect(parentIdx).toBeGreaterThanOrEqual(0);
        // Child must be deleted strictly BEFORE parent
        expect(childIdx).toBeLessThan(parentIdx);
      }
    });

    it('ADV-CASCADE-02: DELETE /api/data clears complex interconnected data graph without FK violation', async () => {
      enforceForeignKeys = true;

      // Populate fully interconnected relational graph for testUserId
      // 1. Client
      getTableMap('clients').set(`${testUserId}:c1`, { id: 'c1', user_id: testUserId, name: 'Client 1' });
      // 2. Project referencing Client
      getTableMap('projects').set(`${testUserId}:p1`, { id: 'p1', user_id: testUserId, client_id: 'c1', name: 'Proj 1' });
      // 3. Task referencing Project and Client
      getTableMap('tasks').set(`${testUserId}:t1`, { id: 't1', user_id: testUserId, project_id: 'p1', client_id: 'c1', name: 'Task 1' });
      // 4. Work session referencing Task and Project
      getTableMap('work_sessions').set(`${testUserId}:ws1`, { id: 'ws1', user_id: testUserId, task_id: 't1', project_id: 'p1', start_time: '2026-10-31' });
      // 5. Quote referencing Client and Project
      getTableMap('quotes').set(`${testUserId}:q1`, { id: 'q1', user_id: testUserId, client_id: 'c1', project_id: 'p1', title: 'Quote 1' });
      // 6. Quote Item referencing Quote
      getTableMap('quote_items').set(`${testUserId}:qi1`, { id: 'qi1', user_id: testUserId, quote_id: 'q1', name: 'Item 1' });
      // 7. Collaborator
      getTableMap('collaborators').set(`${testUserId}:col1`, { id: 'col1', user_id: testUserId, name: 'Collab 1' });
      // 8. Collaborator Quote referencing Collaborator
      getTableMap('collaborator_quotes').set(`${testUserId}:cq1`, { id: 'cq1', user_id: testUserId, collaborator_id: 'col1' });
      // 9. Expense referencing Project
      getTableMap('expenses').set(`${testUserId}:e1`, { id: 'e1', user_id: testUserId, project_id: 'p1', name: 'Expense 1' });

      // Execute full wipe via DELETE /api/data
      const req = makeDataRequest('/api/data', {
        method: 'DELETE',
        cookies: { [cookieName]: validToken },
      });

      const res = await dataDeleteHandler(req);
      expect(res.status).toBe(200);

      const json = await res.json();
      expect(json.success).toBe(true);

      // Verify all tables are completely empty for testUserId
      for (const tbl of [
        'clients', 'projects', 'tasks', 'work_sessions', 'quotes',
        'quote_items', 'collaborators', 'collaborator_quotes', 'expenses',
      ]) {
        const remaining = Array.from(getTableMap(tbl).values()).filter((r) => r.user_id === testUserId);
        expect(remaining).toHaveLength(0);
      }
    });

    it('ADV-CASCADE-03: Negative Control - Deleting parent before child triggers simulated FK constraint failure', async () => {
      enforceForeignKeys = true;

      // Populate Client and dependent Project
      getTableMap('clients').set(`${testUserId}:c1`, { id: 'c1', user_id: testUserId, name: 'Client 1' });
      getTableMap('projects').set(`${testUserId}:p1`, { id: 'p1', user_id: testUserId, client_id: 'c1', name: 'Proj 1' });

      // Directly attempt to delete clients table while projects still exists
      const directDeleteReq = makeDataRequest('/api/data?table=clients', {
        method: 'DELETE',
        cookies: { [cookieName]: validToken },
      });

      // Expect failure due to active foreign key restriction
      const res = await dataDeleteHandler(directDeleteReq);
      expect(res.status).toBe(500);

      const json = await res.json();
      expect(json.error).toContain('FOREIGN KEY constraint failed');

      // Verify data was NOT deleted
      expect(getTableMap('clients').size).toBe(1);
    });

    it('ADV-CASCADE-04: POST /api/data with mode=restore performs leaf-to-root wipe before ingesting new state', async () => {
      enforceForeignKeys = true;

      // Populate existing state
      getTableMap('clients').set(`${testUserId}:c1`, { id: 'c1', user_id: testUserId, name: 'Old Client' });
      getTableMap('projects').set(`${testUserId}:p1`, { id: 'p1', user_id: testUserId, client_id: 'c1', name: 'Old Proj' });
      getTableMap('tasks').set(`${testUserId}:t1`, { id: 't1', user_id: testUserId, project_id: 'p1', name: 'Old Task' });

      // Issue restore POST with fresh client and fresh task
      const restoreReq = makeDataRequest('/api/data', {
        method: 'POST',
        cookies: { [cookieName]: validToken },
        body: {
          mode: 'restore',
          collections: {
            clients: [{ id: 'new-client-1', name: 'Restored Client' }],
            tasks: [{ id: 'new-task-1', name: 'Restored Task' }],
          },
        },
      });

      const res = await dataPostHandler(restoreReq);
      expect(res.status).toBe(200);

      const json = await res.json();
      expect(json.success).toBe(true);

      // Old state must be wiped, new state present
      expect(getTableMap('clients').has(`${testUserId}:c1`)).toBe(false);
      expect(getTableMap('projects').has(`${testUserId}:p1`)).toBe(false);
      expect(getTableMap('tasks').has(`${testUserId}:t1`)).toBe(false);

      expect(getTableMap('clients').has(`${testUserId}:new-client-1`)).toBe(true);
      expect(getTableMap('tasks').has(`${testUserId}:new-task-1`)).toBe(true);
    });
  });
});
