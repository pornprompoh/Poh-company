import type { ProjectScreenshot, ScreenshotViewport } from '@poh-company/shared';
import { useCallback, useEffect, useState } from 'react';
import { getSupabaseClient } from '@/core/supabase-client';

const SCREENSHOT_BUCKET = 'project-screenshots';
const SIGNED_URL_TTL_SECONDS = 3600;

export interface ScreenshotWithSignedUrl extends ProjectScreenshot {
  readonly signedUrl: string | null;
}

export interface UseProjectScreenshotsResult {
  readonly screenshots: readonly ScreenshotWithSignedUrl[];
  readonly loading: boolean;
  readonly clearing: boolean;
  readonly error: string | null;
  readonly clearProjectCache: () => Promise<void>;
  readonly refresh: () => Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isScreenshotViewport(value: unknown): value is ScreenshotViewport {
  return value === 1440 || value === 390;
}

function parseProjectScreenshot(row: unknown): ProjectScreenshot | null {
  if (!isRecord(row)) {
    return null;
  }

  const { id, project_id, viewport, storage_path, created_at, expires_at } = row;
  if (
    typeof id !== 'string' ||
    typeof project_id !== 'string' ||
    !isScreenshotViewport(viewport) ||
    typeof storage_path !== 'string' ||
    typeof created_at !== 'string' ||
    typeof expires_at !== 'string'
  ) {
    return null;
  }

  return {
    id,
    project_id,
    viewport,
    storage_path,
    created_at,
    expires_at,
  };
}

async function signScreenshotRows(
  rows: readonly ProjectScreenshot[],
): Promise<ScreenshotWithSignedUrl[]> {
  if (rows.length === 0) {
    return [];
  }

  const supabase = getSupabaseClient();
  const storage = supabase.storage.from(SCREENSHOT_BUCKET);
  const paths = rows.map((row) => row.storage_path);
  const signedMap = new Map<string, string | null>();

  const { data: batchData, error: batchError } = await storage.createSignedUrls(
    paths,
    SIGNED_URL_TTL_SECONDS,
  );

  if (!batchError && Array.isArray(batchData)) {
    for (const item of batchData) {
      if (typeof item.path === 'string' && typeof item.signedUrl === 'string' && !item.error) {
        signedMap.set(item.path, item.signedUrl);
      }
    }
  }

  // Fallback individually for any path not signed in the batch
  const unsignedRows = rows.filter((row) => !signedMap.has(row.storage_path));
  if (unsignedRows.length > 0) {
    await Promise.all(
      unsignedRows.map(async (row) => {
        const { data, error } = await storage.createSignedUrl(
          row.storage_path,
          SIGNED_URL_TTL_SECONDS,
        );
        signedMap.set(row.storage_path, !error && data ? data.signedUrl : null);
      }),
    );
  }

  return rows.map((row) => ({
    ...row,
    signedUrl: signedMap.get(row.storage_path) ?? null,
  }));
}

export function useProjectScreenshots(projectId: string | null): UseProjectScreenshotsResult {
  const [screenshots, setScreenshots] = useState<ScreenshotWithSignedUrl[]>([]);
  const [loading, setLoading] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadScreenshots = useCallback(async (targetProjectId: string): Promise<void> => {
    const supabase = getSupabaseClient();
    const { data, error: queryError } = await supabase
      .from('project_screenshots')
      .select('id, project_id, viewport, storage_path, created_at, expires_at')
      .eq('project_id', targetProjectId)
      .order('created_at', { ascending: false });

    if (queryError) {
      setError(queryError.message);
      return;
    }

    const parsed = (data ?? [])
      .map((row: unknown) => parseProjectScreenshot(row))
      .filter((item): item is ProjectScreenshot => item !== null);

    const signed = await signScreenshotRows(parsed);
    setScreenshots(signed);
    setError(null);
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    if (projectId === null) {
      setScreenshots([]);
      return;
    }
    setLoading(true);
    try {
      await loadScreenshots(projectId);
    } finally {
      setLoading(false);
    }
  }, [loadScreenshots, projectId]);

  useEffect(() => {
    if (projectId === null) {
      setScreenshots([]);
      setLoading(false);
      setError(null);
      return;
    }

    const supabase = getSupabaseClient();
    let active = true;

    const init = async (): Promise<void> => {
      setLoading(true);
      setError(null);

      const { data, error: queryError } = await supabase
        .from('project_screenshots')
        .select('id, project_id, viewport, storage_path, created_at, expires_at')
        .eq('project_id', projectId)
        .order('created_at', { ascending: false });

      if (!active) {
        return;
      }

      if (queryError) {
        setError(queryError.message);
        setLoading(false);
        return;
      }

      const parsed = (data ?? [])
        .map((row: unknown) => parseProjectScreenshot(row))
        .filter((item): item is ProjectScreenshot => item !== null);

      const signed = await signScreenshotRows(parsed);
      if (!active) {
        return;
      }

      setScreenshots(signed);
      setLoading(false);
    };

    void init();

    const channel = supabase
      .channel(`project-screenshots-${projectId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'project_screenshots',
          filter: `project_id=eq.${projectId}`,
        },
        () => {
          if (active) {
            void loadScreenshots(projectId);
          }
        },
      )
      .subscribe();

    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [loadScreenshots, projectId]);

  const clearProjectCache = useCallback(async (): Promise<void> => {
    if (projectId === null) {
      return;
    }

    setClearing(true);
    setError(null);

    try {
      const supabase = getSupabaseClient();
      const { data, error: fetchError } = await supabase
        .from('project_screenshots')
        .select('storage_path')
        .eq('project_id', projectId);

      if (fetchError) {
        setError(fetchError.message);
        return;
      }

      const paths = (data ?? [])
        .map((row: unknown) =>
          isRecord(row) && typeof row.storage_path === 'string' ? row.storage_path : null,
        )
        .filter((path): path is string => path !== null && path.length > 0);

      if (paths.length > 0) {
        const { error: storageError } = await supabase.storage
          .from(SCREENSHOT_BUCKET)
          .remove(paths);

        if (storageError) {
          setError(storageError.message);
          return;
        }
      }

      const { error: deleteError } = await supabase
        .from('project_screenshots')
        .delete()
        .eq('project_id', projectId);

      if (deleteError) {
        setError(deleteError.message);
        return;
      }

      setScreenshots([]);
    } finally {
      setClearing(false);
    }
  }, [projectId]);

  return {
    screenshots,
    loading,
    clearing,
    error,
    clearProjectCache,
    refresh,
  };
}
