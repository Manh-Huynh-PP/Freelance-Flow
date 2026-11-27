import { NextRequest, NextResponse } from 'next/server';
import { requireSession, getSession, SessionError, SessionUser } from '../../../../lib/server/session';
import { query } from '../../../../lib/server/d1';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Default daily quota per user (can be configured via environment variable)
const DEFAULT_DAILY_QUOTA = 100;

export async function POST(req: NextRequest) {
  try {
    // 1. Authenticate Caller via Zero-Trust requireSession
    let user: SessionUser | null = null;
    try {
      user = await requireSession(req);
    } catch (authErr: any) {
      // Support valid Authorization: Bearer <token> fallback for CLI/script tooling
      const authHeader = req.headers.get('authorization');
      if (authHeader?.startsWith('Bearer ')) {
        const bearerToken = authHeader.slice(7).trim();
        if (bearerToken.length >= 32 && bearerToken !== 'session-cookie-active') {
          user = await getSession(bearerToken);
        }
      }

      if (!user) {
        const statusCode = authErr instanceof SessionError ? authErr.statusCode : 401;
        const errorMessage = authErr?.message || 'Unauthorized: Please sign in to use AI features.';
        return NextResponse.json({ error: errorMessage }, { status: statusCode });
      }
    }

    // 2. Daily Quota Check against Cloudflare D1 ai_usage_logs
    const dailyLimit = parseInt(process.env.AI_DAILY_QUOTA || String(DEFAULT_DAILY_QUOTA), 10);
    const isDevelopment = process.env.NODE_ENV === 'development';
    const bypassQuota = isDevelopment && process.env.ENFORCE_DEV_AI_QUOTA !== 'true';

    if (!bypassQuota) {
      try {
        const quotaRows = await query<{ count: number }>(
          `SELECT COUNT(*) AS count FROM ai_usage_logs 
           WHERE user_id = ? AND created_at >= date('now', 'start of day')`,
          [user.userId]
        );

        const todayUsageCount = quotaRows[0]?.count ?? 0;
        if (todayUsageCount >= dailyLimit) {
          return NextResponse.json(
            { error: 'Daily AI usage quota exceeded. Please try again tomorrow.' },
            { status: 429 }
          );
        }
      } catch (dbErr: any) {
        console.error('[AI Proxy] Quota check database error:', dbErr?.message || dbErr);
        // Fail-safe: In production continue with warning or fail closed if required
      }
    } else {
      console.log('🚧 Dev Mode: Skipping Daily AI Quota Limit check');
    }

    // 3. Parse Request Payload
    const body = await req.json();
    const { messages, model: requestedModel } = body;

    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      return NextResponse.json({ error: 'Invalid request: messages array is required' }, { status: 400 });
    }

    const apiKey = process.env.GOOGLE_GENAI_API_KEY;
    if (!apiKey) {
      return NextResponse.json({ error: 'Server API key not configured' }, { status: 500 });
    }

    // Priority Model Chain: Gemini 2.5 Flash -> 2.5 Flash Lite -> 1.5 Flash -> 2.0 Flash Exp
    const candidateModels = [
      requestedModel,
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
      'gemini-1.5-flash',
      'gemini-2.0-flash-exp',
    ].filter(Boolean) as string[];

    const uniqueModels = [...new Set(candidateModels)];
    let lastError: { status: number; message: string } | null = null;

    // 4. Execute AI Generation with Automatic Fallback
    for (const model of uniqueModels) {
      try {
        const response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contents: messages }),
          }
        );

        if (!response.ok) {
          const errorText = await response.text();
          console.error(`[AI Proxy] Model ${model} returned HTTP ${response.status}:`, errorText);

          if (response.status === 429) {
            await new Promise((resolve) => setTimeout(resolve, 2000));
          }

          if ([400, 404, 429, 500, 503].includes(response.status)) {
            lastError = { status: response.status, message: errorText };
            continue;
          }

          return new NextResponse(errorText, { status: response.status });
        }

        const data = await response.json();

        // 5. Asynchronously Log Successful Usage to Cloudflare D1
        const tokensIn = data.usageMetadata?.promptTokenCount || 0;
        const tokensOut = data.usageMetadata?.candidatesTokenCount || 0;
        const logId = crypto.randomUUID();

        query(
          `INSERT INTO ai_usage_logs (id, user_id, model, tokens_in, tokens_out, created_at)
           VALUES (?, ?, ?, ?, ?, datetime('now'))`,
          [logId, user.userId, model, tokensIn, tokensOut]
        ).catch((logErr) => {
          console.error('[AI Proxy] Failed to log AI usage to D1:', logErr?.message || logErr);
        });

        return NextResponse.json(data);
      } catch (modelErr: any) {
        console.error(`[AI Proxy] Exception with model ${model}:`, modelErr?.message || modelErr);
        lastError = { status: 500, message: modelErr?.message || 'Internal AI proxy error' };
        continue;
      }
    }

    return NextResponse.json(
      { error: `All AI models failed. Last error: ${lastError?.message || 'Unknown upstream failure'}` },
      { status: lastError?.status || 500 }
    );
  } catch (err: any) {
    console.error('[AI Proxy] Unhandled exception:', err);
    return NextResponse.json(
      { error: err?.message || 'Internal server error' },
      { status: 500 }
    );
  }
}
