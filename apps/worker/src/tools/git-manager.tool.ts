import { access, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { simpleGit, type SimpleGit } from 'simple-git';

const SAFE_BRANCH_PATTERN = /^[a-zA-Z0-9._/-]+$/;
const COMMIT_HASH_PATTERN = /^[0-9a-f]{7,40}$/i;
const PROTECTED_BRANCHES = new Set(['main', 'master']);

const AGENT_SYSTEM_LOG_GITIGNORE_ENTRY = '.poh-agents/_system/worker-run.log';

export const DEFAULT_SANDBOX_GITIGNORE = [
  'node_modules/',
  'dist/',
  '.env',
  '.env.*',
  '!.env.example',
  'worker-run.log',
  AGENT_SYSTEM_LOG_GITIGNORE_ENTRY,
  '*.log',
  '.DS_Store',
  'Thumbs.db',
  '',
].join('\n');

export interface GitManagerOptions {
  readonly baseBranch?: string;
  readonly authorName?: string;
  readonly authorEmail?: string;
}

export interface WorkingBranchOptions {
  readonly projectRoot: string;
  readonly companySlug: string;
  readonly projectSlug: string;
  readonly existingBranchName?: string | null;
  readonly isRevision?: boolean;
  readonly revisionNumber?: number;
}

export interface AutoCommitResult {
  readonly committed: boolean;
  readonly branchName: string;
  readonly commitHash: string | null;
  readonly filesChanged: number;
  readonly summary: string;
}

export interface GitCommitLogEntry {
  readonly hash: string;
  readonly date: string;
  readonly message: string;
  readonly authorName: string;
}

export interface PushBranchOptions {
  readonly projectRoot: string;
  readonly branchName: string;
  readonly baseBranch?: string;
  readonly remoteUrl: string;
  readonly token: string;
  readonly allowProtectedBranch?: boolean;
}

function sanitizeBranchSegment(value: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned.length > 0 ? cleaned : 'project';
}

export function assertValidFeatureBranchName(branchName: string): string {
  const trimmed = branchName.trim();
  if (
    trimmed.length === 0 ||
    trimmed.includes('..') ||
    trimmed.startsWith('/') ||
    trimmed.endsWith('/') ||
    !SAFE_BRANCH_PATTERN.test(trimmed)
  ) {
    throw new Error(`Invalid Git branch name "${branchName}".`);
  }

  if (PROTECTED_BRANCHES.has(trimmed.toLowerCase())) {
    throw new Error(
      `Refusing to commit or work directly on protected branch "${trimmed}". A feature/fix branch is required.`,
    );
  }

  return trimmed;
}

export function buildWorkingBranchName(options: {
  readonly companySlug: string;
  readonly projectSlug: string;
  readonly existingBranchName?: string | null;
  readonly isRevision?: boolean;
  readonly revisionNumber?: number;
}): string {
  if (
    options.existingBranchName !== undefined &&
    options.existingBranchName !== null &&
    options.existingBranchName.trim().length > 0
  ) {
    return assertValidFeatureBranchName(options.existingBranchName);
  }

  const company = sanitizeBranchSegment(options.companySlug);
  const project = sanitizeBranchSegment(options.projectSlug);

  if (options.isRevision === true) {
    const rev = options.revisionNumber ?? 1;
    return assertValidFeatureBranchName(`fix/${company}-${project}-r${rev}`);
  }

  return assertValidFeatureBranchName(`feat/${company}-${project}`);
}

export function maskSecretInText(text: string, secret: string): string {
  if (secret.length === 0) {
    return text;
  }
  const encodedSecret = Buffer.from(`x-access-token:${secret}`, 'utf8').toString('base64');
  return text.split(secret).join('[REDACTED]').split(encodedSecret).join('[REDACTED]');
}

async function hasDirectGitDirectory(projectRoot: string): Promise<boolean> {
  try {
    await access(path.join(projectRoot, '.git'));
    return true;
  } catch {
    return false;
  }
}

export class GitManagerTool {
  private readonly baseBranch: string;
  private readonly authorName: string;
  private readonly authorEmail: string;

  public constructor(options: GitManagerOptions = {}) {
    this.baseBranch = options.baseBranch ?? 'main';
    this.authorName = options.authorName ?? 'Poh-company AI';
    this.authorEmail = options.authorEmail ?? 'ai-worker@poh-company.local';
  }

  public async ensureIsolatedRepo(projectRoot: string): Promise<SimpleGit> {
    const resolvedRoot = path.resolve(projectRoot);
    const git = simpleGit({ baseDir: resolvedRoot, maxConcurrentProcesses: 1 });

    // CRITICAL: Check <projectRoot>/.git directly so we NEVER traverse up into the parent monorepo .git
    const alreadyIsolated = await hasDirectGitDirectory(resolvedRoot);
    const gitignorePath = path.join(resolvedRoot, '.gitignore');
    let hasGitignore = true;
    try {
      await access(gitignorePath);
    } catch {
      hasGitignore = false;
    }

    if (!hasGitignore) {
      await writeFile(gitignorePath, DEFAULT_SANDBOX_GITIGNORE, 'utf8');
    } else {
      try {
        const existingGitignore = await readFile(gitignorePath, 'utf8');
        const lines = existingGitignore.split(/\r?\n/).map((line) => line.trim());
        if (!lines.includes(AGENT_SYSTEM_LOG_GITIGNORE_ENTRY)) {
          const prefix =
            existingGitignore.length === 0 || existingGitignore.endsWith('\n')
              ? existingGitignore
              : `${existingGitignore}\n`;
          await writeFile(
            gitignorePath,
            `${prefix}${AGENT_SYSTEM_LOG_GITIGNORE_ENTRY}\n`,
            'utf8',
          );
        }
      } catch {
        // Ignore unreadable existing .gitignore
      }
    }

    if (!alreadyIsolated) {
      try {
        await git.init(['-b', this.baseBranch]);
      } catch {
        await git.init();
        await git.raw(['symbolic-ref', 'HEAD', `refs/heads/${this.baseBranch}`]);
      }

      // Local repo config ONLY — never mutates global user git config
      await git.addConfig('user.name', this.authorName, false, 'local');
      await git.addConfig('user.email', this.authorEmail, false, 'local');

      // Create a clean Initial Anchor Commit on baseBranch (staging ONLY .gitignore, never project code)
      // so feat/<slug> always shares a common ancestor with baseBranch in auto_create mode.
      await git.add('.gitignore');
      await git.commit('chore: initialize repository');
    }

    return git;
  }

  public async hasLocalBranch(projectRoot: string, branchName: string): Promise<boolean> {
    const resolvedRoot = path.resolve(projectRoot);
    if (!(await hasDirectGitDirectory(resolvedRoot))) {
      return false;
    }
    const git = simpleGit({ baseDir: resolvedRoot, maxConcurrentProcesses: 1 });
    try {
      const branches = await git.branchLocal();
      return branches.all.includes(branchName);
    } catch {
      return false;
    }
  }

  public async ensureWorkingBranch(options: WorkingBranchOptions): Promise<string> {
    const git = await this.ensureIsolatedRepo(options.projectRoot);
    const branchName = buildWorkingBranchName({
      companySlug: options.companySlug,
      projectSlug: options.projectSlug,
      existingBranchName: options.existingBranchName,
      isRevision: options.isRevision,
      revisionNumber: options.revisionNumber,
    });

    const branches = await git.branchLocal();
    if (branches.current === branchName) {
      return branchName;
    }

    if (branches.all.includes(branchName)) {
      await git.checkout(branchName);
    } else {
      await git.checkoutLocalBranch(branchName);
    }

    return branchName;
  }

  public async autoCommitStep(options: {
    readonly projectRoot: string;
    readonly companySlug: string;
    readonly projectSlug: string;
    readonly existingBranchName?: string | null;
    readonly message: string;
  }): Promise<AutoCommitResult> {
    const branchName = await this.ensureWorkingBranch({
      projectRoot: options.projectRoot,
      companySlug: options.companySlug,
      projectSlug: options.projectSlug,
      existingBranchName: options.existingBranchName,
    });

    const git = simpleGit({ baseDir: path.resolve(options.projectRoot), maxConcurrentProcesses: 1 });
    const status = await git.status();

    if (status.files.length === 0) {
      return {
        committed: false,
        branchName,
        commitHash: null,
        filesChanged: 0,
        summary: 'No changes to commit.',
      };
    }

    await git.add('.');
    const stagedStatus = await git.status();
    if (stagedStatus.staged.length === 0 && stagedStatus.created.length === 0 && stagedStatus.modified.length === 0 && stagedStatus.deleted.length === 0) {
      return {
        committed: false,
        branchName,
        commitHash: null,
        filesChanged: 0,
        summary: 'Only ignored files changed; skipped commit.',
      };
    }

    const commitRes = await git.commit(options.message);
    const commitHash = commitRes.commit.trim().length > 0 ? commitRes.commit.trim() : null;

    return {
      committed: commitHash !== null,
      branchName,
      commitHash,
      filesChanged: status.files.length,
      summary: options.message,
    };
  }

  public async getCommitLog(projectRoot: string, maxCount = 20): Promise<GitCommitLogEntry[]> {
    const resolvedRoot = path.resolve(projectRoot);
    if (!(await hasDirectGitDirectory(resolvedRoot))) {
      return [];
    }

    const git = simpleGit({ baseDir: resolvedRoot, maxConcurrentProcesses: 1 });
    try {
      const log = await git.log({ maxCount });
      return log.all.map((entry) => ({
        hash: entry.hash,
        date: entry.date,
        message: entry.message,
        authorName: entry.author_name,
      }));
    } catch {
      return [];
    }
  }

  public async rollbackToCommit(
    projectRoot: string,
    commitHash: string,
    mode: 'soft' | 'hard' = 'hard',
  ): Promise<void> {
    if (!COMMIT_HASH_PATTERN.test(commitHash)) {
      throw new Error(`Invalid commit hash "${commitHash}".`);
    }

    const resolvedRoot = path.resolve(projectRoot);
    if (!(await hasDirectGitDirectory(resolvedRoot))) {
      throw new Error(`No isolated Git repository found at "${resolvedRoot}".`);
    }

    const git = simpleGit({ baseDir: resolvedRoot, maxConcurrentProcesses: 1 });
    const branches = await git.branchLocal();
    assertValidFeatureBranchName(branches.current);

    await git.reset([mode === 'soft' ? '--soft' : '--hard', commitHash]);
  }

  public async pushBranch(options: PushBranchOptions): Promise<void> {
    const targetBaseBranch = (options.baseBranch ?? this.baseBranch).trim() || 'main';
    const isPushingBaseAnchor =
      options.allowProtectedBranch === true && options.branchName.trim() === targetBaseBranch;
    const branchName = isPushingBaseAnchor
      ? targetBaseBranch
      : assertValidFeatureBranchName(options.branchName);

    const git = await this.ensureIsolatedRepo(options.projectRoot);

    // Store ONLY the clean token-free remote URL in .git/config
    const cleanRemoteUrl = options.remoteUrl.replace(/https?:\/\/[^@]+@/i, 'https://');
    const remotes = await git.getRemotes();
    if (remotes.some((remote) => remote.name === 'origin')) {
      await git.remote(['set-url', 'origin', cleanRemoteUrl]);
    } else {
      await git.addRemote('origin', cleanRemoteUrl);
    }

    // Pass authentication transiently via http.extraHeader so GITHUB_TOKEN is NEVER persisted to .git/config
    const authArgs =
      options.token.trim().length > 0
        ? [
            '-c',
            `http.extraHeader=Authorization: Basic ${Buffer.from(`x-access-token:${options.token}`, 'utf8').toString('base64')}`,
          ]
        : [];

    // When pushing the initial baseBranch anchor to a brand-new empty repo, push directly without force or merge
    if (isPushingBaseAnchor) {
      try {
        await git.raw([...authArgs, 'push', '-u', 'origin', branchName]);
        return;
      } catch (error: unknown) {
        const rawMessage = error instanceof Error ? error.message : String(error);
        throw new Error(
          `Git push failed for base branch "${branchName}": ${maskSecretInText(rawMessage, options.token)}`,
        );
      }
    }

    // Ensure the feature branch shares commit history with remote baseBranch (prevents GitHub HTTP 422 "no history in common")
    const baseRef = `refs/remotes/origin/${targetBaseBranch}`;
    let fetchedBase = false;
    try {
      await git.raw([
        ...authArgs,
        'fetch',
        '--no-tags',
        'origin',
        `+refs/heads/${targetBaseBranch}:${baseRef}`,
      ]);
      fetchedBase = true;
    } catch {
      // Remote repo may be empty or base branch not created yet; proceed with push.
    }

    if (fetchedBase) {
      let sharesHistory = false;
      try {
        const mergeBaseOut = await git.raw(['merge-base', 'HEAD', baseRef]);
        sharesHistory = mergeBaseOut.trim().length > 0;
      } catch {
        sharesHistory = false;
      }

      if (!sharesHistory) {
        try {
          await git.raw([
            'merge',
            baseRef,
            '--allow-unrelated-histories',
            '-X',
            'ours',
            '--no-edit',
            '-m',
            `chore(git): sync base branch ${targetBaseBranch} history for pull request`,
          ]);
        } catch (mergeError: unknown) {
          // Abort any partial merge and fall back to --strategy=ours which guarantees zero conflicts
          await git.raw(['merge', '--abort']).catch(() => undefined);
          try {
            await git.raw([
              'merge',
              baseRef,
              '--allow-unrelated-histories',
              '--strategy=ours',
              '--no-edit',
              '-m',
              `chore(git): link base branch ${targetBaseBranch} history for pull request`,
            ]);
          } catch {
            const rawMergeErr =
              mergeError instanceof Error ? mergeError.message : String(mergeError);
            throw new Error(
              `Failed to link base branch "${targetBaseBranch}" history: ${maskSecretInText(rawMergeErr, options.token)}`,
            );
          }
        }
      }
    }

    try {
      await git.raw([...authArgs, 'push', '-u', 'origin', branchName]);
    } catch (firstPushError: unknown) {
      const firstMsg =
        firstPushError instanceof Error ? firstPushError.message : String(firstPushError);
      // If a prior orphan push of this same feature branch exists on remote, force-update the feature branch safely
      // (main/master are strictly forbidden by assertValidFeatureBranchName above)
      if (/non-fast-forward|fetch first|rejected/i.test(firstMsg)) {
        try {
          await git.raw([...authArgs, 'push', '--force', '-u', 'origin', branchName]);
          return;
        } catch (forceError: unknown) {
          const forceMsg =
            forceError instanceof Error ? forceError.message : String(forceError);
          throw new Error(
            `Git push failed for branch "${branchName}": ${maskSecretInText(forceMsg, options.token)}`,
          );
        }
      }

      throw new Error(
        `Git push failed for branch "${branchName}": ${maskSecretInText(firstMsg, options.token)}`,
      );
    }
  }
}
