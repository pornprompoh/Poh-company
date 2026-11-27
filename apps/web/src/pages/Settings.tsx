import { Database, ShieldCheck, User } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { supabaseEnvStatus } from '@/core/supabase-client';
import { useAuth } from '@/features/auth/use-auth';

function extractSupabaseHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function Settings() {
  const { user } = useAuth();

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-6 py-8">
      <h2 className="text-sm font-medium text-foreground">Settings</h2>

      <div className="grid gap-4 sm:grid-cols-2">
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
            <div className="flex items-center gap-2">
              <User className="h-4 w-4 text-muted-foreground" />
              <CardTitle>Owner Account</CardTitle>
            </div>
            <Badge variant="online">
              <ShieldCheck className="h-3 w-3" />
              <span>Owner Verified</span>
            </Badge>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Email</span>
              <span className="truncate font-mono text-foreground">{user?.email ?? '—'}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Auth Provider</span>
              <span className="font-mono text-foreground">Google OAuth</span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4 text-muted-foreground" />
              <CardTitle>Supabase Cloud</CardTitle>
            </div>
            <Badge variant="online">Connected</Badge>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Endpoint</span>
              <span className="truncate font-mono text-foreground">
                {extractSupabaseHost(supabaseEnvStatus.supabaseUrl)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Access Mode</span>
              <span className="font-mono text-foreground">Anon Key + Owner RLS</span>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
