import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { requireSession, SessionError } from '../../../../lib/server/session';
import { findShareByTaskId } from '@/lib/supabase-storage';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  try {
    const user = await requireSession(req);

    const taskId = req.nextUrl.searchParams.get('taskId');
    if (!taskId) {
      return NextResponse.json({ error: 'taskId is required' }, { status: 400 });
    }

    const existingShare = await findShareByTaskId(user.userId, taskId);

    return NextResponse.json({ ok: true, existingShare: existingShare || null });
  } catch (error: any) {
    if (error instanceof SessionError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('[Share Check Task Error]', error);
    return NextResponse.json({ error: error.message || 'Failed to check share' }, { status: 500 });
  }
}
