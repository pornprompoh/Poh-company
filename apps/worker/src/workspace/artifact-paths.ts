import { access } from 'node:fs/promises';
import path from 'node:path';

export const AGENTS_ROOT_DIR = '.poh-agents';

export const ARTIFACT_PATH_MAP: Readonly<Record<string, string>> = {
  'BRIEF.md': `${AGENTS_ROOT_DIR}/01-ceo-manager/BRIEF.md`,
  'SPEC.md': `${AGENTS_ROOT_DIR}/02-pm-ba/SPEC.md`,
  'TASKS.md': `${AGENTS_ROOT_DIR}/02-pm-ba/TASKS.md`,
  'ARCHITECTURE.md': `${AGENTS_ROOT_DIR}/03-system-architect/ARCHITECTURE.md`,
  'API_CONTRACT.json': `${AGENTS_ROOT_DIR}/03-system-architect/API_CONTRACT.json`,
  'DESIGN.md': `${AGENTS_ROOT_DIR}/04-ui-ux-designer/DESIGN.md`,
  'DESIGN_TOKENS.json': `${AGENTS_ROOT_DIR}/04-ui-ux-designer/DESIGN_TOKENS.json`,
  'FRONTEND_HANDOFF.md': `${AGENTS_ROOT_DIR}/05-frontend-dev/FRONTEND_HANDOFF.md`,
  'BACKEND_HANDOFF.md': `${AGENTS_ROOT_DIR}/06-backend-dev/BACKEND_HANDOFF.md`,
  'QA_REPORT.md': `${AGENTS_ROOT_DIR}/07-qa-engineer/QA_REPORT.md`,
  'VISUAL_REPORT.md': `${AGENTS_ROOT_DIR}/08-visual-reviewer/VISUAL_REPORT.md`,
  'RELEASE_REPORT.md': `${AGENTS_ROOT_DIR}/09-devops-release/RELEASE_REPORT.md`,
  'HANDOFF.md': `${AGENTS_ROOT_DIR}/_system/HANDOFF.md`,
  'worker-run.log': `${AGENTS_ROOT_DIR}/_system/worker-run.log`,
};

interface ArtifactEntry {
  readonly canonicalName: string;
  readonly agentRelPath: string;
}

const ARTIFACT_LOWER_MAP = new Map<string, ArtifactEntry>();
const AGENT_PATH_LOWER_MAP = new Map<string, ArtifactEntry>();

for (const [canonicalName, agentRelPath] of Object.entries(ARTIFACT_PATH_MAP)) {
  const entry: ArtifactEntry = { canonicalName, agentRelPath };
  ARTIFACT_LOWER_MAP.set(canonicalName.toLowerCase(), entry);
  AGENT_PATH_LOWER_MAP.set(agentRelPath.toLowerCase(), entry);
}

const ROLE_ARTIFACT_DIRECTORY_MAP: Readonly<Record<string, readonly string[]>> = {
  ceo_manager: [`${AGENTS_ROOT_DIR}/01-ceo-manager/BRIEF.md`, `${AGENTS_ROOT_DIR}/_system/HANDOFF.md`],
  pm_ba: [`${AGENTS_ROOT_DIR}/02-pm-ba/SPEC.md`, `${AGENTS_ROOT_DIR}/02-pm-ba/TASKS.md`],
  architect: [
    `${AGENTS_ROOT_DIR}/03-system-architect/ARCHITECTURE.md`,
    `${AGENTS_ROOT_DIR}/03-system-architect/API_CONTRACT.json`,
  ],
  ui_designer: [
    `${AGENTS_ROOT_DIR}/04-ui-ux-designer/DESIGN.md`,
    `${AGENTS_ROOT_DIR}/04-ui-ux-designer/DESIGN_TOKENS.json`,
  ],
  frontend_dev: [`${AGENTS_ROOT_DIR}/05-frontend-dev/FRONTEND_HANDOFF.md`],
  backend_dev: [`${AGENTS_ROOT_DIR}/06-backend-dev/BACKEND_HANDOFF.md`],
  qa_engineer: [`${AGENTS_ROOT_DIR}/07-qa-engineer/QA_REPORT.md`],
  visual_reviewer: [`${AGENTS_ROOT_DIR}/08-visual-reviewer/VISUAL_REPORT.md`],
  devops_release: [`${AGENTS_ROOT_DIR}/09-devops-release/RELEASE_REPORT.md`],
};

function normalizeCandidateRelativePath(rawPath: string): string {
  return rawPath
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/\/{2,}/g, '/');
}

