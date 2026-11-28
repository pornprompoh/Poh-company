import {
  SCREENSHOT_POLICY,
  type ProjectScreenshot,
  type ScreenshotViewport,
} from '@poh-company/shared';
import type { SupabaseAdminClient } from '../core/supabase-admin.js';

export const PROJECT_SCREENSHOTS_BUCKET = 'project-screenshots';
export const MAX_SCREENSHOT_FILE_BYTES = 2_097_152; // 2 MB bucket file_size_limit

export interface InsertScreenshotRecordInput {
  readonly project_id: string;
  readonly viewport: ScreenshotViewport;
  readonly storage_path: string;
  readonly expires_at: string;
}

export interface StorageCleanerStore {
  uploadWebp(storagePath: string, buffer: Buffer): Promise<void>;
  removeStorageFiles(paths: readonly string[]): Promise<void>;
  insertScreenshotRecord(input: InsertScreenshotRecordInput): Promise<ProjectScreenshot>;
  listProjectScreenshotsDesc(projectId: string): Promise<readonly ProjectScreenshot[]>;
  listExpiredScreenshots(beforeIso: string): Promise<readonly ProjectScreenshot[]>;
  listAllScreenshots(): Promise<readonly ProjectScreenshot[]>;
  deleteScreenshotRecords(ids: readonly string[]): Promise<void>;
}

export interface StorageCleanerOptions {
  readonly supabase?: SupabaseAdminClient;
  readonly store?: StorageCleanerStore;
  readonly defaultMaxCap?: number;
}

export interface UploadAndRotateInput {
  readonly projectId: string;
  readonly companySlug: string;
  readonly projectSlug: string;
  readonly viewport: ScreenshotViewport;
  readonly webpBuffer: Buffer;
  readonly maxCap?: number;
  readonly now?: Date;
}

export interface CleanupResult {
  readonly deletedCount: number;
  readonly deletedPaths: readonly string[];
}

export interface UploadAndRotateResult {
  readonly screenshot: ProjectScreenshot;
  readonly rotatedCleanup: CleanupResult;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseScreenshotRow(row: unknown): ProjectScreenshot | null {
  if (!isRecord(row)) {
    return null;
  }

  const { id, project_id, viewport, storage_path, created_at, expires_at } = row;
  if (
    typeof id !== 'string' ||
    typeof project_id !== 'string' ||
    (viewport !== 1440 && viewport !== 390) ||
    typeof storage_path !== 'string' ||
    typeof created_at !== 'string' ||
    typeof expires_at !== 'string'
  ) {
    return null;
  }

  return { id, project_id, viewport, storage_path, created_at, expires_at };
}

function sanitizePathSegment(segment: string): string {
  const cleaned = segment
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned.length > 0 ? cleaned : 'unknown';
}

function clampCap(requested?: number): number {
  const value = requested ?? SCREENSHOT_POLICY.maxCapPerProject;
  if (value < SCREENSHOT_POLICY.minCapPerProject) {
    return SCREENSHOT_POLICY.minCapPerProject;
  }
  if (value > SCREENSHOT_POLICY.maxCapPerProject) {
    return SCREENSHOT_POLICY.maxCapPerProject;
  }
  return value;
}

export function createSupabaseStorageCleanerStore(
  supabase: SupabaseAdminClient,
): StorageCleanerStore {
  return {
    async uploadWebp(storagePath: string, buffer: Buffer): Promise<void> {
      const { error } = await supabase.storage
        .from(PROJECT_SCREENSHOTS_BUCKET)
        .upload(storagePath, buffer, {
          contentType: 'image/webp',
          upsert: false,
        });

      if (error) {
        throw new Error(`Failed to upload WebP "${storagePath}": ${error.message}`);
      }
    },

    async removeStorageFiles(paths: readonly string[]): Promise<void> {
      if (paths.length === 0) {
        return;
      }
      const { error } = await supabase.storage
        .from(PROJECT_SCREENSHOTS_BUCKET)
        .remove([...paths]);

      if (error) {
        throw new Error(`Failed to remove screenshot files from Storage: ${error.message}`);
      }
    },

    async insertScreenshotRecord(input: InsertScreenshotRecordInput): Promise<ProjectScreenshot> {
      const { data, error } = await supabase
        .from('project_screenshots')
        .insert(input)
        .select('id, project_id, viewport, storage_path, created_at, expires_at')
        .single();

      if (error) {
        throw new Error(`Failed to insert project_screenshots row: ${error.message}`);
      }

      const parsed = parseScreenshotRow(data);
      if (parsed === null) {
        throw new Error('Malformed project_screenshots record returned after insert.');
      }
      return parsed;
    },

    async listProjectScreenshotsDesc(projectId: string): Promise<readonly ProjectScreenshot[]> {
      const { data, error } = await supabase
        .from('project_screenshots')
        .select('id, project_id, viewport, storage_path, created_at, expires_at')
        .eq('project_id', projectId)
        .order('created_at', { ascending: false });

      if (error) {
        throw new Error(`Failed to list screenshots for project "${projectId}": ${error.message}`);
      }

      return (data ?? [])
        .map((row: unknown) => parseScreenshotRow(row))
        .filter((item): item is ProjectScreenshot => item !== null);
    },

    async listExpiredScreenshots(beforeIso: string): Promise<readonly ProjectScreenshot[]> {
      const { data, error } = await supabase
        .from('project_screenshots')
        .select('id, project_id, viewport, storage_path, created_at, expires_at')
        .lt('expires_at', beforeIso);

      if (error) {
        throw new Error(`Failed to query expired screenshots: ${error.message}`);
      }

      return (data ?? [])
        .map((row: unknown) => parseScreenshotRow(row))
        .filter((item): item is ProjectScreenshot => item !== null);
    },

    async listAllScreenshots(): Promise<readonly ProjectScreenshot[]> {
      const { data, error } = await supabase
        .from('project_screenshots')
        .select('id, project_id, viewport, storage_path, created_at, expires_at');

      if (error) {
        throw new Error(`Failed to list all screenshots: ${error.message}`);
      }

      return (data ?? [])
        .map((row: unknown) => parseScreenshotRow(row))
        .filter((item): item is ProjectScreenshot => item !== null);
    },

    async deleteScreenshotRecords(ids: readonly string[]): Promise<void> {
      if (ids.length === 0) {
        return;
      }
      const { error } = await supabase
        .from('project_screenshots')
        .delete()
        .in('id', [...ids]);

      if (error) {
        throw new Error(`Failed to delete project_screenshots rows: ${error.message}`);
      }
    },
  };
}

export class StorageCleanerTool {
  private readonly store: StorageCleanerStore;
  private readonly defaultMaxCap: number;
  private sequenceCounter = 0;

