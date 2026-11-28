import type { Project } from '@poh-company/shared';
import { Loader2, Send } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Button } from '@/components/ui/button';

export type PromptBarMode = 'new' | 'revision';

export interface ProjectPromptBarProps {
  readonly mode: PromptBarMode;
  readonly selectedProject: Project | null;
  readonly disabled: boolean;
  readonly onCreateProject: (title: string, prompt: string) => Promise<void>;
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
        await onCreateProject(cleanTitle, cleanPrompt);
        setTitle('');
        setPrompt('');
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
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Project title"
          disabled={disabled || submitting}
          required
          className="h-8 w-full rounded-md border border-zinc-800 bg-zinc-900/70 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-600 focus:outline-none disabled:opacity-50"
        />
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
