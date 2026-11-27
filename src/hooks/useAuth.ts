'use client';

import { useState, useEffect } from 'react';
import { auth, User, Session } from '@/lib/supabase-auth';
import { useRouter } from 'next/navigation';

export type { User, Session };

interface AuthState {
  user: User | null;
  session: Session | null;
  loading: boolean;
}

export function useAuth() {
  const [authState, setAuthState] = useState<AuthState>({
    user: null,
    session: null,
    loading: true,
  });
  const router = useRouter();

  useEffect(() => {
    let isMounted = true;

    // Retrieve initial session from /api/auth/me
    auth.getSession().then(({ data: session, error }) => {
      if (!isMounted) return;
      if (error) {
        console.error('Error getting session:', error);
      }
      setAuthState({
        user: session?.user ?? null,
        session: session ?? null,
        loading: false,
      });
    }).catch(() => {
      if (isMounted) {
        setAuthState({ user: null, session: null, loading: false });
      }
    });

    // Listen for auth state changes (including cross-tab events via BroadcastChannel)
    const { data: authListener } = auth.onAuthStateChange(async (event, session) => {
      if (!isMounted) return;

      setAuthState(prev => ({
        ...prev,
        user: session?.user ?? null,
        session: session ?? null,
        loading: false,
      }));

      // Redirect to login on sign out
      if (event === 'SIGNED_OUT') {
        router.push('/auth/login');
      }
    });

    return () => {
      isMounted = false;
      authListener?.subscription.unsubscribe();
    };
  }, [router]);

  const signIn = async (email: string, password: string, remember?: boolean) => {
    setAuthState(prev => ({ ...prev, loading: true }));
    const result = await auth.signIn(email, password, remember);
    setAuthState(prev => ({ ...prev, loading: false }));
    return result;
  };

  const signUp = async (email: string, password: string, name?: string) => {
    setAuthState(prev => ({ ...prev, loading: true }));
    const result = await auth.signUp(email, password, { name });
    setAuthState(prev => ({ ...prev, loading: false }));
    return result;
  };

  const signOut = async () => {
    setAuthState(prev => ({ ...prev, loading: true }));
    const result = await auth.signOut();
    setAuthState(prev => ({ ...prev, loading: false }));
    return result;
  };

  const resetPassword = async (email: string) => {
    return await auth.resetPassword(email);
  };

  const updatePassword = async (newPassword: string, currentPassword?: string) => {
    return await auth.updatePassword(newPassword, currentPassword);
  };

  return {
    ...authState,
    signIn,
    signUp,
    signOut,
    resetPassword,
    updatePassword,
    isAuthenticated: !!authState.session,
  };
}

/**
 * Hook for protecting client components & pages
 */
export function useRequireAuth(redirectUrl = '/auth/login') {
  const { isAuthenticated, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!loading && !isAuthenticated) {
      router.push(redirectUrl);
    }
  }, [isAuthenticated, loading, router, redirectUrl]);

  return { isAuthenticated, loading };
}
