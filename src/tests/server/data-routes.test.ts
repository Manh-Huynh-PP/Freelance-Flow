import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET as dataGetHandler, POST as dataPostHandler, DELETE as dataDeleteHandler } from '../../app/api/data/route';
import { __oracleInstance as sessionOracle, createSession, getSessionCookieName } from '../../lib/server/session';
import { decryptField, encryptField } from '../../lib/server/crypto';
import { buildChunkedInsert, D1_MAX_PARAMS_PER_STATEMENT } from '../../lib/server/d1';

// In-memory mock database for D1 queries during tests
const inMemoryDb = new Map<string, Map<string, Record<string, any>>>();

function getTableMap(table: string): Map<string, Record<string, any>> {
  if (!inMemoryDb.has(table)) {
    inMemoryDb.set(table, new Map());
  }
  return inMemoryDb.get(table)!;
}

vi.mock('../../lib/server/d1', async () => {
  const actual = await vi.importActual<any>('../../lib/server/d1');

  return {
    ...actual,
    query: vi.fn(async (sql: string, params: any[] = []) => {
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
        // Enforce the strict parameter chunking limit rule (SEC-08 / D1 10014)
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

describe('Data Proxy Route Handlers Integration Suite (src/tests/server/data-routes.test.ts)', () => {
  const cookieName = getSessionCookieName();
  const testUserId = 'usr-data-tester-8888';
  let validToken: string;

  beforeAll(() => {
    sessionOracle.registerUser({
      id: testUserId,
      email: 'data.tester@example.com',
      disabled: 0,
    });
  });

  beforeEach(async () => {
    inMemoryDb.clear();
    sessionOracle.sessions.clear();
    const session = await createSession(testUserId);
    validToken = session.token;
  });

  // --------------------------------------------------------------------------
  // 1. Security & CSRF Guards
  // --------------------------------------------------------------------------
  describe('Security & CSRF Guards', () => {
    it('TC-DATA-SEC-01: should reject unauthenticated GET /api/data with 401', async () => {
      const req = makeDataRequest('/api/data');
      const res = await dataGetHandler(req);
      expect(res.status).toBe(401);
      const data = await res.json();
      expect(data.error).toBeDefined();
    });

    it('TC-DATA-SEC-02: should reject mutating request with mismatched Origin (CSRF attack) with 403', async () => {
      const req = makeDataRequest('/api/data', {
        method: 'POST',
        headers: { origin: 'https://evil-attacker.io' },
        cookies: { [cookieName]: validToken },
        body: { collections: { tasks: [] } },
      });
      const res = await dataPostHandler(req);
      expect(res.status).toBe(403);
      const data = await res.json();
      expect(data.error).toContain('CSRF');
    });

    it('TC-DATA-SEC-03: should reject POST with non-application/json Media-Type with 415', async () => {
      const req = makeDataRequest('/api/data', {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        cookies: { [cookieName]: validToken },
        body: 'raw body text',
      });
      const res = await dataPostHandler(req);
      expect(res.status).toBe(415);
    });

    it('TC-DATA-SEC-04: should reject forbidden or non-whitelisted table with 400', async () => {
      const req = makeDataRequest('/api/data', {
        method: 'POST',
        cookies: { [cookieName]: validToken },
        body: {
          collections: {
            users: [{ id: 'u1', email: 'hacked@example.com' }],
          },
        },
      });
      const res = await dataPostHandler(req);
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toContain("Table 'users' is not permitted");
    });
  });

  // --------------------------------------------------------------------------
  // 2. Multi-Tenant Stamping & Server-Side AES-256-GCM Encryption
  // --------------------------------------------------------------------------
  describe('Multi-Tenant Isolation & Server AES-256-GCM Encryption', () => {
    it('TC-DATA-ISO-01: should unconditionally stamp session user_id and ignore forged client user_id', async () => {
      const req = makeDataRequest('/api/data', {
        method: 'POST',
        cookies: { [cookieName]: validToken },
        body: {
          collections: {
            clients: [
              {
                id: 'client-1',
                name: 'ACME Corp',
                user_id: 'forged-victim-uuid-999',
              },
            ],
          },
        },
      });

      const res = await dataPostHandler(req);
      expect(res.status).toBe(200);

      // Verify in-memory database storage
      const tableMap = getTableMap('clients');
      const stored = Array.from(tableMap.values())[0];
      expect(stored).toBeDefined();
      expect(stored.user_id).toBe(testUserId);
      expect(stored.user_id).not.toBe('forged-victim-uuid-999');
    });

    it('TC-DATA-CRYPT-02: should encrypt sensitive fields as v2:iv:ct in D1 and decrypt on GET', async () => {
      const plainClient = {
        id: 'client-crypto-test',
        name: 'Confidential Client Ltd',
        company: 'Secret Corp',
        notes: 'Highly secret project notes',
      };

      // 1. POST to /api/data
      const postReq = makeDataRequest('/api/data', {
        method: 'POST',
        cookies: { [cookieName]: validToken },
        body: {
          collections: {
            clients: [plainClient],
          },
        },
      });

      const postRes = await dataPostHandler(postReq);
      expect(postRes.status).toBe(200);

      // 2. Verify stored representation in D1: name, company, notes MUST start with 'v2:'
      const tableMap = getTableMap('clients');
      const storedClient = Array.from(tableMap.values()).find((c) => c.id === 'client-crypto-test')!;
      expect(storedClient).toBeDefined();
      expect(storedClient.name).toMatch(/^v2:/);
      expect(storedClient.company).toMatch(/^v2:/);
      expect(storedClient.notes).toMatch(/^v2:/);

      // 3. GET /api/data?table=clients: should return decrypted plain text
      const getReq = makeDataRequest('/api/data?table=clients', {
        method: 'GET',
        cookies: { [cookieName]: validToken },
      });

      const getRes = await dataGetHandler(getReq);
      expect(getRes.status).toBe(200);
      const getEnvelope = await getRes.json();
      expect(getEnvelope.success).toBe(true);
      const fetchedClients = getEnvelope.clients;
      expect(fetchedClients.length).toBe(1);
      expect(fetchedClients[0].name).toBe(plainClient.name);
      expect(fetchedClients[0].company).toBe(plainClient.company);
      expect(fetchedClients[0].notes).toBe(plainClient.notes);
    });
  });

  // --------------------------------------------------------------------------
  // 3. Batch Parameter Chunking (D1 Error 10014 Protection)
  // --------------------------------------------------------------------------
  describe('Parameter Chunking (D1 Error 10014)', () => {
    it('TC-DATA-CHUNK-01: should safely split large batch inserts into statements <= 90 parameters', async () => {
      // 50 tasks with 10 columns each = 500 parameters total
      const largeTasksList = Array.from({ length: 50 }, (_, i) => ({
        id: `bulk-task-${i}`,
        name: `Bulk Task ${i}`,
        description: `Description for task ${i}`,
        status: 'todo',
        priority: 'medium',
        estimated_hours: 5,
        actual_hours: 0,
      }));

      const postReq = makeDataRequest('/api/data', {
        method: 'POST',
        cookies: { [cookieName]: validToken },
        body: {
          collections: {
            tasks: largeTasksList,
          },
        },
      });

      const postRes = await dataPostHandler(postReq);
      expect(postRes.status).toBe(200);
      const postData = await postRes.json();
      expect(postData.success).toBe(true);
      expect(postData.count).toBe(50);

      // Verify all 50 tasks stored in database
      const tableMap = getTableMap('tasks');
      expect(tableMap.size).toBe(50);
    });
  });

  // --------------------------------------------------------------------------
  // 4. Data Deletion Scopes
  // --------------------------------------------------------------------------
  describe('DELETE /api/data Operations', () => {
    it('TC-DATA-DEL-01: should delete single table when ?table=tableName query param is provided', async () => {
      // Populate clients and projects
      getTableMap('clients').set(`${testUserId}:c1`, { id: 'c1', user_id: testUserId, name: 'Client 1' });
      getTableMap('projects').set(`${testUserId}:p1`, { id: 'p1', user_id: testUserId, name: 'Project 1' });

      const delReq = makeDataRequest('/api/data?table=clients', {
        method: 'DELETE',
        cookies: { [cookieName]: validToken },
      });

      const delRes = await dataDeleteHandler(delReq);
      expect(delRes.status).toBe(200);
      const delData = await delRes.json();
      expect(delData.success).toBe(true);
      expect(delData.table).toBe('clients');

      // Verify clients deleted, projects still preserved
      expect(getTableMap('clients').size).toBe(0);
      expect(getTableMap('projects').size).toBe(1);
    });

    it('TC-DATA-DEL-02: should delete all business tables for user when no query param is provided', async () => {
      getTableMap('clients').set(`${testUserId}:c1`, { id: 'c1', user_id: testUserId });
      getTableMap('tasks').set(`${testUserId}:t1`, { id: 't1', user_id: testUserId });
      // Other user row
      getTableMap('tasks').set(`other-user:t2`, { id: 't2', user_id: 'other-user' });

      const delReq = makeDataRequest('/api/data', {
        method: 'DELETE',
        cookies: { [cookieName]: validToken },
      });

      const delRes = await dataDeleteHandler(delReq);
      expect(delRes.status).toBe(200);

      expect(getTableMap('clients').size).toBe(0);
      expect(getTableMap('tasks').size).toBe(1); // other-user preserved
      expect(getTableMap('tasks').has('other-user:t2')).toBe(true);
    });
  });
});
