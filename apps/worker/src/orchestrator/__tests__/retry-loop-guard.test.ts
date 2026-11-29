import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FileSandboxTool } from '../../tools/file-sandbox.tool.js';
import {
  RetryLoopGuard,
  computeBlockingErrorSignature,
  shouldSuppressGeneralSkills,
} from '../retry-loop-guard.js';

async function createTempSandbox(): Promise<{
  readonly baseDir: string;
  readonly sandbox: FileSandboxTool;
}> {
  const baseDir = await mkdtemp(path.join(os.tmpdir(), 'poh-retry-guard-test-'));
  const sandbox = new FileSandboxTool({
    workspaceRoot: baseDir,
    companySlug: 'acme',
    projectSlug: 'retry-guard',
  });
  await sandbox.ensureProjectDir();
  return { baseDir, sandbox };
}

test('RetryLoopGuard suppresses general skills on 404, attaches index.html excerpt, and escalates with Anti-Amnesia banner on attempt 2', async () => {
  const { baseDir, sandbox } = await createTempSandbox();
  try {
    await sandbox.writeFile(
      'index.html',
      [
        '<!doctype html>',
        '<html>',
        '<body>',
        '  <h1>LOVE MOOK</h1>',
        '  <script src="index.js"></script>',
        '</body>',
        '</html>',
      ].join('\n'),
    );

    const guard = new RetryLoopGuard();

    // Attempt 1: HTTP 404 on port 4100
    const attempt1 = await guard.evaluateRetry({
      sourceRole: 'visual_reviewer',
      defaultTargetRole: 'frontend_dev',
      errorSummary:
        'Visual Reviewer Deterministic Audit failed: Local asset/API request failed with HTTP 404: http://127.0.0.1:4100/index.js',
      sandbox,
      availableNodeIds: ['ceo_manager', 'frontend_dev', 'backend_dev', 'visual_reviewer'],
    });

    assert.equal(attempt1.errorCategory, 'missing_asset');
    assert.deepEqual(attempt1.assetPaths, ['index.js']);
    assert.equal(attempt1.targetRole, 'frontend_dev');
    assert.equal(attempt1.sameErrorCount, 1);
    assert.equal(attempt1.suppressGeneralSkills, true);
    assert.equal(attempt1.allowLayoutStyleSkills, false);
    assert.equal(attempt1.shouldEscalateModel, false);
    assert.ok(attempt1.offendingExcerpts.some((e) => e.file === 'index.html' && e.excerpt.includes('index.js')));
    assert.ok(attempt1.focusedRetryPrompt.includes('Fix ONLY these blocking errors'));
    assert.equal(attempt1.focusedRetryPrompt.includes('REPEAT FAILURE WARNING'), false);

    // Simulate Frontend Dev trying an ineffective CSS tweak instead of removing index.js
    guard.recordAttemptSummary(attempt1.signature, 'Adjusted h1 font size in style.css.');

    // Attempt 2: Exact same 404 on port 4101 -> normalized to sameErrorCount=2 -> escalate model + Anti-Amnesia banner
    const attempt2 = await guard.evaluateRetry({
      sourceRole: 'visual_reviewer',
      defaultTargetRole: 'frontend_dev',
      errorSummary:
        'Visual Reviewer Deterministic Audit failed: Local asset/API request failed with HTTP 404: http://127.0.0.1:4101/index.js',
      sandbox,
      availableNodeIds: ['ceo_manager', 'frontend_dev', 'backend_dev', 'visual_reviewer'],
    });

    assert.equal(attempt2.signature, attempt1.signature);
    assert.equal(attempt2.sameErrorCount, 2);
    assert.equal(attempt2.shouldEscalateModel, true);
    assert.equal(attempt2.suppressGeneralSkills, true);
    assert.equal(attempt2.targetRole, 'frontend_dev'); // Still frontend_dev because index.js does NOT exist anywhere in workspace
    assert.ok(attempt2.focusedRetryPrompt.includes('REPEAT FAILURE WARNING (Attempt 2)'));
    assert.ok(attempt2.focusedRetryPrompt.includes('Adjusted h1 font size in style.css.'));
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('RetryLoopGuard Smart 404 Re-Routing switches from frontend_dev to backend_dev when asset exists in another directory', async () => {
  const { baseDir, sandbox } = await createTempSandbox();
  try {
    await sandbox.writeFile('public/index.js', 'console.log("loaded");\n');
    await sandbox.writeFile(
      'public/index.html',
      '<!doctype html><html><body><h1>Hi</h1><script src="index.js"></script></body></html>\n',
    );
    await sandbox.writeFile(
      'server.mjs',
      'export function createAppServer() { /* serves root instead of public/ */ }\n',
    );

    const guard = new RetryLoopGuard();

    const attempt1 = await guard.evaluateRetry({
      sourceRole: 'visual_reviewer',
      defaultTargetRole: 'frontend_dev',
      errorSummary: 'Local asset/API request failed with HTTP 404: http://127.0.0.1:4100/index.js',
      sandbox,
      availableNodeIds: ['frontend_dev', 'backend_dev', 'visual_reviewer'],
    });
    assert.equal(attempt1.targetRole, 'frontend_dev');
    assert.deepEqual(attempt1.existingAssetPaths, ['public/index.js']);

    guard.recordAttemptSummary(attempt1.signature, 'Verified script tag in public/index.html.');

    const attempt2 = await guard.evaluateRetry({
      sourceRole: 'visual_reviewer',
      defaultTargetRole: 'frontend_dev',
      errorSummary: 'Local asset/API request failed with HTTP 404: http://127.0.0.1:4102/index.js',
      sandbox,
      availableNodeIds: ['frontend_dev', 'backend_dev', 'visual_reviewer'],
    });
    assert.equal(attempt2.sameErrorCount, 2);
    assert.equal(attempt2.reroutedFrom, 'frontend_dev');
    assert.equal(attempt2.targetRole, 'backend_dev');
    assert.ok(attempt2.focusedRetryPrompt.includes('public/index.js'));
    assert.ok(attempt2.focusedRetryPrompt.includes('backend_dev'));

    // Workflow Graph safety: if backend_dev is absent, must NOT re-route to nonexistent node
    const guardStaticOnly = new RetryLoopGuard();
    await guardStaticOnly.evaluateRetry({
      sourceRole: 'visual_reviewer',
      defaultTargetRole: 'frontend_dev',
      errorSummary: 'Local asset/API request failed with HTTP 404: http://127.0.0.1:4100/index.js',
      sandbox,
      availableNodeIds: ['frontend_dev', 'visual_reviewer'],
    });
    const staticRetry2 = await guardStaticOnly.evaluateRetry({
      sourceRole: 'visual_reviewer',
      defaultTargetRole: 'frontend_dev',
      errorSummary: 'Local asset/API request failed with HTTP 404: http://127.0.0.1:4105/index.js',
      sandbox,
      availableNodeIds: ['frontend_dev', 'visual_reviewer'],
    });
    assert.equal(staticRetry2.targetRole, 'frontend_dev');
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('shouldSuppressGeneralSkills allows layout/typography skills ONLY on CSS/DOM layout retries and computes stable port-agnostic signatures', () => {
  const sigA = computeBlockingErrorSignature(
    'Local asset failed: http://127.0.0.1:4100/index.js at 2026-11-30T00:00:00.000Z (15ms)',
  );
  const sigB = computeBlockingErrorSignature(
    'Local asset failed: http://127.0.0.1:4199/index.js at 2026-11-30T01:02:03.456Z (92ms)',
  );
  assert.equal(sigA, sigB);

  const cssPolicy = shouldSuppressGeneralSkills('css_or_dom', 'Horizontal overflow on 390px');
  assert.equal(cssPolicy.suppressGeneralSkills, false);
  assert.equal(cssPolicy.allowLayoutStyleSkills, true);

  const assetPolicy = shouldSuppressGeneralSkills('missing_asset', 'HTTP 404: /index.js');
  assert.equal(assetPolicy.suppressGeneralSkills, true);
  assert.equal(assetPolicy.allowLayoutStyleSkills, false);
});
