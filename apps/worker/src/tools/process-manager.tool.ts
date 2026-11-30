import type { ChildProcess } from 'node:child_process';
import net from 'node:net';
import { WORKER_PORT_RANGE } from '@poh-company/shared';
import type { FileSandboxTool } from './file-sandbox.tool.js';
import {
  killProcessTree,
  sanitizeChildEnv,
  spawnWhitelistedProcess,
  validateWhitelistedCommand,
  type WorkerTerminalCommand,
} from './terminal-whitelist.tool.js';

const DEFAULT_MAX_LIFETIME_MS = 600_000; // 10 minutes auto-kill safety timer
const DEFAULT_READY_TIMEOUT_MS = 15_000;
const READY_POLL_INTERVAL_MS = 150;
const LOCALHOST_IP = '127.0.0.1';

export interface StartManagedProcessOptions {
  readonly projectId: string;
  readonly sandbox: FileSandboxTool;
  readonly subDir?: string;
  readonly command: string;
  readonly args?: readonly string[];
  readonly portEnvVar?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly maxLifetimeMs?: number;
  readonly readyCheckPath?: string;
  readonly readyTimeoutMs?: number;
}

export interface ManagedProcessInfo {
  readonly projectId: string;
  readonly pid: number;
  readonly port: number;
  readonly url: string;
  readonly command: WorkerTerminalCommand;
  readonly startedAt: string;
}

interface InternalManagedProcess {
  readonly info: ManagedProcessInfo;
  readonly child: ChildProcess;
  readonly safetyTimer: ReturnType<typeof setTimeout>;
}

function probePortAvailable(port: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const server = net.createServer();
    server.unref();

    server.once('error', () => {
      resolve(false);
    });

    server.once('listening', () => {
      server.close(() => {
        resolve(true);
      });
    });

    server.listen(port, LOCALHOST_IP);
  });
}

export async function findAvailablePort(
  reservedPorts: ReadonlySet<number> = new Set<number>(),
): Promise<number> {
  for (let port = WORKER_PORT_RANGE.min; port <= WORKER_PORT_RANGE.max; port += 1) {
    if (reservedPorts.has(port)) {
      continue;
    }
    const available = await probePortAvailable(port);
    if (available) {
      return port;
    }
  }

  throw new Error(
    `No available local ports found in range ${WORKER_PORT_RANGE.min}-${WORKER_PORT_RANGE.max}.`,
  );
}

function checkTcpPortOpen(port: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const socket = net.connect({ host: LOCALHOST_IP, port });

    const finish = (open: boolean): void => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(open);
    };

    socket.setTimeout(500);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.once('timeout', () => finish(false));
  });
}

async function checkHttpEndpointReady(port: number, pathSuffix: string): Promise<boolean> {
  const normalizedPath = pathSuffix.startsWith('/') ? pathSuffix : `/${pathSuffix}`;
  try {
    const response = await fetch(`http://${LOCALHOST_IP}:${port}${normalizedPath}`, {
      method: 'GET',
      signal: AbortSignal.timeout(1_000),
    });
    return response.status < 500;
  } catch {
    return false;
  }
}

async function waitForServerReady(options: {
  readonly port: number;
  readonly readyCheckPath?: string;
  readonly readyTimeoutMs: number;
  readonly child: ChildProcess;
  readonly getCapturedOutput: () => string;
}): Promise<void> {
  const deadline = Date.now() + options.readyTimeoutMs;

  while (Date.now() < deadline) {
    if (options.child.exitCode !== null || options.child.killed) {
      // Allow a brief tick for final stderr flush on exit
      await new Promise((resolve) => setTimeout(resolve, 40));
      const outputSnippet = options.getCapturedOutput();
      const detail = outputSnippet.length > 0 ? ` Output: ${outputSnippet}` : '';
      throw new Error(
        `Managed process exited prematurely with code ${String(options.child.exitCode)} before port ${options.port} became ready.${detail}`,
      );
    }

    const isReady =
      options.readyCheckPath !== undefined
        ? await checkHttpEndpointReady(options.port, options.readyCheckPath)
        : await checkTcpPortOpen(options.port);

    if (isReady) {
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, READY_POLL_INTERVAL_MS));
  }

  const outputSnippet = options.getCapturedOutput();
  const detail = outputSnippet.length > 0 ? ` Output: ${outputSnippet}` : '';
  throw new Error(
    `Managed process did not become ready on http://${LOCALHOST_IP}:${options.port} within ${options.readyTimeoutMs}ms.${detail}`,
  );
}

