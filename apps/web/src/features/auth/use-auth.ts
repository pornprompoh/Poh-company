import type { UserAccessRole } from '@poh-company/shared';
import type { Session, User } from '@supabase/supabase-js';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { getSupabaseClient, supabaseEnvStatus } from '@/core/supabase-client';

export type AuthStatus = 'loading' | 'unauthenticated' | 'unauthorized' | 'authenticated';

export interface AuthContextValue {
  readonly status: AuthStatus;
  readonly user: User | null;
  readonly role: UserAccessRole | null;
  readonly isOwner: boolean;
  readonly isVisitor: boolean;
  readonly error: string | null;
  readonly signInWithGoogle: () => Promise<void>;
  readonly signOut: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

function resolveOwnerEmailFallback(): string | null {
  const raw = import.meta.env.VITE_OWNER_EMAIL;
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

function isMatchingOwnerEmail(email: string | undefined): boolean {
  const configuredOwner = resolveOwnerEmailFallback();
  if (configuredOwner === null || typeof email !== 'string') {
    return false;
  }
  return email.trim().toLowerCase() === configuredOwner;
}

export function useAuthProviderState(): AuthContextValue {
  const [status, setStatus] = useState<AuthStatus>(
    supabaseEnvStatus.isConfigured ? 'loading' : 'unauthenticated',
  );
  const [user, setUser] = useState<User | null>(null);
  const [role, setRole] = useState<UserAccessRole | null>(null);
  const [error, setError] = useState<string | null>(null);
  const checkSequenceRef = useRef(0);

  const verifySession = useCallback(async (session: Session | null): Promise<void> => {
    const seq = ++checkSequenceRef.current;

    if (!session) {
      setUser(null);
      setRole(null);
      setError(null);
      setStatus('unauthenticated');
      return;
    }

    setUser(session.user);
    setError(null);

    if (session.user.is_anonymous === true) {
      setRole(null);
      setStatus('unauthorized');
      return;
    }

    const supabase = getSupabaseClient();
    const { data: rpcRole, error: roleRpcError } = await supabase.rpc('get_my_role');

    if (seq !== checkSequenceRef.current) {
      return;
    }

    if (!roleRpcError && (rpcRole === 'owner' || rpcRole === 'visitor')) {
      setRole(rpcRole);
      setStatus('authenticated');
      return;
    }

    // Fallback when get_my_role() has not been migrated yet: check is_owner() + VITE_OWNER_EMAIL
    const { data: ownerFlag, error: ownerRpcError } = await supabase.rpc('is_owner');

    if (seq !== checkSequenceRef.current) {
      return;
    }

    if (ownerFlag === true || isMatchingOwnerEmail(session.user.email)) {
      setRole('owner');
      setStatus('authenticated');
      return;
    }

    if (!ownerRpcError && ownerFlag === false) {
      setRole('visitor');
      setStatus('authenticated');
      return;
    }

    setError(roleRpcError?.message ?? ownerRpcError?.message ?? 'Unable to verify account role');
    setRole(null);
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
    setRole(null);
    setStatus('unauthenticated');
  }, []);

  return {
    status,
    user,
    role,
    isOwner: role === 'owner',
    isVisitor: role === 'visitor',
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
