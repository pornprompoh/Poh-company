import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import {
  DEFAULT_WORKSPACE_LAYOUT,
  type WorkspaceLayout,
} from './workspace-path.js';
import type { ModelTieringMode } from '../llm/model-tier-router.js';

const DEFAULT_WINDOWS_WORKSPACE_ROOT = 'D:\\poh-company';
const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434';
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
const MIN_HEARTBEAT_INTERVAL_MS = 5_000;
const DEFAULT_LLM_REQUEST_TIMEOUT_MS = 60_000;
const MIN_LLM_REQUEST_TIMEOUT_MS = 5_000;
const DEFAULT_GITHUB_BASE_BRANCH = 'main';
const DEFAULT_GITHUB_REPO_MODE: GitHubRepoMode = 'single_repo';
const DEFAULT_GITHUB_REPO_PREFIX = 'poh-ai-';
const DEFAULT_GITHUB_NEW_REPO_PRIVATE = true;
const DEFAULT_GIT_AUTHOR_NAME = 'Poh-company AI';
const DEFAULT_GIT_AUTHOR_EMAIL = 'ai-worker@poh-company.local';
const DEFAULT_WORKER_MAX_CONCURRENCY = 1;
const MIN_WORKER_MAX_CONCURRENCY = 1;
const MAX_WORKER_MAX_CONCURRENCY = 3;
const DEFAULT_CLOUDFLARE_TUNNEL_ENABLED = false;
const DEFAULT_DATASET_COLLECTION_ENABLED = true;
const DEFAULT_MODEL_TIERING_MODE: ModelTieringMode = 'auto';

export type GitHubRepoMode = 'auto_create' | 'single_repo';

export interface GitHubReleaseConfig {
  readonly token?: string;
  readonly repoMode: GitHubRepoMode;
  readonly repoPrefix: string;
  readonly newRepoPrivate: boolean;
  readonly targetOwner?: string;
  readonly targetRepo?: string;
  readonly baseBranch: string;
  readonly authorName: string;
  readonly authorEmail: string;
}

export const DEFAULT_LLM_MODELS = {
  geminiFlash: 'gemini-3.1-flash-lite',
  geminiPro: 'gemini-3.5-flash',
  geminiVision: 'gemini-3.1-flash-lite',
  groqDefault: 'openai/gpt-oss-120b',
  ollamaQwen: 'qwen2.5:7b',
  ollamaCoder: 'qwen2.5-coder:7b',
  ollamaLightweight: 'qwen2.5:3b',
} as const;

export interface LlmModelOverrides {
  readonly geminiFlash: string;
  readonly geminiPro: string;
  readonly geminiVision: string;
  readonly groqDefault: string;
  readonly ollamaQwen: string;
  readonly ollamaCoder: string;
  readonly ollamaLightweight: string;
}

export interface WorkerEnvConfig {
  readonly supabaseUrl: string;
  readonly supabaseServiceRoleKey: string;
  readonly workerId: string;
  readonly workerName: string;
  readonly workspaceRoot: string;
  readonly workspaceLayout: WorkspaceLayout;
  readonly ollamaBaseUrl: string;
  readonly heartbeatIntervalMs: number;
  readonly geminiApiKey?: string;
  readonly groqApiKey?: string;
  readonly llmModels: LlmModelOverrides;
  readonly llmRequestTimeoutMs: number;
  readonly modelTieringMode: ModelTieringMode;
  readonly github: GitHubReleaseConfig;
  readonly discordWebhookUrl?: string;
  readonly maxConcurrency: number;
  readonly cloudflareTunnelEnabled: boolean;
  readonly datasetCollectionEnabled: boolean;
}

function sanitizeHostname(hostname: string): string {
  const sanitized = hostname
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return sanitized.length > 0 ? sanitized : 'unknown';
}

function resolveDirectories(): { workerDir: string; repoRootDir: string } {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const workerDir = path.resolve(currentDir, '..', '..');
  const repoRootDir = path.resolve(workerDir, '..', '..');
  return { workerDir, repoRootDir };
}

function loadDotEnvFiles(workerDir: string, repoRootDir: string): void {
  const candidateFiles = [
    path.join(workerDir, '.env'),
    path.join(repoRootDir, '.env'),
  ];

  for (const envFilePath of candidateFiles) {
    if (existsSync(envFilePath)) {
      dotenv.config({ path: envFilePath, override: false });
    }
  }
}

