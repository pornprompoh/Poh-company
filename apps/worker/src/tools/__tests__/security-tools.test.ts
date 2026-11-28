import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { WORKER_PORT_RANGE } from '@poh-company/shared';
import {
  resolveProjectWorkspace,
  sanitizeFolderSegment,
} from '../../config/workspace-path.js';
import { FileSandboxError, FileSandboxTool } from '../file-sandbox.tool.js';
import { ProcessManagerTool, findAvailablePort } from '../process-manager.tool.js';
import { TerminalSecurityError, TerminalWhitelistTool } from '../terminal-whitelist.tool.js';

describe('Phase 2 Step 2.1 — Worker Security & Process Tools', () => {
  let tempWorkspaceRoot = '';
  let sandbox: FileSandboxTool;

  before(async () => {
    tempWorkspaceRoot = await mkdtemp(path.join(os.tmpdir(), 'poh-security-tools-'));
    sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'demo-app',
    });
    await sandbox.ensureProjectDir();
  });

  after(async () => {
    if (tempWorkspaceRoot.length > 0) {
      await rm(tempWorkspaceRoot, { recursive: true, force: true });
    }
  });

  describe('FileSandboxTool', () => {
    it('allows reading/writing .md, .sql, .log and listing project files inside sandbox', async () => {
      const mdResult = await sandbox.writeMarkdown('docs/prd.md', '# Demo PRD\n');
      assert.equal(mdResult.path, 'docs/prd.md');
      assert.ok(mdResult.bytesWritten > 0);

      const sqlResult = await sandbox.writeSql('db/01_init.sql', 'SELECT 1;\n');
      assert.equal(sqlResult.path, 'db/01_init.sql');

      const logPath = await sandbox.appendLog('logs/run.log', 'step 1 ok');
      assert.equal(logPath, 'logs/run.log');
      await sandbox.appendLog('logs/run.log', 'step 2 ok');

      assert.equal(await sandbox.exists('docs/prd.md'), true);
      assert.equal(await sandbox.readFile('docs/prd.md'), '# Demo PRD\n');
      assert.equal(await sandbox.readFile('logs/run.log'), 'step 1 ok\nstep 2 ok\n');

      const files = await sandbox.listFiles();
      assert.deepEqual(files, ['db/01_init.sql', 'docs/prd.md', 'logs/run.log']);
    });

    it('blocks path traversal, external absolute paths, and wrong file extensions', async () => {
      await assert.rejects(
        () => sandbox.writeFile('../escape.txt', 'nope'),
        FileSandboxError,
      );

      await assert.rejects(
        () => sandbox.readFile('../../outside.txt'),
        FileSandboxError,
      );

      const externalAbsolutePath = path.join(os.tmpdir(), 'outside-sandbox.txt');
      await assert.rejects(
        () => sandbox.writeFile(externalAbsolutePath, 'nope'),
        FileSandboxError,
      );

      await assert.rejects(
        () => sandbox.writeMarkdown('docs/not-markdown.txt', 'nope'),
        FileSandboxError,
      );

      await assert.rejects(
        () => sandbox.writeSql('db/not-sql.md', 'SELECT 1;'),
        FileSandboxError,
      );

      await assert.rejects(
        () => sandbox.appendLog('logs/not-log.txt', 'nope'),
        FileSandboxError,
      );
    });

    it('resolves nested layout by default, supports flat layout, and blocks illegal/reserved folder names', () => {
      const defaultNestedPath = resolveProjectWorkspace(
        tempWorkspaceRoot,
        'software-house',
        'todo-app',
      );
      assert.equal(
        defaultNestedPath,
        path.resolve(tempWorkspaceRoot, 'software-house', 'todo-app'),
      );

      const explicitFlatPath = resolveProjectWorkspace(
        tempWorkspaceRoot,
        'software-house',
        'todo-app',
        'flat',
      );
      assert.equal(explicitFlatPath, path.resolve(tempWorkspaceRoot, 'todo-app'));

      assert.equal(sanitizeFolderSegment('landing-page-v1'), 'landing-page-v1');

      for (const badName of [
        '../escape',
        'a/b',
        'a\\b',
        'CON',
        'NUL',
        'com1.txt',
        'a:b',
        'a*b',
        'a?b',
        'apps',
        '.git',
        'node_modules',
      ]) {
        assert.throws(
          () => resolveProjectWorkspace(tempWorkspaceRoot, 'software-house', badName),
          /Invalid projectSlug/,
          `Expected "${badName}" to be rejected`,
        );
      }
    });
  });

  describe('TerminalWhitelistTool', () => {
    it('executes allowed commands inside sandbox and strips worker secret env vars', async () => {
      const terminal = new TerminalWhitelistTool(sandbox);
      const previousSecret = process.env.SUPABASE_SERVICE_ROLE_KEY;
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'super-secret-worker-key-must-not-leak';

      try {
        const result = await terminal.runCommand({
          command: 'node',
          args: [
            '-e',
            "console.log(JSON.stringify({ ok: true, leaked: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY) }))",
          ],
        });

        assert.equal(result.exitCode, 0);
        assert.equal(result.timedOut, false);
        const parsed = JSON.parse(result.stdout.trim()) as { ok: boolean; leaked: boolean };
        assert.equal(parsed.ok, true);
        assert.equal(parsed.leaked, false);
      } finally {
        if (previousSecret === undefined) {
          delete process.env.SUPABASE_SERVICE_ROLE_KEY;
        } else {
          process.env.SUPABASE_SERVICE_ROLE_KEY = previousSecret;
        }
      }
    });

    it('blocks non-whitelisted commands and dangerous shell patterns', async () => {
      const terminal = new TerminalWhitelistTool(sandbox);

      await assert.rejects(
        () => terminal.runCommand({ command: 'curl', args: ['https://example.com'] }),
        TerminalSecurityError,
      );

      await assert.rejects(
        () => terminal.runCommand({ command: 'bash', args: ['-c', 'echo hi'] }),
        TerminalSecurityError,
      );

      await assert.rejects(
        () => terminal.runCommand({ command: 'node', args: ['-e', 'console.log(1) && rm -rf /'] }),
        TerminalSecurityError,
      );

      await assert.rejects(
        () => terminal.runCommand({ command: 'pnpm', args: ['build; echo pwned'] }),
        TerminalSecurityError,
      );

      await assert.rejects(
        () => terminal.runCommand({ command: 'pnpm', args: ['test | cat'] }),
        TerminalSecurityError,
      );

      await assert.rejects(
        () => terminal.runCommand({ command: 'node', args: ['rm -rf ./'] }),
        TerminalSecurityError,
      );
    });
  });

  describe('ProcessManagerTool', () => {
    const processManager = new ProcessManagerTool();

    after(async () => {
      await processManager.killAll();
    });

    it('allocates a port in 4100-4199, starts a local HTTP server, and auto-kills on stop()', async () => {
      await sandbox.writeFile(
        'mock-server.mjs',
        [
          "import http from 'node:http';",
          'const port = Number(process.env.PORT);',
          'const server = http.createServer((_req, res) => {',
          "  res.writeHead(200, { 'Content-Type': 'application/json' });",
          "  res.end(JSON.stringify({ status: 'ok', leaked: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY) }));",
          '});',
          "server.listen(port, '127.0.0.1');",
          '',
        ].join('\n'),
      );

      const previousSecret = process.env.SUPABASE_SERVICE_ROLE_KEY;
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'super-secret-worker-key-must-not-leak';

      try {
        const started = await processManager.start({
          projectId: 'proj-test-1',
          sandbox,
          command: 'node',
          args: ['mock-server.mjs'],
          readyCheckPath: '/',
          readyTimeoutMs: 10_000,
          maxLifetimeMs: 30_000,
        });

        assert.ok(started.port >= WORKER_PORT_RANGE.min && started.port <= WORKER_PORT_RANGE.max);
        assert.equal(started.url, `http://127.0.0.1:${started.port}`);
        assert.equal(processManager.listActiveProcesses().length, 1);

        const res = await fetch(started.url);
        assert.equal(res.status, 200);
        const body = (await res.json()) as { status: string; leaked: boolean };
        assert.equal(body.status, 'ok');
        assert.equal(body.leaked, false);

        const stopped = await processManager.stop('proj-test-1');
        assert.equal(stopped, true);
        assert.equal(processManager.getActiveProcess('proj-test-1'), undefined);
        assert.equal(processManager.listActiveProcesses().length, 0);

        // Wait briefly for OS socket release, then confirm server is down and port is reusable
        await new Promise((resolve) => setTimeout(resolve, 250));
        await assert.rejects(() => fetch(started.url));

        const nextPort = await findAvailablePort();
        assert.ok(nextPort >= WORKER_PORT_RANGE.min && nextPort <= WORKER_PORT_RANGE.max);
      } finally {
        await processManager.killAll();
        if (previousSecret === undefined) {
          delete process.env.SUPABASE_SERVICE_ROLE_KEY;
        } else {
          process.env.SUPABASE_SERVICE_ROLE_KEY = previousSecret;
        }
      }
    });

    it('includes stderr diagnostic snippet when a managed server crashes prematurely', async () => {
      await sandbox.writeFile(
        'crash-server.mjs',
        "console.error('ERR_MODULE_NOT_FOUND: Cannot find package express'); process.exit(1);\n",
      );

      await assert.rejects(
        () =>
          processManager.start({
            projectId: 'proj-crash-stderr',
            sandbox,
            command: 'node',
            args: ['crash-server.mjs'],
            readyCheckPath: '/',
            readyTimeoutMs: 3_000,
          }),
        (error: unknown) => {
          const msg = error instanceof Error ? error.message : String(error);
          assert.ok(msg.includes('exited prematurely with code 1'));
          assert.ok(msg.includes('ERR_MODULE_NOT_FOUND'));
          return true;
        },
      );
      assert.equal(processManager.listActiveProcesses().length, 0);
    });
  });
});
