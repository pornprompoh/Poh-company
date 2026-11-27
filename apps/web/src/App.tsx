import { LogOut } from 'lucide-react';
import { BrowserRouter, NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { AuthGuard } from '@/features/auth/auth-guard';
import { useAuth } from '@/features/auth/use-auth';
import { cn } from '@/lib/utils';
import { CompanyRoom } from '@/pages/CompanyRoom';
import { Dashboard } from '@/pages/Dashboard';
import { Settings } from '@/pages/Settings';

function AuthenticatedLayout() {
  const { user, signOut } = useAuth();

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <header className="sticky top-0 z-20 border-b border-border/80 bg-background/90 backdrop-blur">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between px-6">
          <div className="flex items-center gap-6">
            <NavLink
              to="/"
              className="flex items-center gap-2 text-sm font-semibold tracking-tight text-foreground"
            >
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              <span>Poh-company</span>
            </NavLink>

            <nav className="flex items-center gap-1" aria-label="Main navigation">
              <NavLink
                to="/"
                end
                className={({ isActive }) =>
                  cn(
                    'rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors',
                    isActive
                      ? 'bg-secondary text-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                  )
                }
              >
                Dashboard
              </NavLink>
              <NavLink
                to="/settings"
                className={({ isActive }) =>
                  cn(
                    'rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors',
                    isActive
                      ? 'bg-secondary text-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                  )
                }
              >
                Settings
              </NavLink>
            </nav>
          </div>

          <div className="flex items-center gap-3">
            {user?.email && (
              <span className="hidden font-mono text-xs text-muted-foreground sm:inline">
                {user.email}
              </span>
            )}
            <Button variant="ghost" size="sm" onClick={() => void signOut()}>
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </Button>
          </div>
        </div>
      </header>

      <main className="flex-1 overflow-y-auto scrollbar-none">
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/company/:slug" element={<CompanyRoom />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AuthGuard>
        <AuthenticatedLayout />
      </AuthGuard>
    </BrowserRouter>
  );
}