function readTrimmedEnv(key: string): string | undefined {
  const value = process.env[key]?.trim();
  return value && value.length > 0 ? value : undefined;
}

function validateUrl(key: string, rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`${key} must use http:// or https:// protocol.`);
    }
    return rawUrl.replace(/\/+$/, '');
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : 'Invalid URL format';
    throw new Error(`Invalid environment variable ${key}: ${reason}`);
  }
}

function isLocalOrPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === 'host.docker.internal' ||
    host === 'ollama' ||
    host.endsWith('.local')
  ) {
    return true;
  }

  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) {
    return true;
  }
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) {
    return true;
  }
  const match172 = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (match172 && match172[1] !== undefined) {
    const secondOctet = Number.parseInt(match172[1], 10);
    if (secondOctet >= 16 && secondOctet <= 31) {
      return true;
    }
  }

  return false;
}

function validateOllamaLocalUrl(rawUrl: string): string {
  const normalized = validateUrl('OLLAMA_BASE_URL', rawUrl);
  const parsed = new URL(normalized);

  if (!isLocalOrPrivateHost(parsed.hostname)) {
    throw new Error(
      `Blocked non-local OLLAMA_BASE_URL ("${normalized}"). ` +
        `Zero-cost guardrail only allows local/private Ollama hosts (e.g. http://127.0.0.1:11434) to prevent accidental cloud billing.`,
    );
  }

  return normalized;
}

function parsePositiveIntWithMin(
  key: string,
  rawValue: string | undefined,
  defaultValue: number,
  minValue: number,
): number {
  if (rawValue === undefined) {
    return defaultValue;
  }

  const parsed = Number.parseInt(rawValue, 10);
  if (!Number.isFinite(parsed) || String(parsed) !== rawValue || parsed < minValue) {
    throw new Error(
      `Invalid environment variable ${key}="${rawValue}". Expected an integer >= ${minValue}.`,
    );
  }

  return parsed;
}

function parseIntInRange(
  key: string,
  rawValue: string | undefined,
  defaultValue: number,
  minValue: number,
  maxValue: number,
): number {
  const parsed = parsePositiveIntWithMin(key, rawValue, defaultValue, minValue);
  if (parsed > maxValue) {
    throw new Error(
      `Invalid environment variable ${key}="${rawValue ?? String(parsed)}". Expected an integer between ${minValue} and ${maxValue}.`,
    );
  }
  return parsed;
}

function parseGitHubRepoMode(rawValue: string | undefined): GitHubRepoMode {
  if (rawValue === undefined) {
    return DEFAULT_GITHUB_REPO_MODE;
  }
  const normalized = rawValue.trim().toLowerCase();
  if (normalized === 'auto_create' || normalized === 'single_repo') {
    return normalized;
  }
  throw new Error(
    `Invalid environment variable GITHUB_REPO_MODE="${rawValue}". Expected "auto_create" or "single_repo".`,
  );
}

function parseBooleanEnv(
  key: string,
  rawValue: string | undefined,
  defaultValue: boolean,
): boolean {
  if (rawValue === undefined) {
    return defaultValue;
  }
  const normalized = rawValue.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') {
    return true;
  }
  if (normalized === 'false' || normalized === '0') {
    return false;
  }
  throw new Error(
    `Invalid environment variable ${key}="${rawValue}". Expected "true", "false", "1", or "0".`,
  );
}

function parseWorkspaceLayout(rawValue: string | undefined): WorkspaceLayout {
  if (rawValue === undefined) {
    return DEFAULT_WORKSPACE_LAYOUT;
  }
  const normalized = rawValue.trim().toLowerCase();
  if (normalized === 'flat' || normalized === 'nested') {
    return normalized;
  }
  throw new Error(
    `Invalid environment variable WORKSPACE_LAYOUT="${rawValue}". Expected "flat" or "nested".`,
  );
}

function parseModelTieringMode(rawValue: string | undefined): ModelTieringMode {
  if (rawValue === undefined) {
    return DEFAULT_MODEL_TIERING_MODE;
  }
  const normalized = rawValue.trim().toLowerCase();
  if (normalized === 'auto' || normalized === 'local_first' || normalized === 'strict_agent_config') {
    return normalized;
  }
  throw new Error(
    `Invalid environment variable MODEL_TIERING_MODE="${rawValue}". Expected "auto", "local_first", or "strict_agent_config".`,
  );
}

