import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FileSandboxTool } from '../../tools/file-sandbox.tool.js';
import {
  buildCompactContractContext,
  ensureApiContractFromArchitecture,
  ensureDesignTokensFromDesignMd,
  extractApiContractFromMarkdown,
  extractDesignTokensFromMarkdown,
  loadApiContract,
  loadDesignTokens,
  saveApiContract,
  saveDesignTokens,
} from '../contract-loader.js';
import {
  validateAndNormalizeApiContract,
  validateAndNormalizeDesignTokens,
} from '../contract-schemas.js';

async function createTempSandbox(): Promise<{
  readonly baseDir: string;
  readonly sandbox: FileSandboxTool;
}> {
  const baseDir = await mkdtemp(path.join(os.tmpdir(), 'poh-contracts-test-'));
  const sandbox = new FileSandboxTool({
    workspaceRoot: baseDir,
    companySlug: 'acme',
    projectSlug: 'contracts',
  });
  await sandbox.ensureProjectDir();
  return { baseDir, sandbox };
}

test('validateAndNormalizeApiContract sanitizes paths, methods, and rejects unsafe targets', () => {
  const normalized = validateAndNormalizeApiContract({
    version: 1,
    appType: 'fullstack',
    serverEntry: './server.mjs',
    requiredExports: ['createAppServer', 'createAppServer', 'invalid name!'],
    staticFiles: ['public/index.html', '../escape.html', '.env'],
    endpoints: [
      { method: 'get', path: 'api/health', expectedStatus: 200, responseKeys: ['ok'] },
      { method: 'GET', path: '/api/health', expectedStatus: 200 },
      { method: 'INVALID', path: '/api/bad', expectedStatus: 200 },
    ],
  });

  assert.ok(normalized !== null);
  assert.equal(normalized.appType, 'fullstack');
  assert.equal(normalized.serverEntry, 'server.mjs');
  assert.deepEqual(normalized.requiredExports, ['createAppServer']);
  assert.deepEqual(normalized.staticFiles, ['public/index.html']);
  assert.equal(normalized.endpoints.length, 1);
  assert.equal(normalized.endpoints[0]?.path, '/api/health');
  assert.deepEqual(normalized.endpoints[0]?.responseKeys, ['ok']);

  assert.equal(validateAndNormalizeApiContract(null), null);
  assert.equal(validateAndNormalizeApiContract({}), null);
});

test('validateAndNormalizeDesignTokens validates px ranges, colors, and defaults allowHorizontalOverflow=false', () => {
  const tokens = validateAndNormalizeDesignTokens({
    version: 1,
    theme: {
      background: '#0f172a',
      textPrimary: '#f8fafc',
      accent: 'not-a-valid-color-with-spaces!!!',
    },
    typography: {
      headingDesktopPx: '72px',
      headingMobilePx: 48,
      bodyPx: 16,
      fontFamily: 'Inter, sans-serif',
    },
    layout: {
      centered: true,
      maxWidthPx: 1200,
    },
    requiredTextSnippets: ['Welcome', 'Welcome'],
  });

  assert.ok(tokens !== null);
  assert.equal(tokens.theme?.background, '#0f172a');
  assert.equal(tokens.theme?.accent, undefined);
  assert.equal(tokens.typography?.headingDesktopPx, 72);
  assert.equal(tokens.typography?.headingMobilePx, 48);
  assert.equal(tokens.typography?.bodyPx, 16);
  assert.equal(tokens.layout?.centered, true);
  assert.equal(tokens.layout?.allowHorizontalOverflow, false);
  assert.deepEqual(tokens.requiredTextSnippets, ['Welcome']);
});

test('extractDesignTokensFromMarkdown extracts desktop 72px, mobile 48px, body 16px, hex colors, and centered flag', () => {
  const designMd = [
    '# Design System',
    '- Background: `#09090b`',
    '- Text Primary: `#fafafa`',
    '- Accent: `#38bdf8`',
    '## Typography',
    '- Desktop (1440px) h1 font-size: 72px',
    '- Mobile (390px) h1 font-size: 48px',
    '- Body font-size: 16px',
    '- font-family: Inter, system-ui, sans-serif',
    '## Layout',
    '- Content is horizontally and vertically centered (จัดกึ่งกลางหน้าจอ) with max-width: 1120px.',
  ].join('\n');

  const extracted = extractDesignTokensFromMarkdown(designMd);
  assert.ok(extracted !== null);
  assert.equal(extracted.typography?.headingDesktopPx, 72);
  assert.equal(extracted.typography?.headingMobilePx, 48);
  assert.equal(extracted.typography?.bodyPx, 16);
  assert.equal(extracted.theme?.background, '#09090b');
  assert.equal(extracted.theme?.textPrimary, '#fafafa');
  assert.equal(extracted.theme?.accent, '#38bdf8');
  assert.equal(extracted.layout?.centered, true);
  assert.equal(extracted.layout?.maxWidthPx, 1120);
  assert.equal(extracted.layout?.allowHorizontalOverflow, false);
});