  public constructor(options: StorageCleanerOptions) {
    this.defaultMaxCap = clampCap(options.defaultMaxCap);

    if (options.store !== undefined) {
      this.store = options.store;
    } else if (options.supabase !== undefined) {
      this.store = createSupabaseStorageCleanerStore(options.supabase);
    } else {
      throw new Error('StorageCleanerTool requires either "store" or "supabase".');
    }
  }

  public async uploadAndRotate(input: UploadAndRotateInput): Promise<UploadAndRotateResult> {
    if (input.webpBuffer.byteLength === 0) {
      throw new Error('Cannot upload empty WebP screenshot buffer.');
    }
    if (input.webpBuffer.byteLength > MAX_SCREENSHOT_FILE_BYTES) {
      throw new Error(
        `WebP screenshot (${input.webpBuffer.byteLength} bytes) exceeds 2 MB limit (${MAX_SCREENSHOT_FILE_BYTES} bytes).`,
      );
    }

    const effectiveCap = clampCap(input.maxCap ?? this.defaultMaxCap);
    const now = input.now ?? new Date();
    const expiresAt = new Date(
      now.getTime() + SCREENSHOT_POLICY.retentionDays * 24 * 60 * 60 * 1_000,
    ).toISOString();

    this.sequenceCounter += 1;
    const storagePath = [
      sanitizePathSegment(input.companySlug),
      sanitizePathSegment(input.projectSlug),
      `${input.viewport}px-${now.getTime()}-${this.sequenceCounter}.${SCREENSHOT_POLICY.format}`,
    ].join('/');

    await this.store.uploadWebp(storagePath, input.webpBuffer);
    const screenshot = await this.store.insertScreenshotRecord({
      project_id: input.projectId,
      viewport: input.viewport,
      storage_path: storagePath,
      expires_at: expiresAt,
    });

    const rotatedCleanup = await this.enforceProjectCap(input.projectId, effectiveCap);

    return {
      screenshot,
      rotatedCleanup,
    };
  }

  public async enforceProjectCap(projectId: string, maxCap?: number): Promise<CleanupResult> {
    const cap = clampCap(maxCap ?? this.defaultMaxCap);
    const rows = await this.store.listProjectScreenshotsDesc(projectId);

    if (rows.length <= cap) {
      return { deletedCount: 0, deletedPaths: [] };
    }

    const overflowRows = rows.slice(cap);
    return this.deleteRowsAndStorage(overflowRows);
  }

  public async purgeExpiredScreenshots(now: Date = new Date()): Promise<CleanupResult> {
    const expiredRows = await this.store.listExpiredScreenshots(now.toISOString());
    if (expiredRows.length === 0) {
      return { deletedCount: 0, deletedPaths: [] };
    }

    return this.deleteRowsAndStorage(expiredRows);
  }

  public async clearProjectCache(projectId: string): Promise<CleanupResult> {
    const rows = await this.store.listProjectScreenshotsDesc(projectId);
    if (rows.length === 0) {
      return { deletedCount: 0, deletedPaths: [] };
    }

    return this.deleteRowsAndStorage(rows);
  }

  public async clearAllCache(): Promise<CleanupResult> {
    const rows = await this.store.listAllScreenshots();
    if (rows.length === 0) {
      return { deletedCount: 0, deletedPaths: [] };
    }

    return this.deleteRowsAndStorage(rows);
  }

  private async deleteRowsAndStorage(rows: readonly ProjectScreenshot[]): Promise<CleanupResult> {
    const paths = rows.map((row) => row.storage_path);
    const ids = rows.map((row) => row.id);

    await this.store.removeStorageFiles(paths);
    await this.store.deleteScreenshotRecords(ids);

    return {
      deletedCount: rows.length,
      deletedPaths: paths,
    };
  }
}
