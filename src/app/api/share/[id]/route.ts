import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { requireSession, SessionError } from '../../../../lib/server/session';
import { consumeRateLimit } from '../../../../lib/server/rate-limit-d1';
import { downloadShare, deleteShare, updateShare } from '@/lib/supabase-storage';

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
 * Public route to resolve share data by ID (Feature 19, T1-F19-05, T4-SCEN-04)
 * Rate limited to 60 req/min per IP.
 * Triggers lazy cleanup of expired share links.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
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

/**
 * Authenticated deletion of a share link
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireSession(req);
    const { id } = await params;

    const success = await deleteShare(user.userId, id);
    if (!success) {
      return NextResponse.json({ error: 'Failed to delete share' }, { status: 500 });
    }

    return NextResponse.json({ ok: true });
  } catch (error: any) {
    if (error instanceof SessionError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('[Share Delete Error]', error);
    return NextResponse.json({ error: error.message || 'Failed to delete share' }, { status: 500 });
  }
}

/**
 * Authenticated update of share metadata
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireSession(req);
    const { id } = await params;
    const body = await req.json();

    const updated = await updateShare(user.userId, id, body);
    if (!updated) {
      return NextResponse.json({ error: 'Share not found or unauthorized' }, { status: 404 });
    }

    return NextResponse.json({ ok: true, item: updated });
  } catch (error: any) {
    if (error instanceof SessionError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('[Share Update Error]', error);
    return NextResponse.json({ error: error.message || 'Failed to update share' }, { status: 500 });
  }
}
