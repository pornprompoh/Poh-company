import type { ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '@/features/auth/use-auth';

export interface OwnerOnlyGuardProps {
  readonly children: ReactNode;
}

/**
 * Route guard enforcing Owner-only access (e.g. `/settings`).
 * Redirects authenticated Visitors cleanly back to the Dashboard (`/`).
 */
export function OwnerOnlyGuard({ children }: OwnerOnlyGuardProps) {
  const { isOwner } = useAuth();

  if (!isOwner) {
    return <Navigate to="/" replace />;
  }

  return <>{children}</>;
}
