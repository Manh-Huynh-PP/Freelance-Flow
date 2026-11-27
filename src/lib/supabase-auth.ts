'use client';

/**
 * ==============================================================================
 * Freelance-flow Client Auth Adapter (Zero-Trust D1 / API-backed)
 * ==============================================================================
 * Drop-in replacement for @supabase/ssr and @supabase/supabase-js auth.
 * Communicates with /api/auth/* endpoints via HttpOnly cookies (credentials: include).
 * Cross-tab state synchronization handled via BroadcastChannel('ff-auth').
 * Completely eliminates runtime @supabase/* imports from the client bundle.
 * ==============================================================================
 */

export interface User {
  id: string;
  email: string;
  displayName?: string | null;
  avatarUrl?: string | null;
  user_metadata?: {
    name?: string | null;
    avatar_url?: string | null;
    [key: string]: any;
  };
  created_at?: string;
}

export interface Session {
  access_token: string;
  user: User;
  expires_at?: number;
}

export type AuthChangeEvent = 'SIGNED_IN' | 'SIGNED_OUT' | 'TOKEN_REFRESHED' | 'USER_UPDATED';

type AuthListener = (event: AuthChangeEvent, session: Session | null) => void;

// In-memory cache & listeners
let currentSession: Session | null = null;
const authListeners = new Set<AuthListener>();

// Cross-tab synchronization via BroadcastChannel
let authChannel: BroadcastChannel | null = null;
if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
  authChannel = new BroadcastChannel('ff-auth');
  authChannel.onmessage = (event) => {
    if (event.data?.type === 'AUTH_STATE_CHANGE') {
      const { eventName, session } = event.data;
      currentSession = session;
      for (const listener of authListeners) {
        try {
          listener(eventName, session);
        } catch (err) {
          console.error('[ff-auth] listener error:', err);
        }
      }
    }
  };
}

function notifyAuthListeners(event: AuthChangeEvent, session: Session | null) {
  currentSession = session;
  for (const listener of authListeners) {
    try {
      listener(event, session);
    } catch (err) {
      console.error('[ff-auth] listener error:', err);
    }
  }
  if (authChannel) {
    try {
      authChannel.postMessage({ type: 'AUTH_STATE_CHANGE', eventName: event, session });
    } catch (err) {
      console.warn('[ff-auth] Failed to post message to channel:', err);
    }
  }
}

// Retained export for backward compatibility with supabase-data-service.ts (until M3)
export function getSupabaseClient(): any {
  return {
    auth,
    from: () => {
      throw new Error('Supabase client decommissioned. All operations must use Zero-Trust API routes.');
    },
  };
}

