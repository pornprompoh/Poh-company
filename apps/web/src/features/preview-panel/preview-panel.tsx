import type { Project, ScreenshotViewport } from '@poh-company/shared';
import { useState } from 'react';
import { PreviewToolbar } from '@/features/preview-panel/preview-toolbar';
import { ScreenshotViewer } from '@/features/preview-panel/screenshot-viewer';
import { useProjectScreenshots } from '@/features/preview-panel/use-project-screenshots';

export interface PreviewPanelProps {
  readonly project: Project | null;
  readonly isReadOnlyVisitor?: boolean;
}

export function PreviewPanel({ project, isReadOnlyVisitor = false }: PreviewPanelProps) {
  const [viewport, setViewport] = useState<ScreenshotViewport>(1440);
  const { screenshots, loading, clearing, error, clearProjectCache } = useProjectScreenshots(
    project?.id ?? null,
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PreviewToolbar
        project={project}
        viewport={viewport}
        onViewportChange={setViewport}
        totalCount={screenshots.length}
        clearing={clearing}
        isReadOnlyVisitor={isReadOnlyVisitor}
        onClearCache={clearProjectCache}
      />

      {error !== null && (
        <p className="shrink-0 px-3 pt-2 text-xs text-red-400" role="alert">
          {error}
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto p-3 scrollbar-none">
        <ScreenshotViewer
          screenshots={screenshots}
          viewport={viewport}
          loading={loading}
          hasProject={project !== null}
        />
      </div>
    </div>
  );
}
