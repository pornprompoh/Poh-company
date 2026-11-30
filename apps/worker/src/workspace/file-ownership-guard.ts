import path from 'node:path';
import { resolveArtifactWriteRelativePath } from './artifact-paths.js';

export type RetryScope = 'css_only' | 'backend_only' | 'all';

export interface FileOwnershipCheckOptions {
  readonly retryScope?: RetryScope;
}

export interface FileOwnershipCheckResult {
  readonly allowed: boolean;
  readonly roleKey: string;
  readonly normalizedPath: string;
  readonly reason?: string;
}

export class FileOwnershipError extends Error {
  public readonly roleKey: string;
  public readonly targetPath: string;

  public constructor(roleKey: string, targetPath: string, message: string) {
    super(message);
    this.name = 'FileOwnershipError';
    this.roleKey = roleKey;
    this.targetPath = targetPath;
  }
}

const BACKEND_DENIED_PREFIXES: readonly string[] = [
  'public/',
  'client/',
  'frontend/',
  'src/components/',
  'src/styles/',
];

const BACKEND_DENIED_EXTENSIONS = new Set<string>([
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.sass',
  '.less',
  '.svg',
]);

const FRONTEND_DENIED_PREFIXES: readonly string[] = [
  'src/server/',
  'backend/',
  'routes/',
  'api/',
];

const FRONTEND_UI_PREFIXES: readonly string[] = [
  'public/',
  'client/',
  'frontend/',
];

const SERVER_ENTRY_BASENAME_REGEX = /^server\.(?:mjs|cjs|js|ts|mts|cts)$/i;
const TEST_FILE_REGEX = /\.(?:test|spec)\.(?:mjs|cjs|js|ts|mts|cts)$/i;
const CSS_ONLY_EXTENSION_REGEX = /\.(?:css|scss|sass|less)$/i;

const DEVOPS_ALLOWED_PATTERNS: readonly RegExp[] = [
  /^readme(?:\.[a-z0-9_-]+)?\.md$/i,
  /^\.gitignore$/,
  /^dockerfile(?:\.[a-z0-9_-]+)?$/i,
  /^docker-compose(?:\.[a-z0-9_-]+)?\.ya?ml$/i,
  /^\.dockerignore$/,
  /^\.env\.example$/,
  /^release[_-]notes(?:\.[a-z0-9_-]+)?\.md$/i,
  /^changelog(?:\.[a-z0-9_-]+)?\.md$/i,
  /^requirements\.txt$/i,
];

function isDevOpsAllowedFile(lowerPath: string): boolean {
  const base = path.posix.basename(lowerPath);
  if (lowerPath !== base) {
    return false;
  }
  return DEVOPS_ALLOWED_PATTERNS.some((pattern) => pattern.test(base));
}

function normalizePosixRelPath(rawPath: string): string {
  const posix = rawPath.replaceAll('\\', '/').trim();
  const withoutLeading = posix.replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
  const normalized = path.posix.normalize(withoutLeading);
  return normalized === '.' ? '' : normalized.replace(/^(?:\.\/)+/, '');
}

function isAgentsArtifactPath(normalizedResolvedPath: string): boolean {
  const lower = normalizedResolvedPath.toLowerCase();
  return lower === '.poh-agents' || lower.startsWith('.poh-agents/');
}

function hasAnyPrefix(lowerPath: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => {
    const bare = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix;
    return lowerPath === bare || lowerPath.startsWith(prefix);
  });
}

function isServerEntryFile(lowerPath: string): boolean {
  if (SERVER_ENTRY_BASENAME_REGEX.test(lowerPath)) {
    return true;
  }
  if (lowerPath.startsWith('src/')) {
    const rest = lowerPath.slice('src/'.length);
    if (SERVER_ENTRY_BASENAME_REGEX.test(rest)) {
      return true;
    }
  }
  return false;
}

/**
 * Validates whether an agent role owns write access to a workspace-relative path.
 * Uses resolved `.poh-agents/**` artifact paths first so agent reports remain universally writable.
 * Supports `retryScope` (`css_only` | `backend_only` | `all`) and strict `devops_release` delivery allowlist.
 */
