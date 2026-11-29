import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { listWorkspaceTreeSummary } from '../../agents/self-heal-helper.js';
import { buildRepoMap, shouldIgnoreRepoMapPath } from '../../context/repo-map-builder.js';
import {
  loadApiContract,
  loadDesignTokens,
  saveApiContract,
  saveDesignTokens,
} from '../../contracts/contract-loader.js';
import {
  FileSandboxTool,
  sanitizePackageJsonScriptsForPlatform,
} from '../../tools/file-sandbox.tool.js';
import { DEFAULT_SANDBOX_GITIGNORE, GitManagerTool } from '../../tools/git-manager.tool.js';
import { patchFileInSandbox } from '../../tools/patch-file-tool.js';
import { readFileRangeInSandbox } from '../../tools/read-file-range-tool.js';
import { sanitizeShellCommandForPlatform } from '../../tools/terminal-whitelist.tool.js';
import {
  AGENTS_ROOT_DIR,
  ARTIFACT_PATH_MAP,
  buildArtifactDirectoryHint,
  getArtifactRelativePath,
  isKnownAgentArtifact,
  resolveArtifactReadPath,
  resolveArtifactWritePath,
  resolveArtifactWriteRelativePath,
} from '../artifact-paths.js';

const tempDirs: string[] = [];

