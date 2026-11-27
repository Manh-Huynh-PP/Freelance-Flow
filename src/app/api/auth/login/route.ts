import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import { query } from '../../../../lib/server/d1';
import { consumeRateLimit, resetRateLimit } from '../../../../lib/server/rate-limit-d1';
import {
  createSession,
  validateOrigin,
  validateContentType,
  __oracleInstance,
} from '../../../../lib/server/session';

// Constant-time dummy bcrypt hash (cost 12) to mitigate timing attacks (SEC-14)
const DUMMY_BCRYPT_HASH = '$2b$12$u0H7FgO9ZJwPcY4YQcSVwugYXJRFGGsJn42UqVVadh9ecEz.2hqN.';

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  remember: z.boolean().optional(),
});

interface UserRecord {
  id: string;
  email: string;
  password_hash: string | null;
  display_name: string | null;
  avatar_url: string | null;
  disabled: number;
}

function extractClientIp(req: NextRequest | Request): string {
  const cfIp = req.headers.get('cf-connecting-ip');
  if (cfIp) return cfIp.trim();

  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0].trim();
    if (first) return first;
  }

  const realIp = req.headers.get('x-real-ip');
  if (realIp) return realIp.trim();

  return '127.0.0.1';
}

export async function POST(req: NextRequest) {
  // 1. CSRF Origin Verification (SEC-09)
  if (!validateOrigin(req)) {
    return NextResponse.json({ error: 'CSRF verification failed' }, { status: 403 });
  }

  // 2. Content-Type Check
  if (!validateContentType(req)) {
    return NextResponse.json(
      { error: 'Invalid Content-Type: expected application/json' },
      { status: 415 }
    );
  }

  // 3. IP Rate Limiting: 20 attempts per 15 minutes, 15m lockout (SEC-01)
  const clientIp = extractClientIp(req);
  const ipKey = `auth:ip:${clientIp}`;
  const ipLimit = await consumeRateLimit(ipKey, 20, 900, 900);
  if (!ipLimit.allowed) {
    return NextResponse.json(
      { error: 'Too many requests from this IP. Please try again later.' },
      {
        status: 429,
        headers: { 'Retry-After': String(ipLimit.retryAfter ?? 900) },
      }
    );
  }

  // 4. Request Body Parsing & Validation
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  const parseResult = loginSchema.safeParse(body);
  if (!parseResult.success) {
    return NextResponse.json(
      { error: 'Invalid credentials format', details: parseResult.error.format() },
      { status: 400 }
    );
  }

  const { email, password, remember = true } = parseResult.data;
  const normalizedEmail = email.trim().toLowerCase();

  // 5. Email Rate Limiting: 5 attempts per 15 minutes, 15m lockout (SEC-01)
  const emailKey = `auth:email:${normalizedEmail}`;
  const emailLimit = await consumeRateLimit(emailKey, 5, 900, 900);
  if (!emailLimit.allowed) {
    return NextResponse.json(
      { error: 'Account temporarily locked due to too many failed attempts. Try again later.' },
      {
        status: 429,
        headers: { 'Retry-After': String(emailLimit.retryAfter ?? 900) },
      }
    );
  }

  // 6. User Lookup from D1 (or test oracle fallback)
  let user: UserRecord | null = null;
  const hasD1Credentials =
    Boolean(process.env.CLOUDFLARE_ACCOUNT_ID) &&
    Boolean(process.env.CLOUDFLARE_D1_DATABASE_ID) &&
    Boolean(process.env.CLOUDFLARE_API_TOKEN);

  if (!hasD1Credentials && process.env.NODE_ENV === 'test') {
    const mockUsers = (__oracleInstance?.users as Map<string, any>) || new Map();
    for (const u of mockUsers.values()) {
      if (u.email && u.email.toLowerCase() === normalizedEmail) {
        user = {
          id: u.id,
          email: u.email,
          password_hash: u.password_hash ?? null,
          display_name: u.displayName ?? u.display_name ?? null,
          avatar_url: u.avatarUrl ?? u.avatar_url ?? null,
          disabled: u.disabled ?? 0,
        };
        break;
      }
    }
  } else {
    try {
      const rows = await query<UserRecord>(
        'SELECT id, email, password_hash, display_name, avatar_url, disabled FROM users WHERE email = ? COLLATE NOCASE',
        [normalizedEmail]
      );
      if (rows && rows.length > 0) {
        user = rows[0];
      }
    } catch (err) {
      console.error('[Auth Login] D1 user query failure:', err);
      return NextResponse.json({ error: 'Internal database error' }, { status: 500 });
    }
  }

  // 7. Timing Attack Mitigation for Nonexistent User (SEC-14)
  if (!user) {
    await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
    return NextResponse.json({ error: 'Invalid email or password' }, { status: 401 });
  }

  // 8. Account Disabled Check
  if (user.disabled === 1) {
    await bcrypt.compare(password, user.password_hash || DUMMY_BCRYPT_HASH);
    return NextResponse.json(
      { error: 'Account is disabled. Please contact support.' },
      { status: 403 }
    );
  }

  // 9. Password Verification & Seamless Auth Bridge (SEC-11)
  if (user.password_hash === null) {
    // Seamless Auth Bridge: Verify against Supabase once
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    if (!supabaseUrl || !supabaseAnonKey) {
      await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
      return NextResponse.json({ error: 'Invalid email or password' }, { status: 401 });
    }

    try {
      const { createClient } = await import('@supabase/supabase-js');
      const supabase = createClient(supabaseUrl, supabaseAnonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      const { data: sbData, error: sbError } = await supabase.auth.signInWithPassword({
        email: normalizedEmail,
        password,
      });

      if (sbError || !sbData?.user) {
        await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
        return NextResponse.json({ error: 'Invalid email or password' }, { status: 401 });
      }

      // SEC-11: UUID MUST match D1 user ID exactly
      if (sbData.user.id !== user.id) {
        return NextResponse.json(
          { error: 'Authentication bridge verification failed: UUID mismatch' },
          { status: 401 }
        );
      }

      // Hash with bcrypt cost 12 and update D1
      const salt = await bcrypt.genSalt(12);
      const newHash = await bcrypt.hash(password, salt);

      if (hasD1Credentials) {
        await query(
          `UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`,
          [newHash, user.id]
        );
      } else if (process.env.NODE_ENV === 'test') {
        const mockUser = __oracleInstance.users.get(user.id) as any;
        if (mockUser) mockUser.password_hash = newHash;
      }
    } catch (err) {
      console.error('[Auth Bridge] Verification exception:', err);
      await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
      return NextResponse.json({ error: 'Invalid email or password' }, { status: 401 });
    }
  } else {
    // Standard bcrypt verification
    const passwordValid = await bcrypt.compare(password, user.password_hash);
    if (!passwordValid) {
      return NextResponse.json({ error: 'Invalid email or password' }, { status: 401 });
    }
  }

  // 10. Reset Rate Limit on Success
  await resetRateLimit(emailKey);

  // 11. Create Session & Issue Secure Cookie (SEC-05, SEC-06)
  const userAgent = req.headers.get('user-agent') || undefined;
  const isProd = process.env.NODE_ENV !== 'development';

  const { cookieHeader } = await createSession(user.id, {
    remember,
    userAgent,
    isProduction: isProd,
  });

  const response = NextResponse.json(
    {
      user: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        avatarUrl: user.avatar_url,
      },
    },
    { status: 200 }
  );

  response.headers.set('Set-Cookie', cookieHeader);
  return response;
}
