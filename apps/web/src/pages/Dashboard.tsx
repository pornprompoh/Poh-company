import type { Company } from '@poh-company/shared';
import { ArrowUpRight, Building2, Radio, Settings2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AppTopbar } from '@/components/layout/app-topbar';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { getSupabaseClient } from '@/core/supabase-client';
import { useWorkersRealtime } from '@/features/workers/use-workers-realtime';
import { WorkerStatusCard } from '@/features/workers/worker-status-card';

type CompanySummary = Pick<Company, 'id' | 'slug' | 'name' | 'domain_type'>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseCompanySummary(row: unknown): CompanySummary | null {
  if (!isRecord(row)) {
    return null;
  }

  const { id, slug, name, domain_type } = row;
  if (
    typeof id !== 'string' ||
    typeof slug !== 'string' ||
    typeof name !== 'string' ||
    typeof domain_type !== 'string'
  ) {
    return null;
  }

  return { id, slug, name, domain_type };
}

export function Dashboard() {
  const { workers, loading: workersLoading, error: workersError } = useWorkersRealtime();
  const [companies, setCompanies] = useState<CompanySummary[]>([]);
  const [companiesLoading, setCompaniesLoading] = useState(true);
  const [companiesError, setCompaniesError] = useState<string | null>(null);

  useEffect(() => {
    const supabase = getSupabaseClient();
    let active = true;

    const loadCompanies = async (): Promise<void> => {
      const { data, error } = await supabase
        .from('companies')
        .select('id, slug, name, domain_type')
        .order('name', { ascending: true });

      if (!active) {
        return;
      }

      if (error) {
        setCompaniesError(error.message);
        setCompaniesLoading(false);
        return;
      }

      const parsed = (data ?? [])
        .map((row: unknown) => parseCompanySummary(row))
        .filter((item): item is CompanySummary => item !== null);

      setCompanies(parsed);
      setCompaniesError(null);
      setCompaniesLoading(false);
    };

    void loadCompanies();

    return () => {
      active = false;
    };
  }, []);

  const onlineCount = workers.filter((worker) => worker.effectiveStatus === 'online').length;

  return (
    <div className="flex min-h-dvh flex-col bg-zinc-950 text-zinc-50">
      <AppTopbar />

      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-10 overflow-y-auto px-6 py-8 scrollbar-none">
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Radio className="h-4 w-4 text-emerald-400" />
              <h2 className="text-sm font-medium text-zinc-100">Workers</h2>
            </div>
            <Badge variant={onlineCount > 0 ? 'online' : 'offline'}>
              {onlineCount}/{workers.length} online
            </Badge>
          </div>

          {workersError !== null && (
            <p className="text-xs text-red-400" role="alert">
              {workersError}
            </p>
          )}

          {workersLoading ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div className="h-36 animate-pulse rounded-xl border border-zinc-800/80 bg-zinc-900/50" />
            </div>
          ) : workers.length === 0 ? (
            <Card className="bg-zinc-900/50">
              <CardContent className="py-8 text-center text-xs text-zinc-500">
                No worker nodes connected.
              </CardContent>
            </Card>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {workers.map((worker) => (
                <WorkerStatusCard key={worker.id} worker={worker} />
              ))}
            </div>
          )}
        </section>

        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Building2 className="h-4 w-4 text-zinc-400" />
              <h2 className="text-sm font-medium text-zinc-100">Companies</h2>
            </div>
            <Link
              to="/settings"
              className="flex items-center gap-1.5 text-xs text-zinc-400 transition-colors hover:text-zinc-100"
            >
              <Settings2 className="h-3.5 w-3.5" />
              <span>Settings</span>
            </Link>
          </div>

          {companiesError !== null && (
            <p className="text-xs text-red-400" role="alert">
              {companiesError}
            </p>
          )}

          {companiesLoading ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div className="h-28 animate-pulse rounded-xl border border-zinc-800/80 bg-zinc-900/50" />
            </div>
          ) : companies.length === 0 ? (
            <Card className="bg-zinc-900/50">
              <CardContent className="py-8 text-center text-xs text-zinc-500">
                No companies found.
              </CardContent>
            </Card>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {companies.map((company) => (
                <Link
                  key={company.id}
                  to={`/company/${encodeURIComponent(company.slug)}`}
                  className="group block focus-visible:outline-none"
                >
                  <Card className="h-full bg-zinc-900/60 transition-colors group-hover:border-zinc-600 group-focus-visible:border-zinc-500">
                    <CardHeader className="flex-row items-start justify-between space-y-0 pb-2">
                      <div className="space-y-1">
                        <CardTitle>{company.name}</CardTitle>
                        <CardDescription className="font-mono">/{company.slug}</CardDescription>
                      </div>
                      <ArrowUpRight className="h-4 w-4 text-zinc-500 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-zinc-100" />
                    </CardHeader>
                    <CardContent>
                      <Badge variant="outline" className="font-mono text-[11px]">
                        {company.domain_type}
                      </Badge>
                    </CardContent>
                  </Card>
                </Link>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
