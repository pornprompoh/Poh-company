import {
  execFile,
  spawn,
  type ChildProcess,
  type SpawnOptions,
} from 'node:child_process';
import { promisify } from 'node:util';
import {
  ALLOWED_TERMINAL_COMMANDS,
  BLOCKED_SHELL_PATTERNS,
  type AllowedTerminalCommand,
} from '@poh-company/shared';
import type { FileSandboxTool } from './file-sandbox.tool.js';

export const WORKER_MULTISTACK_COMMANDS = [
  'python',
  'python3',
  'py',
  'pytest',
  'go',
] as const;

export type WorkerTerminalCommand =
  | AllowedTerminalCommand
  | (typeof WORKER_MULTISTACK_COMMANDS)[number];

const execFileAsync = promisify(execFile);

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT_BYTES = 1_048_576; // 1 MB
const WINDOWS_CMD_METACHAR_PATTERN = /[&|;><^%!\r\n`\0]/;

const ALLOWED_COMMAND_SET = new Set<string>([
  ...ALLOWED_TERMINAL_COMMANDS,
  ...WORKER_MULTISTACK_COMMANDS,
]);

const DIRECT_NATIVE_EXECUTABLES = new Set<string>([
  'node',
  ...WORKER_MULTISTACK_COMMANDS,
]);

const SAFE_ENV_KEYS = new Set<string>([
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'COMSPEC',
  'WINDIR',
  'OS',
  'TEMP',
  'TMP',
  'TMPDIR',
  'HOME',
  'HOMEDRIVE',
  'HOMEPATH',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'COMMONPROGRAMFILES',
  'NUMBER_OF_PROCESSORS',
  'USER',
  'LOGNAME',
  'LANG',
  'LC_ALL',
  'TERM',
  'COLORTERM',
  'NODE_ENV',
  'CI',
  'PNPM_HOME',
  'XDG_CACHE_HOME',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
]);

const SENSITIVE_KEY_PATTERN =
  /(SECRET|SERVICE_ROLE|PRIVATE_KEY|PASSWORD|PASSWD|API_KEY|ACCESS_TOKEN|AUTH_TOKEN|GITHUB_TOKEN|GH_TOKEN|VERCEL_TOKEN|VERCEL_OIDC_TOKEN|DISCORD_WEBHOOK|WEBHOOK_URL)/i;

export class TerminalSecurityError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'TerminalSecurityError';
  }
}

export interface RunCommandOptions {
  readonly command: string;
  readonly args?: readonly string[];
  readonly subDir?: string;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly env?: Readonly<Record<string, string>>;
}

export interface TerminalCommandResult {
  readonly command: WorkerTerminalCommand;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly truncated: boolean;
  readonly durationMs: number;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface ShellSegment {
  readonly segment: string;
  readonly separator: string;
}

function splitUnquotedShellSegments(command: string): ShellSegment[] {
  const segments: ShellSegment[] = [];
  let quoteChar: '"' | "'" | null = null;
  let segmentStart = 0;

  let index = 0;
  while (index < command.length) {
    const ch = command[index];
    if (ch === undefined) {
      break;
    }

    if (quoteChar !== null) {
      if (ch === quoteChar) {
        quoteChar = null;
      }
      index += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quoteChar = ch;
      index += 1;
      continue;
    }

    if (command.startsWith('&&', index) || command.startsWith('||', index)) {
      segments.push({
        segment: command.slice(segmentStart, index),
        separator: command.slice(index, index + 2),
      });
      index += 2;
      segmentStart = index;
      continue;
    }

    if (ch === ';' || ch === '|' || ch === '&') {
      segments.push({
        segment: command.slice(segmentStart, index),
        separator: ch,
      });
      index += 1;
      segmentStart = index;
      continue;
    }

    index += 1;
  }

  segments.push({
    segment: command.slice(segmentStart),
    separator: '',
  });
  return segments;
}

function tokenizeQuoteAwareArgs(input: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quoteChar: '"' | "'" | null = null;

  for (let index = 0; index < input.length; index += 1) {
    const ch = input[index];
    if (ch === undefined) {
      break;
    }

    if (quoteChar !== null) {
      current += ch;
      if (ch === quoteChar) {
        quoteChar = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quoteChar = ch;
      current += ch;
      continue;
    }

    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }

    current += ch;
  }

  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

/**
 * Normalizes shell command snippets for cross-platform safety before execution.
 * On Windows (`win32`), `cmd.exe`'s built-in `mkdir` creates nested directories automatically
 * and treats POSIX `-p` / `--parents` as a literal directory name `-p`, and forward slashes as switches.
 */
export function sanitizeShellCommandForPlatform(
  command: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== 'win32' || !/mkdir/i.test(command)) {
    return command;
  }

  const segments = splitUnquotedShellSegments(command);
  let rebuilt = '';

  for (const { segment, separator } of segments) {
    const wsMatch = /^(\s*)([\s\S]*?)(\s*)$/.exec(segment);
    if (wsMatch === null) {
      rebuilt += `${segment}${separator}`;
      continue;
    }

    const leadingWs = wsMatch[1] ?? '';
    const core = wsMatch[2] ?? '';
    const trailingWs = wsMatch[3] ?? '';
    const tokens = tokenizeQuoteAwareArgs(core);

    if (tokens.length >= 2 && tokens[0]?.toLowerCase() === 'mkdir') {
      const sanitizedArgs: string[] = [];
      for (const token of tokens.slice(1)) {
        if (token === '-p' || token === '--parents') {
          continue;
        }
        sanitizedArgs.push(token.replace(/\//g, '\\'));
      }

      if (sanitizedArgs.length > 0) {
        rebuilt += `${leadingWs}${tokens[0]} ${sanitizedArgs.join(' ')}${trailingWs}${separator}`;
        continue;
      }
    }

    rebuilt += `${segment}${separator}`;
  }

  return rebuilt;
}

function matchesBlockedPattern(text: string): string | null {
  for (const pattern of BLOCKED_SHELL_PATTERNS) {
    const startsWithWordChar = /^[a-z0-9]/i.test(pattern);
    if (startsWithWordChar) {
      const boundaryRegex = new RegExp(
        `(?:^|[\\s/\\\\'"=])${escapeRegExp(pattern)}(?:$|[\\s/\\\\'"=])`,
        'i',
      );
      if (boundaryRegex.test(text)) {
        return pattern;
      }
    } else if (text.includes(pattern)) {
      return pattern;
    }
  }
  return null;
}

