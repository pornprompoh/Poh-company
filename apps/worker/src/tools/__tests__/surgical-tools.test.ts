import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Agent, AgentToolKey } from '@poh-company/shared';
import {
  assertDerivedToolAllowed,
  parseStructuredCodePatch,
  resolveEffectiveAgentTools,
} from '../../agents/tool-guard.js';
import { FileSandboxTool } from '../file-sandbox.tool.js';
import { patchFileInSandbox } from '../patch-file-tool.js';
import { MAX_READ_RANGE_LINES, readFileRangeInSandbox } from '../read-file-range-tool.js';
import { searchCodeInSandbox } from '../search-code-tool.js';

async function createTempSandbox(): Promise<{
  readonly baseDir: string;
  readonly sandbox: FileSandboxTool;
}> {
  const baseDir = await mkdtemp(path.join(os.tmpdir(), 'poh-surgical-tools-test-'));
  const sandbox = new FileSandboxTool({
    workspaceRoot: baseDir,
    companySlug: 'acme',
    projectSlug: 'surgical',
  });
  await sandbox.ensureProjectDir();
  return { baseDir, sandbox };
}

function makeAgent(roleKey: string, allowedTools: AgentToolKey[]): Agent {
  return {
    id: `agent-${roleKey}`,
    role_key: roleKey,
    name: roleKey,
    system_prompt: 'prompt',
    primary_model: 'ollama/qwen2.5-coder:7b',
    fallback_model: 'ollama/qwen2.5-coder:7b',
    allowed_tools: allowedTools,
    sprite_config: {},
  };
}

