import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434';
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
const MIN_HEARTBEAT_INTERVAL_MS = 5_000;

export interface WorkerEnvConfig {
  readonly supabaseUrl: string;
  readonly supabaseServiceRoleKey: string;
  readonly workerId: string;
  readonly workerName: string;
  readonly workspaceRoot: string;
  readonly ollamaBaseUrl: string;
  readonly heartbeatIntervalMs: number;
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

function parseHeartbeatInterval(rawValue: string | undefined): number {
  if (rawValue === undefined) {
    return DEFAULT_HEARTBEAT_INTERVAL_MS;
  }

  const parsed = Number.parseInt(rawValue, 10);
  if (!Number.isFinite(parsed) || String(parsed) !== rawValue || parsed < MIN_HEARTBEAT_INTERVAL_MS) {
    throw new Error(
      `Invalid environment variable HEARTBEAT_INTERVAL_MS="${rawValue}". Expected an integer >= ${MIN_HEARTBEAT_INTERVAL_MS}.`,
    );
  }

  return parsed;
}

function resolveDefaultWorkspaceRoot(repoRootDir: string): string {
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

  const ollamaBaseUrl = validateOllamaLocalUrl(
    readTrimmedEnv('OLLAMA_BASE_URL') ?? DEFAULT_OLLAMA_BASE_URL,
  );
  const heartbeatIntervalMs = parseHeartbeatInterval(readTrimmedEnv('HEARTBEAT_INTERVAL_MS'));

  return {
    supabaseUrl,
    supabaseServiceRoleKey,
    workerId,
    workerName,
    workspaceRoot,
    ollamaBaseUrl,
    heartbeatIntervalMs,
  };
}
