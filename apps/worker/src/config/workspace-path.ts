import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const SAFE_SLUG_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

function assertSafeSlug(label: string, slug: string): void {
  if (
    slug.length === 0 ||
    slug === '.' ||
    slug === '..' ||
    slug.includes('/') ||
    slug.includes('\\') ||
    slug.includes('\0') ||
    !SAFE_SLUG_PATTERN.test(slug)
  ) {
    throw new Error(
      `Invalid ${label} "${slug}". Only alphanumeric characters, ".", "_" and "-" are allowed.`,
    );
  }
}

export async function ensureWorkspaceRoot(rootPath: string): Promise<string> {
  const resolvedRoot = path.resolve(rootPath);
  await mkdir(resolvedRoot, { recursive: true });
  return resolvedRoot;
}

export function resolveProjectWorkspace(
  rootPath: string,
  companySlug: string,
  projectSlug: string,
): string {
  assertSafeSlug('companySlug', companySlug);
  assertSafeSlug('projectSlug', projectSlug);

  const resolvedRoot = path.resolve(rootPath);
  const targetPath = path.resolve(resolvedRoot, companySlug, projectSlug);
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
