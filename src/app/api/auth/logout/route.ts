import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import {
  extractSessionToken,
  destroySession,
  createClearSessionCookieHeader,
  validateOrigin,
} from '../../../../lib/server/session';

export async function POST(req: NextRequest) {
  // 1. CSRF Origin Verification (SEC-09)
  if (!validateOrigin(req)) {
    return NextResponse.json({ error: 'CSRF verification failed' }, { status: 403 });
  }

  // 2. Extract and Revoke Session Token (Idempotent, SEC-05)
  const token = extractSessionToken(req);
  if (token) {
    try {
      await destroySession(token);
    } catch (err) {
      console.error('[Auth Logout] Error destroying session:', err);
    }
  }

  // 3. Clear Cookie Header (Max-Age=0, Expires past)
  const isProd = process.env.NODE_ENV !== 'development';
  const clearCookieHeader = createClearSessionCookieHeader(isProd);

  const response = NextResponse.json({ success: true }, { status: 200 });
  response.headers.set('Set-Cookie', clearCookieHeader);
  return response;
}