function hasUnsafePathSyntax(rawPath: string, normalized: string): boolean {
  if (
    rawPath.trim().length === 0 ||
    rawPath.includes('\0') ||
    path.isAbsolute(rawPath) ||
    normalized.startsWith('/') ||
    /^[a-zA-Z]:/.test(normalized)
  ) {
    return true;
  }

  return normalized.split('/').some((segment) => segment === '..');
}

function lookupArtifactEntry(rawPath: string): ArtifactEntry | null {
  const normalized = normalizeCandidateRelativePath(rawPath);
  if (hasUnsafePathSyntax(rawPath, normalized)) {
    return null;
  }

  // Only match root-level references (no '/') or already-prefixed canonical '.poh-agents/...' paths.
  // Nested project files like 'src/BRIEF.md' or 'docs/SPEC.md' remain untouched.
  if (!normalized.includes('/')) {
    return ARTIFACT_LOWER_MAP.get(normalized.toLowerCase()) ?? null;
  }

  if (normalized.toLowerCase().startsWith(`${AGENTS_ROOT_DIR}/`)) {
    return AGENT_PATH_LOWER_MAP.get(normalized.toLowerCase()) ?? null;
  }

  return null;
}

function resolveContainedAbsolutePath(workspaceDir: string, relativePath: string): string {
  const rootResolved = path.resolve(workspaceDir);
  if (hasUnsafePathSyntax(relativePath, normalizeCandidateRelativePath(relativePath))) {
    throw new Error(`Unsafe workspace path "${relativePath}": escapes "${rootResolved}".`);
  }

  const targetResolved = path.resolve(rootResolved, relativePath);
  const relFromRoot = path.relative(rootResolved, targetResolved);
  if (
    relFromRoot === '..' ||
    relFromRoot.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relFromRoot)
  ) {
    throw new Error(`Unsafe workspace path "${relativePath}": escapes "${rootResolved}".`);
  }

  return targetResolved;
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export function isKnownAgentArtifact(relPath: string): boolean {
  return lookupArtifactEntry(relPath) !== null;
}

export function getArtifactRelativePath(filename: string): string {
  const entry = lookupArtifactEntry(filename);
  if (entry !== null) {
    return entry.agentRelPath;
  }
  return normalizeCandidateRelativePath(filename);
}

export function resolveArtifactWriteRelativePath(requestedRelPath: string): string {
  const entry = lookupArtifactEntry(requestedRelPath);
  return entry !== null ? entry.agentRelPath : requestedRelPath;
}

export function resolveArtifactWritePath(workspaceDir: string, requestedRelPath: string): string {
  const resolvedRelative = resolveArtifactWriteRelativePath(requestedRelPath);
  return resolveContainedAbsolutePath(workspaceDir, resolvedRelative);
}

export async function resolveArtifactReadRelativePath(
  workspaceDir: string,
  requestedRelPath: string,
): Promise<string> {
  const entry = lookupArtifactEntry(requestedRelPath);
  if (entry === null) {
    return requestedRelPath;
  }

  const canonicalAbsPath = resolveContainedAbsolutePath(workspaceDir, entry.agentRelPath);
  if (await fileExists(canonicalAbsPath)) {
    return entry.agentRelPath;
  }

  // Backward-compatibility fallback for pre-Step-6.6 workspaces still storing artifacts at root
  const legacyAbsPath = resolveContainedAbsolutePath(workspaceDir, entry.canonicalName);
  if (await fileExists(legacyAbsPath)) {
    return entry.canonicalName;
  }

  return entry.agentRelPath;
}

export async function resolveArtifactReadPath(
  workspaceDir: string,
  requestedRelPath: string,
): Promise<string> {
  const resolvedRelative = await resolveArtifactReadRelativePath(workspaceDir, requestedRelPath);
  return resolveContainedAbsolutePath(workspaceDir, resolvedRelative);
}

export function buildArtifactDirectoryHint(roleKey?: string): string {
  const normalizedRole = roleKey?.trim().toLowerCase();
  const ownedTargets =
    normalizedRole !== undefined ? ROLE_ARTIFACT_DIRECTORY_MAP[normalizedRole] : undefined;

  const lines = [
    `Workspace Layout Rule: Keep project root clean for actual app code, package.json, and README.md.`,
    `Internal AI employee specs, contracts, handoffs, QA/visual/release reports, and worker-run.log live inside "${AGENTS_ROOT_DIR}/" (writes to canonical artifact names auto-redirect there cleanly).`,
  ];

  if (ownedTargets !== undefined && ownedTargets.length > 0) {
    lines.push(`Your internal artifact path(s): ${ownedTargets.join(', ')}.`);
  }

  return lines.join('\n');
}
