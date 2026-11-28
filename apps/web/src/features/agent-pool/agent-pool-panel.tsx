import type { Agent } from '@poh-company/shared';
import { ArrowRight, Pencil, Plus, Search, Trash2, Users } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { AgentFormDrawer } from '@/features/agent-pool/agent-form-drawer';
import { useAgentPool } from '@/features/agent-pool/use-agent-pool';
import { cn } from '@/lib/utils';

export interface AgentPoolPanelProps {
  readonly localOllamaModels?: readonly string[];
}

const CONFIRM_RESET_MS = 3500;

export function AgentPoolPanel({ localOllamaModels = [] }: AgentPoolPanelProps) {
  const { agents, loading, error, createAgent, updateAgent, deleteAgent } = useAgentPool();

  const [query, setQuery] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingAgent, setEditingAgent] = useState<Agent | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    if (confirmDeleteId === null) {
      return;
    }
    const timer = window.setTimeout(() => {
      setConfirmDeleteId(null);
    }, CONFIRM_RESET_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [confirmDeleteId]);

  const filteredAgents = useMemo(() => {
    const clean = query.trim().toLowerCase();
    if (clean.length === 0) {
      return agents;
    }
    return agents.filter(
      (agent) =>
        agent.name.toLowerCase().includes(clean) ||
        agent.role_key.toLowerCase().includes(clean) ||
        agent.primary_model.toLowerCase().includes(clean) ||
        agent.fallback_model.toLowerCase().includes(clean),
    );
  }, [agents, query]);

  const handleOpenCreate = (): void => {
    setEditingAgent(null);
    setDrawerOpen(true);
  };

  const handleOpenEdit = (agent: Agent): void => {
    setEditingAgent(agent);
    setDrawerOpen(true);
  };

  const handleDeleteClick = async (agent: Agent): Promise<void> => {
    if (confirmDeleteId !== agent.id) {
      setConfirmDeleteId(agent.id);
      return;
    }

    setConfirmDeleteId(null);
    setDeletingId(agent.id);
    try {
      await deleteAgent(agent.id);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <>
      <Card className="bg-zinc-900/60">
        <CardHeader className="flex flex-col gap-3 space-y-0 pb-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-zinc-400" />
            <CardTitle>Agent Pool</CardTitle>
            <Badge variant="outline" className="font-mono text-[10px]">
              {agents.length}
            </Badge>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative flex-1 sm:w-52">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              <input
                type="text"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Filter role or model..."
                className="h-8 w-full rounded-md border border-zinc-800 bg-zinc-950/70 pl-8 pr-2.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none"
              />
            </div>

            <Button size="sm" className="h-8 shrink-0 px-3 text-xs" onClick={handleOpenCreate}>
              <Plus className="h-3.5 w-3.5" />
              <span>New Agent</span>
            </Button>
          </div>
        </CardHeader>

        <CardContent className="space-y-3">
          {error !== null && (
            <p className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              {error}
            </p>
          )}

          {loading ? (
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 6 }).map((_, index) => (
                <div
                  key={index}
                  className="h-24 animate-pulse rounded-lg border border-zinc-800/80 bg-zinc-950/50"
                />
              ))}
            </div>
          ) : filteredAgents.length === 0 ? (
            <p className="py-8 text-center font-mono text-xs text-zinc-500">
              {agents.length === 0 ? 'No agents in pool yet.' : 'No matching agents.'}
            </p>
          ) : (
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {filteredAgents.map((agent) => {
                const isConfirming = confirmDeleteId === agent.id;
                const isDeleting = deletingId === agent.id;
                const dotColor = agent.sprite_config.color ?? '#71717A';

                return (
                  <div
                    key={agent.id}
                    className="flex flex-col justify-between gap-2.5 rounded-lg border border-zinc-800/80 bg-zinc-950/70 p-3 transition-colors hover:border-zinc-700"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: dotColor }}
                          />
                          <span className="truncate text-xs font-medium text-zinc-100">
                            {agent.name}
                          </span>
                        </div>

                        <span className="shrink-0 rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                          {agent.allowed_tools.length} tools
                        </span>
                      </div>

                      <p className="truncate font-mono text-[10px] text-zinc-500">
                        {agent.role_key}
                      </p>

                      <div className="flex items-center gap-1 font-mono text-[10px] text-zinc-300">
                        <span className="truncate rounded bg-zinc-900 px-1.5 py-0.5">
                          {agent.primary_model}
                        </span>
                        <ArrowRight className="h-3 w-3 shrink-0 text-zinc-600" />
                        <span className="truncate rounded bg-zinc-900 px-1.5 py-0.5 text-zinc-400">
                          {agent.fallback_model}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 border-t border-zinc-800/60 pt-2">
                      <span className="truncate font-mono text-[10px] text-zinc-500">
                        {agent.sprite_config.variant ?? 'default'}
                      </span>

                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 px-2 text-[11px] text-zinc-300 hover:text-white"
                          onClick={() => handleOpenEdit(agent)}
                        >
                          <Pencil className="h-3 w-3" />
                          <span>Edit</span>
                        </Button>

                        <Button
                          variant={isConfirming ? 'outline' : 'ghost'}
                          size="sm"
                          disabled={isDeleting}
                          onClick={() => void handleDeleteClick(agent)}
                          className={cn(
                            'h-6 px-2 text-[11px]',
                            isConfirming
                              ? 'border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20 hover:text-red-200'
                              : 'text-zinc-500 hover:text-red-300',
                          )}
                          title={
                            isConfirming
                              ? 'Also removes this agent from all company desks'
                              : 'Delete agent'
                          }
                        >
                          <Trash2 className="h-3 w-3" />
                          {isConfirming && <span>Confirm?</span>}
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      <AgentFormDrawer
        open={drawerOpen}
        agent={editingAgent}
        localOllamaModels={localOllamaModels}
        onClose={() => setDrawerOpen(false)}
        onCreate={createAgent}
        onUpdate={updateAgent}
      />
    </>
  );
}
