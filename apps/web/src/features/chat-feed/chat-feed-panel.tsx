import {
  LOOP_GUARDRAILS,
  type Agent,
  type Project,
  type ProjectStatus,
} from '@poh-company/shared';
import { Pause, Play, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ChatMessageItem } from '@/features/chat-feed/chat-message-item';
import { ProjectPromptBar, type PromptBarMode } from '@/features/chat-feed/project-prompt-bar';
import { QueueStatusPill } from '@/features/chat-feed/queue-status-pill';
import { useProjectMessages } from '@/features/chat-feed/use-project-messages';

export interface ChatFeedPanelProps {
  readonly companyReady: boolean;
  readonly hasOnlineWorker: boolean;
  readonly projects: readonly Project[];
  readonly queuePositionMap: ReadonlyMap<string, number>;
  readonly queuedCount: number;
  readonly selectedProjectId: string | null;
  readonly onSelectProject: (projectId: string) => void;
  readonly agentMap: ReadonlyMap<string, Agent>;
  readonly projectError: string | null;
  readonly onCreateProject: (title: string, prompt: string) => Promise<void>;
  readonly onSubmitRevision: (projectId: string, revisionPrompt: string) => Promise<void>;
  readonly onPauseProject: (project: Project) => Promise<void>;
  readonly onResumeProject: (project: Project) => Promise<void>;
}

function getStatusBadgeVariant(status: ProjectStatus): 'online' | 'stale' | 'secondary' {
  if (status === 'running' || status === 'done') {
    return 'online';
  }
  if (status === 'paused' || status === 'failed') {
    return 'stale';
  }
  return 'secondary';
}

export function ChatFeedPanel({
  companyReady,
  hasOnlineWorker,
  projects,
  queuePositionMap,
  queuedCount,
  selectedProjectId,
  onSelectProject,
  agentMap,
  projectError,
  onCreateProject,
  onSubmitRevision,
  onPauseProject,
  onResumeProject,
}: ChatFeedPanelProps) {
  const selectedProject = projects.find((item) => item.id === selectedProjectId) ?? null;
  const selectedQueuePosition =
    selectedProject !== null ? (queuePositionMap.get(selectedProject.id) ?? null) : null;
  const { messages, loading: messagesLoading, error: messagesError } =
    useProjectMessages(selectedProjectId);

  const [promptMode, setPromptMode] = useState<PromptBarMode>(
    selectedProject === null ? 'new' : 'revision',
  );

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);

  useEffect(() => {
    if (selectedProject === null) {
      setPromptMode('new');
    }
  }, [selectedProject]);

  const handleScroll = (): void => {
    const el = scrollRef.current;
    if (el === null) {
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    pinnedToBottomRef.current = distanceFromBottom < 48;
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (el === null || !pinnedToBottomRef.current) {
      return;
    }
    el.scrollTop = el.scrollHeight;
  }, [messages.length, selectedProjectId]);

  const activeError = projectError ?? messagesError;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Compact Project Selector + Status + Pause/Resume Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 px-3 py-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <select
            aria-label="Select project"
            value={selectedProjectId ?? ''}
            onChange={(e) => {
              if (e.target.value.length > 0) {
                onSelectProject(e.target.value);
                setPromptMode('revision');
              }
            }}
            className="h-7 min-w-0 flex-1 truncate rounded-md border border-zinc-800 bg-zinc-900 px-2 text-xs text-zinc-100 focus:border-zinc-600 focus:outline-none"
          >
            {projects.length === 0 ? (
              <option value="">No projects</option>
            ) : (
              projects.map((project) => {
                const queuePos = queuePositionMap.get(project.id);
                return (
                  <option key={project.id} value={project.id}>
                    {queuePos !== undefined ? `[#${queuePos}] ${project.title}` : project.title}
                  </option>
                );
              })
            )}
          </select>

          <Button
            variant={promptMode === 'new' ? 'secondary' : 'ghost'}
            size="sm"
            className="h-7 shrink-0 px-2 text-[11px]"
            onClick={() =>
              setPromptMode((prev) =>
                prev === 'new' && selectedProject !== null ? 'revision' : 'new',
              )
            }
          >
            <Plus className="h-3 w-3" />
            <span>New</span>
          </Button>
        </div>

        {selectedProject !== null && (
          <div className="flex shrink-0 items-center gap-1.5">
            <Badge variant={getStatusBadgeVariant(selectedProject.status)} className="text-[10px]">
              {selectedQueuePosition !== null
                ? `queued #${selectedQueuePosition}`
                : selectedProject.status}
            </Badge>

            {selectedProject.retry_count > 0 && (
              <span className="font-mono text-[10px] text-amber-400">
                r:{selectedProject.retry_count}/{LOOP_GUARDRAILS.defaultMaxRetries}
              </span>
            )}

            {(selectedProject.status === 'running' || selectedProject.status === 'queued') && (
              <Button
                variant="outline"
                size="sm"
                className="h-7 px-2 text-[11px]"
                onClick={() => void onPauseProject(selectedProject)}
              >
                <Pause className="h-3 w-3" />
                <span>Pause</span>
              </Button>
            )}

            {selectedProject.status === 'paused' && (
              <Button
                variant="default"
                size="sm"
                className="h-7 px-2 text-[11px]"
                onClick={() => void onResumeProject(selectedProject)}
              >
                <Play className="h-3 w-3" />
                <span>Resume</span>
              </Button>
            )}
          </div>
        )}

        {(!hasOnlineWorker || queuedCount > 0) && (
          <div className="w-full pt-0.5">
            <QueueStatusPill
              hasOnlineWorker={hasOnlineWorker}
              queuedCount={queuedCount}
              selectedQueuePosition={selectedQueuePosition}
            />
          </div>
        )}
      </div>

      {activeError !== null && (
        <p className="shrink-0 px-3 pt-2 text-xs text-red-400" role="alert">
          {activeError}
        </p>
      )}

      {/* Independent Scrolling Handoff Messages List */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3 scrollbar-none"
      >
        {messagesLoading ? (
          <div className="space-y-2">
            <div className="h-16 animate-pulse rounded-lg border border-zinc-800/70 bg-zinc-900/40" />
            <div className="h-16 animate-pulse rounded-lg border border-zinc-800/70 bg-zinc-900/40" />
          </div>
        ) : messages.length === 0 ? (
          <div className="flex h-full items-center justify-center py-10 text-center font-mono text-xs text-zinc-600">
            {selectedProject === null
              ? 'Queue a project below to start.'
              : 'Waiting for agent handoff summaries...'}
          </div>
        ) : (
          messages.map((message) => (
            <ChatMessageItem key={message.id} message={message} agentMap={agentMap} />
          ))
        )}
      </div>

      {/* Prompt Bar (New Project or Revision on Selected Project) */}
      <ProjectPromptBar
        mode={promptMode}
        selectedProject={selectedProject}
        disabled={!companyReady}
        onCreateProject={async (title, prompt) => {
          await onCreateProject(title, prompt);
          setPromptMode('revision');
        }}
        onSubmitRevision={onSubmitRevision}
      />
    </div>
  );
}
