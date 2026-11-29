import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ApiContract } from '../../contracts/contract-schemas.js';
import { FileSandboxTool } from '../../tools/file-sandbox.tool.js';
import {
  MAX_RETRY_BRIEF_CHARS,
  MAX_SMART_DIAGNOSTICS,
  parseSmartErrors,
  parseSmartErrorsSync,
  stripAnsiCodes,
} from '../smart-error-parser.js';

const SAMPLE_CONTRACT: ApiContract = {
  version: 1,
  appType: 'fullstack',
  serverEntry: 'server.mjs',
  requiredExports: ['createAppServer'],
  staticFiles: ['public/index.html'],
  endpoints: [{ method: 'GET', path: '/api/health', expectedStatus: 200, responseKeys: ['ok'] }],
};

test('smart-error-parser parses Node ESM missing export and routes to backend_dev', () => {
  const raw = [
    '\u001b[31mfile:///D:/poh-company/acme/demo/server.test.mjs:1\u001b[0m',
    "import { createAppServer } from './server.mjs';",
    "SyntaxError: The requested module './server.mjs' does not provide an export named 'createAppServer'",
    '    at ModuleJob._instantiate (node:internal/modules/esm/module_job:171:21)',
    '    at async ModuleJob.run (node:internal/modules/esm/module_job:254:5)',
  ].join('\n');

  const report = parseSmartErrorsSync({
    rawOutput: raw,
    workspaceDir: 'D:/poh-company/acme/demo',
    apiContract: SAMPLE_CONTRACT,
    failedStage: 'test',
  });

  assert.equal(report.primaryCategory, 'missing_export');
  assert.equal(report.targetRole, 'backend_dev');
  assert.equal(report.diagnostics[0]?.file, 'server.mjs');
  assert.equal(report.diagnostics[0]?.symbol, 'createAppServer');
  assert.ok(!report.retryBrief.includes('\u001b['));
  assert.ok(!report.retryBrief.includes('node:internal'));
  assert.ok(report.retryBrief.length <= MAX_RETRY_BRIEF_CHARS);
});

test('smart-error-parser strips ANSI codes & internal frames on MODULE_NOT_FOUND and extracts real file', () => {
  const raw = [
    '\u001b[31mError [ERR_MODULE_NOT_FOUND]: Cannot find package \'express\' imported from D:\\poh-company\\acme\\demo\\server.mjs\u001b[0m',
    '    at packageResolve (node:internal/modules/esm/resolve:854:9)',
    '    at moduleResolve (node:internal/modules/esm/resolve:927:18)',
  ].join('\n');

  assert.equal(stripAnsiCodes('\u001b[31mhello\u001b[0m'), 'hello');

  const report = parseSmartErrorsSync({
    rawOutput: raw,
    workspaceDir: 'D:\\poh-company\\acme\\demo',
    apiContract: SAMPLE_CONTRACT,
    failedStage: 'dev_server',
  });

  assert.equal(report.primaryCategory, 'missing_module');
  assert.equal(report.targetRole, 'backend_dev');
  assert.equal(report.diagnostics[0]?.symbol, 'express');
  assert.equal(report.diagnostics[0]?.file, 'server.mjs');
  assert.ok(!report.retryBrief.includes('node:internal'));
});

test('smart-error-parser routes TypeScript UI errors and CSS/DOM errors to frontend_dev', () => {
  const tsRaw = [
    "src/App.tsx(14,7): error TS2322: Type 'number' is not assignable to type 'string'.",
    "src/App.tsx(14,7): error TS2322: Type 'number' is not assignable to type 'string'.",
  ].join('\n');

  const tsReport = parseSmartErrorsSync({
    rawOutput: tsRaw,
    workspaceDir: 'D:/poh-company/acme/demo',
    failedStage: 'build',
  });
  assert.equal(tsReport.primaryCategory, 'type_error');
  assert.equal(tsReport.targetRole, 'frontend_dev');
  assert.equal(tsReport.diagnostics.length, 1); // deduplicated
  assert.equal(tsReport.diagnostics[0]?.file, 'src/App.tsx');
  assert.equal(tsReport.diagnostics[0]?.line, 14);
  assert.equal(tsReport.diagnostics[0]?.column, 7);

  const cssReport = parseSmartErrorsSync({
    rawOutput: '- [390px][ERROR] overflow (div.card): Horizontal overflow detected: scrollWidth=450px exceeds 390px.',
    workspaceDir: 'D:/poh-company/acme/demo',
    failedStage: 'visual',
  });
  assert.equal(cssReport.primaryCategory, 'css_or_dom');
  assert.equal(cssReport.targetRole, 'frontend_dev');
});

