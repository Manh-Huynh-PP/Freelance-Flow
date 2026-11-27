import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { requireSession, SessionError } from '../../../../lib/server/session';
import { uploadShare, generateShareId, ShareBlob, ShareRecord } from '@/lib/supabase-storage';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  try {
    // 1. Enforce authenticated session and CSRF Origin check (SEC-09)
    const user = await requireSession(req);
    const userId = user.userId;

    // 2. Validate payload
    const body = await req.json();
    const { data, taskId, existingShareId } = body || {};

    if (!data || !data.kind) {
      return NextResponse.json({ error: 'Invalid share data: missing payload or kind' }, { status: 400 });
    }

    // 3. Assign or reuse share ID
    const shareId = existingShareId || generateShareId();
    const shareBlob: ShareBlob = {
      kind: data.kind,
      schemaVersion: data.schemaVersion || 1,
      data: data,
    };

    // 4. Derive title from snapshot
    let title = '';
    if (data.kind === 'quote' && data.task?.name) {
      title = data.task.name;
    } else if (data.kind === 'timeline' && data.task?.name) {
      title = data.task.name;
    } else if (data.kind === 'combined') {
      title = data.timeline?.task?.name || data.quote?.task?.name || '';
    }

    const record: ShareRecord = {
      id: shareId,
      userId,
      title,
      kind: data.kind,
      createdAt: new Date().toISOString(),
      expiresAt: null,
      viewCount: 0,
      taskId: taskId || null,
    };

    const { url } = await uploadShare(userId, shareId, shareBlob, record);

    return NextResponse.json({ ok: true, id: shareId, url });
  } catch (error: any) {
    if (error instanceof SessionError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('[Share Create Error]', error);
    return NextResponse.json({ error: error.message || 'Failed to create share' }, { status: 500 });
  }
}
