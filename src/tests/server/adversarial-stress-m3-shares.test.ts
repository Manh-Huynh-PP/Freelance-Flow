import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { NextRequest } from 'next/server';
import crypto from 'crypto';

import { POST as createShareHandler } from '../../app/api/share/create/route';
import {
  GET as getShareHandler,
  DELETE as deleteShareHandler,
  PATCH as patchShareHandler,
} from '../../app/api/share/[id]/route';
import { GET as resolveShareHandler } from '../../app/api/share/resolve/route';
import { POST as aiProxyHandler } from '../../app/api/ai/proxy/route';

import {
  __oracleInstance as sessionOracle,
  createSession,
  getSessionCookieName,
} from '../../lib/server/session';
import {
  __shareTestStore,
  MAX_ACTIVE_SHARES_PER_USER,
  uploadShare,
  downloadShare,
  listShares,
  findShareByTaskId,
  deleteShare,
} from '../../lib/supabase-storage';
import { __oracleInstance as rateLimitOracle } from '../../lib/server/rate-limit-d1';

// Mock D1 query for offline AI usage logs and D1 shares test support
vi.mock('../../lib/server/d1', () => {
  const inMemoryUsageLogs: Array<{
    id?: string;
    user_id: string;
    created_at: string;
    model: string;
    tokens_in?: number;
    tokens_out?: number;
  }> = [];

  return {
    query: vi.fn(async (sql: string, params: any[] = []) => {
      // 1. AI daily quota check query:
      // SELECT COUNT(*) AS count FROM ai_usage_logs WHERE user_id = ? AND created_at >= date('now', 'start of day')
      if (sql.includes('COUNT(*) AS count FROM ai_usage_logs')) {
        const userId = params[0];
        const todayUtcStart = new Date();
        todayUtcStart.setUTCHours(0, 0, 0, 0);

        const count = inMemoryUsageLogs.filter((log) => {
          if (log.user_id !== userId) return false;
          const logDate = new Date(log.created_at);
          return logDate >= todayUtcStart;
        }).length;

        return [{ count }];
      }

      // 2. AI usage log insert:
      if (sql.includes('INSERT INTO ai_usage_logs')) {
        const [logId, userId, model, tokensIn, tokensOut] = params;
        inMemoryUsageLogs.push({
          id: logId,
          user_id: userId,
          model,
          tokens_in: tokensIn,
          tokens_out: tokensOut,
          created_at: new Date().toISOString(),
        });
        return [];
      }

      return [];
    }),
    __inMemoryUsageLogs: inMemoryUsageLogs,
  };
});

