import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FileSandboxTool } from '../../tools/file-sandbox.tool.js';
import {
  RetryLoopGuard,
  computeBlockingErrorSignature,
  computeConciseRegressionDiff,
  shouldSkipBackendAfterFrontend,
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

test('shouldSkipBackendAfterFrontend skips backend_dev on visual retry / UI-only revision but NEVER on initial build', () => {
  const fullGraphNodes = [
    'ceo_manager',
    'frontend_dev',
    'backend_dev',
    'qa_engineer',
    'visual_reviewer',
  ];

  // 1. Initial build NEVER skips backend_dev
  const initialBuild = shouldSkipBackendAfterFrontend({
    roleKey: 'frontend_dev',
    nextNodeId: 'backend_dev',
    availableNodeIds: fullGraphNodes,
    isRevisionMode: false,
    touchedFiles: ['public/index.html', 'public/styles.css'],
    serverEntryExists: true,
  });
  assert.equal(initialBuild.skipBackend, false);

  // 2. Visual Reviewer retry with UI-only files -> skip backend_dev directly to qa_engineer
  const visualRetry = shouldSkipBackendAfterFrontend({
    roleKey: 'frontend_dev',
    nextNodeId: 'backend_dev',
    availableNodeIds: fullGraphNodes,
    retrySourceRole: 'visual_reviewer',
    isRevisionMode: false,
    touchedFiles: ['public/styles.css'],
    serverEntryExists: true,
  });
  assert.equal(visualRetry.skipBackend, true);
  assert.equal(visualRetry.targetNodeId, 'qa_engineer');

  // 3. Revision touching UI-only files with existing server -> skip backend_dev -> qa_engineer
  const uiRevision = shouldSkipBackendAfterFrontend({
    roleKey: 'frontend_dev',
    nextNodeId: 'backend_dev',
    availableNodeIds: fullGraphNodes,
    isRevisionMode: true,
    touchedFiles: ['public/index.html', 'public/app.js'],
    serverEntryExists: true,
  });
  assert.equal(uiRevision.skipBackend, true);
  assert.equal(uiRevision.targetNodeId, 'qa_engineer');

  // 4. Revision without existing server -> still route to backend_dev
  const noServerRevision = shouldSkipBackendAfterFrontend({
    roleKey: 'frontend_dev',
    nextNodeId: 'backend_dev',
    availableNodeIds: fullGraphNodes,
    isRevisionMode: true,
    touchedFiles: ['public/index.html'],
    serverEntryExists: false,
  });
  assert.equal(noServerRevision.skipBackend, false);

  // 5. Revision touching package.json -> route through backend_dev
  const pkgRevision = shouldSkipBackendAfterFrontend({
    roleKey: 'frontend_dev',
    nextNodeId: 'backend_dev',
    availableNodeIds: fullGraphNodes,
    isRevisionMode: true,
    touchedFiles: ['public/index.html', 'package.json'],
    serverEntryExists: true,
  });
  assert.equal(pkgRevision.skipBackend, false);
});

test('RetryLoopGuard regression diff snapshot detects blank_page / Uncaught pageerror and injects concise diff', async () => {
  const { baseDir, sandbox } = await createTempSandbox();
  try {
    await sandbox.writeFile(
      'public/index.html',
      '<!doctype html><html><body><h1 id="title">Pocket Ledger</h1></body></html>\n',
    );
    await sandbox.writeFile(
      'public/styles.css',
      'body { margin: 0; padding: 24px; background: #09090b; color: #f4f4f5; }\n',
    );
    await sandbox.writeFile(
      'public/app.js',
      'const el = document.getElementById("title"); if (el) { el.dataset.ok = "1"; }\n',
    );

    const guard = new RetryLoopGuard();
    await guard.captureBaselineBeforeRetry(sandbox);

    // Simulate a bad retry edit that broke app.js and wiped CSS
    await sandbox.writeFile(
      'public/app.js',
      'document.getElementById("ghost-title").innerHTML = "broken";\n',
    );
    await sandbox.writeFile('public/styles.css', '/* empty */\n');

    const decision = await guard.evaluateRetry({
      sourceRole: 'visual_reviewer',
      defaultTargetRole: 'frontend_dev',
      errorSummary: 'Visual Reviewer failed: blank_page and Uncaught pageerror: Cannot set properties of null',
      rawDiagnostics: 'pageerror: TypeError: Cannot set properties of null (setting innerHTML)',
      sandbox,
      availableNodeIds: ['frontend_dev', 'backend_dev', 'qa_engineer', 'visual_reviewer'],
    });

    assert.ok(decision.regressionDiff !== undefined && decision.regressionDiff.length > 0);
    assert.ok(decision.regressionDiff.includes('public/app.js'));
    assert.ok(decision.focusedRetryPrompt.includes('Workspace Regression Diff'));

    const standaloneDiff = computeConciseRegressionDiff(
      new Map([['public/index.html', '<h1>Old</h1>']]),
      new Map([['public/index.html', '<h1>New</h1>']]),
    );
    assert.ok(standaloneDiff.includes('- <h1>Old</h1>'));
    assert.ok(standaloneDiff.includes('+ <h1>New</h1>'));
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});
