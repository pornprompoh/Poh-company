import { ClipboardList, Coffee, Droplets, Mail, MessageCircle } from 'lucide-react';
import type { InteractionTarget } from '@/features/office-canvas/office-interaction';
import { cn } from '@/lib/utils';

export interface MobileInteractButtonProps {
  readonly target: InteractionTarget | null;
  readonly visible: boolean;
  readonly onInteract: () => void;
}

function resolveButtonMeta(target: InteractionTarget): {
  readonly label: string;
  readonly toneClass: string;
} {
  if (target.kind === 'coffee') {
    return {
      label: 'Coffee',
      toneClass: 'border-amber-500/55 text-amber-200 shadow-amber-950/40',
    };
  }
  if (target.kind === 'water') {
    return {
      label: 'Water',
      toneClass: 'border-sky-500/55 text-sky-200 shadow-sky-950/40',
    };
  }
  if (target.kind === 'mailbox') {
    return {
      label: 'Mailbox',
      toneClass: 'border-sky-500/55 text-sky-200 shadow-sky-950/40',
    };
  }
  if (target.kind === 'board') {
    return {
      label: target.boardInfo?.label.replace(/\s+Board$/i, '') ?? 'Board',
      toneClass: 'border-indigo-500/55 text-indigo-200 shadow-indigo-950/40',
    };
  }
  return {
    label: 'Talk',
    toneClass: 'border-emerald-500/55 text-emerald-200 shadow-emerald-950/40',
  };
}

/**
 * Compact mobile-only Tap-to-Interact button mounted above the bottom-right Zoom controls.
 * Appears strictly on touch devices when the controlled character walks near an interactive
 * prop or coworker, invoking the exact same interaction handler as keyboard `[E]`.
 */
export function MobileInteractButton({
  target,
  visible,
  onInteract,
}: MobileInteractButtonProps) {
  if (!visible || target === null) {
    return null;
  }

  const meta = resolveButtonMeta(target);

  return (
    <button
      type="button"
      onPointerDown={(event) => {
        event.stopPropagation();
      }}
      onClick={(event) => {
        event.stopPropagation();
        onInteract();
      }}
      aria-label={`Interact with ${target.label}`}
      className={cn(
        'absolute bottom-16 right-3 z-20 inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full border bg-zinc-950/88 px-4 py-2 text-xs font-semibold shadow-xl backdrop-blur-md transition-transform active:scale-95 select-none',
        meta.toneClass,
      )}
    >
      {target.kind === 'coffee' ? (
        <Coffee className="h-4 w-4 shrink-0" />
      ) : target.kind === 'water' ? (
        <Droplets className="h-4 w-4 shrink-0" />
      ) : target.kind === 'mailbox' ? (
        <Mail className="h-4 w-4 shrink-0" />
      ) : target.kind === 'board' ? (
        <ClipboardList className="h-4 w-4 shrink-0" />
      ) : (
        <MessageCircle className="h-4 w-4 shrink-0" />
      )}
      <span className="max-w-[120px] truncate">{meta.label}</span>
    </button>
  );
}
