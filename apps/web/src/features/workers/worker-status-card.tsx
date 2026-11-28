import { Clock, Cpu, Server } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { WorkerViewModel } from '@/features/workers/use-workers-realtime';

export interface WorkerStatusCardProps {
  readonly worker: WorkerViewModel;
}

function formatHeartbeatTime(isoTimestamp: string): string {
  const parsed = Date.parse(isoTimestamp);
  if (!Number.isFinite(parsed)) {
    return isoTimestamp;
  }

  const diffSeconds = Math.max(0, Math.floor((Date.now() - parsed) / 1000));
  const localTime = new Date(parsed).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  if (diffSeconds < 60) {
    return `${diffSeconds}s ago · ${localTime}`;
  }

  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) {
    return `${diffMinutes}m ago · ${localTime}`;
  }

  return new Date(parsed).toLocaleString();
}

export function WorkerStatusCard({ worker }: WorkerStatusCardProps) {
  const isOnline = worker.effectiveStatus === 'online';
  const badgeVariant = isOnline ? 'online' : worker.isStale ? 'stale' : 'offline';
  const statusLabel = isOnline ? 'Online' : worker.isStale ? 'Offline (Stale)' : 'Offline';

  return (
    <Card className="w-full border-zinc-800/80 bg-zinc-900/60 transition-colors hover:border-zinc-700">
      <CardHeader className="flex-row items-start justify-between gap-3 space-y-0 pb-3">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2">
            <Server className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <CardTitle className="truncate">{worker.name}</CardTitle>
          </div>
          <p className="truncate font-mono text-xs text-muted-foreground">{worker.id}</p>
        </div>

        <Badge variant={badgeVariant} className="shrink-0">
          <span
            className={
              isOnline
                ? 'h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse'
                : worker.isStale
                  ? 'h-1.5 w-1.5 rounded-full bg-red-400'
                  : 'h-1.5 w-1.5 rounded-full bg-zinc-500'
            }
          />
          <span>{statusLabel}</span>
        </Badge>
      </CardHeader>

      <CardContent className="space-y-3">
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Clock className="h-3.5 w-3.5 shrink-0" />
          <span>{formatHeartbeatTime(worker.last_heartbeat_at)}</span>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-muted-foreground">
            <Cpu className="h-3 w-3" />
            <span>Ollama Models</span>
          </div>

          {worker.available_local_models.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {worker.available_local_models.map((modelName) => (
                <Badge key={modelName} variant="outline" className="font-mono text-[11px]">
                  {modelName}
                </Badge>
              ))}
            </div>
          ) : (
            <p className="text-xs text-zinc-500">No local Ollama models detected</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
