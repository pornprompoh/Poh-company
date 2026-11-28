import { Clock, CloudOff } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface QueueStatusPillProps {
  readonly hasOnlineWorker: boolean;
  readonly queuedCount: number;
  readonly selectedQueuePosition?: number | null;
}

export function QueueStatusPill({
  hasOnlineWorker,
  queuedCount,
  selectedQueuePosition = null,
}: QueueStatusPillProps) {
  if (hasOnlineWorker && queuedCount === 0) {
    return null;
  }

  const label = !hasOnlineWorker
    ? selectedQueuePosition !== null
      ? `Worker offline · Queue #${selectedQueuePosition}`
      : queuedCount > 0
        ? `Worker offline · ${queuedCount} queued`
        : 'Worker offline · Cloud queue ready'
    : selectedQueuePosition !== null
      ? `Queue #${selectedQueuePosition} of ${queuedCount}`
      : `${queuedCount} queued`;

  return (
    <div
      className={cn(
        'inline-flex max-w-full items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10px]',
        !hasOnlineWorker
          ? 'border-amber-500/25 bg-amber-500/10 text-amber-300'
          : 'border-zinc-800 bg-zinc-900 text-zinc-400',
      )}
      title={
        !hasOnlineWorker
          ? 'Tasks saved to Supabase Cloud will run automatically in FIFO order when Worker starts'
          : 'Pending tasks waiting in FIFO queue'
      }
    >
      {!hasOnlineWorker ? (
        <CloudOff className="h-3 w-3 shrink-0" />
      ) : (
        <Clock className="h-3 w-3 shrink-0" />
      )}
      <span className="truncate">{label}</span>
    </div>
  );
}
