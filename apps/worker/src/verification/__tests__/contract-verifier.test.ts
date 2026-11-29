import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { saveApiContract } from '../../contracts/contract-loader.js';
import type { ApiContract } from '../../contracts/contract-schemas.js';
import { FileSandboxTool } from '../../tools/file-sandbox.tool.js';
import { verifyApiContractStatic, verifyContractEndpoints } from '../contract-verifier.js';
import { runDevSelfCheck } from '../dev-self-check.js';

async function createTempSandbox(): Promise<{
  readonly baseDir: string;
  readonly sandbox: FileSandboxTool;
}> {
  const baseDir = await mkdtemp(path.join(os.tmpdir(), 'poh-contract-verifier-test-'));
  const sandbox = new FileSandboxTool({
    workspaceRoot: baseDir,
    companySlug: 'acme',
    projectSlug: 'verify-contract',
  });
  await sandbox.ensureProjectDir();
  return { baseDir, sandbox };
}

test('verifyApiContractStatic catches missing serverEntry, missing requiredExports, and missing staticFiles', async () => {
  const { baseDir, sandbox } = await createTempSandbox();
  try {
    const contract: ApiContract = {
      version: 1,
      appType: 'fullstack',
      serverEntry: 'server.mjs',
      requiredExports: ['createAppServer', 'getHealthPayload'],
      staticFiles: ['public/index.html'],
      endpoints: [{ method: 'GET', path: '/api/health', expectedStatus: 200, responseKeys: ['ok'] }],
    };
    await saveApiContract(sandbox, contract);

    // 1. Both server.mjs and public/index.html missing
    const initial = await verifyApiContractStatic(sandbox);
    assert.equal(initial.hasContract, true);
    assert.equal(initial.passed, false);
    assert.ok(initial.issues.some((i) => i.file === 'server.mjs'));
    assert.ok(initial.issues.some((i) => i.file === 'public/index.html'));

    // 2. Frontend creates public/index.html: frontend_dev self-check should PASS without false-failing on uncreated server.mjs
    await sandbox.writeFile('public/index.html', '<!doctype html><html><body><h1>Hi</h1></body></html>');
    const feSelfCheck = await runDevSelfCheck(sandbox, {
      touchedFiles: ['public/index.html'],
      roleKey: 'frontend_dev',
    });
    assert.equal(feSelfCheck.passed, true);

    // 3. Backend creates server.mjs with wrong export name -> dev-self-check catches missing requiredExport immediately
    await sandbox.writeFile(
      'server.mjs',
      'export function startApp() { return true; }\n',
    );
    const beSelfCheckFail = await runDevSelfCheck(sandbox, {
      touchedFiles: ['server.mjs'],
      roleKey: 'backend_dev',
    });
    assert.equal(beSelfCheckFail.passed, false);
    assert.ok(
      beSelfCheckFail.issues.some(
        (i) => i.category === 'export' && i.message.includes('createAppServer'),
      ),
    );
    assert.ok(
      beSelfCheckFail.issues.some(
        (i) => i.category === 'export' && (i.suggestion ?? '').includes('startApp'),
      ),
    );

    // 4. Backend exports both required symbols -> static verification passes
    await sandbox.writeFile(
      'server.mjs',
      'export function createAppServer() { return {}; }\nexport function getHealthPayload() { return { ok: true }; }\n',
    );
    const beSelfCheckPass = await runDevSelfCheck(sandbox, {
      touchedFiles: ['server.mjs'],
      roleKey: 'backend_dev',
    });
    assert.equal(beSelfCheckPass.passed, true);
  } finally {
    await rm(baseDir, { recursive: true, force: true });
  }
});

test('verifyContractEndpoints probes live local HTTP server on 127.0.0.1:0 and checks status + responseKeys', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, uptime: 12 }));
      return;
    }
    if (req.url === '/api/tasks') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ items: [{ id: '1', title: 'Test' }] }));
      return;
    }
    if (req.url === '/api/broken') {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'boom' }));
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  try {
    const addr = server.address();
    assert.ok(typeof addr === 'object' && addr !== null);
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1. Passing contract (skips POST and parameterized /api/tasks/:id)
    const passingContract: ApiContract = {
      version: 1,
      appType: 'api',
      endpoints: [
        { method: 'GET', path: '/api/health', expectedStatus: 200, responseKeys: ['ok'] },
        { method: 'GET', path: '/api/tasks', expectedStatus: 200, responseKeys: ['items'] },
        { method: 'GET', path: '/api/tasks/:id', expectedStatus: 200 },
        { method: 'POST', path: '/api/tasks', expectedStatus: 201 },
      ],
    };
    const passRes = await verifyContractEndpoints(baseUrl, passingContract);
    assert.equal(passRes.passed, true);
    assert.equal(passRes.checkedCount, 2);
    assert.equal(passRes.failures.length, 0);

    // 2. Failing contract: wrong status + missing JSON response key
    const failingContract: ApiContract = {
      version: 1,
      appType: 'api',
      endpoints: [
        { method: 'GET', path: '/api/health', expectedStatus: 200, responseKeys: ['ok', 'missingKey'] },
        { method: 'GET', path: '/api/broken', expectedStatus: 200 },
      ],
    };
    const failRes = await verifyContractEndpoints(baseUrl, failingContract);
    assert.equal(failRes.passed, false);
    assert.equal(failRes.failures.length, 2);
    assert.ok(failRes.failures[0]?.detail.includes('missingKey'));
    assert.ok(failRes.failures[1]?.detail.includes('HTTP 500'));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
