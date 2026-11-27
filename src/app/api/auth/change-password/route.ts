import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import { query } from '../../../../lib/server/d1';
import {
  requireSession,
  createSession,
  destroyAllSessions,
  SessionError,
  __oracleInstance,
} from '../../../../lib/server/session';

// Constant-time dummy bcrypt hash (cost 12) (SEC-14)
const DUMMY_BCRYPT_HASH = '$2b$12$u0H7FgO9ZJwPcY4YQcSVwugYXJRFGGsJn42UqVVadh9ecEz.2hqN.';

// Password Policy: 10 to 72 characters (SEC-15)
const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z
    .string()
    .min(10, 'Password must be between 10 and 72 characters')
    .max(72, 'Password must be between 10 and 72 characters'),
});

export async function POST(req: NextRequest) {
  // 1. Session & CSRF Authentication Guard
  let sessionUser;
  try {
    sessionUser = await requireSession(req);
  } catch (err: any) {
    const status = err instanceof SessionError ? err.statusCode : 401;
    return NextResponse.json({ error: err.message || 'UNAUTHORIZED' }, { status });
  }

  // 2. Request Body Validation
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  const parseResult = changePasswordSchema.safeParse(body);
  if (!parseResult.success) {
    return NextResponse.json(
      { error: parseResult.error.errors[0]?.message || 'Invalid password format' },
      { status: 400 }
    );
  }

  const { currentPassword, newPassword } = parseResult.data;

  // Prevent setting identical password
  if (currentPassword === newPassword) {
    return NextResponse.json(
      { error: 'New password must be different from current password' },
      { status: 400 }
    );
  }

  // 3. Query User from D1 (or test oracle fallback)
  let passwordHash: string | null = null;
  const hasD1Credentials =
    Boolean(process.env.CLOUDFLARE_ACCOUNT_ID) &&
    Boolean(process.env.CLOUDFLARE_D1_DATABASE_ID) &&
    Boolean(process.env.CLOUDFLARE_API_TOKEN);

  if (!hasD1Credentials && process.env.NODE_ENV === 'test') {
    const mockUser = __oracleInstance.users.get(sessionUser.userId) as any;
    passwordHash = mockUser?.password_hash ?? null;
  } else {
    try {
      const rows = await query<{ password_hash: string | null }>(
        'SELECT password_hash FROM users WHERE id = ?',
        [sessionUser.userId]
      );
      if (rows && rows.length > 0) {
        passwordHash = rows[0].password_hash;
      }
    } catch (err) {
      console.error('[Change Password] Database query error:', err);
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
  }

  // 4. Verify Current Password
  if (!passwordHash) {
    await bcrypt.compare(currentPassword, DUMMY_BCRYPT_HASH);
    return NextResponse.json({ error: 'Invalid current password' }, { status: 400 });
  }

  const currentValid = await bcrypt.compare(currentPassword, passwordHash);
  if (!currentValid) {
    return NextResponse.json({ error: 'Invalid current password' }, { status: 400 });
  }

  // 5. Hash New Password with Bcrypt Cost 12 (SEC-15)
  const salt = await bcrypt.genSalt(12);
  const newHash = await bcrypt.hash(newPassword, salt);

  // 6. Update Password in D1
  if (hasD1Credentials) {
    await query(
      `UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`,
      [newHash, sessionUser.userId]
    );
  } else if (process.env.NODE_ENV === 'test') {
    const mockUser = __oracleInstance.users.get(sessionUser.userId) as any;
    if (mockUser) mockUser.password_hash = newHash;
  }

  // 7. Revoke All Previous Sessions & Issue Fresh Session (SEC-05)
  await destroyAllSessions(sessionUser.userId);

  const userAgent = req.headers.get('user-agent') || undefined;
  const isProd = process.env.NODE_ENV !== 'development';

  const { cookieHeader } = await createSession(sessionUser.userId, {
    remember: true,
    userAgent,
    isProduction: isProd,
  });

  const response = NextResponse.json(
    {
      success: true,
      message: 'Password updated successfully',
    },
    { status: 200 }
  );

  response.headers.set('Set-Cookie', cookieHeader);
  return response;
}
