import type { Session, User } from '@supabase/supabase-js';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { getSupabaseClient, supabaseEnvStatus } from '@/core/supabase-client';

export type AuthStatus = 'loading' | 'unauthenticated' | 'unauthorized' | 'authenticated';

export interface AuthContextValue {
  readonly status: AuthStatus;
  readonly user: User | null;
  readonly error: string | null;
  readonly signInWithGoogle: () => Promise<void>;
  readonly signOut: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuthProviderState(): AuthContextValue {
  const [status, setStatus] = useState<AuthStatus>(
    supabaseEnvStatus.isConfigured ? 'loading' : 'unauthenticated',
  );
  const [user, setUser] = useState<User | null>(null);
  const [error, setError] = useState<string | null>(null);
  const checkSequenceRef = useRef(0);

  const verifySession = useCallback(async (session: Session | null): Promise<void> => {
    const seq = ++checkSequenceRef.current;

    if (!session) {
      setUser(null);
      setError(null);
      setStatus('unauthenticated');
      return;
    }

    setUser(session.user);
    setError(null);

    const supabase = getSupabaseClient();
    const { data, error: rpcError } = await supabase.rpc('is_owner');

    if (seq !== checkSequenceRef.current) {
      return;
    }

    if (rpcError) {
      setError(rpcError.message);
      setStatus('unauthorized');
      return;
    }

    if (data === true) {
      setStatus('authenticated');
      return;
    }

    setStatus('unauthorized');
  }, []);

  useEffect(() => {
    if (!supabaseEnvStatus.isConfigured) {
      return;
    }

    const supabase = getSupabaseClient();

    void supabase.auth
      .getSession()
      .then(({ data, error: sessionError }) => {
        if (sessionError) {
          setError(sessionError.message);
          setStatus('unauthenticated');
          return;
        }
        return verifySession(data.session);
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Unable to verify session');
        setStatus('unauthenticated');
      });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      void verifySession(nextSession);
    });

    return () => {
      subscription.unsubscribe();
    };
  }, [verifySession]);

  const signInWithGoogle = useCallback(async (): Promise<void> => {
    setError(null);
    const supabase = getSupabaseClient();
    const { error: signInError } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.origin,
      },
    });

    if (signInError) {
      setError(signInError.message);
    }
  }, []);

  const signOut = useCallback(async (): Promise<void> => {
    setError(null);
    const supabase = getSupabaseClient();
    const { error: signOutError } = await supabase.auth.signOut();

    if (signOutError) {
      setError(signOutError.message);
      return;
    }

    setUser(null);
    setStatus('unauthenticated');
  }, []);

  return {
    status,
    user,
    error,
    signInWithGoogle,
    signOut,
  };
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (ctx === null) {
    throw new Error('useAuth must be used inside AuthGuard.');
  }
  return ctx;
}