test('patchFileInSandbox applies exact match, preserves CRLF, supports whitespace fallback, and rejects ambiguous/missing blocks safely', async () => {
  const { baseDir, sandbox } = await createTempSandbox();
  try {
    await sandbox.writeFile(
      'src/app.mjs',
      'export function greet(name) {\r\n  return `Hello ${name}`;\r\n}\r\n',
    );

    // 1. Exact match preserves CRLF
    const exactRes = await patchFileInSandbox(sandbox, {
      path: 'src/app.mjs',
      search: 'export function greet(name) {\n  return `Hello ${name}`;\n}',
      replace: 'export function greet(name) {\n  return `Hi ${name}!`;\n}',
    });
    assert.equal(exactRes.ok, true);
    assert.equal(exactRes.strategy, 'exact');
    const updated1 = await sandbox.readFile('src/app.mjs');
    assert.ok(updated1.includes('\r\n'));
    assert.ok(updated1.includes('Hi ${name}!'));

    // 2. Normalized whitespace fallback (different indentation)
    const wsRes = await patchFileInSandbox(sandbox, {
      path: 'src/app.mjs',
      search: '    return `Hi ${name}!`;',
      replace: '  return `Welcome ${name}!`;',
    });
    assert.equal(wsRes.ok, true);
    assert.equal(wsRes.strategy, 'normalized_whitespace');
    const updated2 = await sandbox.readFile('src/app.mjs');
    assert.ok(updated2.includes('Welcome ${name}!'));

    // 3. Ambiguous multi-match returns exact line numbers and does NOT modify file
    await sandbox.writeFile('src/dup.mjs', 'const x = 1;\nconsole.log(x);\nconst x = 1;\n');
    const beforeDup = await sandbox.readFile('src/dup.mjs');
    const ambigRes = await patchFileInSandbox(sandbox, {
      path: 'src/dup.mjs',
      search: 'const x = 1;',
      replace: 'const x = 2;',
    });
    assert.equal(ambigRes.ok, false);
    assert.deepEqual(ambigRes.ambiguousLines, [1, 3]);
    assert.equal(await sandbox.readFile('src/dup.mjs'), beforeDup);

    // 4. Missing block returns error without corrupting file
    const missRes = await patchFileInSandbox(sandbox, {
      path: 'src/dup.mjs',
      search: 'nonexistentSymbol()',
      replace: 'fixed()',
    });
    assert.equal(missRes.ok, false);
    assert.equal(await sandbox.readFile('src/dup.mjs'), beforeDup);

    // 5. Security: path traversal and .env rejected
    await assert.rejects(
      () =>
        patchFileInSandbox(sandbox, {
          path: '../escape.js',
          search: 'a',
          replace: 'b',
        }),
      /blocked|forbidden|traversal/i,
    );
    await assert.rejects(
      () =>
        patchFileInSandbox(sandbox, {
          path: '.env',
          search: 'SECRET=1',
          replace: 'SECRET=2',
        }),
      /forbidden/i,
    );
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('searchCodeInSandbox finds case-insensitive substrings, filters by extension, ignores node_modules, and caps maxResults', async () => {
  const { baseDir, sandbox } = await createTempSandbox();
  try {
    await sandbox.writeFile('src/server.mjs', 'export function HandleHealth() {}\n// handleHealth check\n');
    await sandbox.writeFile('src/client.ts', 'const res = await fetch("/api/health"); // handleHealth\n');
    await mkdir(path.join(sandbox.projectRoot, 'node_modules', 'dep'), { recursive: true });
    await writeFile(
      path.join(sandbox.projectRoot, 'node_modules', 'dep', 'index.mjs'),
      'export const handleHealth = true;\n',
      'utf8',
    );

    const allRes = await searchCodeInSandbox(sandbox, { query: 'handlehealth' });
    assert.equal(allRes.matches.length, 3);
    assert.equal(allRes.truncated, false);
    assert.ok(allRes.matches.every((m) => !m.path.includes('node_modules')));

    const tsOnly = await searchCodeInSandbox(sandbox, {
      query: 'handlehealth',
      fileExtension: 'ts',
    });
    assert.equal(tsOnly.matches.length, 1);
    assert.equal(tsOnly.matches[0]?.path, 'src/client.ts');

    const limited = await searchCodeInSandbox(sandbox, {
      query: 'handlehealth',
      maxResults: 2,
    });
    assert.equal(limited.matches.length, 2);
    assert.equal(limited.truncated, true);
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('readFileRangeInSandbox returns 1-based line numbers, enforces 200-line cap, and blocks path traversal', async () => {
  const { baseDir, sandbox } = await createTempSandbox();
  try {
    const lines = Array.from({ length: 260 }, (_, idx) => `const line_${idx + 1} = ${idx + 1};`);
    await sandbox.writeFile('src/big.js', lines.join('\n'));

    const slice = await readFileRangeInSandbox(sandbox, {
      path: 'src/big.js',
      startLine: 10,
      endLine: 14,
    });
    assert.equal(slice.startLine, 10);
    assert.equal(slice.endLine, 14);
    assert.equal(slice.totalLines, 260);
    assert.equal(slice.truncated, false);
    assert.ok(slice.content.includes('10 | const line_10 = 10;'));
    assert.ok(slice.content.includes('14 | const line_14 = 14;'));

    const capped = await readFileRangeInSandbox(sandbox, {
      path: 'src/big.js',
      startLine: 1,
      endLine: 260,
    });
    assert.equal(capped.endLine, MAX_READ_RANGE_LINES);
    assert.equal(capped.truncated, true);

    await assert.rejects(
      () =>
        readFileRangeInSandbox(sandbox, {
          path: '../../etc/passwd',
          startLine: 1,
          endLine: 5,
        }),
      /traversal|outside|escape/i,
    );
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('ToolGuard backward-compatible permission inheritance grants derived tools safely without DB migrations', () => {
  const devAgent = makeAgent('frontend_dev', ['read_file', 'write_file', 'run_build']);
  const devEffective = resolveEffectiveAgentTools(devAgent);
  assert.ok(devEffective.has('read_file'));
  assert.ok(devEffective.has('search_code'));
  assert.ok(devEffective.has('read_file_range'));
  assert.ok(devEffective.has('write_file'));
  assert.ok(devEffective.has('patch_file'));

  assert.doesNotThrow(() => assertDerivedToolAllowed(devAgent, 'patch_file', 'frontend_dev'));
  assert.doesNotThrow(() => assertDerivedToolAllowed(devAgent, 'search_code', 'frontend_dev'));
  assert.doesNotThrow(() => assertDerivedToolAllowed(devAgent, 'read_file_range', 'frontend_dev'));

  // QA agent has no write_file -> MUST NOT inherit patch_file
  const qaAgent = makeAgent('qa_engineer', ['terminal_whitelist', 'process_manager']);
  const qaEffective = resolveEffectiveAgentTools(qaAgent);
  assert.equal(qaEffective.has('patch_file'), false);
  assert.equal(qaEffective.has('search_code'), false);
  assert.throws(
    () => assertDerivedToolAllowed(qaAgent, 'patch_file', 'qa_engineer'),
    /not allowed/i,
  );

  // Architect has read_file + write_md (no write_file) -> inherits search_code & read_file_range, NOT patch_file
  const archAgent = makeAgent('architect', ['read_file', 'write_md', 'write_sql']);
  assert.doesNotThrow(() => assertDerivedToolAllowed(archAgent, 'search_code', 'architect'));
  assert.throws(
    () => assertDerivedToolAllowed(archAgent, 'patch_file', 'architect'),
    /not allowed/i,
  );

  // parseStructuredCodePatch supports both patches and files
  const parsed = parseStructuredCodePatch(
    JSON.stringify({
      summary: 'Updated handler',
      patches: [{ path: 'src/app.mjs', search: 'old()', replace: 'new()' }],
      files: [{ path: 'src/new.mjs', content: 'export const ok = true;' }],
    }),
  );
  assert.ok(parsed !== null);
  assert.equal(parsed.patches?.length, 1);
  assert.equal(parsed.patches?.[0]?.path, 'src/app.mjs');
  assert.equal(parsed.files.length, 1);
  assert.equal(parsed.files[0]?.path, 'src/new.mjs');
});