export const auth = {
  /**
   * Sign in with email and password
   */
  async signIn(email: string, password: string, remember?: boolean) {
    try {
      const shouldRemember =
        remember !== undefined
          ? remember
          : typeof window !== 'undefined' && localStorage.getItem('remember-me') === 'true';

      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ email, password, remember: shouldRemember }),
      });

      const data = await res.json();
      if (!res.ok) {
        return { data: { user: null, session: null }, error: new Error(data.error || 'Failed to sign in') };
      }

      const sessionUser: User = {
        id: data.user.id,
        email: data.user.email,
        displayName: data.user.name || data.user.displayName || null,
        avatarUrl: data.user.avatar_url || data.user.avatarUrl || null,
        user_metadata: {
          name: data.user.name || data.user.displayName,
          avatar_url: data.user.avatar_url || data.user.avatarUrl,
        },
      };

      const session: Session = {
        access_token: 'session-cookie-active',
        user: sessionUser,
      };

      notifyAuthListeners('SIGNED_IN', session);
      return { data: { user: sessionUser, session }, error: null };
    } catch (err: any) {
      return { data: { user: null, session: null }, error: new Error(err.message || 'Network error') };
    }
  },

  /**
   * Sign up (disabled in single-user/zero-trust environment)
   */
  async signUp(email: string, password: string, metadata?: { name?: string }) {
    return {
      data: { user: null, session: null },
      error: new Error('New account registration is currently disabled. Please contact the administrator.'),
    };
  },

  /**
   * Sign out
   */
  async signOut() {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
      });
    } catch (err) {
      console.warn('Sign out request failed:', err);
    } finally {
      notifyAuthListeners('SIGNED_OUT', null);
      if (typeof window !== 'undefined') {
        localStorage.removeItem('remember-me');
      }
    }
    return { error: null };
  },

  /**
   * Get current session (synchronizes with /api/auth/me)
   */
  async getSession(): Promise<{ data: Session | null; error: Error | null }> {
    try {
      const res = await fetch('/api/auth/me', {
        method: 'GET',
        credentials: 'include',
        headers: { Accept: 'application/json' },
      });

      if (!res.ok) {
        currentSession = null;
        return { data: null, error: null };
      }

      const data = await res.json();
      if (!data?.user) {
        currentSession = null;
        return { data: null, error: null };
      }

      const sessionUser: User = {
        id: data.user.id,
        email: data.user.email,
        displayName: data.user.name || data.user.displayName || null,
        avatarUrl: data.user.avatar_url || data.user.avatarUrl || null,
        user_metadata: {
          name: data.user.name || data.user.displayName,
          avatar_url: data.user.avatar_url || data.user.avatarUrl,
        },
      };

      const session: Session = {
        access_token: data.session?.access_token || 'session-cookie-active',
        user: sessionUser,
      };

      currentSession = session;
      return { data: session, error: null };
    } catch (err: any) {
      return { data: currentSession, error: null };
    }
  },

  /**
   * Get current user
   */
  async getUser(): Promise<{ data: User | null; error: Error | null }> {
    const { data: session, error } = await this.getSession();
    return { data: session?.user || null, error };
  },

  /**
   * Listen to auth state changes
   */
  onAuthStateChange(callback: (event: string, session: Session | null) => void) {
    authListeners.add(callback as AuthListener);
    return {
      data: {
        subscription: {
          unsubscribe: () => {
            authListeners.delete(callback as AuthListener);
          },
        },
      },
    };
  },

  /**
   * Reset password request
   */
  async resetPassword(email: string) {
    // SEC-04: D1 has no email transport; administrative reset via CLI
    return { data: {}, error: null };
  },

  /**
   * Update password for authenticated user
   */
  async updatePassword(newPassword: string, currentPassword?: string) {
    try {
      const res = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ newPassword, currentPassword }),
      });

      const data = await res.json();
      if (!res.ok) {
        return { data: null, error: new Error(data.error || 'Failed to update password') };
      }

      return { data: { success: true }, error: null };
    } catch (err: any) {
      return { data: null, error: new Error(err.message || 'Network error') };
    }
  },

  /**
   * Exchange code for session stub
   */
  async exchangeCodeForSession(code: string) {
    return this.getSession();
  },
};

/**
 * Setup session cleanup for non-remember-me logins
 */
export function setupSessionCleanup() {
  if (typeof window === 'undefined') return;

  const rememberMe = localStorage.getItem('remember-me') === 'true';
  if (!rememberMe) {
    window.addEventListener('beforeunload', async () => {
      await auth.signOut();
    });
  }
}

/**
 * Authenticated fetch: automatically sends credentials: 'include' (HttpOnly cookies)
 * and attaches Authorization header only when a real non-sentinel bearer token exists.
 */
export async function authFetch(url: string, options: RequestInit = {}): Promise<Response> {
  const headers = new Headers(options.headers);

  if (currentSession?.access_token && currentSession.access_token !== 'session-cookie-active') {
    headers.set('Authorization', `Bearer ${currentSession.access_token}`);
  }

  return fetch(url, {
    ...options,
    credentials: options.credentials || 'include',
    headers,
  });
}
