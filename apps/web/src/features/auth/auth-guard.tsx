import { AlertTriangle, LogOut, ShieldAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { supabaseEnvStatus } from '@/core/supabase-client';
import { LoginScreen } from '@/features/auth/login-screen';
import { AuthContext, useAuthProviderState } from '@/features/auth/use-auth';

export interface AuthGuardProps {
  readonly children: ReactNode;
}

function MissingEnvScreen() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="w-full max-w-md space-y-4 rounded-xl border border-red-500/30 bg-card p-6">
        <div className="flex items-center gap-2.5 text-red-400">
          <AlertTriangle className="h-5 w-5 shrink-0" />
          <h1 className="text-sm font-semibold">Missing Environment Configuration</h1>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Configure the following Vite environment variables in{' '}
          <code className="rounded bg-secondary px-1.5 py-0.5 text-foreground">
            apps/web/.env.local
          </code>{' '}
          (or Vercel Project Settings):
        </p>
        <ul className="space-y-1.5 font-mono text-xs text-red-300">
          {supabaseEnvStatus.missingVars.map((envName) => (
            <li key={envName} className="rounded-md border border-border bg-secondary/60 px-3 py-2">
              {envName}
            </li>
          ))}
        </ul>
      </div>
    </main>
  );
}

export function AuthGuard({ children }: AuthGuardProps) {
  const auth = useAuthProviderState();

  if (!supabaseEnvStatus.isConfigured) {
    return <MissingEnvScreen />;
  }

  if (auth.status === 'loading') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background">
        <div className="flex items-center gap-2.5 text-xs text-muted-foreground">
          <span className="h-2 w-2 animate-pulse rounded-full bg-zinc-400" />
          <span>Verifying session...</span>
        </div>
      </main>
    );
  }

  if (auth.status === 'unauthenticated') {
    return <LoginScreen onSignIn={auth.signInWithGoogle} error={auth.error} />;
  }

  if (auth.status === 'unauthorized') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background px-4">
        <div className="w-full max-w-sm space-y-5 rounded-xl border border-red-500/30 bg-card p-7 text-center">
          <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-red-500/10 text-red-400">
            <ShieldAlert className="h-5 w-5" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-sm font-semibold text-foreground">
              บัญชีนี้ไม่มีสิทธิ์เข้าถึง (Owner-only)
            </h1>
            {auth.user?.email && (
              <p className="font-mono text-xs text-muted-foreground">{auth.user.email}</p>
            )}
            {auth.error && <p className="text-xs text-red-400">{auth.error}</p>}
          </div>
          <Button variant="outline" className="w-full" onClick={() => void auth.signOut()}>
            <LogOut className="h-4 w-4" />
            <span>Sign Out</span>
          </Button>
        </div>
      </main>
    );
  }

  return <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>;
}
