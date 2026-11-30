import {
  access,
  appendFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_WORKSPACE_LAYOUT,
  resolveProjectWorkspace,
  type WorkspaceLayout,
} from '../config/workspace-path.js';
import {
  resolveArtifactReadRelativePath,
  resolveArtifactWriteRelativePath,
} from '../workspace/artifact-paths.js';
import {
  assertFileWriteOwnership,
  type RetryScope,
} from '../workspace/file-ownership-guard.js';
import { sanitizeShellCommandForPlatform } from './terminal-whitelist.tool.js';

const IGNORED_DIRECTORIES = new Set(['node_modules', '.git']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Sanitizes npm/pnpm `"scripts"` inside a `package.json` payload for the target platform
 * so commands like `"mkdir -p dist && tsc"` do not create literal `-p` directories on Windows.
 */
export function sanitizePackageJsonScriptsForPlatform(
  content: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== 'win32' || !content.includes('mkdir')) {
    return content;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return content;
  }

  if (!isPlainRecord(parsed) || !isPlainRecord(parsed.scripts)) {
    return content;
  }

  let changed = false;
  const nextScripts: Record<string, unknown> = { ...parsed.scripts };
  for (const [scriptName, scriptCommand] of Object.entries(parsed.scripts)) {
    if (typeof scriptCommand !== 'string') {
      continue;
    }
    const sanitized = sanitizeShellCommandForPlatform(scriptCommand, platform);
    if (sanitized !== scriptCommand) {
      nextScripts[scriptName] = sanitized;
      changed = true;
    }
  }

  if (!changed) {
    return content;
  }

  return `${JSON.stringify({ ...parsed, scripts: nextScripts }, null, 2)}\n`;
}

export class FileSandboxError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'FileSandboxError';
  }
}

export interface FileSandboxOptions {
  readonly workspaceRoot: string;
  readonly companySlug: string;
  readonly projectSlug: string;
  readonly layout?: WorkspaceLayout;
  readonly roleKey?: string;
  readonly retryScope?: RetryScope;
}

export interface WriteFileOptions {
  readonly roleKey?: string;
  readonly retryScope?: RetryScope;
}

export interface WriteFileResult {
  readonly path: string;
  readonly bytesWritten: number;
}

export interface ResolveSafePathOptions {
  readonly allowRoot?: boolean;
}

