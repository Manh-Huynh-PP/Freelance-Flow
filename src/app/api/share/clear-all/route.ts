import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { requireSession, SessionError } from '../../../../lib/server/session';
import { deleteAllShares } from '@/lib/supabase-storage';

export const runtime = 'nodejs';

export async function DELETE(req: NextRequest) {
  try {
    const user = await requireSession(req);
    const success = await deleteAllShares(user.userId);

    if (success) {
      return NextResponse.json({ ok: true });
    } else {
      return NextResponse.json({ error: 'Failed to delete shares' }, { status: 500 });
    }
  } catch (error: any) {
    if (error instanceof SessionError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('[Share Clear Error]', error);
    return NextResponse.json({ error: error.message || 'Failed to clear shares' }, { status: 500 });
  }
}
