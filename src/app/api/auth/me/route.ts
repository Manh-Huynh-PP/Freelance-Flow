import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { requireSession, SessionError } from '../../../../lib/server/session';

export async function GET(req: NextRequest) {
  try {
    const sessionUser = await requireSession(req);

    return NextResponse.json(
      {
        user: {
          id: sessionUser.userId,
          email: sessionUser.email,
          displayName: sessionUser.displayName ?? null,
          avatarUrl: sessionUser.avatarUrl ?? null,
        },
      },
      { status: 200 }
    );
  } catch (err: any) {
    const status = err instanceof SessionError ? err.statusCode : 401;
    return NextResponse.json(
      { error: err.message || 'UNAUTHORIZED' },
      { status }
    );
  }
}