function isPathInsideRoot(rootDir: string, candidatePath: string, allowRoot: boolean): boolean {
  const rel = path.relative(rootDir, candidatePath);
  if (rel.length === 0) {
    return allowRoot;
  }
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function toPosixRelativePath(rootDir: string, targetPath: string): string {
  return path.relative(rootDir, targetPath).split(path.sep).join('/');
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function findNearestExistingAncestor(targetPath: string): Promise<string | null> {
  let current = targetPath;
  while (true) {
    if (await pathExists(current)) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

export class FileSandboxTool {
  public readonly projectRoot: string;
  public readonly roleKey?: string;
  public readonly retryScope?: RetryScope;
  private readonly sandboxOptions: FileSandboxOptions;

  public constructor(options: FileSandboxOptions) {
    this.sandboxOptions = options;
    if (options.roleKey !== undefined) {
      this.roleKey = options.roleKey;
    }
    if (options.retryScope !== undefined) {
      this.retryScope = options.retryScope;
    }
    this.projectRoot = resolveProjectWorkspace(
      options.workspaceRoot,
      options.companySlug,
      options.projectSlug,
      options.layout ?? DEFAULT_WORKSPACE_LAYOUT,
    );
  }

  /**
   * Returns a role-scoped sandbox view sharing the same workspace root and enforcing file ownership on writes.
   */
  public forRole(roleKey: string, options: { readonly retryScope?: RetryScope } = {}): FileSandboxTool {
    const resolvedScope = options.retryScope ?? this.retryScope;
    return new FileSandboxTool({
      ...this.sandboxOptions,
      roleKey,
      ...(resolvedScope !== undefined ? { retryScope: resolvedScope } : {}),
    });
  }

  public async ensureProjectDir(): Promise<string> {
    try {
      await mkdir(this.projectRoot, { recursive: true });
    } catch (error: unknown) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
          ? error.code
          : undefined;
      if (code === 'ENOENT' || code === 'EINVAL') {
        throw new FileSandboxError(
          `Unable to create project directory "${this.projectRoot}". ` +
            `Ensure the target drive exists or configure WORKSPACE_ROOT in apps/worker/.env.`,
        );
      }
      throw error;
    }
    return this.projectRoot;
  }

  public async resolveSafePath(
    inputPath: string,
    options: ResolveSafePathOptions = {},
  ): Promise<string> {
    const allowRoot = options.allowRoot ?? false;

    if (inputPath.includes('\0')) {
      throw new FileSandboxError('Invalid path: null bytes are not allowed.');
    }

    const trimmed = inputPath.trim();
    if (trimmed.length === 0) {
      if (allowRoot) {
        return this.projectRoot;
      }
      throw new FileSandboxError('Invalid path: path must not be empty.');
    }

    const candidatePath = path.isAbsolute(trimmed)
      ? path.resolve(trimmed)
      : path.resolve(this.projectRoot, trimmed);

    if (!isPathInsideRoot(this.projectRoot, candidatePath, allowRoot)) {
      throw new FileSandboxError(
        `Sandbox violation: path "${inputPath}" escapes project root "${this.projectRoot}".`,
      );
    }

    await this.assertNoSymlinkEscape(candidatePath, allowRoot);
    return candidatePath;
  }

  public async readFile(relativePath: string): Promise<string> {
    const resolvedRelativePath = await resolveArtifactReadRelativePath(this.projectRoot, relativePath);
    const safePath = await this.resolveSafePath(resolvedRelativePath);
    return readFile(safePath, 'utf8');
  }

  public async writeFile(
    relativePath: string,
    content: string,
    options?: WriteFileOptions,
  ): Promise<WriteFileResult> {
    await this.ensureProjectDir();
    const resolvedRelativePath = resolveArtifactWriteRelativePath(relativePath);
    const effectiveRetryScope = options?.retryScope ?? this.retryScope;
    assertFileWriteOwnership(
      options?.roleKey ?? this.roleKey,
      resolvedRelativePath,
      effectiveRetryScope !== undefined ? { retryScope: effectiveRetryScope } : undefined,
    );
    const safePath = await this.resolveSafePath(resolvedRelativePath);
    await mkdir(path.dirname(safePath), { recursive: true });
    await this.assertNoSymlinkEscape(safePath, false);

    const payload =
      path.basename(safePath).toLowerCase() === 'package.json'
        ? sanitizePackageJsonScriptsForPlatform(content, process.platform)
        : content;

    await writeFile(safePath, payload, 'utf8');
    return {
      path: toPosixRelativePath(this.projectRoot, safePath),
      bytesWritten: Buffer.byteLength(payload, 'utf8'),
    };
  }

  public async writeMarkdown(relativePath: string, content: string): Promise<WriteFileResult> {
    if (!relativePath.trim().toLowerCase().endsWith('.md')) {
      throw new FileSandboxError(
        `Invalid markdown target "${relativePath}": writeMarkdown only allows ".md" files.`,
      );
    }
    return this.writeFile(relativePath, content);
  }

  public async writeSql(relativePath: string, content: string): Promise<WriteFileResult> {
    if (!relativePath.trim().toLowerCase().endsWith('.sql')) {
      throw new FileSandboxError(
        `Invalid SQL target "${relativePath}": writeSql only allows ".sql" files.`,
      );
    }
    return this.writeFile(relativePath, content);
  }

  public async appendLog(logFileName: string, line: string): Promise<string> {
    if (!logFileName.trim().toLowerCase().endsWith('.log')) {
      throw new FileSandboxError(
        `Invalid log target "${logFileName}": appendLog only allows ".log" files.`,
      );
    }
    await this.ensureProjectDir();
    const resolvedRelativePath = resolveArtifactWriteRelativePath(logFileName);
    const safePath = await this.resolveSafePath(resolvedRelativePath);
    await mkdir(path.dirname(safePath), { recursive: true });
    await this.assertNoSymlinkEscape(safePath, false);

    const payload = line.endsWith('\n') ? line : `${line}\n`;
    await appendFile(safePath, payload, 'utf8');
    return toPosixRelativePath(this.projectRoot, safePath);
  }

  public async exists(relativePath: string): Promise<boolean> {
    const resolvedRelativePath = await resolveArtifactReadRelativePath(this.projectRoot, relativePath);
    const safePath = await this.resolveSafePath(resolvedRelativePath);
    return pathExists(safePath);
  }

  public async listFiles(relativeDir = '.'): Promise<string[]> {
    const startDir = await this.resolveSafePath(relativeDir, { allowRoot: true });
    if (!(await pathExists(startDir))) {
      return [];
    }

    const collected: string[] = [];
    await this.walkDirectory(startDir, collected);
    return collected.sort();
  }

  private async walkDirectory(currentDir: string, collected: string[]): Promise<void> {
    const entries = await readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (IGNORED_DIRECTORIES.has(entry.name)) {
        continue;
      }

      const fullPath = path.join(currentDir, entry.name);
      if (entry.isSymbolicLink()) {
        try {
          await this.assertNoSymlinkEscape(fullPath, false);
        } catch {
          continue;
        }
      }

      if (entry.isDirectory()) {
        await this.walkDirectory(fullPath, collected);
      } else if (entry.isFile()) {
        collected.push(toPosixRelativePath(this.projectRoot, fullPath));
      }
    }
  }

  private async assertNoSymlinkEscape(candidatePath: string, allowRoot: boolean): Promise<void> {
    const rootExists = await pathExists(this.projectRoot);
    if (!rootExists) {
      return;
    }

    const realRoot = await realpath(this.projectRoot);
    const nearestExisting = await findNearestExistingAncestor(candidatePath);
    if (nearestExisting === null) {
      return;
    }

    const existingStats = await lstat(nearestExisting);
    const realExisting = await realpath(nearestExisting);
    const allowExactRoot = allowRoot || nearestExisting === this.projectRoot;

    if (!isPathInsideRoot(realRoot, realExisting, allowExactRoot)) {
      throw new FileSandboxError(
        `Symlink escape detected: "${candidatePath}" resolves outside sandbox "${realRoot}".`,
      );
    }

    if (existingStats.isSymbolicLink() && nearestExisting === candidatePath) {
      if (!isPathInsideRoot(realRoot, realExisting, allowRoot)) {
        throw new FileSandboxError(
          `Symlink escape detected: target "${candidatePath}" points outside sandbox.`,
        );
      }
    }
  }
}
