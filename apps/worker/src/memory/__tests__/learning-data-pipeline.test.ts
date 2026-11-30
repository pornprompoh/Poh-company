import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DPO_DATASET_FILENAME,
  SFT_DATASET_FILENAME,
  appendDpoPreferencePair,
  appendSftWinningRun,
  isDatasetCollectionEnabled,
  resolveDatasetFilePath,
} from '../dataset-collector.js';
import { sanitizeForDataset, scrubSecretsAndPii } from '../dataset-sanitizer.js';
import {
  GOLDEN_RETRIEVE_MAX_CHARS,
  MAX_GOLDEN_EXAMPLES_PER_ROLE,
  buildGoldenExampleDraft,
  loadCompanyGoldenExamples,
  recordGoldenExamples,
  resolveCompanyGoldenFilePath,
  retrieveBestGoldenExample,
} from '../golden-examples.js';
import { resolveMemoryRootDir } from '../memory-store.js';

test('dataset-sanitizer scrubs API keys, Bearer/JWT tokens, emails, OS paths, and ports while keeping normal code untouched', () => {
  const dirty = [
    'GEMINI_API_KEY=AIzaSyDummySecretKey1234567890ABCDEF',
    'GROQ=gsk_DummyGroqToken1234567890ABCDEFGH',
    'OPENAI=sk-proj-DummyOpenAiKey1234567890ABCDEF',
    'GITHUB=ghp_DummyGitHubToken1234567890ABCDEFG',
    'SB=sbp_DummySupabaseToken1234567890ABCDEF',
    'Auth: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
    'Owner: poh.owner@example.com ran server at D:\\poh-company\\software-house\\demo\\server.mjs and /Users/alice/dev/app.js',
    'URL: http://127.0.0.1:4100/api/health and http://localhost:5173/index.html',
    'Clean code: import { LOOP_GUARDRAILS } from "@poh-company/shared"; @media (max-width: 390px) { .card { padding: 16px; } }',
  ].join('\n');

  const clean = scrubSecretsAndPii(dirty);

  assert.equal(clean.includes('AIzaSy'), false);
  assert.equal(clean.includes('gsk_Dummy'), false);
  assert.equal(clean.includes('sk-proj-'), false);
  assert.equal(clean.includes('ghp_Dummy'), false);
  assert.equal(clean.includes('sbp_Dummy'), false);
  assert.equal(clean.includes('eyJhbGciOi'), false);
  assert.equal(clean.includes('poh.owner@example.com'), false);
  assert.equal(clean.includes('D:\\poh-company'), false);
  assert.equal(clean.includes('/Users/alice'), false);
  assert.equal(clean.includes(':4100'), false);
  assert.equal(clean.includes(':5173'), false);

  assert.ok(clean.includes('[REDACTED_SECRET]'));
  assert.ok(clean.includes('[REDACTED_EMAIL]'));
  assert.ok(clean.includes('<WORKSPACE>'));
  assert.ok(clean.includes('http://127.0.0.1:PORT/api/health'));
  assert.ok(clean.includes('http://localhost:PORT/index.html'));
  // Normal code & CSS imports/queries remain completely intact
  assert.ok(clean.includes('@poh-company/shared'));
  assert.ok(clean.includes('@media (max-width: 390px)'));

  const markdownFence = 'Header\n```js\n' + 'const a = 1;\n'.repeat(30) + '```';
  const trimmed = sanitizeForDataset(markdownFence, { maxChars: 140 });
  assert.ok(trimmed.length <= 140);
  const fences = trimmed.match(/```/g) ?? [];
  assert.equal(fences.length % 2, 0);
});

test('golden-examples persists atomically, scrubs secrets, deduplicates, caps 12/role favoring firstPassWin, and retrieves Top 1 <= 900 chars', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'poh-golden-test-'));
  const memoryRootDir = resolveMemoryRootDir(tempRoot);

  try {
    const dirtyDraft = buildGoldenExampleDraft({
      roleKey: 'frontend_dev',
      projectTitle: 'Expense Tracker AIzaSyDummySecret1234567890ABCDEF',
      projectPrompt: 'Build dark Expense Tracker at D:\\poh-company\\exp for user@test.com',
      stepSummary: 'Created responsive UI cards at http://127.0.0.1:4100 with zero overflow.',
      stackTags: ['static-html', 'node-esm'],
      filesTouched: ['public/index.html', 'public/styles.css', 'D:\\poh-company\\secret.env'],
      firstPassWin: true,
    });
    assert.ok(dirtyDraft !== null);
    assert.equal(dirtyDraft.taskSummary.includes('AIzaSy'), false);
    assert.equal(dirtyDraft.taskSummary.includes('D:\\poh-company'), false);
    assert.equal(dirtyDraft.taskSummary.includes('user@test.com'), false);
    assert.equal(dirtyDraft.winningApproach.includes(':4100'), false);
    assert.equal(dirtyDraft.filesTouched.some((f) => f.includes('D:\\')), false);

    // Insert 15 distinct items for frontend_dev (mix of firstPassWin true and false) -> capped at 12 favoring firstPassWin
    const distinctDrafts = Array.from({ length: 15 }, (_, idx) => {
      const domain = `feature${idx}`;
      return buildGoldenExampleDraft({
        roleKey: 'frontend_dev',
        projectTitle: `Dashboard ${domain} widget${idx}`,
        projectPrompt: `Implement ${domain} layout${idx} chart${idx} controls${idx} filter${idx}`,
        stepSummary: `Built ${domain} module${idx} responsive grid${idx} state${idx} actions${idx}.`,
        stackTags: idx === 14 ? ['static-html', 'node-esm'] : ['react'],
        filesTouched: [`public/${domain}.html`, `public/${domain}.js`],
        firstPassWin: idx >= 3,
      })!;
    });

    const recorded = await recordGoldenExamples({
      memoryRootDir,
      companySlug: 'software-house',
      drafts: distinctDrafts,
      nowIso: '2026-11-30T10:00:00.000Z',
    });
    assert.equal(recorded.totalExamples, MAX_GOLDEN_EXAMPLES_PER_ROLE);

    // Duplicate insertion increments/updates without adding new slot
    await recordGoldenExamples({
      memoryRootDir,
      companySlug: 'software-house',
      drafts: [distinctDrafts[14]!],
      nowIso: '2026-11-30T11:00:00.000Z',
    });
    const storeAfter = await loadCompanyGoldenExamples({
      memoryRootDir,
      companySlug: 'software-house',
    });
    assert.equal(storeAfter.examples.length, MAX_GOLDEN_EXAMPLES_PER_ROLE);
    assert.ok(
      storeAfter.examples.every((e) => e.firstPassWin === true),
      'Eviction must preserve all 12 firstPassWin examples ahead of non-firstPassWin ones',
    );

    const retrieved = await retrieveBestGoldenExample({
      memoryRootDir,
      companySlug: 'software-house',
      roleKey: 'frontend_dev',
      stackTags: ['static-html', 'node-esm'],
      promptText: 'Build feature14 chart14 layout14',
    });
    assert.ok(retrieved.entry !== null);
    assert.equal(retrieved.entry.taskSummary.includes('feature14'), true);
    assert.ok(retrieved.markdown.startsWith('## Golden Reference Example'));
    assert.ok(retrieved.markdown.length <= GOLDEN_RETRIEVE_MAX_CHARS);

    // Corrupt JSON fallback recovery
    const goldenPath = resolveCompanyGoldenFilePath(memoryRootDir, 'software-house');
    await writeFile(goldenPath, '{ broken json', 'utf8');
    const recovered = await loadCompanyGoldenExamples({
      memoryRootDir,
      companySlug: 'software-house',
    });
    assert.equal(recovered.examples.length, 0);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('dataset-collector writes valid sanitized ChatML SFT and DPO JSONL, skips short/identical/duplicate/disabled, and auto-rotates', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'poh-dataset-test-'));
  const memoryRootDir = resolveMemoryRootDir(tempRoot);
  const dedupeSet = new Set<string>();

  try {
    // Env toggle check
    const prevEnv = process.env.DATASET_COLLECTION_ENABLED;
    process.env.DATASET_COLLECTION_ENABLED = 'false';
    assert.equal(isDatasetCollectionEnabled(), false);
    const disabledRes = await appendSftWinningRun({
      memoryRootDir,
      companySlug: 'acme',
      roleKey: 'frontend_dev',
      model: 'ollama/qwen2.5-coder:7b',
      systemPrompt: 'System prompt for frontend dev role cleanly formatted.',
      userPrompt: 'Build a complete expense tracker HTML page with dark styling and list.',
      assistantOutput: '{"summary":"Built UI","files":[{"path":"public/index.html","content":"<h1>Hi</h1>"}]}',
      firstPass: true,
      verifiedBy: 'visual_reviewer',
      dedupeSet,
    });
    assert.equal(disabledRes.written, false);
    assert.equal(disabledRes.skippedReason, 'disabled');
    if (prevEnv === undefined) {
      delete process.env.DATASET_COLLECTION_ENABLED;
    } else {
      process.env.DATASET_COLLECTION_ENABLED = prevEnv;
    }

    // Quality filter: skips too short (< 40 chars)
    const shortRes = await appendSftWinningRun({
      memoryRootDir,
      companySlug: 'acme',
      roleKey: 'frontend_dev',
      model: 'ollama/qwen2.5-coder:7b',
      systemPrompt: 'sys',
      userPrompt: 'too short',
      assistantOutput: 'ok',
      firstPass: true,
      verifiedBy: 'qa_engineer',
      enabled: true,
      dedupeSet,
    });
    assert.equal(shortRes.written, false);
    assert.equal(shortRes.skippedReason, 'too_short');

    // Valid SFT write with secrets scrubbed
    const sftRes1 = await appendSftWinningRun({
      memoryRootDir,
      companySlug: 'acme',
      roleKey: 'frontend_dev',
      stackTags: ['static-html'],
      model: 'ollama/qwen2.5-coder:7b',
      systemPrompt: 'You are a Senior Frontend Dev handling public/ UI assets safely.',
      userPrompt:
        'Build UI at D:\\poh-company\\acme\\demo contacting http://127.0.0.1:4100/api/items using key gsk_SecretGroq1234567890ABCDEF',
      assistantOutput:
        '{"summary":"Built UI calling relative /api/items with email ops@acme.com removed","files":[{"path":"public/index.html","content":"<main><h1>Demo</h1></main>"}]}',
      firstPass: true,
      verifiedBy: 'visual_reviewer',
      enabled: true,
      dedupeSet,
    });
    assert.equal(sftRes1.written, true);
    assert.ok(sftRes1.filePath !== null && existsSync(sftRes1.filePath));

    // Duplicate hash skip
    const sftDup = await appendSftWinningRun({
      memoryRootDir,
      companySlug: 'acme',
      roleKey: 'frontend_dev',
      stackTags: ['static-html'],
      model: 'ollama/qwen2.5-coder:7b',
      systemPrompt: 'You are a Senior Frontend Dev handling public/ UI assets safely.',
      userPrompt:
        'Build UI at D:\\poh-company\\acme\\demo contacting http://127.0.0.1:4100/api/items using key gsk_SecretGroq1234567890ABCDEF',
      assistantOutput:
        '{"summary":"Built UI calling relative /api/items with email ops@acme.com removed","files":[{"path":"public/index.html","content":"<main><h1>Demo</h1></main>"}]}',
      firstPass: true,
      verifiedBy: 'visual_reviewer',
      enabled: true,
      dedupeSet,
    });
    assert.equal(sftDup.written, false);
    assert.equal(sftDup.skippedReason, 'duplicate');

    // Rotation test with tight maxFileBytes = 512
    const sftRes2 = await appendSftWinningRun({
      memoryRootDir,
      companySlug: 'acme',
      roleKey: 'backend_dev',
      stackTags: ['node-esm'],
      model: 'ollama/qwen2.5-coder:7b',
      systemPrompt: 'You are Backend Dev writing clean Node.js built-in HTTP API server.',
      userPrompt: 'Implement REST GET /api/items and GET /api/health endpoint exporting createAppServer cleanly.',
      assistantOutput: '{"requiresBackend":true,"summary":"Created server.mjs with GET /api/health returning ok:true."}',
      firstPass: true,
      verifiedBy: 'qa_engineer',
      enabled: true,
      maxFileBytes: 512,
      dedupeSet,
    });
    assert.equal(sftRes2.written, true);
    assert.ok(sftRes2.rotatedToPath !== undefined && existsSync(sftRes2.rotatedToPath));
    assert.ok(sftRes2.rotatedToPath.endsWith('sft-winning-runs.001.jsonl'));

    // Validate rotated & active JSONL files line by line & verify zero leaks
    const sftActiveRaw = await readFile(
      resolveDatasetFilePath(memoryRootDir, 'acme', SFT_DATASET_FILENAME),
      'utf8',
    );
    const sftRotatedRaw = await readFile(sftRes2.rotatedToPath, 'utf8');
    for (const rawContent of [sftActiveRaw, sftRotatedRaw]) {
      assert.equal(rawContent.includes('gsk_Secret'), false);
      assert.equal(rawContent.includes('D:\\poh-company'), false);
      assert.equal(rawContent.includes('ops@acme.com'), false);
      assert.equal(rawContent.includes(':4100'), false);
      for (const line of rawContent.trim().split('\n')) {
        const parsed = JSON.parse(line) as { messages: Array<{ role: string; content: string }> };
        assert.ok(Array.isArray(parsed.messages) && parsed.messages.length >= 2);
      }
    }

    // DPO identical pair rejection + valid DPO append
    const identicalDpo = await appendDpoPreferencePair({
      memoryRootDir,
      companySlug: 'acme',
      roleKey: 'frontend_dev',
      failureCategory: 'dom_sync',
      prompt: 'Fix missing DOM null check in public/app.js for task submission form.',
      rejected: '{"summary":"same","patches":[{"path":"public/app.js","search":"a","replace":"b"}]}',
      chosen: '{"summary":"same","patches":[{"path":"public/app.js","search":"a","replace":"b"}]}',
      attempts: 2,
      resolvedBy: 'dev_self_check',
      enabled: true,
      dedupeSet,
    });
    assert.equal(identicalDpo.written, false);
    assert.equal(identicalDpo.skippedReason, 'identical_pair');

    const validDpo = await appendDpoPreferencePair({
      memoryRootDir,
      companySlug: 'acme',
      roleKey: 'frontend_dev',
      stackTags: ['static-html'],
      failureCategory: 'dom_sync',
      prompt:
        'Fix null check at /Users/dev/proj/app.js using token AIzaSyFakeKey1234567890ABCDEFG for form handler.',
      rejected:
        '{"patches":[{"path":"public/app.js","search":"x","replace":"document.getElementById(\'f\').onsubmit = handleSubmit;"}]}',
      chosen:
        '{"patches":[{"path":"public/app.js","search":"x","replace":"const form = document.getElementById(\'f\'); if (form) { form.onsubmit = handleSubmit; }"}]}',
      attempts: 2,
      resolvedBy: 'dev_self_check',
      enabled: true,
      dedupeSet,
    });
    assert.equal(validDpo.written, true);
    const dpoRaw = await readFile(
      resolveDatasetFilePath(memoryRootDir, 'acme', DPO_DATASET_FILENAME),
      'utf8',
    );
    assert.equal(dpoRaw.includes('AIzaSy'), false);
    assert.equal(dpoRaw.includes('/Users/dev'), false);
    const dpoParsed = JSON.parse(dpoRaw.trim()) as {
      prompt: string;
      rejected: string;
      chosen: string;
      failureCategory: string;
      metadata: { attempts: number; resolvedBy: string };
    };
    assert.equal(dpoParsed.failureCategory, 'dom_sync');
    assert.equal(dpoParsed.metadata.attempts, 2);
    assert.ok(dpoParsed.chosen.includes('if (form)'));
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});
