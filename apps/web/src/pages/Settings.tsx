import { Database, ShieldCheck, User, Volume2, VolumeX } from 'lucide-react';
import { useMemo, useState } from 'react';
import { AppTopbar } from '@/components/layout/app-topbar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { supabaseEnvStatus } from '@/core/supabase-client';
import { AgentPoolPanel } from '@/features/agent-pool';
import { useAuth } from '@/features/auth/use-auth';
import {
  defaultSoundFxEngine,
  getSoundFxEnabled,
  setSoundFxEnabled,
} from '@/features/sound-fx';
import { useWorkersRealtime } from '@/features/workers/use-workers-realtime';

function extractSupabaseHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function Settings() {
  const { user } = useAuth();
  const { workers } = useWorkersRealtime();
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => getSoundFxEnabled());

  const localOllamaModels = useMemo<string[]>(() => {
    const models = new Set<string>();
    for (const worker of workers) {
      for (const model of worker.available_local_models) {
        if (model.trim().length > 0) {
          models.add(model.trim());
        }
      }
    }
    return Array.from(models);
  }, [workers]);

  const handleToggleSound = (): void => {
    const next = !soundEnabled;
    setSoundFxEnabled(next);
    setSoundEnabled(next);
  };

  return (
    <div className="flex min-h-dvh flex-col bg-zinc-950 text-zinc-50">
      <AppTopbar />

      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-5 overflow-y-auto px-6 py-8 scrollbar-none">
        <div className="grid gap-4 md:grid-cols-3">
          <Card className="bg-zinc-900/60">
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
              <div className="flex items-center gap-2">
                <User className="h-4 w-4 text-zinc-400" />
                <CardTitle>Owner</CardTitle>
              </div>
              <Badge variant="online">
                <ShieldCheck className="h-3 w-3" />
                <span>Verified</span>
              </Badge>
            </CardHeader>
            <CardContent className="space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-500">Email</span>
                <span className="truncate font-mono text-zinc-100">{user?.email ?? '—'}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-500">Provider</span>
                <span className="font-mono text-zinc-100">Google OAuth</span>
              </div>
            </CardContent>
          </Card>

          <Card className="bg-zinc-900/60">
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
              <div className="flex items-center gap-2">
                <Database className="h-4 w-4 text-zinc-400" />
                <CardTitle>Supabase</CardTitle>
              </div>
              <Badge variant="online">Connected</Badge>
            </CardHeader>
            <CardContent className="space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-500">Endpoint</span>
                <span className="truncate font-mono text-zinc-100">
                  {extractSupabaseHost(supabaseEnvStatus.supabaseUrl)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-500">Access</span>
                <span className="font-mono text-zinc-100">Anon Key + Owner RLS</span>
              </div>
            </CardContent>
          </Card>

          <Card className="bg-zinc-900/60">
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
              <div className="flex items-center gap-2">
                {soundEnabled ? (
                  <Volume2 className="h-4 w-4 text-emerald-400" />
                ) : (
                  <VolumeX className="h-4 w-4 text-zinc-500" />
                )}
                <CardTitle>Sound FX</CardTitle>
              </div>
              <div className="flex items-center gap-1.5">
                {soundEnabled && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2.5 text-xs text-zinc-300 hover:text-zinc-50"
                    onClick={() => defaultSoundFxEngine.playTestTone()}
                  >
                    Test Sound
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 px-3 text-xs"
                  onClick={handleToggleSound}
                >
                  {soundEnabled ? 'Enabled' : 'Muted'}
                </Button>
              </div>
            </CardHeader>
            <CardContent className="font-mono text-[11px] text-zinc-500">
              {soundEnabled ? 'Retro Web Audio Synth active' : 'Muted by default · Event Bus ready'}
            </CardContent>
          </Card>
        </div>

        <AgentPoolPanel localOllamaModels={localOllamaModels} />
      </main>
    </div>
  );
}
