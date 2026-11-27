/**
 * Cloudflare Worker D1 Gateway for Freelance Flow
 * Provides permanent, database-scoped, atomic access to freelance-flow-db
 * via native D1 bindings (env.DB.prepare & env.DB.batch).
 */

function timingSafeCompare(a, b) {
  const enc = new TextEncoder();
  const bufA = enc.encode(a);
  const bufB = enc.encode(b);
  if (bufA.byteLength !== bufB.byteLength) return false;
  return crypto.subtle.timingSafeEqual(bufA, bufB);
}

function sanitizeParams(params) {
  if (!Array.isArray(params)) return [];
  return params.map(p => {
    if (p === undefined || p === null) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    if (p instanceof Date) return p.toISOString();
    if (typeof p === 'object') return JSON.stringify(p);
    return p;
  });
}

export default {
  async fetch(request, env) {
    if (request.method !== 'POST') {
      return Response.json(
        { success: false, errors: [{ code: 405, message: 'Method not allowed' }], messages: [], result: [] },
        { status: 405 }
      );
    }

    const expectedToken = env.API_TOKEN;
    if (!expectedToken) {
      return Response.json(
        { success: false, errors: [{ code: 500, message: 'Gateway API_TOKEN not configured' }], messages: [], result: [] },
        { status: 500 }
      );
    }

    const authHeader = request.headers.get('Authorization') || '';
    const providedToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

    if (!providedToken || !timingSafeCompare(providedToken, expectedToken)) {
      return Response.json(
        { success: false, errors: [{ code: 10000, message: 'Authentication error' }], messages: [], result: [] },
        { status: 401 }
      );
    }

    try {
      const body = await request.json();

      // 1. Atomic multi-statement batch execution via native D1 binding
      if (Array.isArray(body.batch)) {
        if (body.batch.length === 0) {
          return Response.json({ success: true, errors: [], messages: [], result: [] });
        }
        const prepared = body.batch.map(stmt => {
          const s = env.DB.prepare(stmt.sql);
          const cleanParams = sanitizeParams(stmt.params);
          return cleanParams.length > 0 ? s.bind(...cleanParams) : s;
        });
        const results = await env.DB.batch(prepared);
        return Response.json({
          success: true,
          errors: [],
          messages: [],
          result: results.map(r => ({
            success: r.success !== false,
            meta: r.meta || {},
            results: r.results || [],
          })),
        });
      }

      // 2. Single parameterized SQL execution
      if (typeof body.sql === 'string') {
        const stmt = env.DB.prepare(body.sql);
        const cleanParams = sanitizeParams(body.params);
        const bound = cleanParams.length > 0 ? stmt.bind(...cleanParams) : stmt;
        const r = await bound.all();
        return Response.json({
          success: true,
          errors: [],
          messages: [],
          result: [
            {
              success: r.success !== false,
              meta: r.meta || {},
              results: r.results || [],
            },
          ],
        });
      }

      return Response.json(
        { success: false, errors: [{ code: 400, message: 'Invalid query payload' }], messages: [], result: [] },
        { status: 400 }
      );
    } catch (err) {
      return Response.json(
        {
          success: false,
          errors: [{ code: 7500, message: err?.message || 'D1 execution failed' }],
          messages: [],
          result: [],
        },
        { status: 400 }
      );
    }
  },
};