function resolveDefaultWorkspaceRoot(repoRootDir: string): string {
  if (process.platform === 'win32') {
    return DEFAULT_WINDOWS_WORKSPACE_ROOT;
  }
  const workspaceManifest = path.join(repoRootDir, 'pnpm-workspace.yaml');
  if (existsSync(workspaceManifest)) {
    return path.join(repoRootDir, 'workspaces');
  }
  return path.resolve(process.cwd(), 'workspaces');
}

export function loadEnv(): WorkerEnvConfig {
  const { workerDir, repoRootDir } = resolveDirectories();
  loadDotEnvFiles(workerDir, repoRootDir);

  const rawSupabaseUrl = readTrimmedEnv('SUPABASE_URL');
  const rawServiceRoleKey = readTrimmedEnv('SUPABASE_SERVICE_ROLE_KEY');

  const missingKeys: string[] = [];
  if (!rawSupabaseUrl) {
    missingKeys.push('SUPABASE_URL');
  }
  if (!rawServiceRoleKey) {
    missingKeys.push('SUPABASE_SERVICE_ROLE_KEY');
  }

  if (missingKeys.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missingKeys.join(', ')}. ` +
        `Please configure apps/worker/.env (see apps/worker/.env.example) or set them in process.env.`,
    );
  }

  const supabaseUrl = validateUrl('SUPABASE_URL', rawSupabaseUrl as string);
  const supabaseServiceRoleKey = rawServiceRoleKey as string;

  const hostname = os.hostname();
  const workerId = readTrimmedEnv('WORKER_ID') ?? `local-${sanitizeHostname(hostname)}`;
  const workerName = readTrimmedEnv('WORKER_NAME') ?? `Worker (${hostname})`;

  const rawWorkspaceRoot = readTrimmedEnv('WORKSPACE_ROOT');
  const workspaceRoot = rawWorkspaceRoot
    ? path.resolve(rawWorkspaceRoot)
    : resolveDefaultWorkspaceRoot(repoRootDir);
  const workspaceLayout = parseWorkspaceLayout(readTrimmedEnv('WORKSPACE_LAYOUT'));

  const ollamaBaseUrl = validateOllamaLocalUrl(
    readTrimmedEnv('OLLAMA_BASE_URL') ?? DEFAULT_OLLAMA_BASE_URL,
  );
  const heartbeatIntervalMs = parsePositiveIntWithMin(
    'HEARTBEAT_INTERVAL_MS',
    readTrimmedEnv('HEARTBEAT_INTERVAL_MS'),
    DEFAULT_HEARTBEAT_INTERVAL_MS,
    MIN_HEARTBEAT_INTERVAL_MS,
  );

  const llmRequestTimeoutMs = parsePositiveIntWithMin(
    'LLM_REQUEST_TIMEOUT_MS',
    readTrimmedEnv('LLM_REQUEST_TIMEOUT_MS'),
    DEFAULT_LLM_REQUEST_TIMEOUT_MS,
    MIN_LLM_REQUEST_TIMEOUT_MS,
  );
  const modelTieringMode = parseModelTieringMode(readTrimmedEnv('MODEL_TIERING_MODE'));

  const geminiApiKey = readTrimmedEnv('GEMINI_API_KEY');
  const groqApiKey = readTrimmedEnv('GROQ_API_KEY');

  const githubToken = readTrimmedEnv('GITHUB_TOKEN');
  const githubRepoMode = parseGitHubRepoMode(readTrimmedEnv('GITHUB_REPO_MODE'));
  const rawGithubRepoPrefix = process.env.GITHUB_REPO_PREFIX;
  const githubRepoPrefix =
    rawGithubRepoPrefix !== undefined ? rawGithubRepoPrefix.trim() : DEFAULT_GITHUB_REPO_PREFIX;
  const githubNewRepoPrivate = parseBooleanEnv(
    'GITHUB_NEW_REPO_PRIVATE',
    readTrimmedEnv('GITHUB_NEW_REPO_PRIVATE'),
    DEFAULT_GITHUB_NEW_REPO_PRIVATE,
  );
  const githubTargetOwner = readTrimmedEnv('GITHUB_TARGET_OWNER');
  const githubTargetRepo = readTrimmedEnv('GITHUB_TARGET_REPO');
  const github: GitHubReleaseConfig = {
    ...(githubToken !== undefined ? { token: githubToken } : {}),
    repoMode: githubRepoMode,
    repoPrefix: githubRepoPrefix,
    newRepoPrivate: githubNewRepoPrivate,
    ...(githubTargetOwner !== undefined ? { targetOwner: githubTargetOwner } : {}),
    ...(githubTargetRepo !== undefined ? { targetRepo: githubTargetRepo } : {}),
    baseBranch: readTrimmedEnv('GITHUB_BASE_BRANCH') ?? DEFAULT_GITHUB_BASE_BRANCH,
    authorName: readTrimmedEnv('GIT_AUTHOR_NAME') ?? DEFAULT_GIT_AUTHOR_NAME,
    authorEmail: readTrimmedEnv('GIT_AUTHOR_EMAIL') ?? DEFAULT_GIT_AUTHOR_EMAIL,
  };

  const llmModels: LlmModelOverrides = {
    geminiFlash: readTrimmedEnv('GEMINI_FLASH_MODEL') ?? DEFAULT_LLM_MODELS.geminiFlash,
    geminiPro: readTrimmedEnv('GEMINI_PRO_MODEL') ?? DEFAULT_LLM_MODELS.geminiPro,
    geminiVision: readTrimmedEnv('GEMINI_VISION_MODEL') ?? DEFAULT_LLM_MODELS.geminiVision,
    groqDefault: readTrimmedEnv('GROQ_DEFAULT_MODEL') ?? DEFAULT_LLM_MODELS.groqDefault,
    ollamaQwen: readTrimmedEnv('OLLAMA_QWEN_MODEL') ?? DEFAULT_LLM_MODELS.ollamaQwen,
    ollamaCoder: readTrimmedEnv('OLLAMA_CODER_MODEL') ?? DEFAULT_LLM_MODELS.ollamaCoder,
    ollamaLightweight:
      readTrimmedEnv('OLLAMA_LIGHTWEIGHT_MODEL') ?? DEFAULT_LLM_MODELS.ollamaLightweight,
  };

  const rawDiscordWebhookUrl = readTrimmedEnv('DISCORD_WEBHOOK_URL');
  const discordWebhookUrl =
    rawDiscordWebhookUrl !== undefined
      ? validateUrl('DISCORD_WEBHOOK_URL', rawDiscordWebhookUrl)
      : undefined;
  const maxConcurrency = parseIntInRange(
    'WORKER_MAX_CONCURRENCY',
    readTrimmedEnv('WORKER_MAX_CONCURRENCY'),
    DEFAULT_WORKER_MAX_CONCURRENCY,
    MIN_WORKER_MAX_CONCURRENCY,
    MAX_WORKER_MAX_CONCURRENCY,
  );
  const cloudflareTunnelEnabled = parseBooleanEnv(
    'CLOUDFLARE_TUNNEL_ENABLED',
    readTrimmedEnv('CLOUDFLARE_TUNNEL_ENABLED'),
    DEFAULT_CLOUDFLARE_TUNNEL_ENABLED,
  );
  const datasetCollectionEnabled = parseBooleanEnv(
    'DATASET_COLLECTION_ENABLED',
    readTrimmedEnv('DATASET_COLLECTION_ENABLED'),
    DEFAULT_DATASET_COLLECTION_ENABLED,
  );

  return {
    supabaseUrl,
    supabaseServiceRoleKey,
    workerId,
    workerName,
    workspaceRoot,
    workspaceLayout,
    ollamaBaseUrl,
    heartbeatIntervalMs,
    ...(geminiApiKey !== undefined ? { geminiApiKey } : {}),
    ...(groqApiKey !== undefined ? { groqApiKey } : {}),
    llmModels,
    llmRequestTimeoutMs,
    modelTieringMode,
    github,
    ...(discordWebhookUrl !== undefined ? { discordWebhookUrl } : {}),
    maxConcurrency,
    cloudflareTunnelEnabled,
    datasetCollectionEnabled,
  };
}