function makeRequest(
  urlPath: string,
  options: {
    method?: string;
    body?: any;
    headers?: Record<string, string>;
    cookies?: Record<string, string>;
    defaultOrigin?: boolean;
  } = {}
): NextRequest {
  const method = options.method || 'GET';
  const headers = new Headers(options.headers || {});
  const host = headers.get('host') || 'app.freelanceflow.dev';
  headers.set('host', host);

  // Set default Origin unless defaultOrigin is explicitly set to false
  if (
    options.defaultOrigin !== false &&
    !headers.has('origin') &&
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase())
  ) {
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

describe('Milestone M3 Empirical Adversarial Challenge: Shares Quota, Lazy Cleanup, Rate Limiting & AI Quota', () => {
  const cookieName = getSessionCookieName();
  const userA = 'usr-adversarial-share-alpha';
  const userB = 'usr-adversarial-share-beta';
  let tokenA: string;
  let tokenB: string;

  beforeAll(async () => {
    // Configure mock Google API key for AI proxy testing
    process.env.GOOGLE_GENAI_API_KEY = 'mock-google-ai-key-adversarial-tier';

    // Mock fetch for Google Generative AI upstream
    const originalFetch = global.fetch;
    vi.spyOn(global, 'fetch').mockImplementation(async (url: any, init: any) => {
      const urlStr = String(url);
      if (urlStr.includes('generativelanguage.googleapis.com')) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: 'Adversarial mock response from Gemini' }],
                },
              },
            ],
            usageMetadata: {
              promptTokenCount: 12,
              candidatesTokenCount: 18,
            },
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      }
      return originalFetch(url, init);
    });

    sessionOracle.registerUser({
      id: userA,
      email: 'userA@adversarial.flow',
      disabled: 0,
    });

    sessionOracle.registerUser({
      id: userB,
      email: 'userB@adversarial.flow',
      disabled: 0,
    });
  });

  beforeEach(async () => {
    __shareTestStore.clear();
    sessionOracle.sessions.clear();
    rateLimitOracle.reset();

    const d1Mod = (await import('../../lib/server/d1')) as any;
    d1Mod.__inMemoryUsageLogs.length = 0;

    const sessA = await createSession(userA);
    tokenA = sessA.token;

    const sessB = await createSession(userB);
    tokenB = sessB.token;

    delete process.env.AI_DAILY_QUOTA;
  });

  // ==========================================================================
  // MANDATE 1: Share Quota Enforcement (20 max active shares)
  // ==========================================================================
  describe('1. Share Quota Enforcement (Max 20 Active Shares)', () => {
    it('ADV-SHARE-Q-01: should permit exactly 20 active shares and strictly reject the 21st share creation', async () => {
      expect(MAX_ACTIVE_SHARES_PER_USER).toBe(20);

      // Create 20 distinct active shares for User A
      for (let i = 1; i <= 20; i++) {
        const req = makeRequest('/api/share/create', {
          method: 'POST',
          cookies: { [cookieName]: tokenA },
          body: {
            data: { kind: 'quote', task: { name: `Project Share #${i}` } },
            taskId: `task-${i}`,
          },
        });

        const res = await createShareHandler(req);
        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.ok).toBe(true);
        expect(data.id).toBeDefined();
      }

      // Assert exactly 20 shares are in store for User A
      const userAShares = Array.from(__shareTestStore.shares.values()).filter(
        (s) => s.user_id === userA
      );
      expect(userAShares.length).toBe(20);

      // Attempt the 21st share creation for User A
      const req21 = makeRequest('/api/share/create', {
        method: 'POST',
        cookies: { [cookieName]: tokenA },
        body: {
          data: { kind: 'quote', task: { name: 'Attempted 21st Share' } },
          taskId: 'task-overflow-21',
        },
      });

      const res21 = await createShareHandler(req21);
      expect(res21.status).toBe(500);

      const err21 = await res21.json();
      expect(err21.error).toContain('Maximum 20 shared links allowed per user');
      expect(err21.error).toContain('Please delete old links to create new ones');

      // Verify no 21st share was inserted
      expect(
        Array.from(__shareTestStore.shares.values()).filter((s) => s.user_id === userA).length
      ).toBe(20);
    });

    it('ADV-SHARE-Q-02: should maintain strict multi-tenant quota isolation (User B not blocked by User A reaching 20)', async () => {
      // Fill User A's quota to 20
      for (let i = 1; i <= 20; i++) {
        const shareId = crypto.randomUUID();
        __shareTestStore.shares.set(shareId, {
          id: shareId,
          user_id: userA,
          task_id: `task-a-${i}`,
          title: `User A Share ${i}`,
          kind: 'quote',
          data: JSON.stringify({ kind: 'quote', task: { name: `A ${i}` } }),
          view_count: 0,
          expires_at: new Date(Date.now() + 86400000).toISOString(),
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        });
      }

      // User A is blocked
      const reqA = makeRequest('/api/share/create', {
        method: 'POST',
        cookies: { [cookieName]: tokenA },
        body: { data: { kind: 'quote' } },
      });
      const resA = await createShareHandler(reqA);
      expect(resA.status).toBe(500);

      // User B has 0 active shares, should successfully create a share
      const reqB = makeRequest('/api/share/create', {
        method: 'POST',
        cookies: { [cookieName]: tokenB },
        body: {
          data: { kind: 'timeline', task: { name: 'User B Timeline' } },
          taskId: 'task-b-1',
        },
      });
      const resB = await createShareHandler(reqB);
      expect(resB.status).toBe(200);
      const dataB = await resB.json();
      expect(dataB.ok).toBe(true);

      expect(
        Array.from(__shareTestStore.shares.values()).filter((s) => s.user_id === userB).length
      ).toBe(1);
    });

    it('ADV-SHARE-Q-03: should allow new share creation after deleting an existing share (quota slot release)', async () => {
      let firstShareId = '';

      // Fill quota to 20
      for (let i = 1; i <= 20; i++) {
        const id = crypto.randomUUID();
        if (i === 1) firstShareId = id;
        __shareTestStore.shares.set(id, {
          id,
          user_id: userA,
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

      // Delete 1 share
      const delSuccess = await deleteShare(userA, firstShareId);
      expect(delSuccess).toBe(true);
      expect(
        Array.from(__shareTestStore.shares.values()).filter((s) => s.user_id === userA).length
      ).toBe(19);

      // Now create a 20th share -> should succeed
      const reqNew = makeRequest('/api/share/create', {
        method: 'POST',
        cookies: { [cookieName]: tokenA },
        body: {
          data: { kind: 'combined', task: { name: 'Recycled Slot Share' } },
          taskId: 'task-recycled-slot',
        },
      });
      const resNew = await createShareHandler(reqNew);
      expect(resNew.status).toBe(200);
      expect(
        Array.from(__shareTestStore.shares.values()).filter((s) => s.user_id === userA).length
      ).toBe(20);
    });

    it('ADV-SHARE-Q-04: should allow updating an existing share ID without tripping quota limit', async () => {
      let existingTargetId = '';

      // Fill quota to 20
      for (let i = 1; i <= 20; i++) {
        const id = crypto.randomUUID();
        if (i === 5) existingTargetId = id;
        __shareTestStore.shares.set(id, {
          id,
          user_id: userA,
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

      // Update existingShareId=existingTargetId via createShareHandler
      const updateReq = makeRequest('/api/share/create', {
        method: 'POST',
        cookies: { [cookieName]: tokenA },
        body: {
          existingShareId: existingTargetId,
          data: { kind: 'quote', task: { name: 'Updated In-Place Task' } },
          taskId: 'task-5',
        },
      });

      const updateRes = await createShareHandler(updateReq);
      expect(updateRes.status).toBe(200);
      const updateData = await updateRes.json();
      expect(updateData.id).toBe(existingTargetId);
      expect(
        Array.from(__shareTestStore.shares.values()).filter((s) => s.user_id === userA).length
      ).toBe(20);
    });

    it('ADV-SHARE-Q-05: direct uploadShare call should throw informative Error when quota is exceeded', async () => {
      for (let i = 1; i <= 20; i++) {
        const id = crypto.randomUUID();
        __shareTestStore.shares.set(id, {
          id,
          user_id: userA,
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

      await expect(
        uploadShare(
          userA,
          crypto.randomUUID(),
          { kind: 'quote', data: {} },
          {
            id: crypto.randomUUID(),
            userId: userA,
            kind: 'quote',
            createdAt: new Date().toISOString(),
          }
        )
      ).rejects.toThrow(/Limit reached: Maximum 20 shared links allowed per user/);
    });
  });

  // ==========================================================================
  // MANDATE 2: Lazy Expiration Cleanup
  // ==========================================================================
  describe('2. Lazy Expiration Cleanup & Resolution', () => {
    it('ADV-SHARE-EXP-01: downloadShare should delete past-expiration share from store and return null', async () => {
      const expiredShareId = crypto.randomUUID();
      const pastExpiration = new Date(Date.now() - 1000).toISOString(); // 1 second in past

      __shareTestStore.shares.set(expiredShareId, {
        id: expiredShareId,
        user_id: userA,
        task_id: 'task-exp-1',
        title: 'Expired Share #1',
        kind: 'quote',
        data: JSON.stringify({ kind: 'quote', content: 'Should be purged' }),
        view_count: 12,
        expires_at: pastExpiration,
        created_at: new Date(Date.now() - 31 * 86400000).toISOString(),
        updated_at: new Date(Date.now() - 31 * 86400000).toISOString(),
      });

      expect(__shareTestStore.shares.has(expiredShareId)).toBe(true);

      // Execute resolution via downloadShare
      const resolved = await downloadShare(expiredShareId);
      expect(resolved).toBeNull();

      // Verify lazy cleanup purged it from storage
      expect(__shareTestStore.shares.has(expiredShareId)).toBe(false);
    });

    it('ADV-SHARE-EXP-02: GET /api/share/[id] should return HTTP 404 and purge expired share from storage', async () => {
      const expiredShareId = crypto.randomUUID();
      const pastExpiration = new Date(Date.now() - 5000).toISOString(); // 5 seconds in past

      __shareTestStore.shares.set(expiredShareId, {
        id: expiredShareId,
        user_id: userA,
        task_id: 'task-exp-route',
        title: 'Expired via Route',
        kind: 'timeline',
        data: JSON.stringify({ kind: 'timeline', milestones: [] }),
        view_count: 3,
        expires_at: pastExpiration,
        created_at: new Date(Date.now() - 40 * 86400000).toISOString(),
        updated_at: new Date(Date.now() - 40 * 86400000).toISOString(),
      });

      expect(__shareTestStore.shares.has(expiredShareId)).toBe(true);

      const req = makeRequest(`/api/share/${expiredShareId}`);
      const res = await getShareHandler(req, {
        params: Promise.resolve({ id: expiredShareId }),
      });

      expect(res.status).toBe(404);
      const data = await res.json();
      expect(data.error).toContain('Share link expired or not found');

      // Purged from storage
      expect(__shareTestStore.shares.has(expiredShareId)).toBe(false);
    });

    it('ADV-SHARE-EXP-03: GET /api/share/resolve?id=... should return HTTP 404 and purge expired share', async () => {
      const expiredShareId = crypto.randomUUID();
      const pastExpiration = new Date(Date.now() - 2500).toISOString();

      __shareTestStore.shares.set(expiredShareId, {
        id: expiredShareId,
        user_id: userA,
        task_id: 'task-exp-query',
        title: 'Expired Query Share',
        kind: 'combined',
        data: JSON.stringify({ kind: 'combined', payload: {} }),
        view_count: 7,
        expires_at: pastExpiration,
        created_at: new Date(Date.now() - 35 * 86400000).toISOString(),
        updated_at: new Date(Date.now() - 35 * 86400000).toISOString(),
      });

      expect(__shareTestStore.shares.has(expiredShareId)).toBe(true);

      const req = makeRequest(`/api/share/resolve?id=${expiredShareId}`);
      const res = await resolveShareHandler(req);

      expect(res.status).toBe(404);
      const data = await res.json();
      expect(data.error).toContain('Share link expired or not found');

      // Purged
      expect(__shareTestStore.shares.has(expiredShareId)).toBe(false);
    });

    it('ADV-SHARE-EXP-04: non-expired share should resolve normally and NOT be purged', async () => {
      const validShareId = crypto.randomUUID();
      const futureExpiration = new Date(Date.now() + 3600000).toISOString(); // 1 hour in future

      __shareTestStore.shares.set(validShareId, {
        id: validShareId,
        user_id: userA,
        task_id: 'task-valid-future',
        title: 'Active Future Share',
        kind: 'quote',
        data: JSON.stringify({ kind: 'quote', quoteTitle: 'Active Project' }),
        view_count: 0,
        expires_at: futureExpiration,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });

      const resolved = await downloadShare(validShareId);
      expect(resolved).not.toBeNull();
      expect(resolved?.kind).toBe('quote');

      // Not purged
      expect(__shareTestStore.shares.has(validShareId)).toBe(true);

      // HTTP resolution should also succeed
      const req = makeRequest(`/api/share/${validShareId}`);
      const res = await getShareHandler(req, {
        params: Promise.resolve({ id: validShareId }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.kind).toBe('quote');
    });

    it('ADV-SHARE-EXP-05: listShares and findShareByTaskId should perform lazy cleanup of expired records', async () => {
      const exp1 = crypto.randomUUID();
      const exp2 = crypto.randomUUID();
      const active1 = crypto.randomUUID();

      __shareTestStore.shares.set(exp1, {
        id: exp1,
        user_id: userA,
        task_id: 'task-l1',
        title: 'Expired 1',
        kind: 'quote',
        data: '{}',
        view_count: 0,
        expires_at: new Date(Date.now() - 1000).toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });

      __shareTestStore.shares.set(exp2, {
        id: exp2,
        user_id: userA,
        task_id: 'task-l2',
        title: 'Expired 2',
        kind: 'quote',
        data: '{}',
        view_count: 0,
        expires_at: new Date(Date.now() - 10000).toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });

      __shareTestStore.shares.set(active1, {
        id: active1,
        user_id: userA,
        task_id: 'task-active',
        title: 'Active 1',
        kind: 'quote',
        data: '{}',
        view_count: 0,
        expires_at: new Date(Date.now() + 86400000).toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });

      // listShares
      const list = await listShares(userA);
      expect(list.length).toBe(1);
      expect(list[0].id).toBe(active1);

      // exp1 and exp2 were purged from storage
      expect(__shareTestStore.shares.has(exp1)).toBe(false);
      expect(__shareTestStore.shares.has(exp2)).toBe(false);

      // Test findShareByTaskId with expired share
      const exp3 = crypto.randomUUID();
      __shareTestStore.shares.set(exp3, {
        id: exp3,
        user_id: userA,
        task_id: 'task-target-expired',
        title: 'Expired Target',
        kind: 'quote',
        data: '{}',
        view_count: 0,
        expires_at: new Date(Date.now() - 2000).toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });

      const findResult = await findShareByTaskId(userA, 'task-target-expired');
      expect(findResult).toBeNull();
      expect(__shareTestStore.shares.has(exp3)).toBe(false);
    });
  });

  // ==========================================================================
  // MANDATE 3: Share Resolution Rate Limiting (60 req/min)
  // ==========================================================================
  describe('3. Share Resolution Rate Limiting (60 req/min)', () => {
    it('ADV-SHARE-RATE-01: 65 rapid sequential resolution requests from same IP to /api/share/[id] must reject 61+ with 429 and Retry-After', async () => {
      const activeShareId = crypto.randomUUID();
      __shareTestStore.shares.set(activeShareId, {
        id: activeShareId,
        user_id: userA,
        task_id: null,
        title: 'Rate Limit Test Share',
        kind: 'quote',
        data: JSON.stringify({ kind: 'quote', payload: { rate: true } }),
        view_count: 0,
        expires_at: new Date(Date.now() + 86400000).toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });

      const clientIp = '198.51.100.77';

      // 1. First 60 requests -> Must all succeed with HTTP 200
      for (let i = 1; i <= 60; i++) {
        const req = makeRequest(`/api/share/${activeShareId}`, {
          headers: { 'x-forwarded-for': clientIp },
        });
        const res = await getShareHandler(req, {
          params: Promise.resolve({ id: activeShareId }),
        });
        expect(res.status).toBe(200);
      }

      // 2. Requests 61 through 65 -> Must all receive HTTP 429
      for (let i = 61; i <= 65; i++) {
        const req = makeRequest(`/api/share/${activeShareId}`, {
          headers: { 'x-forwarded-for': clientIp },
        });
        const res = await getShareHandler(req, {
          params: Promise.resolve({ id: activeShareId }),
        });

        expect(res.status).toBe(429);
        const retryAfter = res.headers.get('Retry-After');
        expect(retryAfter).toBeDefined();
        expect(Number(retryAfter)).toBeGreaterThan(0);

        const body = await res.json();
        expect(body.error).toContain('Rate limit exceeded');
      }
    });

    it('ADV-SHARE-RATE-02: 65 rapid sequential requests to /api/share/resolve?id=... must reject 61+ with 429 and Retry-After', async () => {
      const activeShareId = crypto.randomUUID();
      __shareTestStore.shares.set(activeShareId, {
        id: activeShareId,
        user_id: userA,
        task_id: null,
        title: 'Resolve Query Test Share',
        kind: 'timeline',
        data: JSON.stringify({ kind: 'timeline', items: [] }),
        view_count: 0,
        expires_at: new Date(Date.now() + 86400000).toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });

      const clientIp = '198.51.100.88';

      // 1-60 -> 200
      for (let i = 1; i <= 60; i++) {
        const req = makeRequest(`/api/share/resolve?id=${activeShareId}`, {
          headers: { 'x-forwarded-for': clientIp },
        });
        const res = await resolveShareHandler(req);
        expect(res.status).toBe(200);
      }

      // 61-65 -> 429
      for (let i = 61; i <= 65; i++) {
        const req = makeRequest(`/api/share/resolve?id=${activeShareId}`, {
          headers: { 'x-forwarded-for': clientIp },
        });
        const res = await resolveShareHandler(req);
        expect(res.status).toBe(429);
        expect(res.headers.get('Retry-After')).toBeDefined();
        const body = await res.json();
        expect(body.error).toContain('Rate limit exceeded');
      }
    });

    it('ADV-SHARE-RATE-03: should enforce IP isolation (different IP not throttled while first IP is rate-limited)', async () => {
      const activeShareId = crypto.randomUUID();
      __shareTestStore.shares.set(activeShareId, {
        id: activeShareId,
        user_id: userA,
        task_id: null,
        title: 'IP Isolation Share',
        kind: 'quote',
        data: '{}',
        view_count: 0,
        expires_at: new Date(Date.now() + 86400000).toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });

      const ipAttacker = '203.0.113.111';
      const ipLegitimate = '203.0.113.222';

      // Saturate ipAttacker with 61 requests
      for (let i = 1; i <= 61; i++) {
        const req = makeRequest(`/api/share/${activeShareId}`, {
          headers: { 'x-forwarded-for': ipAttacker },
        });
        await getShareHandler(req, {
          params: Promise.resolve({ id: activeShareId }),
        });
      }

      // ipAttacker is now blocked with 429
      const reqAttacker = makeRequest(`/api/share/${activeShareId}`, {
        headers: { 'x-forwarded-for': ipAttacker },
      });
      const resAttacker = await getShareHandler(reqAttacker, {
        params: Promise.resolve({ id: activeShareId }),
      });
      expect(resAttacker.status).toBe(429);

      // ipLegitimate is brand new -> must succeed with 200
      const reqLegit = makeRequest(`/api/share/${activeShareId}`, {
        headers: { 'x-forwarded-for': ipLegitimate },
      });
      const resLegit = await getShareHandler(reqLegit, {
        params: Promise.resolve({ id: activeShareId }),
      });
      expect(resLegit.status).toBe(200);
    });

    it('ADV-SHARE-RATE-04: should extract leftmost IP from multi-hop X-Forwarded-For header and enforce rate limit', async () => {
      const activeShareId = crypto.randomUUID();
      __shareTestStore.shares.set(activeShareId, {
        id: activeShareId,
        user_id: userA,
        task_id: null,
        title: 'Multi-hop Test',
        kind: 'quote',
        data: '{}',
        view_count: 0,
        expires_at: new Date(Date.now() + 86400000).toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });

      const originalClientIp = '198.51.100.99';
      const multiHopHeader = `${originalClientIp}, 10.0.0.1, 172.16.0.2`;

      for (let i = 1; i <= 60; i++) {
        const req = makeRequest(`/api/share/${activeShareId}`, {
          headers: { 'x-forwarded-for': multiHopHeader },
        });
        const res = await getShareHandler(req, {
          params: Promise.resolve({ id: activeShareId }),
        });
        expect(res.status).toBe(200);
      }

      // 61st request with same client IP in header must be rate-limited
      const req61 = makeRequest(`/api/share/${activeShareId}`, {
        headers: { 'x-forwarded-for': `${originalClientIp}, 192.168.1.1` },
      });
      const res61 = await getShareHandler(req61, {
        params: Promise.resolve({ id: activeShareId }),
      });
      expect(res61.status).toBe(429);
    });
  });

  // ==========================================================================
  // MANDATE 4: AI Daily Quota Enforcement (100 req/day)
  // ==========================================================================
  describe('4. AI Daily Quota Enforcement (100 req/day)', () => {
    it('ADV-AI-QUOTA-01: simulating 100 requests for User A today must cause the 101st request to return HTTP 429', async () => {
      const d1Mod = (await import('../../lib/server/d1')) as any;
      d1Mod.__inMemoryUsageLogs.length = 0;

      // Seed exactly 100 usage logs for User A created today
      const todayIso = new Date().toISOString();
      for (let i = 0; i < 100; i++) {
        d1Mod.__inMemoryUsageLogs.push({
          id: `log-seed-${i}`,
          user_id: userA,
          model: 'gemini-2.5-flash',
          tokens_in: 50,
          tokens_out: 100,
          created_at: todayIso,
        });
      }

      expect(d1Mod.__inMemoryUsageLogs.length).toBe(100);

      // Execute 101st request
      const req101 = makeRequest('/api/ai/proxy', {
        method: 'POST',
        cookies: { [cookieName]: tokenA },
        body: {
          messages: [{ role: 'user', content: 'Generate project milestones' }],
        },
      });

      const res101 = await aiProxyHandler(req101);
      expect(res101.status).toBe(429);

      const body101 = await res101.json();
      expect(body101.error).toContain('Daily AI usage quota exceeded');
      expect(body101.error).toContain('Please try again tomorrow');
    });

    it('ADV-AI-QUOTA-02: 100th request (boundary with 99 prior logs) must pass quota check and succeed', async () => {
      const d1Mod = (await import('../../lib/server/d1')) as any;
      d1Mod.__inMemoryUsageLogs.length = 0;

      // Seed exactly 99 usage logs for User A today
      const todayIso = new Date().toISOString();
      for (let i = 0; i < 99; i++) {
        d1Mod.__inMemoryUsageLogs.push({
          id: `log-seed-${i}`,
          user_id: userA,
          model: 'gemini-2.5-flash',
          created_at: todayIso,
        });
      }

      // 100th request should pass quota check
      const req100 = makeRequest('/api/ai/proxy', {
        method: 'POST',
        cookies: { [cookieName]: tokenA },
        body: {
          messages: [{ role: 'user', content: 'Milestone 100 request' }],
        },
      });

      const res100 = await aiProxyHandler(req100);
      expect(res100.status).toBe(200);

      const body100 = await res100.json();
      expect(body100.candidates).toBeDefined();
    });

    it('ADV-AI-QUOTA-03: multi-tenant isolation (User B not blocked when User A has exceeded 100 req/day quota)', async () => {
      const d1Mod = (await import('../../lib/server/d1')) as any;
      d1Mod.__inMemoryUsageLogs.length = 0;

      // Seed 105 logs for User A today
      const todayIso = new Date().toISOString();
      for (let i = 0; i < 105; i++) {
        d1Mod.__inMemoryUsageLogs.push({
          id: `log-seed-a-${i}`,
          user_id: userA,
          model: 'gemini-2.5-flash',
          created_at: todayIso,
        });
      }

      // User A is rejected
      const reqA = makeRequest('/api/ai/proxy', {
        method: 'POST',
        cookies: { [cookieName]: tokenA },
        body: { messages: [{ role: 'user', content: 'User A prompt' }] },
      });
      const resA = await aiProxyHandler(reqA);
      expect(resA.status).toBe(429);

      // User B with 0 logs is accepted
      const reqB = makeRequest('/api/ai/proxy', {
        method: 'POST',
        cookies: { [cookieName]: tokenB },
        body: { messages: [{ role: 'user', content: 'User B prompt' }] },
      });
      const resB = await aiProxyHandler(reqB);
      expect(resB.status).toBe(200);
      const dataB = await resB.json();
      expect(dataB.candidates).toBeDefined();
    });

    it('ADV-AI-QUOTA-04: historical logs from yesterday should NOT count against today quota', async () => {
      const d1Mod = (await import('../../lib/server/d1')) as any;
      d1Mod.__inMemoryUsageLogs.length = 0;

      // Seed 200 logs from yesterday for User A
      const yesterday = new Date(Date.now() - 2 * 86400000).toISOString();
      for (let i = 0; i < 200; i++) {
        d1Mod.__inMemoryUsageLogs.push({
          id: `log-seed-old-${i}`,
          user_id: userA,
          model: 'gemini-2.5-flash',
          created_at: yesterday,
        });
      }

      // Today User A has 0 logs -> Request should succeed
      const req = makeRequest('/api/ai/proxy', {
        method: 'POST',
        cookies: { [cookieName]: tokenA },
        body: { messages: [{ role: 'user', content: 'Fresh day request' }] },
      });
      const res = await aiProxyHandler(req);
      expect(res.status).toBe(200);
    });

    it('ADV-AI-QUOTA-05: AI_DAILY_QUOTA environment override should dynamically govern enforcement threshold', async () => {
      process.env.AI_DAILY_QUOTA = '15'; // Set custom lower quota

      const d1Mod = (await import('../../lib/server/d1')) as any;
      d1Mod.__inMemoryUsageLogs.length = 0;

      const todayIso = new Date().toISOString();
      for (let i = 0; i < 15; i++) {
        d1Mod.__inMemoryUsageLogs.push({
          id: `log-seed-custom-${i}`,
          user_id: userA,
          model: 'gemini-2.5-flash',
          created_at: todayIso,
        });
      }

      // 16th request must be rejected with 429
      const req16 = makeRequest('/api/ai/proxy', {
        method: 'POST',
        cookies: { [cookieName]: tokenA },
        body: { messages: [{ role: 'user', content: 'Custom quota test' }] },
      });
      const res16 = await aiProxyHandler(req16);
      expect(res16.status).toBe(429);
      const err = await res16.json();
      expect(err.error).toContain('Daily AI usage quota exceeded');
    });
  });

  // ==========================================================================
  // MANDATE 5: CSRF Origin Guard on Share Actions
  // ==========================================================================
  describe('5. CSRF Origin Guard on Share Actions', () => {
    it('ADV-CSRF-01: POST /api/share/create with untrusted Origin header must be rejected with HTTP 403 Forbidden', async () => {
      const evilOrigins = [
        'https://evil-attacker.com',
        'http://evil-attacker.com',
        'https://app.freelanceflow.dev.attacker.net',
        'https://attacker-freelanceflow.dev',
      ];

      for (const origin of evilOrigins) {
        const req = makeRequest('/api/share/create', {
          method: 'POST',
          headers: { origin },
          cookies: { [cookieName]: tokenA },
          body: {
            data: { kind: 'quote', task: { name: 'CSRF Attack' } },
          },
        });

        const res = await createShareHandler(req);
        expect(res.status).toBe(403);
        const data = await res.json();
        expect(data.error).toContain('CSRF');
      }
    });

    it('ADV-CSRF-02: POST /api/share/create with MISSING Origin header must be rejected with HTTP 403 Forbidden', async () => {
      const req = makeRequest('/api/share/create', {
        method: 'POST',
        defaultOrigin: false, // Explicitly suppress Origin header
        cookies: { [cookieName]: tokenA },
        body: {
          data: { kind: 'quote', task: { name: 'Missing Origin Test' } },
        },
      });

      expect(req.headers.has('origin')).toBe(false);

      const res = await createShareHandler(req);
      expect(res.status).toBe(403);
      const data = await res.json();
      expect(data.error).toContain('CSRF verification failed');
    });

    it('ADV-CSRF-03: DELETE /api/share/[id] with untrusted Origin header must be rejected with HTTP 403 Forbidden', async () => {
      const shareId = crypto.randomUUID();
      __shareTestStore.shares.set(shareId, {
        id: shareId,
        user_id: userA,
        task_id: null,
        title: 'Delete Target',
        kind: 'quote',
        data: '{}',
        view_count: 0,
        expires_at: new Date(Date.now() + 86400000).toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });

      const evilReq = makeRequest(`/api/share/${shareId}`, {
        method: 'DELETE',
        headers: { origin: 'https://evil-attacker.com' },
        cookies: { [cookieName]: tokenA },
      });

      const res = await deleteShareHandler(evilReq, {
        params: Promise.resolve({ id: shareId }),
      });

      expect(res.status).toBe(403);
      const data = await res.json();
      expect(data.error).toContain('CSRF verification failed');

      // Ensure share was NOT deleted
      expect(__shareTestStore.shares.has(shareId)).toBe(true);
    });

    it('ADV-CSRF-04: DELETE /api/share/[id] with MISSING Origin header must be rejected with HTTP 403 Forbidden', async () => {
      const shareId = crypto.randomUUID();
      __shareTestStore.shares.set(shareId, {
        id: shareId,
        user_id: userA,
        task_id: null,
        title: 'Delete Target 2',
        kind: 'quote',
        data: '{}',
        view_count: 0,
        expires_at: new Date(Date.now() + 86400000).toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });

      const reqMissingOrigin = makeRequest(`/api/share/${shareId}`, {
        method: 'DELETE',
        defaultOrigin: false, // Suppress Origin header
        cookies: { [cookieName]: tokenA },
      });

      expect(reqMissingOrigin.headers.has('origin')).toBe(false);

      const res = await deleteShareHandler(reqMissingOrigin, {
        params: Promise.resolve({ id: shareId }),
      });

      expect(res.status).toBe(403);
      const data = await res.json();
      expect(data.error).toContain('CSRF verification failed');

      // Share remains safe
      expect(__shareTestStore.shares.has(shareId)).toBe(true);
    });

    it('ADV-CSRF-05: PATCH /api/share/[id] with untrusted Origin must be rejected with HTTP 403 Forbidden', async () => {
      const shareId = crypto.randomUUID();
      __shareTestStore.shares.set(shareId, {
        id: shareId,
        user_id: userA,
        task_id: null,
        title: 'Original Title',
        kind: 'quote',
        data: '{}',
        view_count: 0,
        expires_at: new Date(Date.now() + 86400000).toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });

      const patchReq = makeRequest(`/api/share/${shareId}`, {
        method: 'PATCH',
        headers: { origin: 'https://evil-attacker.com' },
        cookies: { [cookieName]: tokenA },
        body: { title: 'Hacked Title' },
      });

      const res = await patchShareHandler(patchReq, {
        params: Promise.resolve({ id: shareId }),
      });

      expect(res.status).toBe(403);
      const data = await res.json();
      expect(data.error).toContain('CSRF');

      // Title untouched
      expect(__shareTestStore.shares.get(shareId)?.title).toBe('Original Title');
    });

    it('ADV-CSRF-06: legitimate requests matching Host and Origin must succeed without CSRF rejection', async () => {
      const host = 'app.freelanceflow.dev';
      const origin = `https://${host}`;

      // 1. Create with matching origin
      const createReq = makeRequest('/api/share/create', {
        method: 'POST',
        headers: { host, origin },
        cookies: { [cookieName]: tokenA },
        body: {
          data: { kind: 'quote', task: { name: 'Legitimate Share' } },
        },
      });

      const createRes = await createShareHandler(createReq);
      expect(createRes.status).toBe(200);
      const { id: createdId } = await createRes.json();
      expect(createdId).toBeDefined();

      // 2. Delete with matching origin
      const delReq = makeRequest(`/api/share/${createdId}`, {
        method: 'DELETE',
        headers: { host, origin },
        cookies: { [cookieName]: tokenA },
      });

      const delRes = await deleteShareHandler(delReq, {
        params: Promise.resolve({ id: createdId }),
      });
      expect(delRes.status).toBe(200);
      expect(__shareTestStore.shares.has(createdId)).toBe(false);
    });
  });
});