export class ProcessManagerTool {
  private readonly activeProcesses = new Map<string, InternalManagedProcess>();
  private readonly reservedPorts = new Set<number>();

  public async start(options: StartManagedProcessOptions): Promise<ManagedProcessInfo> {
    const args = options.args ?? [];
    const allowedCommand = validateWhitelistedCommand(options.command, args);
    const cwd = await options.sandbox.resolveSafePath(options.subDir ?? '.', { allowRoot: true });

    if (this.activeProcesses.has(options.projectId)) {
      await this.stop(options.projectId);
    }

    const port = await findAvailablePort(this.reservedPorts);
    this.reservedPorts.add(port);

    const portEnvVar = options.portEnvVar ?? 'PORT';
    const maxLifetimeMs = options.maxLifetimeMs ?? DEFAULT_MAX_LIFETIME_MS;
    const readyTimeoutMs = options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;

    let child: ChildProcess;
    try {
      const env = sanitizeChildEnv({
        ...options.env,
        [portEnvVar]: String(port),
      });

      child = spawnWhitelistedProcess({
        command: allowedCommand,
        args,
        cwd,
        env,
        detached: process.platform !== 'win32',
      });
    } catch (error: unknown) {
      this.reservedPorts.delete(port);
      throw error;
    }

    if (child.pid === undefined) {
      this.reservedPorts.delete(port);
      throw new Error(`Failed to spawn managed process for project "${options.projectId}".`);
    }

    const info: ManagedProcessInfo = {
      projectId: options.projectId,
      pid: child.pid,
      port,
      url: `http://${LOCALHOST_IP}:${port}`,
      command: allowedCommand,
      startedAt: new Date().toISOString(),
    };

    const safetyTimer = setTimeout(() => {
      console.warn(
        `[process-manager] Auto-killing project "${options.projectId}" (pid=${info.pid}, port=${info.port}) after maxLifetimeMs=${maxLifetimeMs}.`,
      );
      void this.stop(options.projectId);
    }, maxLifetimeMs);
    safetyTimer.unref();

    const record: InternalManagedProcess = { info, child, safetyTimer };
    this.activeProcesses.set(options.projectId, record);

    child.once('exit', () => {
      const current = this.activeProcesses.get(options.projectId);
      if (current === record) {
        clearTimeout(record.safetyTimer);
        this.activeProcesses.delete(options.projectId);
        this.reservedPorts.delete(info.port);
      }
    });

    // Capture bounded stdout/stderr tail for crash diagnostics while draining pipe buffers
    const MAX_DIAGNOSTIC_CHARS = 1_200;
    let capturedStderr = '';
    let capturedStdout = '';

    child.stderr?.on('data', (chunk: Buffer | string) => {
      capturedStderr = (capturedStderr + chunk.toString()).slice(-MAX_DIAGNOSTIC_CHARS);
    });
    child.stdout?.on('data', (chunk: Buffer | string) => {
      capturedStdout = (capturedStdout + chunk.toString()).slice(-MAX_DIAGNOSTIC_CHARS);
    });

    const getCapturedOutput = (): string => {
      const combined = (capturedStderr.trim() || capturedStdout.trim())
        .replace(/\s+/g, ' ')
        .trim();
      return combined.slice(0, 600);
    };

    try {
      await waitForServerReady({
        port,
        readyCheckPath: options.readyCheckPath,
        readyTimeoutMs,
        child,
        getCapturedOutput,
      });
      return info;
    } catch (error: unknown) {
      await this.stop(options.projectId);
      throw error;
    }
  }

  public async stop(projectId: string): Promise<boolean> {
    const record = this.activeProcesses.get(projectId);
    if (record === undefined) {
      return false;
    }

    clearTimeout(record.safetyTimer);
    this.activeProcesses.delete(projectId);
    this.reservedPorts.delete(record.info.port);

    await killProcessTree(record.info.pid);
    return true;
  }

  public async killAll(): Promise<void> {
    const projectIds = Array.from(this.activeProcesses.keys());
    await Promise.allSettled(projectIds.map((id) => this.stop(id)));
  }

  public getActiveProcess(projectId: string): ManagedProcessInfo | undefined {
    return this.activeProcesses.get(projectId)?.info;
  }

  public listActiveProcesses(): ManagedProcessInfo[] {
    return Array.from(this.activeProcesses.values(), (entry) => entry.info);
  }
}
