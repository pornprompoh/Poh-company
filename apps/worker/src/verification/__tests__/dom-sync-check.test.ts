import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FileSandboxTool } from '../../tools/file-sandbox.tool.js';
import { runDevSelfCheck } from '../dev-self-check.js';
import {
  checkBlockingBuildScript,
  extractDynamicJsIds,
  extractHtmlIds,
  runDomSyncAndBuildCheck,
} from '../dom-sync-check.js';

async function createTempSandbox(): Promise<{
  readonly baseDir: string;
  readonly sandbox: FileSandboxTool;
}> {
  const baseDir = await mkdtemp(path.join(os.tmpdir(), 'poh-dom-sync-test-'));
  const sandbox = new FileSandboxTool({
    workspaceRoot: baseDir,
    companySlug: 'acme',
    projectSlug: 'dom-sync-demo',
  });
  await sandbox.ensureProjectDir();
  return { baseDir, sandbox };
}

test('extractHtmlIds ignores comments and data-id attributes while collecting genuine id attrs', () => {
  const ids = extractHtmlIds(`
    <!doctype html>
    <!-- <div id="commented-only"></div> -->
    <div data-id="99" id="task-list">
      <form id='task-form'></form>
    </div>
  `);
  assert.equal(ids.has('task-list'), true);
  assert.equal(ids.has('task-form'), true);
  assert.equal(ids.has('99'), false);
  assert.equal(ids.has('commented-only'), false);
});