export function validateWhitelistedCommand(
  command: string,
  args: readonly string[] = [],
): WorkerTerminalCommand {
  const trimmedCommand = command.trim();
  if (trimmedCommand.length === 0) {
    throw new TerminalSecurityError('Command must not be empty.');
  }

  if (
    trimmedCommand.includes('/') ||
    trimmedCommand.includes('\\') ||
    trimmedCommand.includes('\0') ||
    /\s/.test(trimmedCommand)
  ) {
    throw new TerminalSecurityError(
      `Invalid command "${command}": command must be a bare whitelisted executable name without paths or whitespace.`,
    );
  }

  const normalizedCommand = trimmedCommand.toLowerCase();
  if (!ALLOWED_COMMAND_SET.has(normalizedCommand)) {
    throw new TerminalSecurityError(
      `Command "${command}" is not in allowed commands (${[...ALLOWED_COMMAND_SET].join(', ')}).`,
    );
  }

  const blockedInCmd = matchesBlockedPattern(trimmedCommand);
  if (blockedInCmd !== null) {
    throw new TerminalSecurityError(
      `Blocked shell pattern "${blockedInCmd}" detected in command "${command}".`,
    );
  }

  const isWindowsCmdShim =
    process.platform === 'win32' && !DIRECT_NATIVE_EXECUTABLES.has(normalizedCommand);

  for (const arg of args) {
    if (arg.includes('\0') || arg.includes('\r') || arg.includes('\n')) {
      throw new TerminalSecurityError('Control characters (null/CR/LF) are not allowed in arguments.');
    }

    const blockedInArg = matchesBlockedPattern(arg);
    if (blockedInArg !== null) {
      throw new TerminalSecurityError(
        `Blocked shell pattern "${blockedInArg}" detected in argument "${arg}".`,
      );
    }

    if (isWindowsCmdShim && WINDOWS_CMD_METACHAR_PATTERN.test(arg)) {
      throw new TerminalSecurityError(
        `Blocked Windows shell metacharacter detected in argument "${arg}" for command "${normalizedCommand}".`,
      );
    }
  }

  const combined = [trimmedCommand, ...args].join(' ');
  const blockedCombined = matchesBlockedPattern(combined);
  if (blockedCombined !== null) {
    throw new TerminalSecurityError(
      `Blocked shell pattern "${blockedCombined}" detected in command invocation.`,
    );
  }

  return normalizedCommand as WorkerTerminalCommand;
}

