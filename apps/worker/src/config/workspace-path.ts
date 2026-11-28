import { mkdir } from 'node:fs/promises';
import path from 'node:path';

export type WorkspaceLayout = 'flat' | 'nested';

export const DEFAULT_WORKSPACE_LAYOUT: WorkspaceLayout = 'nested';

const SAFE_SLUG_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const WINDOWS_ILLEGAL_CHARS_PATTERN = /[<>:"/\\|?*\x00-\x1f]/;
const MAX_SEGMENT_LENGTH = 80;

const WINDOWS_RESERVED_NAMES = new Set<string>([
  'con',
  'prn',
  'aux',
  'nul',
  'com1',
  'com2',
  'com3',
  'com4',
  'com5',
  'com6',
  'com7',
  'com8',
  'com9',
  'lpt1',
  'lpt2',
  'lpt3',
  'lpt4',
  'lpt5',
  'lpt6',
  'lpt7',
  'lpt8',
  'lpt9',
]);

const MONOREPO_RESERVED_DIRS = new Set<string>([
  'apps',
  'packages',
  'supabase',
  'docs',
  '.git',
  '.github',
  'node_modules',
]);

function extractWindowsBaseName(segment: string): string {
  const dotIndex = segment.indexOf('.');
  return (dotIndex === -1 ? segment : segment.slice(0, dotIndex)).toLowerCase();
}

export function sanitizeFolderSegment(rawName: string, label = 'folder'): string {
  const trimmed = rawName.trim();

  if (
    trimmed.length === 0 ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.includes('..') ||
    trimmed.endsWith('.') ||
    WINDOWS_ILLEGAL_CHARS_PATTERN.test(trimmed)
  ) {
    throw new Error(
      `Invalid ${label} "${rawName}". Path traversal, control characters, and Windows illegal characters (< > : " / \\ | ? *) are forbidden.`,
    );
  }

  const lower = trimmed.toLowerCase();
  if (WINDOWS_RESERVED_NAMES.has(extractWindowsBaseName(trimmed))) {
    throw new Error(
      `Invalid ${label} "${rawName}". Windows reserved device names (CON, PRN, AUX, NUL, COM1-9, LPT1-9) are forbidden.`,
    );
  }

  if (MONOREPO_RESERVED_DIRS.has(lower)) {
    throw new Error(
      `Invalid ${label} "${rawName}". Reserved Monorepo system folder names (apps, packages, supabase, docs, .git, .github, node_modules) are forbidden.`,
    );
  }

  if (!SAFE_SLUG_PATTERN.test(trimmed) || trimmed.length > MAX_SEGMENT_LENGTH) {
    throw new Error(
      `Invalid ${label} "${rawName}". Only alphanumeric characters, ".", "_" and "-" (max ${MAX_SEGMENT_LENGTH} chars) are allowed.`,
    );
  }

  return trimmed;
}

function formatWorkspaceMkdirError(targetPath: string, error: unknown): Error {
  const code =
    typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined;
  const reason = error instanceof Error ? error.message : String(error);

  if (code === 'ENOENT' || code === 'EINVAL') {
    return new Error(
      `Unable to create workspace directory "${targetPath}" (${reason}). ` +
        `If the target drive (such as D:\\) does not exist on this machine, set WORKSPACE_ROOT in apps/worker/.env to a valid path.`,
    );
  }

  return error instanceof Error ? error : new Error(reason);
}

export async function ensureWorkspaceRoot(rootPath: string): Promise<string> {
  const resolvedRoot = path.resolve(rootPath);
  try {
    await mkdir(resolvedRoot, { recursive: true });
  } catch (error: unknown) {
    throw formatWorkspaceMkdirError(resolvedRoot, error);
  }
  return resolvedRoot;
}

export function resolveProjectWorkspace(
  rootPath: string,
  companySlug: string,
  projectSlug: string,
  layout: WorkspaceLayout = DEFAULT_WORKSPACE_LAYOUT,
): string {
  const safeProjectSlug = sanitizeFolderSegment(projectSlug, 'projectSlug');
  const resolvedRoot = path.resolve(rootPath);

  let targetPath: string;
  if (layout === 'nested') {
    const safeCompanySlug = sanitizeFolderSegment(companySlug, 'companySlug');
    targetPath = path.resolve(resolvedRoot, safeCompanySlug, safeProjectSlug);
  } else {
    targetPath = path.resolve(resolvedRoot, safeProjectSlug);
  }

  const relativePath = path.relative(resolvedRoot, targetPath);

  if (
    relativePath.length === 0 ||
    relativePath === '..' ||
    relativePath.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativePath)
  ) {
    throw new Error(
      `Path traversal detected: resolved workspace "${targetPath}" escapes root "${resolvedRoot}".`,
    );
  }

  return targetPath;
}
