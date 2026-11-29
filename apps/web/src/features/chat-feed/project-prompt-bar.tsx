import type { Project, ProjectGithubRepoMode } from '@poh-company/shared';
import { FolderGit2, FolderPlus, Loader2, Send } from 'lucide-react';
import {
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button } from '@/components/ui/button';
import { PromptResizeHandle } from '@/features/chat-feed/prompt-resize-handle';
import type { CreateProjectInput } from '@/features/chat-feed/use-company-projects';
import { useResizablePrompt } from '@/features/chat-feed/use-resizable-prompt';
import { cn } from '@/lib/utils';

export type PromptBarMode = 'new' | 'revision';

export interface ProjectPromptBarProps {
  readonly mode: PromptBarMode;
  readonly selectedProject: Project | null;
  readonly disabled: boolean;
  readonly feedContainerRef: RefObject<HTMLDivElement | null>;
  readonly onCreateProject: (input: CreateProjectInput) => Promise<void>;
  readonly onSubmitRevision: (projectId: string, revisionPrompt: string) => Promise<void>;
  readonly onPromptHeightChange?: (heightPx: number) => void;
}

const NEW_PROJECT_EXTRA_CHROME_PX = 82;

export function ProjectPromptBar({
  mode,
  selectedProject,
  disabled,
  feedContainerRef,
  onCreateProject,
  onSubmitRevision,
  onPromptHeightChange,
}: ProjectPromptBarProps) {
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [repoMode, setRepoMode] = useState<ProjectGithubRepoMode>('auto_create');
  const [submitting, setSubmitting] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const isRevision = mode === 'revision' && selectedProject !== null;
  const isProjectBusy =
    isRevision && (selectedProject.status === 'running' || selectedProject.status === 'queued');

  const {
    effectiveHeightPx,
    minHeightPx,
    maxHeightPx,
    isDragging,
    isExpandedToHalf,
    toggleHalfScreen,
    handleResizePointerDown,
    handleResizeDoubleClick,
    handleResizeKeyDown,
  } = useResizablePrompt({
    feedContainerRef,
    textareaRef,
    value: prompt,
    extraTopChromePx: isRevision ? 0 : NEW_PROJECT_EXTRA_CHROME_PX,
  });

  useLayoutEffect(() => {
    onPromptHeightChange?.(effectiveHeightPx);
  }, [effectiveHeightPx, onPromptHeightChange]);

  const submitCurrentPrompt = async (): Promise<void> => {
    if (disabled || submitting || isProjectBusy) {
      return;
    }

    const cleanPrompt = prompt.trim();
    if (cleanPrompt.length === 0) {
      return;
    }

    setSubmitting(true);
    try {
      if (isRevision) {
        await onSubmitRevision(selectedProject.id, cleanPrompt);
        setPrompt('');
      } else {
        const cleanTitle = title.trim();
        if (cleanTitle.length === 0) {
          return;
        }
        await onCreateProject({
          title: cleanTitle,
          prompt: cleanPrompt,
          githubRepoMode: repoMode,
        });
        setTitle('');
        setPrompt('');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    await submitCurrentPrompt();
  };

  const handleTextareaKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    // Enter submits (with IME composition guard); Shift+Enter inserts a newline
    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      void submitCurrentPrompt();
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="shrink-0 bg-zinc-950/95"
    >
      {/* Top Vertical Resize Handle (drag up to 50% of Feed height, double-click to reset, 1-click 50% toggle) */}
      <PromptResizeHandle
        minHeightPx={minHeightPx}
        maxHeightPx={maxHeightPx}
        currentHeightPx={effectiveHeightPx}
        isDragging={isDragging}
        isExpandedToHalf={isExpandedToHalf}
        onPointerDown={handleResizePointerDown}
        onDoubleClick={handleResizeDoubleClick}
        onKeyDown={handleResizeKeyDown}
        onToggleHalfScreen={toggleHalfScreen}
      />

      <div className="space-y-2 px-3 pb-3 pt-1.5">
        {!isRevision && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                className="inline-flex items-center gap-0.5 rounded-md border border-zinc-800 bg-zinc-900 p-0.5"
                role="group"
                aria-label="GitHub repository mode"
              >
                <button
                  type="button"
                  onClick={() => setRepoMode('auto_create')}
                  disabled={disabled || submitting}
                  className={cn(
                    'inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors disabled:opacity-50',
                    repoMode === 'auto_create'
                      ? 'bg-zinc-800 text-zinc-100'
                      : 'text-zinc-400 hover:text-zinc-200',
                  )}
                >
                  <FolderPlus className="h-3 w-3" />
                  <span>New Repo</span>
                </button>
                <button
                  type="button"
                  onClick={() => setRepoMode('single_repo')}
                  disabled={disabled || submitting}
                  className={cn(
                    'inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors disabled:opacity-50',
                    repoMode === 'single_repo'
                      ? 'bg-zinc-800 text-zinc-100'
                      : 'text-zinc-400 hover:text-zinc-200',
                  )}
                >
                  <FolderGit2 className="h-3 w-3" />
                  <span>Existing Repo</span>
                </button>
              </div>

              <span className="font-mono text-[10px] text-zinc-500">
                {repoMode === 'auto_create' ? 'Auto-creates private repo' : 'Uses repo from .env'}
              </span>
            </div>

            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Project title"
              disabled={disabled || submitting}
              required
              className="h-8 w-full rounded-md border border-zinc-800 bg-zinc-900/70 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-600 focus:outline-none disabled:opacity-50"
            />
          </div>
        )}

        <div className="flex items-end gap-2">
          <textarea
            ref={textareaRef}
            rows={1}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={handleTextareaKeyDown}
            placeholder={
              isProjectBusy
                ? `Working (${selectedProject.status})...`
                : isRevision
                  ? `Revision prompt for ${selectedProject.title}...`
                  : 'Describe what to build...'
            }
            disabled={disabled || submitting || isProjectBusy}
            required
            style={{ height: `${effectiveHeightPx}px` }}
            className={cn(
              'min-h-[44px] flex-1 resize-none overflow-y-auto rounded-md border border-zinc-800 bg-zinc-900/70 px-3 py-2.5 text-xs leading-relaxed text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-600 focus:outline-none disabled:opacity-50 scrollbar-none',
              isDragging ? 'transition-none' : 'transition-[height] duration-150 ease-out',
            )}
          />
          <Button
            type="submit"
            size="sm"
            className="mb-0.5 h-9 shrink-0 px-3"
            disabled={disabled || submitting || isProjectBusy}
            aria-label={isRevision ? 'Submit revision' : 'Queue new project'}
          >
            {submitting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
          </Button>
        </div>
      </div>
    </form>
  );
}
