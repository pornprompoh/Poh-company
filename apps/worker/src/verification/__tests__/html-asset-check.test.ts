import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FileSandboxTool } from '../../tools/file-sandbox.tool.js';
import { runDevSelfCheck } from '../dev-self-check.js';
import { extractHtmlLocalAssetRefs, runHtmlAssetCheck } from '../html-asset-check.js';

async function createTempSandbox(): Promise<{
  readonly baseDir: string;
  readonly sandbox: FileSandboxTool;
}> {
  const baseDir = await mkdtemp(path.join(os.tmpdir(), 'poh-html-asset-test-'));
  const sandbox = new FileSandboxTool({
    workspaceRoot: baseDir,
    companySlug: 'acme',
    projectSlug: 'html-assets',
  });
  await sandbox.ensureProjectDir();
  return { baseDir, sandbox };
}

test('runHtmlAssetCheck & runDevSelfCheck catch missing <script src="index.js"> with exact line number', async () => {
  const { baseDir, sandbox } = await createTempSandbox();
  try {
    await sandbox.writeFile('style.css', 'body { margin: 0; }\n');
    await sandbox.writeFile(
      'index.html',
      [
        '<!doctype html>',
        '<html>',
        '<head>',
        '  <link rel="stylesheet" href="style.css">',
        '</head>',
        '<body>',
        '  <h1>Love Mook</h1>',
        '  <script src="index.js"></script>',
        '</body>',
        '</html>',
      ].join('\n'),
    );

    const directIssues = await runHtmlAssetCheck(sandbox);
    assert.equal(directIssues.length, 1);
    assert.equal(directIssues[0]?.category, 'missing_asset');
    assert.equal(directIssues[0]?.file, 'index.html');
    assert.equal(directIssues[0]?.line, 8);
    assert.ok(directIssues[0]?.message.includes('index.js'));

    // Also verified inside runDevSelfCheck inner loop
    const selfCheck = await runDevSelfCheck(sandbox, {
      touchedFiles: ['index.html', 'style.css'],
      roleKey: 'frontend_dev',
    });
    assert.equal(selfCheck.passed, false);
    assert.ok(
      selfCheck.issues.some(
        (issue) =>
          issue.category === 'missing_asset' &&
          issue.file === 'index.html' &&
          issue.line === 8 &&
          issue.message.includes('index.js'),
      ),
    );
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('runHtmlAssetCheck passes existing local assets, ignores CDN/https/data URLs, and skips .poh-agents & node_modules', async () => {
  const { baseDir, sandbox } = await createTempSandbox();
  try {
    await sandbox.writeFile('public/style.css', 'body { color: #fff; }\n');
    await sandbox.writeFile('public/js/app.js', 'console.log("ok");\n');
    await sandbox.writeFile('public/images/hero.png', 'pngbytes');
    await sandbox.writeFile(
      'public/index.html',
      [
        '<!doctype html>',
        '<html><head>',
        '  <link rel="preconnect" href="https://fonts.googleapis.com">',
        '  <link rel="canonical" href="/canonical-only">',
        '  <link rel="stylesheet" href="style.css?v=1">',
        '  <link rel="stylesheet" href="https://cdn.example.com/lib.css">',
        '  <script src="//cdn.example.com/analytics.js"></script>',
        '</head><body>',
        '  <img src="data:image/png;base64,iVBOR" alt="inline">',
        '  <img src="images/hero.png#top" alt="local">',
        '  <img src="{{dynamicSrc}}" alt="tpl">',
        '  <script src="./js/app.js"></script>',
        '</body></html>',
      ].join('\n'),
    );

    // Internal / node_modules HTML files must NEVER trigger asset errors
    await sandbox.writeMarkdown('BRIEF.md', '# Brief');
    await writeFile(
      path.join(sandbox.projectRoot, '.poh-agents/01-ceo-manager/preview.html'),
      '<script src="nonexistent-internal.js"></script>\n',
      'utf8',
    );
    await mkdir(path.join(sandbox.projectRoot, 'node_modules/some-pkg'), { recursive: true });
    await writeFile(
      path.join(sandbox.projectRoot, 'node_modules/some-pkg/index.html'),
      '<script src="missing-pkg-file.js"></script>\n',
      'utf8',
    );

    const refs = extractHtmlLocalAssetRefs(await sandbox.readFile('public/index.html'));
    assert.deepEqual(
      refs.map((r) => r.cleanRef),
      ['style.css', 'images/hero.png', './js/app.js'],
    );

    const issues = await runHtmlAssetCheck(sandbox);
    assert.equal(issues.length, 0);
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});
