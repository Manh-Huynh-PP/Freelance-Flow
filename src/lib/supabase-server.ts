import 'server-only';
import { cookies, headers } from 'next/headers';
import { getSession, getSessionCookieName } from './server/session';

export interface ServerUser {
  id: string;
  email: string;
  displayName: string | null;
  avatarUrl?: string | null;
  user_metadata?: {
    name: string | null;
    avatar_url?: string | null;
    [key: string]: any;
  };
}

export interface ServerSession {
  user: ServerUser;
  access_token: string;
}

/**
 * Extracts session token from Authorization header or HttpOnly cookie.
 */
export async function getAccessToken(): Promise<string | null> {
  try {
    const headersList = await headers();
    const authHeader = headersList.get('authorization');
    if (authHeader?.startsWith('Bearer ')) {
      return authHeader.slice(7);
    }
  } catch {
    // headers() might not be available
  }

  try {
    const cookieStore = await cookies();
    const primaryName = getSessionCookieName();
    const cookieToken = cookieStore.get(primaryName)?.value || cookieStore.get('ff_session')?.value;
    if (cookieToken) {
      return cookieToken;
    }
  } catch {
    // cookies() might not be available
  }

  return null;
}

export const getAccessTokenFromHeader = getAccessToken;

/**
 * Retrieves authenticated session from Cloudflare D1.
 * SEC-06: Insecure admin-local-mode cookie backdoor has been completely removed.
 */
export async function getServerSession(): Promise<ServerSession | null> {
  const token = await getAccessToken();
  if (!token) {
    return null;
  }

  const sessionUser = await getSession(token);
  if (!sessionUser) {
    return null;
  }

  return {
    user: {
      id: sessionUser.userId,
      email: sessionUser.email,
      displayName: sessionUser.displayName,
      avatarUrl: sessionUser.avatarUrl,
      user_metadata: {
        name: sessionUser.displayName,
        avatar_url: sessionUser.avatarUrl,
      },
    },
    access_token: token,
  };
}

/**
 * Retrieves authenticated user from Cloudflare D1.
 */
export async function getServerUser(): Promise<ServerUser | null> {
  const session = await getServerSession();
  return session?.user || null;
}
