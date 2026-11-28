import type { Project, ProjectGithubRepoMode } from '@poh-company/shared';
import { FolderGit2, FolderPlus, Loader2, Send } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { CreateProjectInput } from '@/features/chat-feed/use-company-projects';
import { cn } from '@/lib/utils';

export type PromptBarMode = 'new' | 'revision';

export interface ProjectPromptBarProps {
  readonly mode: PromptBarMode;
  readonly selectedProject: Project | null;
  readonly disabled: boolean;
  readonly onCreateProject: (input: CreateProjectInput) => Promise<void>;
  readonly onSubmitRevision: (projectId: string, revisionPrompt: string) => Promise<void>;
}

export function ProjectPromptBar({
  mode,
  selectedProject,
  disabled,
  onCreateProject,
  onSubmitRevision,
}: ProjectPromptBarProps) {
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [repoMode, setRepoMode] = useState<ProjectGithubRepoMode>('auto_create');
  const [targetRepo, setTargetRepo] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const isRevision = mode === 'revision' && selectedProject !== null;
  const isProjectBusy =
    isRevision && (selectedProject.status === 'running' || selectedProject.status === 'queued');

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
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
          ...(repoMode === 'single_repo' && targetRepo.trim().length > 0
            ? { githubTargetRepo: targetRepo.trim() }
            : {}),
        });
        setTitle('');
        setPrompt('');
        setTargetRepo('');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="shrink-0 space-y-2 border-t border-zinc-800/80 bg-zinc-950/95 p-3"
    >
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
                  'inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50',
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
                  'inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50',
                  repoMode === 'single_repo'
                    ? 'bg-zinc-800 text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-200',
                )}
              >
                <FolderGit2 className="h-3 w-3" />
                <span>Existing Repo</span>
              </button>
            </div>

            {repoMode === 'auto_create' && (
              <span className="font-mono text-[10px] text-zinc-500">
                Auto-creates private repo
              </span>
            )}
          </div>

          {repoMode === 'single_repo' && (
            <input
              type="text"
              value={targetRepo}
              onChange={(e) => setTargetRepo(e.target.value)}
              placeholder="Target repo (blank = default from .env, or owner/repo)"
              disabled={disabled || submitting}
              className="h-7 w-full rounded-md border border-zinc-800 bg-zinc-900/60 px-2.5 font-mono text-[11px] text-zinc-200 placeholder:text-zinc-600 focus:border-zinc-600 focus:outline-none disabled:opacity-50"
            />
          )}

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

      <div className="flex items-center gap-2">
        <input
          type="text"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={
            isProjectBusy
              ? `Working (${selectedProject.status})...`
              : isRevision
                ? `Revision prompt for ${selectedProject.title}...`
                : 'Describe what to build...'
          }
          disabled={disabled || submitting || isProjectBusy}
          required
          className="h-8 flex-1 rounded-md border border-zinc-800 bg-zinc-900/70 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-600 focus:outline-none disabled:opacity-50"
        />
        <Button
          type="submit"
          size="sm"
          className="h-8 shrink-0 px-3"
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
    </form>
  );
}
