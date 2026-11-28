import { cn } from '@/lib/utils';

export interface BrandLogoProps {
  readonly size?: 'sm' | 'md' | 'lg';
  readonly status?: 'online' | 'offline';
  readonly statusTitle?: string;
  readonly className?: string;
}

const SIZE_CLASSES: Readonly<Record<NonNullable<BrandLogoProps['size']>, string>> = {
  sm: 'h-6 w-6 rounded-md',
  md: 'h-7 w-7 rounded-lg',
  lg: 'h-12 w-12 rounded-xl',
};

/**
 * Pixel-isometric HQ brand emblem matching the Software House base aesthetic
 * and favicon/app icons, with an optional live worker status indicator dot.
 */
export function BrandLogo({
  size = 'md',
  status,
  statusTitle,
  className,
}: BrandLogoProps) {
  return (
    <span
      className={cn('relative inline-flex shrink-0 select-none items-center justify-center', className)}
      title={statusTitle}
    >
      <img
        src="/favicon.svg"
        alt="Poh-company HQ"
        draggable={false}
        className={cn(SIZE_CLASSES[size], 'block shadow-sm')}
        style={{ imageRendering: 'pixelated' }}
      />
      {status !== undefined && (
        <span
          aria-hidden="true"
          className={cn(
            'absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full ring-2 ring-zinc-950',
            status === 'online' ? 'bg-emerald-400' : 'bg-zinc-600',
          )}
        />
      )}
    </span>
  );
}
