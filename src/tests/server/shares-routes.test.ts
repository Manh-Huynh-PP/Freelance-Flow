import { describe, it, expect, beforeEach, beforeAll } from 'vitest';
import { NextRequest } from 'next/server';
import crypto from 'crypto';

import { POST as createShareHandler } from '../../app/api/share/create/route';
import {
  GET as getShareHandler,
  DELETE as deleteShareHandler,
  PATCH as patchShareHandler,
} from '../../app/api/share/[id]/route';
import { GET as listShareHandler } from '../../app/api/share/list/route';
import { GET as checkTaskShareHandler } from '../../app/api/share/check-task/route';
import { DELETE as clearAllShareHandler } from '../../app/api/share/clear-all/route';
import { GET as resolveShareHandler } from '../../app/api/share/resolve/route';
import { POST as trackViewHandler } from '../../app/api/share/trackView/route';

import {
  __oracleInstance as sessionOracle,
  createSession,
  getSessionCookieName,
} from '../../lib/server/session';
import { __shareTestStore, MAX_ACTIVE_SHARES_PER_USER, DEFAULT_SHARE_EXPIRATION_DAYS } from '../../lib/supabase-storage';
import { __oracleInstance as rateLimitOracle } from '../../lib/server/rate-limit-d1';

function makeShareRequest(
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

describe('Shares System & API Routes Integration Suite (src/tests/server/shares-routes.test.ts)', () => {
  const cookieName = getSessionCookieName();
  const testUserId = 'usr-shares-tester-7777';
  let validToken: string;

  beforeAll(() => {
    sessionOracle.registerUser({
      id: testUserId,
      email: 'share.tester@example.com',
      disabled: 0,
    });
  });

  beforeEach(async () => {
    __shareTestStore.clear();
    sessionOracle.sessions.clear();
    rateLimitOracle.reset();
    const session = await createSession(testUserId);
    validToken = session.token;
  });

  // --------------------------------------------------------------------------
  // 1. Quota & Expiration Contracts (Features 19, T1-F19-01..03, T3-PAIR-06)
  // --------------------------------------------------------------------------
  describe('Share Quota & Default Expiration', () => {
    it('TC-SHARE-01: should enforce maximum 20 active shares quota per user', async () => {
      // Create 20 shares
      for (let i = 0; i < MAX_ACTIVE_SHARES_PER_USER; i++) {
        const req = makeShareRequest('/api/share/create', {
          method: 'POST',
          cookies: { [cookieName]: validToken },
          body: {
            data: { kind: 'quote', task: { name: `Task ${i}` } },
            taskId: `task-${i}`,
          },
        });
        const res = await createShareHandler(req);
        expect(res.status).toBe(200);
      }

      expect(__shareTestStore.shares.size).toBe(MAX_ACTIVE_SHARES_PER_USER);

      // Attempt 21st share -> should be rejected with 500 / error message
      const req21 = makeShareRequest('/api/share/create', {
        method: 'POST',
        cookies: { [cookieName]: validToken },
        body: {
          data: { kind: 'quote', task: { name: 'Overflow Task' } },
          taskId: 'task-overflow',
        },
      });

      const res21 = await createShareHandler(req21);
      expect(res21.status).toBe(500);
      const data21 = await res21.json();
      expect(data21.error).toContain('Maximum 20 shared links allowed');
    });

    it('TC-SHARE-02: should assign UUID share ID and 30-day default expiration', async () => {
      const now = Date.now();
      const req = makeShareRequest('/api/share/create', {
        method: 'POST',
        cookies: { [cookieName]: validToken },
        body: {
          data: { kind: 'timeline', task: { name: 'Design Sprint' } },
        },
      });

      const res = await createShareHandler(req);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

      const stored = __shareTestStore.shares.get(body.id);
      expect(stored).toBeDefined();
      expect(stored?.expires_at).toBeDefined();

      const expiresTime = new Date(stored!.expires_at!).getTime();
      const diffDays = Math.round((expiresTime - now) / (1000 * 60 * 60 * 24));
      expect(diffDays).toBe(DEFAULT_SHARE_EXPIRATION_DAYS);
    });
  });

  // --------------------------------------------------------------------------
  // 2. Lazy Expiration Cleanup & Public Resolution (T1-F19-05, T3-PAIR-07, T4-SCEN-04)
  // --------------------------------------------------------------------------
  describe('Lazy Expiration Cleanup & Resolution', () => {
    it('TC-SHARE-03: should return 404 and execute lazy deletion on expired share', async () => {
      const expiredShareId = crypto.randomUUID();
      // Directly place an expired share in store
      __shareTestStore.shares.set(expiredShareId, {
        id: expiredShareId,
        user_id: testUserId,
        task_id: 'task-old',
        title: 'Expired Share',
        kind: 'quote',
        data: JSON.stringify({ kind: 'quote', data: { test: true } }),
        view_count: 5,
        expires_at: new Date(Date.now() - 10000).toISOString(), // Expired in past
        created_at: new Date(Date.now() - 40 * 86400000).toISOString(),
        updated_at: new Date(Date.now() - 40 * 86400000).toISOString(),
      });

      expect(__shareTestStore.shares.has(expiredShareId)).toBe(true);

      // Access via GET /api/share/[id]
      const req = makeShareRequest(`/api/share/${expiredShareId}`);
      const res = await getShareHandler(req, { params: Promise.resolve({ id: expiredShareId }) });

      expect(res.status).toBe(404);
      const data = await res.json();
      expect(data.error).toContain('expired or not found');

      // Verify lazy cleanup deleted it from memory store
      expect(__shareTestStore.shares.has(expiredShareId)).toBe(false);
    });

    it('TC-SHARE-04: should enforce 60 req/min rate limit on public share resolve route', async () => {
      const activeShareId = crypto.randomUUID();
      __shareTestStore.shares.set(activeShareId, {
        id: activeShareId,
        user_id: testUserId,
        task_id: null,
        title: 'Active Link',
        kind: 'quote',
        data: JSON.stringify({ kind: 'quote', items: [] }),
        view_count: 0,
        expires_at: new Date(Date.now() + 86400000).toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });

      const clientIp = '198.51.100.42';

      // Execute 60 requests -> all 200
      for (let i = 0; i < 60; i++) {
        const req = makeShareRequest(`/api/share/${activeShareId}`, {
          headers: { 'x-forwarded-for': clientIp },
        });
        const res = await getShareHandler(req, { params: Promise.resolve({ id: activeShareId }) });
        expect(res.status).toBe(200);
      }

      // 61st request -> should return 429
      const req61 = makeShareRequest(`/api/share/${activeShareId}`, {
        headers: { 'x-forwarded-for': clientIp },
      });
      const res61 = await getShareHandler(req61, { params: Promise.resolve({ id: activeShareId }) });
      expect(res61.status).toBe(429);
      expect(res61.headers.get('Retry-After')).toBeDefined();
    });
  });

  // --------------------------------------------------------------------------
  // 3. Authenticated CRUD & Management Operations
  // --------------------------------------------------------------------------
  describe('Authenticated Share Management', () => {
    it('TC-SHARE-05: should list, update, and delete shares for authenticated user', async () => {
      // 1. Create a share
      const createReq = makeShareRequest('/api/share/create', {
        method: 'POST',
        cookies: { [cookieName]: validToken },
        body: {
          data: { kind: 'quote', task: { name: 'Initial Quote' } },
          taskId: 'task-crud-1',
        },
      });
      const createRes = await createShareHandler(createReq);
      const { id: shareId } = await createRes.json();

      // 2. List shares
      const listReq = makeShareRequest('/api/share/list', {
        cookies: { [cookieName]: validToken },
      });
      const listRes = await listShareHandler(listReq);
      expect(listRes.status).toBe(200);
      const listData = await listRes.json();
      expect(listData.items.length).toBe(1);
      expect(listData.items[0].id).toBe(shareId);

      // 3. Check by taskId
      const checkReq = makeShareRequest('/api/share/check-task?taskId=task-crud-1', {
        cookies: { [cookieName]: validToken },
      });
      const checkRes = await checkTaskShareHandler(checkReq);
      expect(checkRes.status).toBe(200);
      const checkData = await checkRes.json();
      expect(checkData.existingShare?.id).toBe(shareId);

      // 4. Update title via PATCH
      const patchReq = makeShareRequest(`/api/share/${shareId}`, {
        method: 'PATCH',
        cookies: { [cookieName]: validToken },
        body: { title: 'Updated Title' },
      });
      const patchRes = await patchShareHandler(patchReq, { params: Promise.resolve({ id: shareId }) });
      expect(patchRes.status).toBe(200);
      const patchData = await patchRes.json();
      expect(patchData.item.title).toBe('Updated Title');

      // 5. Delete share
      const delReq = makeShareRequest(`/api/share/${shareId}`, {
        method: 'DELETE',
        cookies: { [cookieName]: validToken },
      });
      const delRes = await deleteShareHandler(delReq, { params: Promise.resolve({ id: shareId }) });
      expect(delRes.status).toBe(200);

      // Verify deleted
      expect(__shareTestStore.shares.has(shareId)).toBe(false);
    });

    it('TC-SHARE-06: should clear all shares on clear-all endpoint', async () => {
      // Create 3 shares
      for (let i = 0; i < 3; i++) {
        const id = crypto.randomUUID();
        __shareTestStore.shares.set(id, {
          id,
          user_id: testUserId,
          task_id: `task-${i}`,
          title: `Share ${i}`,
          kind: 'quote',
          data: '{}',
          view_count: 0,
          expires_at: new Date(Date.now() + 86400000).toISOString(),
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        });
      }

      expect(__shareTestStore.shares.size).toBe(3);

      const clearReq = makeShareRequest('/api/share/clear-all', {
        method: 'DELETE',
        cookies: { [cookieName]: validToken },
      });

      const clearRes = await clearAllShareHandler(clearReq);
      expect(clearRes.status).toBe(200);
      expect(__shareTestStore.shares.size).toBe(0);
    });

    it('TC-SHARE-07: should increment view count on trackView', async () => {
      const shareId = crypto.randomUUID();
      __shareTestStore.shares.set(shareId, {
        id: shareId,
        user_id: testUserId,
        task_id: null,
        title: 'Track View Share',
        kind: 'quote',
        data: '{}',
        view_count: 0,
        expires_at: new Date(Date.now() + 86400000).toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });

      const trackReq = makeShareRequest('/api/share/trackView', {
        method: 'POST',
        body: { id: shareId },
      });

      const trackRes = await trackViewHandler(trackReq);
      expect(trackRes.status).toBe(200);

      const stored = __shareTestStore.shares.get(shareId);
      expect(stored?.view_count).toBe(1);
    });
  });
});