export function checkFileWriteOwnership(
  roleKey: string | undefined,
  targetRelPath: string,
  options: FileOwnershipCheckOptions = {},
): FileOwnershipCheckResult {
  const normalizedRole = (roleKey ?? '').trim().toLowerCase();
  const resolvedRel = resolveArtifactWriteRelativePath(targetRelPath);
  const normalizedPath = normalizePosixRelPath(resolvedRel);
  const lowerPath = normalizedPath.toLowerCase();
  const retryScope = options.retryScope ?? 'all';

  if (isAgentsArtifactPath(lowerPath)) {
    return {
      allowed: true,
      roleKey: normalizedRole,
      normalizedPath,
    };
  }

  if (normalizedRole === 'devops_release') {
    if (!isDevOpsAllowedFile(lowerPath)) {
      return {
        allowed: false,
        roleKey: normalizedRole,
        normalizedPath,
        reason:
          `FILE_OWNERSHIP_DENIED: role "devops_release" is locked to delivery/ops files only ` +
          `(README.md, .gitignore, Dockerfile, docker-compose*.yml, .env.example, RELEASE_NOTES.md, requirements.txt, .poh-agents/**); ` +
          `cannot modify "${normalizedPath}".`,
      };
    }
    return {
      allowed: true,
      roleKey: normalizedRole,
      normalizedPath,
    };
  }

  if (retryScope === 'css_only') {
    if (!CSS_ONLY_EXTENSION_REGEX.test(lowerPath)) {
      return {
        allowed: false,
        roleKey: normalizedRole,
        normalizedPath,
        reason:
          `FILE_OWNERSHIP_DENIED: retryScope "css_only" locks modifications strictly to stylesheet files (*.css/*.scss); ` +
          `cannot modify "${normalizedPath}".`,
      };
    }
  }

  if (normalizedRole.length === 0 && retryScope === 'all') {
    return {
      allowed: true,
      roleKey: normalizedRole,
      normalizedPath,
    };
  }

  if (normalizedRole === 'backend_dev' || retryScope === 'backend_only') {
    const ext = path.posix.extname(lowerPath);
    if (hasAnyPrefix(lowerPath, BACKEND_DENIED_PREFIXES) || BACKEND_DENIED_EXTENSIONS.has(ext)) {
      return {
        allowed: false,
        roleKey: normalizedRole,
        normalizedPath,
        reason:
          `FILE_OWNERSHIP_DENIED: role "${normalizedRole || 'backend_only'}" cannot modify frontend/UI asset "${normalizedPath}". ` +
          `Frontend Dev owns public/**, client/**, frontend/**, src/components/**, src/styles/**, and HTML/CSS/SVG files.`,
      };
    }
  }

  if (normalizedRole === 'frontend_dev') {
    const isDeniedPrefix = hasAnyPrefix(lowerPath, FRONTEND_DENIED_PREFIXES);
    const isServerFile = isServerEntryFile(lowerPath);
    const isBackendTestFile =
      TEST_FILE_REGEX.test(lowerPath) && !hasAnyPrefix(lowerPath, FRONTEND_UI_PREFIXES);

    if (isDeniedPrefix || isServerFile || isBackendTestFile || lowerPath.endsWith('.py') || lowerPath.endsWith('.go')) {
      return {
        allowed: false,
        roleKey: normalizedRole,
        normalizedPath,
        reason:
          `FILE_OWNERSHIP_DENIED: role "frontend_dev" cannot modify backend/server/test file "${normalizedPath}". ` +
          `Backend Dev / QA own server.*, *.py, *.go, src/server/**, backend/**, routes/**, api/**, and test suites.`,
      };
    }
  }

  return {
    allowed: true,
    roleKey: normalizedRole,
    normalizedPath,
  };
}

/**
 * Throws FileOwnershipError when the given role is prohibited from writing targetRelPath.
 */
export function assertFileWriteOwnership(
  roleKey: string | undefined,
  targetRelPath: string,
  options: FileOwnershipCheckOptions = {},
): FileOwnershipCheckResult {
  const result = checkFileWriteOwnership(roleKey, targetRelPath, options);
  if (!result.allowed) {
    throw new FileOwnershipError(
      result.roleKey,
      result.normalizedPath,
      result.reason ?? `FILE_OWNERSHIP_DENIED: "${result.roleKey}" cannot write "${result.normalizedPath}".`,
    );
  }
  return result;
}