export function sanitizeChildEnv(
  extraEnv?: Readonly<Record<string, string>>,
): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {};

  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) {
      continue;
    }
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      continue;
    }
    if (SAFE_ENV_KEYS.has(key.toUpperCase())) {
      sanitized[key] = value;
    }
  }

  if (extraEnv !== undefined) {
    for (const [key, value] of Object.entries(extraEnv)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        throw new TerminalSecurityError(
          `Refusing to inject sensitive environment variable "${key}" into sandboxed child process.`,
        );
      }
      sanitized[key] = value;
    }
  }

  return sanitized;
}

export function spawnWhitelistedProcess(options: {
  readonly command: WorkerTerminalCommand;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly detached?: boolean;
}): ChildProcess {
  const isWin = process.platform === 'win32';
  const isDirectNative = DIRECT_NATIVE_EXECUTABLES.has(options.command);
  const executable =
    options.command === 'node'
      ? process.execPath
      : isWin && !isDirectNative
        ? `${options.command}.cmd`
        : options.command;

  const spawnOptions: SpawnOptions = {
    cwd: options.cwd,
    env: options.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: options.detached ?? !isWin,
    shell: isWin && !isDirectNative,
  };

  return spawn(executable, [...options.args], spawnOptions);
}

export async function killProcessTree(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) {
    return;
  }

  if (process.platform === 'win32') {
    try {
      await execFileAsync('taskkill', ['/pid', String(pid), '/T', '/F'], {
        windowsHide: true,
      });
    } catch {
      // Ignore if process already exited before taskkill ran.
    }
    return;
  }

  const sendSignal = (signal: NodeJS.Signals): boolean => {
    try {
      process.kill(-pid, signal);
      return true;
    } catch {
      try {
        process.kill(pid, signal);
        return true;
      } catch {
        return false;
      }
    }
  };

  if (!sendSignal('SIGTERM')) {
    return;
  }

  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  sendSignal('SIGKILL');
}

export class TerminalWhitelistTool {
  private readonly sandbox: FileSandboxTool;

  public constructor(sandbox: FileSandboxTool) {
    this.sandbox = sandbox;
  }

  public async runCommand(options: RunCommandOptions): Promise<TerminalCommandResult> {
    const args = options.args ?? [];
    const allowedCommand = validateWhitelistedCommand(options.command, args);
    const cwd = await this.sandbox.resolveSafePath(options.subDir ?? '.', { allowRoot: true });
    const env = sanitizeChildEnv(options.env);
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;

    const startTime = Date.now();
    const child = spawnWhitelistedProcess({
      command: allowedCommand,
      args,
      cwd,
      env,
      detached: process.platform !== 'win32',
    });

    return new Promise<TerminalCommandResult>((resolve, reject) => {
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let totalBytes = 0;
      let truncated = false;
      let timedOut = false;
      let settled = false;

      const appendChunk = (target: Buffer[], chunk: Buffer): void => {
        if (totalBytes >= maxOutputBytes) {
          truncated = true;
          return;
        }
        const remaining = maxOutputBytes - totalBytes;
        if (chunk.length <= remaining) {
          target.push(chunk);
          totalBytes += chunk.length;
        } else {
          target.push(chunk.subarray(0, remaining));
          totalBytes += remaining;
          truncated = true;
        }
      };

      child.stdout?.on('data', (chunk: Buffer) => {
        appendChunk(stdoutChunks, chunk);
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        appendChunk(stderrChunks, chunk);
      });

      const timer = setTimeout(() => {
        timedOut = true;
        if (child.pid !== undefined) {
          void killProcessTree(child.pid);
        }
      }, timeoutMs);
      timer.unref();

      child.once('error', (error: Error) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        reject(error);
      });

      child.once('close', (code: number | null) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);

        const stdoutRaw = Buffer.concat(stdoutChunks).toString('utf8');
        const stderrRaw = Buffer.concat(stderrChunks).toString('utf8');

        resolve({
          command: allowedCommand,
          args,
          cwd,
          exitCode: code,
          stdout: truncated ? `${stdoutRaw}\n[output truncated]` : stdoutRaw,
          stderr: stderrRaw,
          timedOut,
          truncated,
          durationMs: Date.now() - startTime,
        });
      });
    });
  }

  public async runBuild(
    subDir?: string,
    packageManager: 'pnpm' | 'npm' = 'pnpm',
  ): Promise<TerminalCommandResult> {
    return this.runCommand({
      command: packageManager,
      args: ['run', 'build'],
      subDir,
    });
  }

  public async runTest(
    subDir?: string,
    packageManager: 'pnpm' | 'npm' = 'pnpm',
  ): Promise<TerminalCommandResult> {
    return this.runCommand({
      command: packageManager,
      args: ['test'],
      subDir,
    });
  }
}
