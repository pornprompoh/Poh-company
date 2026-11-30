import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FileSandboxTool } from '../../tools/file-sandbox.tool.js';
import { patchFileInSandbox } from '../../tools/patch-file-tool.js';
import {
  FileOwnershipError,
  assertFileWriteOwnership,
  checkFileWriteOwnership,
} from '../file-ownership-guard.js';

test('checkFileWriteOwnership blocks backend_dev from modifying frontend/UI files while allowing backend & .poh-agents/** artifacts', () => {
  const deniedTargets = [
    'public/styles.css',
    'public/index.html',
    'public/app.js',
    'client/src/App.tsx',
    'frontend/main.js',
    'src/components/ExpenseCard.tsx',
    'src/styles/theme.css',
    'assets/logo.svg',
    'index.html',
    'main.scss',
  ];

  for (const relPath of deniedTargets) {
    const res = checkFileWriteOwnership('backend_dev', relPath);
    assert.equal(res.allowed, false, `Expected backend_dev to be blocked on ${relPath}`);
    assert.ok(res.reason?.includes('FILE_OWNERSHIP_DENIED'), `Expected FILE_OWNERSHIP_DENIED on ${relPath}`);
  }

  const allowedTargets = [
    'server.mjs',
    'src/server.ts',
    'backend/db.mjs',
    'routes/expenses.js',
    'api/health.ts',
    'server.test.mjs',
    'package.json',
    'db/migrations/001_init.sql',
    'QA_REPORT.md',
    '.poh-agents/handoffs/BACKEND_HANDOFF.md',
    '.poh-agents/qa/QA_REPORT.md',
  ];

  for (const relPath of allowedTargets) {
    const res = checkFileWriteOwnership('backend_dev', relPath);
    assert.equal(res.allowed, true, `Expected backend_dev to be allowed on ${relPath}`);
  }
});

test('checkFileWriteOwnership blocks frontend_dev from modifying backend/server/test files while allowing UI & .poh-agents/** artifacts', () => {
  const deniedTargets = [
    'server.mjs',
    'server.js',
    'src/server.ts',
    'src/server/app.mjs',
    'backend/store.ts',
    'routes/tasks.mjs',
    'api/items.ts',
    'server.test.mjs',
    'app.spec.ts',
  ];

  for (const relPath of deniedTargets) {
    const res = checkFileWriteOwnership('frontend_dev', relPath);
    assert.equal(res.allowed, false, `Expected frontend_dev to be blocked on ${relPath}`);
    assert.ok(res.reason?.includes('FILE_OWNERSHIP_DENIED'), `Expected FILE_OWNERSHIP_DENIED on ${relPath}`);
  }

  const allowedTargets = [
    'public/index.html',
    'public/styles.css',
    'public/app.js',
    'public/app.test.js',
    'client/App.tsx',
    'src/components/Card.tsx',
    'package.json',
    'FRONTEND_HANDOFF.md',
    '.poh-agents/handoffs/FRONTEND_HANDOFF.md',
  ];

  for (const relPath of allowedTargets) {
    const res = checkFileWriteOwnership('frontend_dev', relPath);
    assert.equal(res.allowed, true, `Expected frontend_dev to be allowed on ${relPath}`);
  }
});

test('FileSandboxTool.forRole and patchFileInSandbox enforce ownership and preserve untouched disk files on denial', async () => {
  const baseDir = await mkdtemp(path.join(os.tmpdir(), 'poh-ownership-test-'));
  try {
    const sandbox = new FileSandboxTool({
      workspaceRoot: baseDir,
      companySlug: 'acme',
      projectSlug: 'ownership-demo',
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeFile('public/styles.css', 'body { color: #f4f4f5; background: #09090b; }\n');
    await sandbox.writeFile('server.mjs', 'export function createAppServer() { return null; }\n');

    const backendSandbox = sandbox.forRole('backend_dev');
    await assert.rejects(
      () => backendSandbox.writeFile('public/styles.css', 'body { color: red; }\n'),
      (err: unknown) =>
        err instanceof FileOwnershipError && err.message.includes('FILE_OWNERSHIP_DENIED'),
    );

    const patchCssAttempt = await patchFileInSandbox(backendSandbox, {
      path: 'public/styles.css',
      search: '#f4f4f5',
      replace: '#000',
    });
    assert.equal(patchCssAttempt.ok, false);
    assert.ok(patchCssAttempt.message.includes('FILE_OWNERSHIP_DENIED'));
    assert.ok((await sandbox.readFile('public/styles.css')).includes('#f4f4f5'));

    const frontendSandbox = sandbox.forRole('frontend_dev');
    await assert.rejects(
      () => frontendSandbox.writeFile('server.mjs', '// hijacked\n'),
      (err: unknown) =>
        err instanceof FileOwnershipError && err.message.includes('FILE_OWNERSHIP_DENIED'),
    );

    const patchServerAttempt = await patchFileInSandbox(frontendSandbox, {
      path: 'server.mjs',
      search: 'createAppServer',
      replace: 'brokenServer',
    });
    assert.equal(patchServerAttempt.ok, false);
    assert.ok(patchServerAttempt.message.includes('FILE_OWNERSHIP_DENIED'));
    assert.ok((await sandbox.readFile('server.mjs')).includes('createAppServer'));

    assert.throws(
      () => assertFileWriteOwnership('backend_dev', './public\\index.html'),
      FileOwnershipError,
    );
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});
