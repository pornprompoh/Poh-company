import { Eye, LogOut } from 'lucide-react';
import type { MouseEvent, ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { BrandLogo } from '@/components/layout/brand-logo';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/features/auth/use-auth';
import { SoundToggleButton } from '@/features/sound-fx';
import { useWorkersRealtime } from '@/features/workers/use-workers-realtime';
import { cn } from '@/lib/utils';

export interface AppTopbarProps {
  readonly companyName?: string;
  readonly companySlug?: string;
  readonly actions?: ReactNode;
  readonly onBeforeExitRoom?: (proceed: () => void) => void;
}

export function AppTopbar({
  companyName,
  companySlug,
  actions,
  onBeforeExitRoom,
}: AppTopbarProps) {
  const navigate = useNavigate();
  const { user, isOwner, isVisitor, signOut } = useAuth();
  const { availability } = useWorkersRealtime({ enabled: isOwner });

  const onlineWorkers = availability.onlineCount;
  const hasOnlineWorker = availability.hasOnlineWorker;

  const handleDashboardLinkClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (onBeforeExitRoom === undefined) {
      return;
    }
    event.preventDefault();
    onBeforeExitRoom(() => {
      navigate('/');
    });
  };

  const handleSignOutClick = (): void => {
    if (onBeforeExitRoom !== undefined) {
      onBeforeExitRoom(() => {
        void signOut();
      });
      return;
    }
    void signOut();
  };

  return (
    <header className="sticky top-0 z-30 h-14 shrink-0 border-b border-zinc-800/80 bg-zinc-950/90 backdrop-blur">
      <div className="flex h-full w-full items-center justify-between gap-4 px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-4">
          <NavLink
            to="/"
            onClick={handleDashboardLinkClick}
            className="flex shrink-0 items-center gap-2 text-sm font-semibold tracking-tight text-zinc-50 transition-opacity hover:opacity-90"
          >
            <BrandLogo
              size="sm"
              status={isOwner ? (hasOnlineWorker ? 'online' : 'offline') : undefined}
              statusTitle={
                isOwner
                  ? hasOnlineWorker
                    ? `${onlineWorkers} worker online`
                    : 'No online worker detected'
                  : 'Poh-company HQ'
              }
            />
            <span>Poh-company</span>
          </NavLink>

          <nav className="flex min-w-0 items-center gap-1" aria-label="Main navigation">
            <NavLink
              to="/"
              end
              onClick={handleDashboardLinkClick}
              className={({ isActive }) =>
                cn(
                  'rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors',
                  isActive
                    ? 'bg-zinc-900 text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-100',
                )
              }
            >
              Dashboard
            </NavLink>

            {companySlug !== undefined && (
              <NavLink
                to={`/company/${encodeURIComponent(companySlug)}`}
                className={({ isActive }) =>
                  cn(
                    'max-w-44 truncate rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors',
                    isActive
                      ? 'bg-zinc-900 text-zinc-100'
                      : 'text-zinc-400 hover:text-zinc-100',
                  )
                }
              >
                {companyName ?? companySlug}
              </NavLink>
            )}

            {isOwner && (
              <NavLink
                to="/settings"
                className={({ isActive }) =>
                  cn(
                    'rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors',
                    isActive
                      ? 'bg-zinc-900 text-zinc-100'
                      : 'text-zinc-400 hover:text-zinc-100',
                  )
                }
              >
                Settings
              </NavLink>
            )}
          </nav>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          {isOwner && actions}

          {isOwner && (
            <div
              className="hidden items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900/80 px-2.5 py-1 text-[11px] text-zinc-400 sm:flex"
              title="Live worker nodes"
            >
              <span
                className={cn(
                  'h-1.5 w-1.5 rounded-full',
                  hasOnlineWorker ? 'bg-emerald-400 animate-pulse' : 'bg-zinc-600',
                )}
              />
              <span className="font-mono">{onlineWorkers}w</span>
            </div>
          )}

          {isVisitor && (
            <div
              className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-[11px] text-sky-300"
              title="Read-only visitor access"
            >
              <Eye className="h-3 w-3 shrink-0" />
              <span className="font-mono">Visitor</span>
            </div>
          )}

          {user?.email && (
            <span className="hidden font-mono text-xs text-zinc-500 lg:inline">
              {user.email}
            </span>
          )}

          <SoundToggleButton />

          <Button
            variant="ghost"
            size="sm"
            onClick={handleSignOutClick}
            className="h-8 px-2.5 text-xs text-zinc-400 hover:text-zinc-100"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Sign Out</span>
          </Button>
        </div>
      </div>
    </header>
  );
}
