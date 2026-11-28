import type {
  Company,
  Project,
  ProjectMessage,
  ProjectStatus,
  WorkerControlCommand,
  WorkerControlEvent,
} from '@poh-company/shared';
import { ArrowLeft, Building2, MessageSquare, Pause, Play, Send } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { getSupabaseClient } from '@/core/supabase-client';
import { useAuth } from '@/features/auth/use-auth';

type CompanyHeaderInfo = Pick<Company, 'id' | 'slug' | 'name' | 'domain_type'>;

const WORKER_CONTROL_CHANNEL = 'worker-control';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isProjectStatus(value: unknown): value is ProjectStatus {
  return (
    value === 'queued' ||
    value === 'running' ||
    value === 'paused' ||
    value === 'done' ||
    value === 'failed'
  );
}

function parseProject(row: unknown): Project | null {
  if (!isRecord(row)) {
    return null;
  }
  const {
    id,
    company_id,
    worker_id,
    slug,
    title,
    prompt,
    status,
    current_node_id,
    retry_count,
    branch_name,
    pr_url,
    local_port,
  } = row;

  if (
    typeof id !== 'string' ||
    typeof company_id !== 'string' ||
    typeof slug !== 'string' ||
    typeof title !== 'string' ||
    typeof prompt !== 'string' ||
    !isProjectStatus(status)
  ) {
    return null;
  }

  return {
    id,
    company_id,
    worker_id: typeof worker_id === 'string' ? worker_id : null,
    slug,
    title,
    prompt,
    status,
    current_node_id: typeof current_node_id === 'string' ? current_node_id : null,
    retry_count: typeof retry_count === 'number' ? retry_count : 0,
    branch_name: typeof branch_name === 'string' ? branch_name : null,
    pr_url: typeof pr_url === 'string' ? pr_url : null,
    local_port: typeof local_port === 'number' ? local_port : null,
  };
}

function parseProjectMessage(row: unknown): ProjectMessage | null {
  if (!isRecord(row)) {
    return null;
  }
  const {
    id,
    project_id,
    sender_agent_id,
    receiver_agent_id,
    summary_text,
    step_status,
    created_at,
  } = row;

  if (
    typeof id !== 'string' ||
    typeof project_id !== 'string' ||
    typeof summary_text !== 'string' ||
    typeof step_status !== 'string' ||
    typeof created_at !== 'string'
  ) {
    return null;
  }

  return {
    id,
    project_id,
    sender_agent_id: typeof sender_agent_id === 'string' ? sender_agent_id : null,
    receiver_agent_id: typeof receiver_agent_id === 'string' ? receiver_agent_id : null,
    summary_text,
    step_status,
    created_at,
  };
}

function slugifyTitle(title: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const suffix = Date.now().toString(36).slice(-5);
  return `${base.length > 0 ? base : 'task'}-${suffix}`;
}

function getStatusBadgeVariant(status: ProjectStatus): 'online' | 'stale' | 'secondary' | 'outline' {
  if (status === 'running' || status === 'done') {
    return 'online';
  }
  if (status === 'paused' || status === 'failed') {
    return 'stale';
  }
  return 'secondary';
}

