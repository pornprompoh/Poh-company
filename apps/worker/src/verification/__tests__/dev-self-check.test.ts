import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FileSandboxTool } from '../../tools/file-sandbox.tool.js';
import { runDevSelfCheck } from '../dev-self-check.js';

async function createTempSandbox(): Promise<{
  readonly baseDir: string;
  readonly sandbox: FileSandboxTool;
}> {
  const baseDir = await mkdtemp(path.join(os.tmpdir(), 'poh-self-check-test-'));
  const sandbox = new FileSandboxTool({
    workspaceRoot: baseDir,
    companySlug: 'acme',
    projectSlug: 'verify',
  });
  await sandbox.ensureProjectDir();
  return { baseDir, sandbox };
}

test('runDevSelfCheck passes cleanly on valid JSON, JS syntax, and matching relative exports', async () => {
  const { baseDir, sandbox } = await createTempSandbox();
  try {
    await sandbox.writeFile(
      'package.json',
      JSON.stringify(
        {
          name: 'clean-app',
          type: 'module',
          scripts: { start: 'node server.mjs' },
        },
        null,
        2,
      ),
    );
    await sandbox.writeFile(
      'src/helper.mjs',
      'export function formatGreeting(name) {\n  return `Hello ${name}`;\n}\n',
    );
    await sandbox.writeFile(
      'server.mjs',
      "import { formatGreeting } from './src/helper.mjs';\nconsole.log(formatGreeting('World'));\n",
    );

    const result = await runDevSelfCheck(sandbox, {
      touchedFiles: ['package.json', 'src/helper.mjs', 'server.mjs'],
    });
    assert.equal(result.passed, true);
    assert.equal(result.issues.length, 0);
    assert.equal(result.signature, 'ok');
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('runDevSelfCheck catches broken JSON and missing package.json script target', async () => {
  const { baseDir, sandbox } = await createTempSandbox();
  try {
    await sandbox.writeFile('package.json', '{ "name": "broken", }');
    const brokenJson = await runDevSelfCheck(sandbox, { touchedFiles: ['package.json'] });
    assert.equal(brokenJson.passed, false);
    assert.ok(brokenJson.issues.some((i) => i.category === 'json' && i.file === 'package.json'));

    await sandbox.writeFile(
      'package.json',
      JSON.stringify({
        name: 'missing-entry',
        scripts: { start: 'node src/nonexistent.mjs' },
      }),
    );
    const missingEntry = await runDevSelfCheck(sandbox, { touchedFiles: ['package.json'] });
    assert.equal(missingEntry.passed, false);
    assert.ok(
      missingEntry.issues.some(
        (i) => i.category === 'json' && i.message.includes('src/nonexistent.mjs'),
      ),
    );
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('runDevSelfCheck detects JS syntax errors via node --check', async () => {
  const { baseDir, sandbox } = await createTempSandbox();
  try {
    await sandbox.writeFile(
      'server.mjs',
      'export function broken( {\n  return 1;\n}\n',
    );

    const result = await runDevSelfCheck(sandbox, { touchedFiles: ['server.mjs'] });
    assert.equal(result.passed, false);
    assert.ok(result.issues.some((i) => i.category === 'syntax' && i.file === 'server.mjs'));
    assert.ok(result.signature.length > 0);
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('runDevSelfCheck detects missing relative imports and mismatched named exports with hints', async () => {
  const { baseDir, sandbox } = await createTempSandbox();
  try {
    await sandbox.writeFile(
      'src/store.mjs',
      'export function listTasks() { return []; }\nexport function createTask(t) { return t; }\n',
    );
    await sandbox.writeFile(
      'src/routes.mjs',
      [
        "import { listTasks, deleteAllTasks } from './store.mjs';",
        "import { ghost } from './missing-module.mjs';",
        'export const routes = { listTasks, deleteAllTasks, ghost };',
      ].join('\n'),
    );

    const result = await runDevSelfCheck(sandbox, {
      touchedFiles: ['src/store.mjs', 'src/routes.mjs'],
    });
    assert.equal(result.passed, false);

    const exportIssue = result.issues.find(
      (i) => i.category === 'export' && i.message.includes('deleteAllTasks'),
    );
    assert.ok(exportIssue !== undefined);
    assert.ok((exportIssue.suggestion ?? '').includes('listTasks'));

    const importIssue = result.issues.find(
      (i) => i.category === 'import' && i.message.includes('./missing-module.mjs'),
    );
    assert.ok(importIssue !== undefined);

    // Signature is deterministic across identical runs
    const second = await runDevSelfCheck(sandbox, {
      touchedFiles: ['src/store.mjs', 'src/routes.mjs'],
    });
    assert.equal(second.signature, result.signature);
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});