test('runDomSyncAndBuildCheck detects missing DOM IDs, unguarded .onsubmit/.innerHTML chains, and truncated CSS', async () => {
  const { baseDir, sandbox } = await createTempSandbox();
  try {
    await sandbox.writeFile(
      'public/index.html',
      [
        '<!doctype html>',
        '<html>',
        '<head><link rel="stylesheet" href="/styles.css"></head>',
        '<body>',
        '  <form id="real-form"><button id="save-btn">Save</button></form>',
        '  <ul id="task-list"></ul>',
        '  <script src="/app.js"></script>',
        '</body>',
        '</html>',
      ].join('\n'),
    );
    await sandbox.writeFile('public/styles.css', '/* wiped */\n');
    await sandbox.writeFile(
      'public/app.js',
      [
        '// document.getElementById("ignored-comment").innerHTML = "";',
        'const el = document.getElementById("real-form");',
        'if (el) { el.dataset.ready = "1"; }',
        'const ghost = document.getElementById("missing-panel");',
        'document.getElementById("task-list").innerHTML = "<li>Item</li>";',
        'document.querySelector("#missing-form").onsubmit = () => false;',
      ].join('\n'),
    );

    const issues = await runDomSyncAndBuildCheck(sandbox, { roleKey: 'frontend_dev' });
    const categories = new Set(issues.map((i) => i.category));
    assert.equal(categories.has('dom_sync'), true);
    assert.equal(categories.has('css'), true);

    const messages = issues.map((i) => i.message).join('\n');
    assert.ok(messages.includes('#missing-panel'));
    assert.ok(messages.includes('#missing-form'));
    assert.ok(!messages.includes('#ignored-comment'));
    assert.ok(messages.includes('innerHTML'));
    assert.ok(messages.includes('onsubmit'));
    assert.ok(messages.includes('CSS Regression Guard'));
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('runDomSyncAndBuildCheck skips false positives for dynamic JS IDs, optional chaining, and React/JSX projects', async () => {
  const { baseDir, sandbox } = await createTempSandbox();
  try {
    await sandbox.writeFile(
      'public/index.html',
      [
        '<!doctype html>',
        '<html><head><link rel="stylesheet" href="/styles.css"></head>',
        '<body><div id="app"></div><script src="/app.js"></script></body></html>',
      ].join('\n'),
    );
    await sandbox.writeFile(
      'public/styles.css',
      'body { margin: 0; background: #09090b; color: #f4f4f5; font-family: sans-serif; padding: 16px; }\n',
    );
    await sandbox.writeFile(
      'public/app.js',
      [
        'const badge = document.createElement("span");',
        'badge.id = "dyn-badge";',
        'const box = document.createElement("div");',
        'box.setAttribute("id", "dyn-box");',
        'const root = document.getElementById("app");',
        'if (root) { root.innerHTML = `<section id="tpl-panel"></section>`; }',
        'document.getElementById("dyn-badge")?.classList.add("ready");',
        'const foundBox = document.querySelector("#dyn-box");',
        'const panel = document.getElementById("tpl-panel");',
        'if (foundBox && panel) { foundBox.appendChild(panel); }',
      ].join('\n'),
    );

    const dynIds = extractDynamicJsIds(await sandbox.readFile('public/app.js'));
    assert.equal(dynIds.has('dyn-badge'), true);
    assert.equal(dynIds.has('dyn-box'), true);
    assert.equal(dynIds.has('tpl-panel'), true);

    const issues = await runDomSyncAndBuildCheck(sandbox, { roleKey: 'frontend_dev' });
    assert.equal(issues.length, 0, `Expected 0 issues, got: ${JSON.stringify(issues)}`);

    // Switch to React workspace with unreferenced DOM ID inside JS: React/JSX skip prevents false positives
    await sandbox.writeFile(
      'package.json',
      JSON.stringify({ name: 'react-ui', dependencies: { react: '^19.0.0' }, scripts: { build: 'vite build' } }),
    );
    await sandbox.writeFile('src/App.tsx', 'export function App() { return <div>Hi</div>; }\n');
    await sandbox.writeFile(
      'public/app.js',
      'document.getElementById("dynamic-portal").innerHTML = "ok";\n',
    );
    const reactIssues = await runDomSyncAndBuildCheck(sandbox);
    assert.equal(reactIssues.length, 0);
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('checkBlockingBuildScript detects persistent servers/watchers and allows finite build/check scripts; backend_dev ignores UI checks', async () => {
  const badScripts = ['node server.mjs', 'npm start', 'nodemon src/server.js', 'tsx watch server.ts', 'vite dev'];
  for (const script of badScripts) {
    const res = checkBlockingBuildScript(JSON.stringify({ scripts: { build: script } }));
    assert.equal(res.length, 1, `Expected "${script}" to be flagged as blocking`);
    assert.equal(res[0]?.category, 'build_script');
  }

  const goodScripts = [
    'node -e "process.exit(0)"',
    'node --check server.mjs',
    'node scripts/build.mjs',
    'tsc -p tsconfig.json --noEmit',
    'vite build',
  ];
  for (const script of goodScripts) {
    const res = checkBlockingBuildScript(JSON.stringify({ scripts: { build: script } }));
    assert.equal(res.length, 0, `Expected "${script}" to pass cleanly`);
  }

  const { baseDir, sandbox } = await createTempSandbox();
  try {
    await sandbox.writeFile('public/index.html', '<html><script src="/app.js"></script></html>\n');
    await sandbox.writeFile('public/app.js', 'document.getElementById("missing").innerHTML = "x";\n');
    await sandbox.writeFile(
      'package.json',
      JSON.stringify({ name: 'api-app', scripts: { build: 'node -e "process.exit(0)"', start: 'node server.mjs' } }),
    );
    await sandbox.writeFile('server.mjs', 'export function createAppServer() { return null; }\n');

    const backendCheck = await runDevSelfCheck(sandbox, { roleKey: 'backend_dev' });
    assert.equal(backendCheck.passed, true, `backend_dev should not fail on frontend dom_sync: ${backendCheck.formattedFeedback}`);

    const frontendCheck = await runDevSelfCheck(sandbox, { roleKey: 'frontend_dev' });
    assert.equal(frontendCheck.passed, false);
    assert.ok(frontendCheck.issues.some((i) => i.category === 'dom_sync'));
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});
