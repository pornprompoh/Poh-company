import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FileSandboxTool } from '../../tools/file-sandbox.tool.js';
import {
  buildRepoMap,
  extractFileExports,
  shouldIgnoreRepoMapPath,
} from '../repo-map-builder.js';

async function createTempSandbox(): Promise<{
  readonly baseDir: string;
  readonly sandbox: FileSandboxTool;
}> {
  const baseDir = await mkdtemp(path.join(os.tmpdir(), 'poh-repo-map-test-'));
  const sandbox = new FileSandboxTool({
    workspaceRoot: baseDir,
    companySlug: 'acme',
    projectSlug: 'demo',
  });
  await sandbox.ensureProjectDir();
  return { baseDir, sandbox };
}

test('extractFileExports parses ESM, TypeScript, and CommonJS exports while ignoring comments', () => {
  const source = [
    '// export function commentedOutFn() {}',
    '/* export const commentedBlock = 123; */',
    'export function createApp() { return true; }',
    'export async function startServer() {}',
    'export class TaskStore {}',
    'export const API_VERSION = "1.0";',
    'export interface TaskItem { id: string; }',
    'export type TaskStatus = "open" | "done";',
    'export enum Priority { Low, High }',
    'export { helperA, internalB as publicB };',
    'export default function mainEntry() {}',
    'module.exports = { cjsOne, cjsTwo: () => {} };',
    'exports.cjsThree = 42;',
  ].join('\n');

  const extracted = extractFileExports(source, 'src/sample.ts');
  assert.equal(extracted.hasStarReExport, false);
  assert.ok(extracted.exports.includes('createApp'));
  assert.ok(extracted.exports.includes('startServer'));
  assert.ok(extracted.exports.includes('TaskStore'));
  assert.ok(extracted.exports.includes('API_VERSION'));
  assert.ok(extracted.exports.includes('TaskItem'));
  assert.ok(extracted.exports.includes('TaskStatus'));
  assert.ok(extracted.exports.includes('Priority'));
  assert.ok(extracted.exports.includes('helperA'));
  assert.ok(extracted.exports.includes('publicB'));
  assert.ok(extracted.exports.includes('default'));
  assert.ok(extracted.exports.includes('cjsOne'));
  assert.ok(extracted.exports.includes('cjsTwo'));
  assert.ok(extracted.exports.includes('cjsThree'));
  assert.ok(!extracted.exports.includes('commentedOutFn'));
  assert.ok(!extracted.exports.includes('commentedBlock'));
});

test('shouldIgnoreRepoMapPath excludes build, git, dependency, lock, and binary files', () => {
  assert.equal(shouldIgnoreRepoMapPath('node_modules/pkg/index.js'), true);
  assert.equal(shouldIgnoreRepoMapPath('.git/config'), true);
  assert.equal(shouldIgnoreRepoMapPath('dist/bundle.js'), true);
  assert.equal(shouldIgnoreRepoMapPath('pnpm-lock.yaml'), true);
  assert.equal(shouldIgnoreRepoMapPath('public/logo.png'), true);
  assert.equal(shouldIgnoreRepoMapPath('worker-run.log'), true);
  assert.equal(shouldIgnoreRepoMapPath('src/server.mjs'), false);
  assert.equal(shouldIgnoreRepoMapPath('package.json'), false);
});

test('buildRepoMap summarizes package.json, extracts exports, ignores noise, and caps maxChars', async () => {
  const { baseDir, sandbox } = await createTempSandbox();
  try {
    await sandbox.writeFile(
      'package.json',
      JSON.stringify(
        {
          name: 'demo-app',
          type: 'module',
          scripts: { start: 'node server.mjs', test: 'node --test' },
          dependencies: { express: '^4.21.0' },
        },
        null,
        2,
      ),
    );
    await sandbox.writeFile(
      'server.mjs',
      'export function startServer(port) { return port; }\nexport const DEFAULT_PORT = 4100;\n',
    );
    await sandbox.writeFile(
      'src/utils.ts',
      'export const formatDate = (d: Date) => d.toISOString();\nexport interface UserDto { id: string }\n',
    );
    // Write noise directly inside projectRoot to confirm Repo Map ignores them
    await mkdir(path.join(sandbox.projectRoot, 'node_modules', 'fake-pkg'), { recursive: true });
    await writeFile(
      path.join(sandbox.projectRoot, 'node_modules', 'fake-pkg', 'index.js'),
      'export const noise = 1;\n',
      'utf8',
    );
    await writeFile(path.join(sandbox.projectRoot, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n', 'utf8');
    await writeFile(path.join(sandbox.projectRoot, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const map = await buildRepoMap(sandbox);
    assert.ok(map.packageSummary !== null);
    assert.equal(map.packageSummary.moduleType, 'module');
    assert.deepEqual(map.packageSummary.scripts, ['start', 'test']);
    assert.deepEqual(map.packageSummary.dependencies, ['express']);

    assert.ok(map.markdown.includes('Package:'));
    assert.ok(map.markdown.includes('Files ('));
    assert.ok(map.markdown.includes('server.mjs'));
    assert.ok(map.markdown.includes('startServer'));
    assert.ok(map.markdown.includes('src/utils.ts'));
    assert.ok(map.markdown.includes('formatDate'));
    assert.ok(!map.markdown.includes('node_modules'));
    assert.ok(!map.markdown.includes('pnpm-lock.yaml'));
    assert.ok(!map.markdown.includes('logo.png'));

    // Enforce strict maxChars truncation
    for (let i = 0; i < 20; i += 1) {
      await sandbox.writeFile(
        `src/module_${i}.ts`,
        `export function featureAlpha_${i}() { return ${i}; }\nexport const CONST_VAL_${i} = ${i};\n`,
      );
    }

    const capped = await buildRepoMap(sandbox, { maxChars: 600 });
    assert.equal(capped.truncated, true);
    assert.ok(capped.markdown.length <= 600);
    assert.ok(capped.markdown.includes('more file(s)'));
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});
