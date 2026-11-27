import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST as aiProxyHandler } from '../../app/api/ai/proxy/route';
import { __oracleInstance as sessionOracle, createSession, getSessionCookieName } from '../../lib/server/session';
import { query } from '../../lib/server/d1';

// Mock D1 query for offline quota tracking test
vi.mock('../../lib/server/d1', () => {
  const inMemoryUsageLogs: Array<{ user_id: string; created_at: string; model: string; tokens_in?: number; tokens_out?: number }> = [];
  return {
    query: vi.fn(async (sql: string, params: any[] = []) => {
      // Mock daily quota count query
      if (sql.includes('COUNT(*) AS count FROM ai_usage_logs')) {
        const userId = params[0];
        const count = inMemoryUsageLogs.filter((l) => l.user_id === userId).length;
        return [{ count }];
      }
      // Mock insert log query
      if (sql.includes('INSERT INTO ai_usage_logs')) {
        const [, userId, model, tokensIn, tokensOut] = params;
        inMemoryUsageLogs.push({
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

function makeAiRequest(
  options: {
    method?: string;
    body?: any;
    headers?: Record<string, string>;
    cookies?: Record<string, string>;
  } = {}
): NextRequest {
  const headers = new Headers(options.headers || {});
  const host = headers.get('host') || 'app.freelanceflow.dev';
  headers.set('host', host);

  if (!headers.has('origin')) {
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

  return new NextRequest('https://app.freelanceflow.dev/api/ai/proxy', {
    method: options.method || 'POST',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

describe('AI Proxy D1 Quota Tracking Suite (src/tests/server/ai-proxy-d1.test.ts)', () => {
  const cookieName = getSessionCookieName();
  let validToken: string;
  const testUserId = 'usr-ai-test-9999';

  beforeAll(async () => {
    process.env.GOOGLE_GENAI_API_KEY = 'mock-google-key-for-test';
    sessionOracle.registerUser({
      id: testUserId,
      email: 'ai.tester@example.com',
      disabled: 0,
    });
  });

  beforeEach(async () => {
    sessionOracle.sessions.clear();
    const session = await createSession(testUserId);
    validToken = session.token;
  });

  it('TC-AI-01: should reject requests failing CSRF Origin verification (SEC-09)', async () => {
    const req = makeAiRequest({
      headers: { origin: 'https://malicious-attacker.com' },
      body: { messages: [{ role: 'user', content: 'Hello' }] },
      cookies: { [cookieName]: validToken },
    });

    const res = await aiProxyHandler(req);
    expect(res.status).toBe(403);
    const data = await res.json();
    expect(data.error).toContain('CSRF');
  });

  it('TC-AI-02: should reject non-application/json media types with HTTP 415', async () => {
    const req = makeAiRequest({
      headers: { 'content-type': 'text/plain' },
      body: 'Raw text message',
      cookies: { [cookieName]: validToken },
    });

    const res = await aiProxyHandler(req);
    expect(res.status).toBe(415);
  });

  it('TC-AI-03: should reject unauthenticated callers without valid session cookie', async () => {
    const req = makeAiRequest({
      body: { messages: [{ role: 'user', content: 'Hello' }] },
    });

    const res = await aiProxyHandler(req);
    expect(res.status).toBe(401);
    const data = await res.json();
    expect(data.error).toBeDefined();
  });

  it('TC-AI-04: should enforce daily quota limit and return HTTP 429 when exceeded', async () => {
    process.env.AI_DAILY_QUOTA = '2'; // Set low quota for testing

    const d1Mod = (await import('../../lib/server/d1')) as any;
    d1Mod.__inMemoryUsageLogs.length = 0;
    // Pre-populate 2 usage logs
    d1Mod.__inMemoryUsageLogs.push(
      { user_id: testUserId, model: 'gemini-2.5-flash', created_at: new Date().toISOString() },
      { user_id: testUserId, model: 'gemini-2.5-flash', created_at: new Date().toISOString() }
    );

    const req = makeAiRequest({
      cookies: { [cookieName]: validToken },
      body: { messages: [{ role: 'user', parts: [{ text: 'Exceed test' }] }] },
    });

    const res = await aiProxyHandler(req);
    expect(res.status).toBe(429);
    const data = await res.json();
    expect(data.error).toBe('Daily AI usage quota exceeded. Please try again tomorrow.');
  });
});