test('extractApiContractFromMarkdown extracts serverEntry, requiredExports, staticFiles, and REST endpoints', () => {
  const archMd = [
    '# Architecture',
    '- Server entry: `server.mjs` exposing `createAppServer`',
    '- Static entry: `public/index.html`',
    '## REST API',
    '- `GET /api/health` -> 200 `{ ok: true }`',
    '- `GET /api/tasks` -> 200 list',
    '- `POST /api/tasks` -> 201 create',
  ].join('\n');

  const extracted = extractApiContractFromMarkdown(archMd);
  assert.ok(extracted !== null);
  assert.equal(extracted.appType, 'fullstack');
  assert.equal(extracted.serverEntry, 'server.mjs');
  assert.ok(extracted.requiredExports?.includes('createAppServer'));
  assert.ok(extracted.staticFiles?.includes('public/index.html'));
  assert.equal(extracted.endpoints.length, 3);
  assert.equal(extracted.endpoints[0]?.path, '/api/health');
});

test('contract-loader fallback synthesizers do not overwrite valid agent-written JSON and enforce compact token cap', async () => {
  const { baseDir, sandbox } = await createTempSandbox();
  try {
    // 1. Auto-synthesize from Markdown when JSON is missing
    const archMd = 'Server: `server.mjs` exporting `createAppServer` and serving `public/index.html`.\n- GET /api/health';
    const synthApi = await ensureApiContractFromArchitecture(sandbox, archMd);
    assert.ok(synthApi !== null);
    assert.equal(synthApi.serverEntry, 'server.mjs');

    // 2. Existing valid JSON must NOT be overwritten
    await saveApiContract(sandbox, {
      version: 1,
      appType: 'api',
      serverEntry: 'custom-server.mjs',
      requiredExports: ['buildCustomServer'],
      endpoints: [{ method: 'GET', path: '/api/ping', expectedStatus: 200, responseKeys: ['pong'] }],
    });
    const keptApi = await ensureApiContractFromArchitecture(sandbox, archMd);
    assert.equal(keptApi?.serverEntry, 'custom-server.mjs');
    assert.equal((await loadApiContract(sandbox))?.serverEntry, 'custom-server.mjs');

    // 3. Same guarantee for DESIGN_TOKENS.json
    await saveDesignTokens(sandbox, {
      version: 1,
      typography: { headingDesktopPx: 64, headingMobilePx: 40, bodyPx: 16 },
      layout: { centered: true, allowHorizontalOverflow: false },
    });
    const keptTokens = await ensureDesignTokensFromDesignMd(
      sandbox,
      'Desktop (1440px) h1: 96px, Mobile (390px) h1: 54px',
    );
    assert.equal(keptTokens?.typography?.headingDesktopPx, 64);
    assert.equal((await loadDesignTokens(sandbox))?.typography?.headingMobilePx, 40);

    // 4. Role-specific compact context + maxChars budget enforcement
    const feCtx = await buildCompactContractContext(sandbox, 'frontend_dev');
    assert.ok(feCtx.includes('DESIGN_TOKENS.json'));
    assert.ok(feCtx.includes('API_CONTRACT.json'));
    assert.ok(feCtx.length <= 2_000);

    const beCtx = await buildCompactContractContext(sandbox, 'backend_dev');
    assert.ok(beCtx.includes('API_CONTRACT.json'));
    assert.ok(!beCtx.includes('DESIGN_TOKENS.json'));

    const visCtx = await buildCompactContractContext(sandbox, 'visual_reviewer');
    assert.ok(visCtx.includes('DESIGN_TOKENS.json'));
    assert.ok(!visCtx.includes('API_CONTRACT.json'));

    const tinyCap = await buildCompactContractContext(sandbox, 'frontend_dev', 120);
    assert.ok(tinyCap.length <= 120);
    assert.ok(tinyCap.endsWith('...'));
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});
