import type { ScreenshotViewport } from '@poh-company/shared';
import { ExternalLink, ImageOff, Maximize2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { ScreenshotWithSignedUrl } from '@/features/preview-panel/use-project-screenshots';
import { cn } from '@/lib/utils';

export interface ScreenshotViewerProps {
  readonly screenshots: readonly ScreenshotWithSignedUrl[];
  readonly viewport: ScreenshotViewport;
  readonly loading: boolean;
  readonly hasProject: boolean;
}

function formatCaptureTime(isoTimestamp: string): string {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) {
    return '--:--';
  }
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function formatExpiryDate(isoTimestamp: string): string {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) {
    return '7d';
  }
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function ScreenshotViewer({
  screenshots,
  viewport,
  loading,
  hasProject,
}: ScreenshotViewerProps) {
  const viewportShots = screenshots.filter((shot) => shot.viewport === viewport);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  const activeShot =
    viewportShots.find((shot) => shot.id === selectedId) ?? viewportShots[0] ?? null;

  useEffect(() => {
    if (viewportShots.length === 0) {
      setSelectedId(null);
      setLightboxOpen(false);
      return;
    }
    setSelectedId((current) =>
      viewportShots.some((shot) => shot.id === current) ? current : (viewportShots[0]?.id ?? null),
    );
  }, [viewport, screenshots]);

  useEffect(() => {
    if (!lightboxOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setLightboxOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [lightboxOpen]);

  if (!hasProject) {
    return (
      <div className="flex h-full items-center justify-center py-12 text-center font-mono text-xs text-zinc-600">
        Select a project to inspect screenshots.
      </div>
    );
  }

  if (loading) {
    return (
      <div className="space-y-3">
        <div
          className={cn(
            'animate-pulse rounded-lg border border-zinc-800/80 bg-zinc-900/50',
            viewport === 390 ? 'mx-auto h-[420px] max-w-[260px] rounded-2xl' : 'aspect-video w-full',
          )}
        />
        <div className="h-4 w-40 animate-pulse rounded bg-zinc-900/60" />
      </div>
    );
  }

  if (activeShot === null) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-zinc-800/80 p-8 text-center">
        <ImageOff className="h-5 w-5 text-zinc-600" />
        <p className="font-mono text-xs text-zinc-500">No {viewport}px capture yet.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div
        className={cn(
          'group relative overflow-hidden border border-zinc-800/90 bg-zinc-900/60',
          viewport === 390
            ? 'mx-auto w-full max-w-[280px] rounded-2xl p-1.5 shadow-lg'
            : 'w-full rounded-lg',
        )}
      >
        {activeShot.signedUrl !== null ? (
          <>
            <img
              src={activeShot.signedUrl}
              alt={`Preview ${viewport}px captured at ${formatCaptureTime(activeShot.created_at)}`}
              loading="lazy"
              onClick={() => setLightboxOpen(true)}
              className={cn(
                'block w-full cursor-zoom-in bg-zinc-950 object-contain',
                viewport === 390 ? 'rounded-xl' : 'rounded-md',
              )}
            />
            <div className="absolute right-2 top-2 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
              <Button
                variant="secondary"
                size="icon"
                className="h-7 w-7 bg-zinc-950/80 backdrop-blur"
                onClick={() => setLightboxOpen(true)}
                aria-label="Expand screenshot"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </Button>
              <a
                href={activeShot.signedUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-zinc-800 bg-zinc-950/80 text-zinc-200 backdrop-blur hover:text-white"
                aria-label="Open screenshot in new tab"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          </>
        ) : (
          <div className="flex aspect-video items-center justify-center font-mono text-xs text-zinc-500">
            Signed URL unavailable
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-zinc-500">
        <span>
          {viewport}px · WebP · {formatCaptureTime(activeShot.created_at)}
        </span>
        <span>TTL {formatExpiryDate(activeShot.expires_at)}</span>
      </div>

      {viewportShots.length > 1 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
          {viewportShots.map((shot, index) => {
            const isActive = shot.id === activeShot.id;
            return (
              <button
                key={shot.id}
                type="button"
                onClick={() => setSelectedId(shot.id)}
                className={cn(
                  'shrink-0 rounded-md border px-2 py-1 font-mono text-[10px] transition-colors cursor-pointer',
                  isActive
                    ? 'border-zinc-600 bg-zinc-800 text-zinc-100'
                    : 'border-zinc-800/80 bg-zinc-900/50 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200',
                )}
              >
                #{viewportShots.length - index} · {formatCaptureTime(shot.created_at)}
              </button>
            );
          })}
        </div>
      )}

      {lightboxOpen && activeShot.signedUrl !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Screenshot preview lightbox"
          onClick={() => setLightboxOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/92 p-4 backdrop-blur-sm"
        >
          <div
            onClick={(event) => event.stopPropagation()}
            className="relative flex max-h-[90dvh] max-w-[92vw] flex-col gap-2"
          >
            <div className="flex items-center justify-between gap-4 font-mono text-xs text-zinc-400">
              <span>
                {viewport}px · {formatCaptureTime(activeShot.created_at)}
              </span>
              <div className="flex items-center gap-1.5">
                <a
                  href={activeShot.signedUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 text-[11px] text-zinc-200 hover:border-zinc-700"
                >
                  <ExternalLink className="h-3 w-3" />
                  <span>Raw WebP</span>
                </a>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  onClick={() => setLightboxOpen(false)}
                  aria-label="Close lightbox"
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
            </div>
            <div className="overflow-auto rounded-lg border border-zinc-800 bg-zinc-950 scrollbar-none">
              <img
                src={activeShot.signedUrl}
                alt={`Full size ${viewport}px screenshot`}
                className="max-h-[82dvh] w-auto object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