async function createTempWorkspace(): Promise<{
  readonly workspaceRoot: string;
  readonly sandbox: FileSandboxTool;
}> {
  const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), 'poh-step66-'));
  tempDirs.push(workspaceRoot);
  const sandbox = new FileSandboxTool({
    workspaceRoot,
    companySlug: 'software-house',
    projectSlug: 'clean-layout-demo',
  });
  await sandbox.ensureProjectDir();
  return { workspaceRoot, sandbox };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('Step 6.6 — Clean Workspace Artifact Layout & Cross-Platform Shell Guards', () => {
  it('maps all 14 internal AI employee artifacts into .poh-agents/ while keeping real code & project files untouched', () => {
    const expectedEntries: ReadonlyArray<readonly [string, string]> = [
      ['BRIEF.md', '.poh-agents/01-ceo-manager/BRIEF.md'],
      ['SPEC.md', '.poh-agents/02-pm-ba/SPEC.md'],
      ['TASKS.md', '.poh-agents/02-pm-ba/TASKS.md'],
      ['ARCHITECTURE.md', '.poh-agents/03-system-architect/ARCHITECTURE.md'],
      ['API_CONTRACT.json', '.poh-agents/03-system-architect/API_CONTRACT.json'],
      ['DESIGN.md', '.poh-agents/04-ui-ux-designer/DESIGN.md'],
      ['DESIGN_TOKENS.json', '.poh-agents/04-ui-ux-designer/DESIGN_TOKENS.json'],
      ['FRONTEND_HANDOFF.md', '.poh-agents/05-frontend-dev/FRONTEND_HANDOFF.md'],
      ['BACKEND_HANDOFF.md', '.poh-agents/06-backend-dev/BACKEND_HANDOFF.md'],
      ['QA_REPORT.md', '.poh-agents/07-qa-engineer/QA_REPORT.md'],
      ['VISUAL_REPORT.md', '.poh-agents/08-visual-reviewer/VISUAL_REPORT.md'],
      ['RELEASE_REPORT.md', '.poh-agents/09-devops-release/RELEASE_REPORT.md'],
      ['HANDOFF.md', '.poh-agents/_system/HANDOFF.md'],
      ['worker-run.log', '.poh-agents/_system/worker-run.log'],
    ];

    assert.equal(Object.keys(ARTIFACT_PATH_MAP).length, expectedEntries.length);

    for (const [artifact, target] of expectedEntries) {
      assert.equal(ARTIFACT_PATH_MAP[artifact], target);
      assert.equal(isKnownAgentArtifact(artifact), true);
      assert.equal(isKnownAgentArtifact(`./${artifact.toLowerCase()}`), true);
      assert.equal(getArtifactRelativePath(artifact), target);
      assert.equal(resolveArtifactWriteRelativePath(artifact), target);
    }

    // Real project files and nested filenames must NEVER be redirected
    const nonArtifacts = [
      'README.md',
      'package.json',
      '.gitignore',
      'server.mjs',
      'src/App.tsx',
      'src/BRIEF.md',
      'docs/SPEC.md',
    ];
    for (const file of nonArtifacts) {
      assert.equal(isKnownAgentArtifact(file), false);
      assert.equal(resolveArtifactWriteRelativePath(file), file);
    }

    const hint = buildArtifactDirectoryHint('qa_engineer');
    assert.ok(hint.includes(AGENTS_ROOT_DIR));
    assert.ok(hint.includes('.poh-agents/07-qa-engineer/QA_REPORT.md'));
  });

  it('rejects path traversal escapes in resolveArtifactWritePath and resolveArtifactReadPath', async () => {
    const { sandbox } = await createTempWorkspace();
    assert.throws(() => resolveArtifactWritePath(sandbox.projectRoot, '../escape.md'));
    assert.throws(() => resolveArtifactWritePath(sandbox.projectRoot, '../../QA_REPORT.md'));
    await assert.rejects(() => resolveArtifactReadPath(sandbox.projectRoot, '../QA_REPORT.md'));
  });

  it('redirects writes & logs into .poh-agents/ transparently and supports legacy root read fallback', async () => {
    const { sandbox } = await createTempWorkspace();

    // 1. Writing QA_REPORT.md and worker-run.log places files in .poh-agents/, not root
    const writeRes = await sandbox.writeMarkdown('QA_REPORT.md', '# QA Report\n\nAll tests pass.\n');
    assert.equal(writeRes.path, '.poh-agents/07-qa-engineer/QA_REPORT.md');
    await access(path.join(sandbox.projectRoot, '.poh-agents/07-qa-engineer/QA_REPORT.md'));
    await assert.rejects(() => access(path.join(sandbox.projectRoot, 'QA_REPORT.md')));

    assert.equal(await sandbox.exists('QA_REPORT.md'), true);
    assert.equal(await sandbox.readFile('QA_REPORT.md'), '# QA Report\n\nAll tests pass.\n');

    const logPath = await sandbox.appendLog('worker-run.log', '{"event":"step_ok"}');
    assert.equal(logPath, '.poh-agents/_system/worker-run.log');
    await access(path.join(sandbox.projectRoot, '.poh-agents/_system/worker-run.log'));
    await assert.rejects(() => access(path.join(sandbox.projectRoot, 'worker-run.log')));

    // 2. Writing real project README.md stays cleanly at project root
    const readmeRes = await sandbox.writeMarkdown('README.md', '# Project App\n');
    assert.equal(readmeRes.path, 'README.md');
    await access(path.join(sandbox.projectRoot, 'README.md'));

    // 3. Legacy root fallback when pre-Step-6.6 SPEC.md sits at root
    await writeFile(path.join(sandbox.projectRoot, 'SPEC.md'), '# Legacy Root Spec\n', 'utf8');
    assert.equal(await sandbox.exists('SPEC.md'), true);
    assert.equal(await sandbox.readFile('SPEC.md'), '# Legacy Root Spec\n');

    // 4. New .poh-agents SPEC.md takes precedence over legacy root file
    await sandbox.writeMarkdown('SPEC.md', '# Updated Agent Spec\n');
    assert.equal(await sandbox.readFile('SPEC.md'), '# Updated Agent Spec\n');
    const resolvedPath = await resolveArtifactReadPath(sandbox.projectRoot, 'SPEC.md');
    assert.equal(
      resolvedPath,
      path.join(sandbox.projectRoot, '.poh-agents/02-pm-ba/SPEC.md'),
    );
  });

  it('redirects patch_file, read_file_range, and contract-loader seamlessly via artifact-paths', async () => {
    const { sandbox } = await createTempWorkspace();

    // Legacy root SPEC.md fallback for readFileRangeInSandbox
    await writeFile(
      path.join(sandbox.projectRoot, 'SPEC.md'),
      '# Spec v1\n- Item A\n- Item B\n',
      'utf8',
    );
    const legacyRange = await readFileRangeInSandbox(sandbox, {
      path: 'SPEC.md',
      startLine: 1,
      endLine: 3,
    });
    assert.equal(legacyRange.path, 'SPEC.md');
    assert.ok(legacyRange.content.includes('Item A'));

    // patchFileInSandbox updates and stores under .poh-agents/02-pm-ba/SPEC.md
    const patchRes = await patchFileInSandbox(sandbox, {
      path: 'SPEC.md',
      search: '- Item A',
      replace: '- Item A (Updated)',
    });
    assert.equal(patchRes.ok, true);
    assert.equal(patchRes.path, '.poh-agents/02-pm-ba/SPEC.md');

    const newRange = await readFileRangeInSandbox(sandbox, {
      path: 'SPEC.md',
      startLine: 1,
      endLine: 5,
    });
    assert.equal(newRange.path, '.poh-agents/02-pm-ba/SPEC.md');
    assert.ok(newRange.content.includes('Item A (Updated)'));

    // Contracts: save writes into .poh-agents/ and load supports legacy root fallback
    await saveApiContract(sandbox, {
      version: 1,
      appType: 'fullstack',
      serverEntry: 'server.mjs',
      endpoints: [{ method: 'GET', path: '/api/health', expectedStatus: 200 }],
    });
    await access(
      path.join(sandbox.projectRoot, '.poh-agents/03-system-architect/API_CONTRACT.json'),
    );
    const loadedApi = await loadApiContract(sandbox);
    assert.equal(loadedApi?.serverEntry, 'server.mjs');

    await writeFile(
      path.join(sandbox.projectRoot, 'DESIGN_TOKENS.json'),
      JSON.stringify({
        version: 1,
        typography: { headingDesktopPx: 64, headingMobilePx: 40 },
      }),
      'utf8',
    );
    const legacyTokens = await loadDesignTokens(sandbox);
    assert.equal(legacyTokens?.typography?.headingDesktopPx, 64);

    await saveDesignTokens(sandbox, {
      version: 1,
      typography: { headingDesktopPx: 72, headingMobilePx: 48 },
    });
    await access(
      path.join(sandbox.projectRoot, '.poh-agents/04-ui-ux-designer/DESIGN_TOKENS.json'),
    );
    const newTokens = await loadDesignTokens(sandbox);
    assert.equal(newTokens?.typography?.headingDesktopPx, 72);
  });

  it('excludes .poh-agents/ from Repo Map and workspace tree summary, and ignores log in .gitignore', async () => {
    const { sandbox } = await createTempWorkspace();

    await sandbox.writeMarkdown('ARCHITECTURE.md', '# Arch\n');
    await sandbox.writeFile(
      'src/index.ts',
      'export function bootApp(): string {\n  return "ok";\n}\n',
    );
    await sandbox.writeFile(
      'package.json',
      JSON.stringify({ name: 'demo', version: '1.0.0', type: 'module' }, null, 2),
    );

    assert.equal(shouldIgnoreRepoMapPath('.poh-agents/03-system-architect/ARCHITECTURE.md'), true);
    assert.equal(shouldIgnoreRepoMapPath('src/index.ts'), false);

    const repoMap = await buildRepoMap(sandbox);
    assert.ok(repoMap.markdown.includes('src/index.ts'));
    assert.ok(repoMap.markdown.includes('bootApp'));
    assert.equal(repoMap.markdown.includes('ARCHITECTURE.md'), false);
    assert.equal(repoMap.markdown.includes('.poh-agents'), false);

    const treeSummary = await listWorkspaceTreeSummary(sandbox);
    assert.ok(treeSummary.treeText.includes('src/index.ts'));
    assert.equal(treeSummary.treeText.includes('.poh-agents'), false);

    assert.ok(DEFAULT_SANDBOX_GITIGNORE.includes('.poh-agents/_system/worker-run.log'));
    assert.ok(DEFAULT_SANDBOX_GITIGNORE.includes('worker-run.log'));

    const gitManager = new GitManagerTool();
    await mkdir(path.join(sandbox.projectRoot, '.poh-agents/_system'), { recursive: true });
    await writeFile(
      path.join(sandbox.projectRoot, '.poh-agents/_system/worker-run.log'),
      '{"secret":"raw-log"}\n',
      'utf8',
    );
    const commitRes = await gitManager.autoCommitStep({
      projectRoot: sandbox.projectRoot,
      companySlug: 'software-house',
      projectSlug: 'clean-layout-demo',
      message: 'feat: initial code without raw logs',
    });
    assert.equal(commitRes.committed, true);

    // Subsequent log writes must be ignored by git (nothing to commit)
    await sandbox.appendLog('worker-run.log', '{"event":"second_entry"}');
    const secondCommit = await gitManager.autoCommitStep({
      projectRoot: sandbox.projectRoot,
      companySlug: 'software-house',
      projectSlug: 'clean-layout-demo',
      existingBranchName: commitRes.branchName,
      message: 'chore: should skip ignored log',
    });
    assert.equal(secondCommit.committed, false);
  });

  it('sanitizes Windows mkdir -p commands cleanly without corrupting quotes or non-Windows shells', () => {
    assert.equal(
      sanitizeShellCommandForPlatform('mkdir -p src/components && tsc', 'win32'),
      'mkdir src\\components && tsc',
    );
    assert.equal(
      sanitizeShellCommandForPlatform('mkdir -p src/components/ui; node build.mjs', 'win32'),
      'mkdir src\\components\\ui; node build.mjs',
    );
    assert.equal(
      sanitizeShellCommandForPlatform(
        'mkdir --parents ./dist/assets && mkdir -p "dist/my dir"',
        'win32',
      ),
      'mkdir .\\dist\\assets && mkdir "dist\\my dir"',
    );
    // Quoted command strings and unrelated commands remain untouched
    assert.equal(
      sanitizeShellCommandForPlatform('echo "mkdir -p foo"', 'win32'),
      'echo "mkdir -p foo"',
    );
    assert.equal(
      sanitizeShellCommandForPlatform('node -e "console.log(\'mkdir -p bar\')"', 'win32'),
      'node -e "console.log(\'mkdir -p bar\')"',
    );
    // POSIX platforms remain untouched
    assert.equal(
      sanitizeShellCommandForPlatform('mkdir -p src/components && tsc', 'linux'),
      'mkdir -p src/components && tsc',
    );
    assert.equal(
      sanitizeShellCommandForPlatform('mkdir -p src/components && tsc', 'darwin'),
      'mkdir -p src/components && tsc',
    );

    const rawPkg = JSON.stringify({
      name: 'demo',
      scripts: {
        build: 'mkdir -p dist/public && node build.mjs',
        test: 'node --test',
      },
    });
    const winPkg = JSON.parse(sanitizePackageJsonScriptsForPlatform(rawPkg, 'win32')) as {
      scripts: Record<string, string>;
    };
    assert.equal(winPkg.scripts.build, 'mkdir dist\\public && node build.mjs');
    assert.equal(winPkg.scripts.test, 'node --test');
    assert.equal(sanitizePackageJsonScriptsForPlatform(rawPkg, 'linux'), rawPkg);
  });

  it('writes sanitized package.json scripts automatically on Windows sandbox writes', async () => {
    const { sandbox } = await createTempWorkspace();
    const rawPkg = JSON.stringify(
      {
        name: 'win-guard-demo',
        scripts: {
          build: 'mkdir -p dist/out && echo done',
        },
      },
      null,
      2,
    );
    await sandbox.writeFile('package.json', rawPkg);
    const saved = await readFile(path.join(sandbox.projectRoot, 'package.json'), 'utf8');
    const parsed = JSON.parse(saved) as { scripts: { build: string } };
    if (process.platform === 'win32') {
      assert.equal(parsed.scripts.build, 'mkdir dist\\out && echo done');
    } else {
      assert.equal(parsed.scripts.build, 'mkdir -p dist/out && echo done');
    }
  });
});