export function CompanyRoom() {
  const { slug = '' } = useParams();
  const { user } = useAuth();

  const [company, setCompany] = useState<CompanyHeaderInfo | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ProjectMessage[]>([]);

  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (slug.length === 0) {
      return;
    }

    const supabase = getSupabaseClient();
    let active = true;

    void supabase
      .from('companies')
      .select('id, slug, name, domain_type')
      .eq('slug', slug)
      .maybeSingle()
      .then(({ data }) => {
        if (!active || !isRecord(data)) {
          return;
        }
        if (
          typeof data.id === 'string' &&
          typeof data.slug === 'string' &&
          typeof data.name === 'string' &&
          typeof data.domain_type === 'string'
        ) {
          setCompany({
            id: data.id,
            slug: data.slug,
            name: data.name,
            domain_type: data.domain_type,
          });
        }
      });

    return () => {
      active = false;
    };
  }, [slug]);

  useEffect(() => {
    if (company === null) {
      return;
    }

    const supabase = getSupabaseClient();
    let active = true;

    const loadProjects = async (): Promise<void> => {
      const { data, error } = await supabase
        .from('projects')
        .select(
          'id, company_id, worker_id, slug, title, prompt, status, current_node_id, retry_count, branch_name, pr_url, local_port',
        )
        .eq('company_id', company.id)
        .order('created_at', { ascending: false });

      if (!active || error) {
        return;
      }

      const parsed = (data ?? [])
        .map((row: unknown) => parseProject(row))
        .filter((item): item is Project => item !== null);

      setProjects(parsed);
      setSelectedProjectId((current) => current ?? parsed[0]?.id ?? null);
    };

    void loadProjects();

    const channel = supabase
      .channel(`company-projects-${company.id}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'projects', filter: `company_id=eq.${company.id}` },
        (payload) => {
          if (payload.eventType === 'DELETE') {
            const oldId = isRecord(payload.old) && typeof payload.old.id === 'string' ? payload.old.id : null;
            if (oldId !== null) {
              setProjects((prev) => prev.filter((item) => item.id !== oldId));
            }
            return;
          }

          const updated = parseProject(payload.new);
          if (updated === null) {
            return;
          }

          setProjects((prev) => {
            const exists = prev.some((item) => item.id === updated.id);
            return exists
              ? prev.map((item) => (item.id === updated.id ? updated : item))
              : [updated, ...prev];
          });
          setSelectedProjectId((current) => current ?? updated.id);
        },
      )
      .subscribe();

    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [company]);

  useEffect(() => {
    if (selectedProjectId === null) {
      setMessages([]);
      return;
    }

    const supabase = getSupabaseClient();
    let active = true;

    const loadMessages = async (): Promise<void> => {
      const { data, error } = await supabase
        .from('project_messages')
        .select('id, project_id, sender_agent_id, receiver_agent_id, summary_text, step_status, created_at')
        .eq('project_id', selectedProjectId)
        .order('created_at', { ascending: false })
        .limit(30);

      if (!active || error) {
        return;
      }

      const parsed = (data ?? [])
        .map((row: unknown) => parseProjectMessage(row))
        .filter((item): item is ProjectMessage => item !== null);
      setMessages(parsed);
    };

    void loadMessages();

    const channel = supabase
      .channel(`project-messages-${selectedProjectId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'project_messages',
          filter: `project_id=eq.${selectedProjectId}`,
        },
        (payload) => {
          const created = parseProjectMessage(payload.new);
          if (created !== null) {
            setMessages((prev) => [created, ...prev].slice(0, 30));
          }
        },
      )
      .subscribe();

    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [selectedProjectId]);

  const handleEnqueue = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (company === null) {
      return;
    }

    const cleanTitle = title.trim();
    const cleanPrompt = prompt.trim();
    if (cleanTitle.length === 0 || cleanPrompt.length === 0) {
      return;
    }

    setSubmitting(true);
    setActionError(null);

    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('projects')
      .insert({
        company_id: company.id,
        slug: slugifyTitle(cleanTitle),
        title: cleanTitle,
        prompt: cleanPrompt,
        status: 'queued',
      })
      .select('id')
      .single();

    setSubmitting(false);

    if (error) {
      setActionError(error.message);
      return;
    }

    setTitle('');
    setPrompt('');
    if (isRecord(data) && typeof data.id === 'string') {
      setSelectedProjectId(data.id);
    }
  };

  const sendControlCommand = useCallback(
    async (project: Project, command: WorkerControlCommand): Promise<void> => {
      if (company === null) {
        return;
      }

      setActionError(null);
      const supabase = getSupabaseClient();
      const nextStatus: ProjectStatus = command === 'pause' ? 'paused' : 'queued';

      const { error: updateError } = await supabase
        .from('projects')
        .update({ status: nextStatus })
        .eq('id', project.id);

      if (updateError) {
        setActionError(updateError.message);
        return;
      }

      const controlPayload: WorkerControlEvent = {
        company_id: company.id,
        project_id: project.id,
        ...(project.worker_id !== null ? { worker_id: project.worker_id } : {}),
        command,
        ...(user?.email ? { requested_by: user.email } : {}),
        timestamp: new Date().toISOString(),
      };

      const controlChannel = supabase.channel(WORKER_CONTROL_CHANNEL);
      controlChannel.subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          void controlChannel
            .send({
              type: 'broadcast',
              event: 'control',
              payload: controlPayload,
            })
            .finally(() => {
              void supabase.removeChannel(controlChannel);
            });
        }
      });
    },
    [company, user?.email],
  );

  const selectedProject = projects.find((p) => p.id === selectedProjectId) ?? null;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 py-8">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Link to="/">
            <Button variant="ghost" size="sm" className="-ml-2">
              <ArrowLeft className="h-4 w-4" />
              <span>Dashboard</span>
            </Button>
          </Link>
          <div className="flex items-center gap-2">
            <Building2 className="h-4 w-4 text-muted-foreground" />
            <h1 className="text-sm font-medium text-foreground">{company?.name ?? slug}</h1>
          </div>
        </div>
        <Badge variant="outline" className="font-mono text-[11px]">
          {company?.domain_type ?? 'workspace'}
        </Badge>
      </div>

      {actionError !== null && (
        <p className="text-xs text-red-400" role="alert">
          {actionError}
        </p>
      )}

      <Card>
        <CardHeader className="pb-3">
          <CardTitle>Queue New Project</CardTitle>
          <CardDescription>Minimal M2 control panel — submits directly to Worker queue</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={(e) => void handleEnqueue(e)} className="flex flex-col gap-3">
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Project title (e.g. Landing Page Demo)"
              required
              className="h-9 rounded-md border border-border bg-secondary/50 px-3 text-xs text-foreground placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
            />
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Prompt / task brief for the team..."
                required
                className="h-9 flex-1 rounded-md border border-border bg-secondary/50 px-3 text-xs text-foreground placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
              />
              <Button type="submit" size="sm" disabled={submitting || company === null}>
                <Send className="h-3.5 w-3.5" />
                <span>{submitting ? 'Queuing...' : 'Queue Task'}</span>
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              Projects ({projects.length})
            </h2>
          </div>

          {projects.length === 0 ? (
            <Card>
              <CardContent className="py-8 text-center text-xs text-muted-foreground">
                No queued or running projects yet.
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-2.5">
              {projects.map((project) => {
                const isSelected = project.id === selectedProjectId;
                return (
                  <Card
                    key={project.id}
                    onClick={() => setSelectedProjectId(project.id)}
                    className={
                      isSelected
                        ? 'cursor-pointer border-zinc-500 transition-colors'
                        : 'cursor-pointer transition-colors hover:border-zinc-700'
                    }
                  >
                    <CardHeader className="flex-row items-start justify-between gap-3 space-y-0 pb-2">
                      <div className="min-w-0 space-y-1">
                        <CardTitle className="truncate">{project.title}</CardTitle>
                        <CardDescription className="truncate font-mono text-[11px]">
                          {project.slug} · node: {project.current_node_id ?? '—'} · retries:{' '}
                          {project.retry_count}
                        </CardDescription>
                      </div>
                      <Badge variant={getStatusBadgeVariant(project.status)}>{project.status}</Badge>
                    </CardHeader>
                    <CardContent className="flex items-center justify-between gap-2 pt-1">
                      <p className="truncate text-xs text-muted-foreground">{project.prompt}</p>
                      <div
                        className="flex shrink-0 items-center gap-1.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {(project.status === 'running' || project.status === 'queued') && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void sendControlCommand(project, 'pause')}
                          >
                            <Pause className="h-3 w-3" />
                            <span>Pause</span>
                          </Button>
                        )}
                        {project.status === 'paused' && (
                          <Button
                            variant="default"
                            size="sm"
                            onClick={() => void sendControlCommand(project, 'resume')}
                          >
                            <Play className="h-3 w-3" />
                            <span>Resume</span>
                          </Button>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </section>

        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <MessageSquare className="h-3.5 w-3.5 text-muted-foreground" />
              <h2 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Live Summary Feed {selectedProject ? `· ${selectedProject.title}` : ''}
              </h2>
            </div>
          </div>

          <Card>
            <CardContent className="max-h-96 space-y-3 overflow-y-auto py-4 scrollbar-none">
              {messages.length === 0 ? (
                <p className="py-6 text-center text-xs text-muted-foreground">
                  {selectedProject
                    ? 'Waiting for concise step summaries from Worker...'
                    : 'Select a project to inspect live summaries.'}
                </p>
              ) : (
                messages.map((msg) => (
                  <div
                    key={msg.id}
                    className="space-y-1 rounded-lg border border-border/70 bg-secondary/40 p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {msg.step_status}
                      </Badge>
                      <span className="font-mono text-[10px] text-zinc-500">
                        {new Date(msg.created_at).toLocaleTimeString()}
                      </span>
                    </div>
                    <p className="text-xs leading-relaxed text-zinc-200">{msg.summary_text}</p>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </section>
      </div>
    </div>
  );
}
