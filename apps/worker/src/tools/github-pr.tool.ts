import { Octokit } from '@octokit/rest';
import { maskSecretInText } from './git-manager.tool.js';

const MAX_GITHUB_REPO_NAME_LENGTH = 100;
const FALLBACK_REPO_NAME = 'poh-ai-project';

export interface OpenOrUpdatePrOptions {
  readonly owner: string;
  readonly repo: string;
  readonly headBranch: string;
  readonly baseBranch: string;
  readonly title: string;
  readonly body: string;
  readonly draft?: boolean;
  readonly updateComment?: string;
}

export interface PullRequestResult {
  readonly prNumber: number;
  readonly prUrl: string;
  readonly action: 'created' | 'updated';
  readonly branchName: string;
}

export interface EnsureRepositoryOptions {
  readonly owner?: string;
  readonly repoName: string;
  readonly isPrivate: boolean;
  readonly description?: string;
}

export interface EnsureRepositoryResult {
  readonly owner: string;
  readonly repo: string;
  readonly cloneUrl: string;
  readonly htmlUrl: string;
  readonly isPrivate: boolean;
  readonly created: boolean;
}

export interface OctokitPullsClientLike {
  readonly pulls: {
    list(params: {
      owner: string;
      repo: string;
      state: 'open';
      head: string;
      base: string;
      per_page?: number;
    }): Promise<{ data: ReadonlyArray<{ number: number; html_url: string }> }>;
    create(params: {
      owner: string;
      repo: string;
      title: string;
      head: string;
      base: string;
      body: string;
      draft?: boolean;
    }): Promise<{ data: { number: number; html_url: string } }>;
    update(params: {
      owner: string;
      repo: string;
      pull_number: number;
      title: string;
      body: string;
    }): Promise<{ data: { number: number; html_url: string } }>;
  };
  readonly issues: {
    createComment(params: {
      owner: string;
      repo: string;
      issue_number: number;
      body: string;
    }): Promise<unknown>;
  };
  readonly users?: {
    getAuthenticated(): Promise<{ data: { login: string } }>;
  };
  readonly repos?: {
    get(params: {
      owner: string;
      repo: string;
    }): Promise<{
      data: {
        name: string;
        clone_url: string;
        html_url: string;
        private?: boolean;
      };
    }>;
    createForAuthenticatedUser(params: {
      name: string;
      private: boolean;
      description?: string;
      auto_init: false;
    }): Promise<{
      data: {
        name: string;
        clone_url: string;
        html_url: string;
        private?: boolean;
      };
    }>;
  };
}

export interface GithubPrToolOptions {
  readonly token?: string;
  readonly octokit?: OctokitPullsClientLike;
}

export function buildSafeRepoName(projectSlug: string, prefix = 'poh-ai-'): string {
  const combined = `${prefix}${projectSlug}`
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, MAX_GITHUB_REPO_NAME_LENGTH)
    .replace(/^[-.]+|[-.]+$/g, '');

  return combined.length > 0 ? combined : FALLBACK_REPO_NAME;
}

function extractHttpStatus(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null && 'status' in error) {
    const status = (error as { status?: unknown }).status;
    return typeof status === 'number' ? status : undefined;
  }
  return undefined;
}

export class GithubPrTool {
  private readonly token: string | undefined;
  private readonly injectedOctokit: OctokitPullsClientLike | undefined;

  public constructor(options: GithubPrToolOptions = {}) {
    this.token = options.token;
    this.injectedOctokit = options.octokit;
  }

  public isConfigured(): boolean {
    return (
      this.injectedOctokit !== undefined ||
      (this.token !== undefined && this.token.trim().length > 0)
    );
  }

  public async resolveOwner(configuredOwner?: string): Promise<string> {
    const trimmed = configuredOwner?.trim();
    if (trimmed !== undefined && trimmed.length > 0) {
      return trimmed;
    }

    const client = this.getClient();
    if (client.users === undefined) {
      throw new Error(
        'GitHub owner is not configured (GITHUB_TARGET_OWNER) and Octokit users client is unavailable.',
      );
    }

    try {
      const { data } = await client.users.getAuthenticated();
      if (typeof data.login !== 'string' || data.login.trim().length === 0) {
        throw new Error('GitHub users.getAuthenticated() returned an empty login.');
      }
      return data.login.trim();
    } catch (error: unknown) {
      const status = extractHttpStatus(error);
      const safeMessage = this.sanitizeErrorMessage(error);
      if (status === 401 || status === 403) {
        throw new Error(
          `GitHub API authorization failed while resolving owner (HTTP ${status}): verify GITHUB_TOKEN is valid. Detail: ${safeMessage}`,
        );
      }
      throw new Error(`Failed to resolve GitHub owner from token: ${safeMessage}`);
    }
  }

