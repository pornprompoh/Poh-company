import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { retrieveLessonsForRole } from '../../memory/memory-retriever.js';
import { resolveMemoryRootDir } from '../../memory/memory-store.js';
import { FileSandboxTool } from '../../tools/file-sandbox.tool.js';
import { patchFileInSandbox } from '../../tools/patch-file-tool.js';
import { runDevSelfCorrectionLoop } from '../dev-self-correction-loop.js';

async function createTempSandbox(): Promise<{
  readonly baseDir: string;
  readonly sandbox: FileSandboxTool;
}> {
  const baseDir = await mkdtemp(path.join(os.tmpdir(), 'poh-self-correction-test-'));
  const sandbox = new FileSandboxTool({
    workspaceRoot: baseDir,
    companySlug: 'acme',
    projectSlug: 'loop',
  });
  await sandbox.ensureProjectDir();
  return { baseDir, sandbox };
}

test('runDevSelfCorrectionLoop exits immediately with 0 fix turns when initial check passes', async () => {
  const { baseDir, sandbox } = await createTempSandbox();
  try {
    await sandbox.writeFile('server.mjs', 'export const ok = true;\n');
    let fixCalls = 0;

    const result = await runDevSelfCorrectionLoop({
      sandbox,
      touchedFiles: ['server.mjs'],
      isCancelledOrPaused: () => false,
      runFixTurn: async () => {
        fixCalls += 1;
        return [];
      },
    });

    assert.equal(result.passed, true);
    assert.equal(result.attempts, 0);
    assert.equal(result.stoppedReason, 'passed_initial');
    assert.equal(fixCalls, 0);
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('runDevSelfCorrectionLoop repairs export mismatch cleanly using surgical patch and broadcasts status', async () => {
  const { baseDir, sandbox } = await createTempSandbox();
  try {
    await sandbox.writeFile('src/math.mjs', 'export function addNumbers(a, b) { return a + b; }\n');
    await sandbox.writeFile(
      'src/app.mjs',
      "import { sumNumbers } from './math.mjs';\nexport const total = sumNumbers(1, 2);\n",
    );

    const statusUpdates: string[] = [];
    let observedPrompt = '';

    const result = await runDevSelfCorrectionLoop({
      sandbox,
      touchedFiles: ['src/math.mjs', 'src/app.mjs'],
      isCancelledOrPaused: () => false,
      onStatusUpdate: (msg) => {
        statusUpdates.push(msg);
      },
      runFixTurn: async (ctx) => {
        observedPrompt = ctx.focusedFixPrompt;
        const patched = await patchFileInSandbox(sandbox, {
          path: 'src/app.mjs',
          search: "import { sumNumbers } from './math.mjs';\nexport const total = sumNumbers(1, 2);",
          replace: "import { addNumbers } from './math.mjs';\nexport const total = addNumbers(1, 2);",
        });
        assert.equal(patched.ok, true);
        return ['src/app.mjs'];
      },
    });

    assert.equal(result.passed, true);
    assert.equal(result.attempts, 1);
    assert.equal(result.stoppedReason, 'passed_after_fix');
    assert.ok(observedPrompt.includes('sumNumbers'));
    assert.ok(observedPrompt.includes('addNumbers'));
    assert.ok(observedPrompt.includes('### Compact Repo Map'));
    assert.ok(statusUpdates.some((s) => s.includes('Self-check: fixing')));
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('runDevSelfCorrectionLoop trips duplicate-error circuit breaker when fix fails to change error signature', async () => {
  const { baseDir, sandbox } = await createTempSandbox();
  try {
    await sandbox.writeFile('broken.mjs', 'export function bad( {\n  return 1;\n}\n');
    let fixCalls = 0;

    const result = await runDevSelfCorrectionLoop({
      sandbox,
      touchedFiles: ['broken.mjs'],
      maxAttempts: 3,
      isCancelledOrPaused: () => false,
      runFixTurn: async () => {
        fixCalls += 1;
        // Write a trailing comment change that keeps the exact same syntax error signature on line 1
        await sandbox.writeFile('broken.mjs', `export function bad( {\n  return 1;\n}\n// attempt ${fixCalls}\n`);
        return ['broken.mjs'];
      },
    });

    assert.equal(result.passed, false);
    assert.equal(result.stoppedReason, 'duplicate_error_signature');
    assert.equal(fixCalls, 1);
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('runDevSelfCorrectionLoop stops immediately when cancelled or paused', async () => {
  const { baseDir, sandbox } = await createTempSandbox();
  try {
    await sandbox.writeFile('broken.mjs', 'export function bad( {\n  return 1;\n}\n');
    let fixCalls = 0;

    const result = await runDevSelfCorrectionLoop({
      sandbox,
      touchedFiles: ['broken.mjs'],
      isCancelledOrPaused: () => true,
      runFixTurn: async () => {
        fixCalls += 1;
        return [];
      },
    });

    assert.equal(result.passed, false);
    assert.equal(result.stoppedReason, 'cancelled_or_paused');
    assert.equal(fixCalls, 0);
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('runDevSelfCorrectionLoop records a deterministic episodic memory lesson when initial failure is repaired cleanly', async () => {
  const { baseDir, sandbox } = await createTempSandbox();
  const memoryRootDir = resolveMemoryRootDir(baseDir);

  try {
    await sandbox.writeFile('src/math.mjs', 'export function addNumbers(a, b) { return a + b; }\n');
    await sandbox.writeFile(
      'src/app.mjs',
      "import { wrongExport } from './math.mjs';\nexport const total = wrongExport(1, 2);\n",
    );

    const result = await runDevSelfCorrectionLoop({
      sandbox,
      touchedFiles: ['src/math.mjs', 'src/app.mjs'],
      roleKey: 'backend_dev',
      memory: {
        memoryRootDir,
        companySlug: 'acme',
        stackTags: ['node-esm'],
      },
      isCancelledOrPaused: () => false,
      runFixTurn: async () => {
        await patchFileInSandbox(sandbox, {
          path: 'src/app.mjs',
          search: "import { wrongExport } from './math.mjs';\nexport const total = wrongExport(1, 2);",
          replace: "import { addNumbers } from './math.mjs';\nexport const total = addNumbers(1, 2);",
        });
        return ['src/app.mjs'];
      },
    });

    assert.equal(result.passed, true);
    assert.equal(result.stoppedReason, 'passed_after_fix');

    const retrieved = await retrieveLessonsForRole({
      memoryRootDir,
      companySlug: 'acme',
      roleKey: 'backend_dev',
      stackTags: ['node-esm'],
      promptText: 'export module math',
    });
    assert.equal(retrieved.lessons.length, 1);
    assert.ok(retrieved.markdown.includes('## Lessons Learned'));
    assert.ok(retrieved.markdown.includes('wrongExport'));
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});
