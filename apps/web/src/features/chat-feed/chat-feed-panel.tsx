import {
  LOOP_GUARDRAILS,
  type Agent,
  type Project,
  type ProjectStatus,
} from '@poh-company/shared';
import { FolderGit2, FolderPlus, Pause, Play, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ChatMessageItem } from '@/features/chat-feed/chat-message-item';
import { DeleteProjectDialog } from '@/features/chat-feed/delete-project-dialog';
import { ProjectPromptBar, type PromptBarMode } from '@/features/chat-feed/project-prompt-bar';
import { QueueStatusPill } from '@/features/chat-feed/queue-status-pill';
import type { CreateProjectInput } from '@/features/chat-feed/use-company-projects';
import {
  useProjectMessages,
  type UseProjectMessagesResult,
} from '@/features/chat-feed/use-project-messages';

const NEW_PROJECT_OPTION_VALUE = '__new_project__';

export interface ChatFeedPanelProps {
  readonly companyReady: boolean;
  readonly companySlug: string;
  readonly hasOnlineWorker: boolean;
  readonly isReadOnlyVisitor?: boolean;
  readonly projects: readonly Project[];
  readonly queuePositionMap: ReadonlyMap<string, number>;
  readonly queuedCount: number;
  readonly selectedProjectId: string | null;
  readonly onSelectProject: (projectId: string) => void;
  readonly agentMap: ReadonlyMap<string, Agent>;
  readonly projectError: string | null;
  readonly onCreateProject: (input: CreateProjectInput) => Promise<void>;
  readonly onSubmitRevision: (projectId: string, revisionPrompt: string) => Promise<void>;
  readonly onPauseProject: (project: Project) => Promise<void>;
  readonly onResumeProject: (project: Project) => Promise<void>;
  readonly onDeleteProject: (project: Project) => Promise<void>;
  readonly prefetchedMessages?: UseProjectMessagesResult;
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
  companySlug,
  hasOnlineWorker,
  isReadOnlyVisitor = false,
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
  onDeleteProject,
  prefetchedMessages,
}: ChatFeedPanelProps) {
  const selectedProject = projects.find((item) => item.id === selectedProjectId) ?? null;

  const [promptMode, setPromptMode] = useState<PromptBarMode>(
    selectedProject === null && !isReadOnlyVisitor ? 'new' : 'revision',
  );
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  const isDraftingNew = !isReadOnlyVisitor && (promptMode === 'new' || selectedProject === null);
  const activeProject = isDraftingNew ? null : selectedProject;
  const activeQueuePosition =
    activeProject !== null ? (queuePositionMap.get(activeProject.id) ?? null) : null;

  // Reuse parent-fetched project messages when provided to avoid duplicate Supabase queries
  const fallbackMessages = useProjectMessages(
    prefetchedMessages === undefined ? (activeProject?.id ?? null) : null,
  );
  const resolvedMessages =
    activeProject === null
      ? { messages: [], loading: false, error: null }
      : (prefetchedMessages ?? fallbackMessages);
  const { messages, loading: messagesLoading, error: messagesError } = resolvedMessages;

  const feedContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);

  useEffect(() => {
    if (selectedProject === null && !isReadOnlyVisitor) {
      setPromptMode('new');
    }
  }, [isReadOnlyVisitor, selectedProject]);

  const handleScroll = (): void => {
    const el = scrollRef.current;
    if (el === null) {
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    pinnedToBottomRef.current = distanceFromBottom < 48;
  };

  const keepBottomVisibleIfPinned = useCallback((): void => {
    const el = scrollRef.current;
    if (el === null || !pinnedToBottomRef.current) {
      return;
    }
    el.scrollTop = el.scrollHeight;
  }, []);

  useEffect(() => {
    keepBottomVisibleIfPinned();
  }, [messages.length, activeProject?.id, keepBottomVisibleIfPinned]);

  // Preserve stick-to-bottom automatically whenever the Feed viewport shrinks (e.g. prompt composer expands)
  useEffect(() => {
    const el = scrollRef.current;
    if (el === null || typeof ResizeObserver === 'undefined') {
      return;
    }

    const observer = new ResizeObserver(() => {
      keepBottomVisibleIfPinned();
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [keepBottomVisibleIfPinned]);

  const activeError = projectError ?? messagesError;

  return (
    <div ref={feedContainerRef} className="flex h-full min-h-0 flex-col">
      {/* Compact Project Selector + Status + Pause/Resume Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 px-3 py-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <select
            aria-label="Select project"
            value={isDraftingNew ? NEW_PROJECT_OPTION_VALUE : (selectedProjectId ?? '')}
            onChange={(e) => {
              const value = e.target.value;
              if (value === NEW_PROJECT_OPTION_VALUE) {
                setPromptMode('new');
                return;
              }
              if (value.length > 0) {
                onSelectProject(value);
                setPromptMode('revision');
              }
            }}
            className="h-7 min-w-0 flex-1 truncate rounded-md border border-zinc-800 bg-zinc-900 px-2 text-xs text-zinc-100 focus:border-zinc-600 focus:outline-none"
          >
            {isDraftingNew && (
              <option value={NEW_PROJECT_OPTION_VALUE}>New project...</option>
            )}
            {projects.length === 0 ? (
              !isDraftingNew && <option value="">No projects</option>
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

          {!isReadOnlyVisitor && (
            <Button
              variant={isDraftingNew ? 'secondary' : 'ghost'}
              size="sm"
              className="h-7 shrink-0 px-2 text-[11px]"
              onClick={() =>
                setPromptMode((prev) =>
                  prev === 'new' && selectedProject !== null ? 'revision' : 'new',
                )
              }
              title={
                isDraftingNew && selectedProject !== null
                  ? 'Back to selected project chat'
                  : 'Clear chat view to create a new project'
              }
            >
              <Plus className="h-3 w-3" />
              <span>New</span>
            </Button>
          )}

          {!isReadOnlyVisitor && activeProject !== null && (
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 shrink-0 text-zinc-500 hover:bg-red-500/10 hover:text-red-400"
              disabled={activeProject.status === 'running'}
              onClick={() => setDeleteDialogOpen(true)}
              aria-label="ลบโปรเจกต์ถาวร"
              title={
                activeProject.status === 'running'
                  ? 'กด Pause ก่อนลบโปรเจกต์ที่กำลังทำงานอยู่'
                  : 'ลบโปรเจกต์ถาวร'
              }
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>

        {activeProject !== null && (
          <div className="flex shrink-0 items-center gap-1.5">
            {!isReadOnlyVisitor && activeProject.github_repo_mode === 'auto_create' && (
              <span
                className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400"
                title="New dedicated GitHub repository"
              >
                <FolderPlus className="h-2.5 w-2.5" />
                <span>new</span>
              </span>
            )}
            {!isReadOnlyVisitor && activeProject.github_repo_mode === 'single_repo' && (
              <span
                className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400"
                title={activeProject.github_target_repo ?? 'Existing target repository'}
              >
                <FolderGit2 className="h-2.5 w-2.5" />
                <span className="max-w-20 truncate">
                  {activeProject.github_target_repo ?? 'existing'}
                </span>
              </span>
            )}

            <Badge variant={getStatusBadgeVariant(activeProject.status)} className="text-[10px]">
              {activeQueuePosition !== null
                ? `queued #${activeQueuePosition}`
                : activeProject.status}
            </Badge>

            {activeProject.retry_count > 0 && (
              <span className="font-mono text-[10px] text-amber-400">
                r:{activeProject.retry_count}/{LOOP_GUARDRAILS.defaultMaxRetries}
              </span>
            )}

            {!isReadOnlyVisitor &&
              (activeProject.status === 'running' || activeProject.status === 'queued') && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-[11px]"
                  onClick={() => void onPauseProject(activeProject)}
                >
                  <Pause className="h-3 w-3" />
                  <span>Pause</span>
                </Button>
              )}

            {!isReadOnlyVisitor && activeProject.status === 'paused' && (
              <Button
                variant="default"
                size="sm"
                className="h-7 px-2 text-[11px]"
                onClick={() => void onResumeProject(activeProject)}
              >
                <Play className="h-3 w-3" />
                <span>Resume</span>
              </Button>
            )}
          </div>
        )}

        {!isReadOnlyVisitor && (!hasOnlineWorker || queuedCount > 0) && (
          <div className="w-full pt-0.5">
            <QueueStatusPill
              hasOnlineWorker={hasOnlineWorker}
              queuedCount={queuedCount}
              selectedQueuePosition={activeQueuePosition}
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
        {isDraftingNew ? (
          <div className="flex h-full flex-col items-center justify-center gap-1.5 py-10 text-center">
            <p className="font-mono text-xs text-zinc-400">New project</p>
            <p className="max-w-xs text-[11px] text-zinc-600">
              Choose New Repo or Existing Repo below and describe what to build.
            </p>
          </div>
        ) : activeProject === null ? (
          <div className="flex h-full items-center justify-center py-10 text-center font-mono text-xs text-zinc-600">
            No projects in this office yet.
          </div>
        ) : messagesLoading ? (
          <div className="space-y-2">
            <div className="h-16 animate-pulse rounded-lg border border-zinc-800/70 bg-zinc-900/40" />
            <div className="h-16 animate-pulse rounded-lg border border-zinc-800/70 bg-zinc-900/40" />
          </div>
        ) : messages.length === 0 ? (
          <div className="flex h-full items-center justify-center py-10 text-center font-mono text-xs text-zinc-600">
            Waiting for agent handoff summaries...
          </div>
        ) : (
          messages.map((message) => (
            <ChatMessageItem key={message.id} message={message} agentMap={agentMap} />
          ))
        )}
      </div>

      {/* Prompt Bar (Owner only — hidden in Read-Only Visitor Mode) */}
      {!isReadOnlyVisitor && (
        <ProjectPromptBar
          mode={isDraftingNew ? 'new' : 'revision'}
          selectedProject={activeProject}
          disabled={!companyReady}
          feedContainerRef={feedContainerRef}
          onCreateProject={async (input) => {
            await onCreateProject(input);
            setPromptMode('revision');
          }}
          onSubmitRevision={onSubmitRevision}
          onPromptHeightChange={keepBottomVisibleIfPinned}
        />
      )}

      {/* Safe Typed Confirmation Modal for Permanent Deletion (Owner only) */}
      {!isReadOnlyVisitor && (
        <DeleteProjectDialog
          open={deleteDialogOpen}
          project={activeProject}
          companySlug={companySlug}
          onClose={() => setDeleteDialogOpen(false)}
          onConfirmDelete={onDeleteProject}
        />
      )}
    </div>
  );
}
