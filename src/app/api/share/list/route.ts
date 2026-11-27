import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { requireSession, SessionError } from '../../../../lib/server/session';
import { listShares } from '@/lib/supabase-storage';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  try {
    const user = await requireSession(req);
    const items = await listShares(user.userId);

    return NextResponse.json({ ok: true, items });
  } catch (error: any) {
    if (error instanceof SessionError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('[Share List Error]', error);
    return NextResponse.json({ error: error.message || 'Failed to list shares' }, { status: 500 });
  }
}