test('smart-error-parser routes HTTP contract endpoint failures to backend_dev, caps at 6 diagnostics & 1,500 chars, and reads sandbox excerpts', async () => {
  const baseDir = await mkdtemp(path.join(os.tmpdir(), 'poh-smart-err-test-'));
  try {
    const sandbox = new FileSandboxTool({
      workspaceRoot: baseDir,
      companySlug: 'acme',
      projectSlug: 'err',
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeFile(
      'src/App.tsx',
      Array.from({ length: 20 }, (_, i) => `const line${i + 1} = ${i + 1};`).join('\n'),
    );

    const httpReport = parseSmartErrorsSync({
      rawOutput: '- GET /api/health returned HTTP 500, expected 200.\n- GET /api/tasks JSON response missing key(s): items',
      workspaceDir: sandbox.projectRoot,
      apiContract: SAMPLE_CONTRACT,
      failedStage: 'contract_http',
    });
    assert.equal(httpReport.primaryCategory, 'http_endpoint');
    assert.equal(httpReport.targetRole, 'backend_dev');

    const manyErrors = Array.from(
      { length: 12 },
      (_, idx) => `src/App.tsx(${idx + 2},3): error TS2304: Cannot find name 'missingVar_${idx}'. ${'x'.repeat(120)}`,
    ).join('\n');

    const enriched = await parseSmartErrors({
      rawOutput: manyErrors,
      workspaceDir: sandbox.projectRoot,
      sandbox,
      failedStage: 'build',
    });
    assert.equal(enriched.diagnostics.length, MAX_SMART_DIAGNOSTICS);
    assert.ok(enriched.diagnostics[0]?.excerpt?.includes('const line2 = 2;'));
    assert.ok(enriched.retryBrief.length <= MAX_RETRY_BRIEF_CHARS);
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('smart-error-parser detects HTTP 404 local asset references (including markdown links) and extracts clean assetPath', () => {
  const markdown404 = parseSmartErrorsSync({
    rawOutput:
      'Visual Reviewer failed: HTTP 404: [http://127.0.0.1:4100/index.js](http://127.0.0.1:4100/index.js)',
    workspaceDir: 'D:/poh-company/acme/love-mook',
    failedStage: 'visual',
  });
  assert.equal(markdown404.primaryCategory, 'missing_asset');
  assert.equal(markdown404.diagnostics[0]?.assetPath, 'index.js');
  assert.equal(markdown404.targetRole, 'frontend_dev');

  const evaluator404 = parseSmartErrorsSync({
    rawOutput:
      '- [1440px][ERROR] runtime: Local asset/API request failed with HTTP 404: http://localhost:4105/assets/app.css?v=2',
    workspaceDir: 'D:/poh-company/acme/love-mook',
    failedStage: 'visual',
  });
  assert.equal(evaluator404.primaryCategory, 'missing_asset');
  assert.equal(evaluator404.diagnostics[0]?.assetPath, 'assets/app.css');
  assert.equal(evaluator404.targetRole, 'frontend_dev');
});

test('smart-error-parser routes HTML-for-JSON (<!DOCTYPE) API errors in visual audit to backend_dev', () => {
  const htmlJsonReport = parseSmartErrorsSync({
    rawOutput:
      'Visual Reviewer Deterministic Audit failed: [1440px] runtime: Uncaught pageerror: Unexpected token \'<\', "<!DOCTYPE "... is not valid JSON',
    workspaceDir: 'D:/poh-company/software-house/pocket-ledger',
    failedStage: 'visual',
  });
  assert.equal(htmlJsonReport.primaryCategory, 'http_endpoint');
  assert.equal(htmlJsonReport.targetRole, 'backend_dev');
});
