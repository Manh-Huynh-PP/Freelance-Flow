import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { consumeRateLimit } from '../../../../lib/server/rate-limit-d1';
import { downloadShare } from '@/lib/supabase-storage';

export const runtime = 'nodejs';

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

/**
 * Public share resolution route by query parameter ?id=... (T1-F19-05, T4-SCEN-04)
 */
export async function GET(req: NextRequest) {
  try {
    const id = req.nextUrl.searchParams.get('id');
    if (!id) {
      return NextResponse.json({ error: 'Missing share ID' }, { status: 400 });
    }

    // Rate limiting: 60 req/min per IP
    const clientIp = extractClientIp(req);
    const rateCheck = await consumeRateLimit(`share:ip:${clientIp}`, 60, 60, 60);
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { error: 'Rate limit exceeded. Please wait before retrying.' },
        {
          status: 429,
          headers: {
            'Retry-After': String(rateCheck.retryAfter || 60),
          },
        }
      );
    }

    // downloadShare performs lazy cleanup if expired
    const shareData = await downloadShare(id);

    if (!shareData) {
      return NextResponse.json({ error: 'Share link expired or not found' }, { status: 404 });
    }

    return NextResponse.json(shareData);
  } catch (error: any) {
    console.error('[Share Resolve Error]', error);
    return NextResponse.json({ error: error.message || 'Failed to resolve share' }, { status: 500 });
  }
}