  public async ensureRepositoryExists(
    options: EnsureRepositoryOptions,
  ): Promise<EnsureRepositoryResult> {
    const client = this.getClient();
    if (client.repos === undefined) {
      throw new Error('GitHub repos client is unavailable; cannot auto-create repository.');
    }

    const owner = await this.resolveOwner(options.owner);
    const repoName = buildSafeRepoName(options.repoName, '');

    try {
      const existing = await client.repos.get({ owner, repo: repoName });
      return {
        owner,
        repo: existing.data.name,
        cloneUrl: existing.data.clone_url,
        htmlUrl: existing.data.html_url,
        isPrivate: Boolean(existing.data.private),
        created: false,
      };
    } catch (getError: unknown) {
      const getStatus = extractHttpStatus(getError);
      if (getStatus !== 404) {
        const safeMessage = this.sanitizeErrorMessage(getError);
        if (getStatus === 401 || getStatus === 403) {
          throw new Error(
            `GitHub repository access denied (HTTP ${getStatus}) for "${owner}/${repoName}". ` +
              `For GITHUB_REPO_MODE=auto_create, use a Classic Personal Access Token with "repo" scope, ` +
              `or switch to GITHUB_REPO_MODE=single_repo. Detail: ${safeMessage}`,
          );
        }
        throw new Error(`Failed to check GitHub repository "${owner}/${repoName}": ${safeMessage}`);
      }
    }

    try {
      const created = await client.repos.createForAuthenticatedUser({
        name: repoName,
        private: options.isPrivate,
        ...(options.description !== undefined && options.description.trim().length > 0
          ? { description: options.description.trim().slice(0, 300) }
          : {}),
        auto_init: false,
      });

      return {
        owner,
        repo: created.data.name,
        cloneUrl: created.data.clone_url,
        htmlUrl: created.data.html_url,
        isPrivate: Boolean(created.data.private ?? options.isPrivate),
        created: true,
      };
    } catch (createError: unknown) {
      const createStatus = extractHttpStatus(createError);
      const safeMessage = this.sanitizeErrorMessage(createError);

      if (createStatus === 401 || createStatus === 403) {
        throw new Error(
          `GitHub API authorization failed while creating repository "${repoName}" (HTTP ${createStatus}). ` +
            `Your GITHUB_TOKEN may lack repository creation permissions — use a Classic Personal Access Token with "repo" scope, ` +
            `or switch to GITHUB_REPO_MODE=single_repo. Detail: ${safeMessage}`,
        );
      }

      throw new Error(`Failed to create GitHub repository "${repoName}": ${safeMessage}`);
    }
  }

  public async openOrUpdatePullRequest(options: OpenOrUpdatePrOptions): Promise<PullRequestResult> {
    const client = this.getClient();

    try {
      const existing = await client.pulls.list({
        owner: options.owner,
        repo: options.repo,
        state: 'open',
        head: `${options.owner}:${options.headBranch}`,
        base: options.baseBranch,
        per_page: 5,
      });

      const openPr = existing.data[0];
      if (openPr !== undefined) {
        const updated = await client.pulls.update({
          owner: options.owner,
          repo: options.repo,
          pull_number: openPr.number,
          title: options.title,
          body: options.body,
        });

        await client.issues.createComment({
          owner: options.owner,
          repo: options.repo,
          issue_number: openPr.number,
          body:
            options.updateComment ??
            `Updated pull request with latest automated commits from branch \`${options.headBranch}\`.`,
        });

        return {
          prNumber: updated.data.number,
          prUrl: updated.data.html_url,
          action: 'updated',
          branchName: options.headBranch,
        };
      }

      const created = await client.pulls.create({
        owner: options.owner,
        repo: options.repo,
        title: options.title,
        head: options.headBranch,
        base: options.baseBranch,
        body: options.body,
        ...(options.draft !== undefined ? { draft: options.draft } : {}),
      });

      return {
        prNumber: created.data.number,
        prUrl: created.data.html_url,
        action: 'created',
        branchName: options.headBranch,
      };
    } catch (error: unknown) {
      const status = extractHttpStatus(error);
      const safeMessage = this.sanitizeErrorMessage(error);

      if (status === 401 || status === 403) {
        throw new Error(
          `GitHub API authorization failed (HTTP ${status}): ensure GITHUB_TOKEN has "repo" scope. Detail: ${safeMessage}`,
        );
      }
      if (status === 404) {
        throw new Error(
          `GitHub repository "${options.owner}/${options.repo}" or base branch "${options.baseBranch}" was not found (HTTP 404).`,
        );
      }
      if (status === 422) {
        throw new Error(
          `GitHub PR validation failed (HTTP 422 — branch may have no diff against "${options.baseBranch}"): ${safeMessage}`,
        );
      }

      throw new Error(`GitHub PR operation failed: ${safeMessage}`);
    }
  }

  private sanitizeErrorMessage(error: unknown): string {
    const rawMessage = error instanceof Error ? error.message : String(error);
    return this.token !== undefined ? maskSecretInText(rawMessage, this.token) : rawMessage;
  }

  private getClient(): OctokitPullsClientLike {
    if (this.injectedOctokit !== undefined) {
      return this.injectedOctokit;
    }

    if (this.token === undefined || this.token.trim().length === 0) {
      throw new Error('GITHUB_TOKEN is not configured; cannot invoke GitHub PR API.');
    }

    return new Octokit({ auth: this.token }) as unknown as OctokitPullsClientLike;
  }
}
