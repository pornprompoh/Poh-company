import type { Project, ProjectStatus } from '@poh-company/shared';
import { getSupabaseClient } from '@/core/supabase-client';

export const PROJECT_SCREENSHOTS_BUCKET = 'project-screenshots';
const STORAGE_REMOVE_BATCH_SIZE = 100;
const STORAGE_LIST_PAGE_SIZE = 100;

export interface ProjectDeletionImpact {
  readonly projectId: string;
  readonly projectTitle: string;
  readonly projectSlug: string;
  readonly messageCount: number;
  readonly screenshotCount: number;
  readonly storagePaths: readonly string[];
}

export interface DeleteProjectResult {
  readonly deletedStorageFiles: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function sanitizeStorageSegment(segment: string): string {
  const cleaned = segment
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned.length > 0 ? cleaned : 'unknown';
}

export function isConfirmationNameMatched(input: string, projectTitle: string): boolean {
  const expected = projectTitle.trim();
  if (expected.length === 0) {
    return false;
  }
  return input.trim() === expected;
}

async function listStoragePrefixPaths(prefix: string): Promise<string[]> {
  if (prefix.trim().length === 0) {
    return [];
  }

  const supabase = getSupabaseClient();
  const collected: string[] = [];
  let offset = 0;

  while (true) {
    const { data, error } = await supabase.storage
      .from(PROJECT_SCREENSHOTS_BUCKET)
      .list(prefix, {
        limit: STORAGE_LIST_PAGE_SIZE,
        offset,
      });

    if (error || !Array.isArray(data) || data.length === 0) {
      break;
    }

    for (const item of data) {
      // Skip virtual folder placeholders (id === null) and empty names
      if (item.id !== null && typeof item.name === 'string' && item.name.length > 0) {
        collected.push(`${prefix}/${item.name}`);
      }
    }

    if (data.length < STORAGE_LIST_PAGE_SIZE) {
      break;
    }
    offset += STORAGE_LIST_PAGE_SIZE;
  }

  return collected;
}

export async function getProjectDeletionImpact(
  project: Project,
  companySlug: string,
): Promise<ProjectDeletionImpact> {
  const supabase = getSupabaseClient();
  const folderPrefix =
    companySlug.trim().length > 0
      ? `${sanitizeStorageSegment(companySlug)}/${sanitizeStorageSegment(project.slug)}`
      : '';

  const [messagesRes, screenshotsRes, bucketPaths] = await Promise.all([
    supabase
      .from('project_messages')
      .select('id', { count: 'exact', head: true })
      .eq('project_id', project.id),
    supabase
      .from('project_screenshots')
      .select('storage_path')
      .eq('project_id', project.id),
    listStoragePrefixPaths(folderPrefix),
  ]);

  if (messagesRes.error) {
    throw new Error(`ไม่สามารถตรวจสอบจำนวนข้อความแชตได้: ${messagesRes.error.message}`);
  }
  if (screenshotsRes.error) {
    throw new Error(`ไม่สามารถตรวจสอบรายการภาพแคปได้: ${screenshotsRes.error.message}`);
  }

  const dbPaths = (screenshotsRes.data ?? [])
    .map((row: unknown) =>
      isRecord(row) && typeof row.storage_path === 'string' ? row.storage_path.trim() : '',
    )
    .filter((path) => path.length > 0);

  const uniquePaths = new Set<string>([...dbPaths, ...bucketPaths]);

  return {
    projectId: project.id,
    projectTitle: project.title,
    projectSlug: project.slug,
    messageCount: messagesRes.count ?? 0,
    screenshotCount: dbPaths.length,
    storagePaths: Array.from(uniquePaths),
  };
}

export async function deleteProjectPermanently(
  project: Project,
  companySlug: string,
): Promise<DeleteProjectResult> {
  if (project.status === 'running') {
    throw new Error('ไม่สามารถลบโปรเจกต์ที่กำลังทำงานอยู่ได้ กรุณากด Pause ก่อนทำการลบ');
  }

  const supabase = getSupabaseClient();

  // Re-check latest status in DB to prevent race conditions with an active Worker
  const { data: latestRow, error: statusError } = await supabase
    .from('projects')
    .select('status')
    .eq('id', project.id)
    .maybeSingle();

  if (statusError) {
    throw new Error(`ไม่สามารถตรวจสอบสถานะโปรเจกต์ล่าสุดได้: ${statusError.message}`);
  }

  const latestStatus =
    isRecord(latestRow) && typeof latestRow.status === 'string'
      ? (latestRow.status as ProjectStatus)
      : null;

  if (latestStatus === 'running') {
    throw new Error('ไม่สามารถลบโปรเจกต์ที่กำลังทำงานอยู่ได้ กรุณากด Pause ก่อนทำการลบ');
  }

  // Collect all storage paths (DB rows + Bucket folder prefix scan)
  const impact = await getProjectDeletionImpact(project, companySlug);

  // Step 1 (Fail-Safe): Delete ALL WebP files from Supabase Storage FIRST before touching DB
  if (impact.storagePaths.length > 0) {
    for (let i = 0; i < impact.storagePaths.length; i += STORAGE_REMOVE_BATCH_SIZE) {
      const batch = impact.storagePaths.slice(i, i + STORAGE_REMOVE_BATCH_SIZE);
      const { error: removeError } = await supabase.storage
        .from(PROJECT_SCREENSHOTS_BUCKET)
        .remove([...batch]);

      if (removeError) {
        throw new Error(
          `ลบไฟล์ภาพใน Supabase Storage ไม่สำเร็จ (หยุดการลบเพื่อป้องกันไฟล์ตกค้าง): ${removeError.message}`,
        );
      }
    }
  }

  // Step 2: Permanently delete the project row (ON DELETE CASCADE removes project_messages & project_screenshots)
  const { error: deleteError } = await supabase
    .from('projects')
    .delete()
    .eq('id', project.id);

  if (deleteError) {
    throw new Error(`ลบข้อมูลโปรเจกต์ในฐานข้อมูลไม่สำเร็จ: ${deleteError.message}`);
  }

  return {
    deletedStorageFiles: impact.storagePaths.length,
  };
}
