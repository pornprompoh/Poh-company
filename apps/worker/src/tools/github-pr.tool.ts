import { Octokit } from '@octokit/rest';
import { maskSecretInText } from './git-manager.tool.js';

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
}

export interface GithubPrToolOptions {
  readonly token?: string;
  readonly octokit?: OctokitPullsClientLike;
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
      const rawMessage = error instanceof Error ? error.message : String(error);
      const safeMessage =
        this.token !== undefined ? maskSecretInText(rawMessage, this.token) : rawMessage;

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
