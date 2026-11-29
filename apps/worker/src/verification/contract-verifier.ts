import { loadApiContract } from '../contracts/contract-loader.js';
import {
  API_CONTRACT_FILENAME,
  type ApiContract,
  type ApiContractEndpoint,
} from '../contracts/contract-schemas.js';
import { extractFileExports } from '../context/repo-map-builder.js';
import type { FileSandboxTool } from '../tools/file-sandbox.tool.js';

export interface ContractStaticIssue {
  readonly category: 'import' | 'export';
  readonly file: string;
  readonly message: string;
  readonly suggestion?: string;
}

export interface ContractStaticVerificationOptions {
  readonly contract?: ApiContract | null;
  readonly checkServerEntry?: boolean;
  readonly checkStaticFiles?: boolean;
}

export interface ContractStaticVerificationResult {
  readonly hasContract: boolean;
  readonly passed: boolean;
  readonly issues: readonly ContractStaticIssue[];
}

export interface EndpointProbeResult {
  readonly method: ApiContractEndpoint['method'];
  readonly path: string;
  readonly expectedStatus: number;
  readonly actualStatus: number | null;
  readonly passed: boolean;
  readonly detail: string;
}

export interface ContractLiveVerificationOptions {
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
}

export interface ContractLiveVerificationResult {
  readonly passed: boolean;
  readonly checkedCount: number;
  readonly results: readonly EndpointProbeResult[];
  readonly failures: readonly EndpointProbeResult[];
  readonly summary: string;
}

const DEFAULT_ENDPOINT_TIMEOUT_MS = 4_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isParameterizedPath(endpointPath: string): boolean {
  return endpointPath.includes(':') || endpointPath.includes('{') || endpointPath.includes('*');
}

/**
 * Verifies workspace files statically against `API_CONTRACT.json`:
 * - Checks `serverEntry` exists and exports all `requiredExports` (reusing `extractFileExports`).
 * - Checks declared `staticFiles` exist in the workspace sandbox.
 */
export async function verifyApiContractStatic(
  sandbox: FileSandboxTool,
  options: ContractStaticVerificationOptions = {},
): Promise<ContractStaticVerificationResult> {
  const contract =
    options.contract !== undefined ? options.contract : await loadApiContract(sandbox);
  if (contract === null) {
    return { hasContract: false, passed: true, issues: [] };
  }

  const issues: ContractStaticIssue[] = [];
  const checkServerEntry = options.checkServerEntry ?? true;
  const checkStaticFiles = options.checkStaticFiles ?? true;

  if (checkServerEntry && contract.serverEntry !== undefined) {
    const entryPath = contract.serverEntry;
    const exists = await sandbox.exists(entryPath);
    if (!exists) {
      issues.push({
        category: 'import',
        file: entryPath,
        message: `Server entry "${entryPath}" declared in ${API_CONTRACT_FILENAME} does not exist.`,
        suggestion: `Create "${entryPath}" matching ${API_CONTRACT_FILENAME}.`,
      });
    } else if (contract.requiredExports !== undefined && contract.requiredExports.length > 0) {
      try {
        const source = await sandbox.readFile(entryPath);
        const extracted = extractFileExports(source, entryPath);
        if (!extracted.hasStarReExport) {
          const exportedSet = new Set(extracted.exports);
          const availableList =
            extracted.exports.length > 0 ? extracted.exports.join(', ') : '(none)';
          for (const requiredName of contract.requiredExports) {
            if (!exportedSet.has(requiredName)) {
              issues.push({
                category: 'export',
                file: entryPath,
                message: `Missing required export "${requiredName}" in "${entryPath}" per ${API_CONTRACT_FILENAME}.`,
                suggestion: `Export "${requiredName}" from "${entryPath}". Current exports: ${availableList}`,
              });
            }
          }
        }
      } catch {
        // Unreadable file will be reported by syntax/file checks
      }
    }
  }

  if (checkStaticFiles && contract.staticFiles !== undefined) {
    for (const staticFile of contract.staticFiles) {
      const existsExact = await sandbox.exists(staticFile);
      const existsInPublic =
        !existsExact && !staticFile.includes('/')
          ? await sandbox.exists(`public/${staticFile}`)
          : false;
      if (!existsExact && !existsInPublic) {
        issues.push({
          category: 'import',
          file: staticFile,
          message: `Static file "${staticFile}" declared in ${API_CONTRACT_FILENAME} does not exist.`,
          suggestion: `Create "${staticFile}" (or update ${API_CONTRACT_FILENAME}).`,
        });
      }
    }
  }

  return {
    hasContract: true,
    passed: issues.length === 0,
    issues,
  };
}

/**
 * Probes live `GET` endpoints declared in `API_CONTRACT.json` against a running local Dev Server
 * (before QA auto-kills the server). Checks HTTP status code and optional JSON `responseKeys`.
 */
export async function verifyContractEndpoints(
  baseUrl: string,
  contract: ApiContract,
  options: ContractLiveVerificationOptions = {},
): Promise<ContractLiveVerificationResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_ENDPOINT_TIMEOUT_MS;
  const normalizedBase = baseUrl.replace(/\/+$/, '');

  const getEndpoints = contract.endpoints.filter(
    (endpoint) => endpoint.method === 'GET' && !isParameterizedPath(endpoint.path),
  );

  if (getEndpoints.length === 0) {
    return {
      passed: true,
      checkedCount: 0,
      results: [],
      failures: [],
      summary: 'No static GET endpoints declared in API_CONTRACT.json.',
    };
  }

  const results: EndpointProbeResult[] = [];
  const failures: EndpointProbeResult[] = [];

  for (const endpoint of getEndpoints) {
    const targetUrl = `${normalizedBase}${endpoint.path}`;
    try {
      const response = await fetchFn(targetUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (response.status !== endpoint.expectedStatus) {
        const fail: EndpointProbeResult = {
          method: endpoint.method,
          path: endpoint.path,
          expectedStatus: endpoint.expectedStatus,
          actualStatus: response.status,
          passed: false,
          detail: `GET ${endpoint.path} returned HTTP ${response.status}, expected ${endpoint.expectedStatus}.`,
        };
        results.push(fail);
        failures.push(fail);
        continue;
      }

      if (endpoint.responseKeys !== undefined && endpoint.responseKeys.length > 0) {
        const bodyText = await response.text();
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(bodyText);
        } catch {
          const fail: EndpointProbeResult = {
            method: endpoint.method,
            path: endpoint.path,
            expectedStatus: endpoint.expectedStatus,
            actualStatus: response.status,
            passed: false,
            detail: `GET ${endpoint.path} returned HTTP ${response.status} but body is not valid JSON (expected keys: ${endpoint.responseKeys.join(', ')}).`,
          };
          results.push(fail);
          failures.push(fail);
          continue;
        }

        const inspectedObject: Record<string, unknown> | null = isRecord(parsedJson)
          ? parsedJson
          : Array.isArray(parsedJson) && parsedJson.length > 0 && isRecord(parsedJson[0])
            ? parsedJson[0]
            : null;

        if (inspectedObject === null) {
          const isEmptyArray = Array.isArray(parsedJson) && parsedJson.length === 0;
          if (!isEmptyArray) {
            const fail: EndpointProbeResult = {
              method: endpoint.method,
              path: endpoint.path,
              expectedStatus: endpoint.expectedStatus,
              actualStatus: response.status,
              passed: false,
              detail: `GET ${endpoint.path} JSON response is not an object containing expected keys [${endpoint.responseKeys.join(', ')}].`,
            };
            results.push(fail);
            failures.push(fail);
            continue;
          }
        } else {
          const missingKeys = endpoint.responseKeys.filter((key) => !(key in inspectedObject));
          if (missingKeys.length > 0) {
            const fail: EndpointProbeResult = {
              method: endpoint.method,
              path: endpoint.path,
              expectedStatus: endpoint.expectedStatus,
              actualStatus: response.status,
              passed: false,
              detail: `GET ${endpoint.path} JSON response missing key(s): ${missingKeys.join(', ')} (got keys: ${Object.keys(inspectedObject).join(', ') || 'none'}).`,
            };
            results.push(fail);
            failures.push(fail);
            continue;
          }
        }
      }

      results.push({
        method: endpoint.method,
        path: endpoint.path,
        expectedStatus: endpoint.expectedStatus,
        actualStatus: response.status,
        passed: true,
        detail: `GET ${endpoint.path} -> HTTP ${response.status} OK`,
      });
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      const fail: EndpointProbeResult = {
        method: endpoint.method,
        path: endpoint.path,
        expectedStatus: endpoint.expectedStatus,
        actualStatus: null,
        passed: false,
        detail: `GET ${endpoint.path} probe failed: ${reason}`,
      };
      results.push(fail);
      failures.push(fail);
    }
  }

  const passed = failures.length === 0;
  const summary = passed
    ? `API Contract live probes passed (${results.length}/${results.length} GET endpoints).`
    : `API Contract live probes failed (${failures.length}/${results.length}): ${failures
        .slice(0, 3)
        .map((f) => f.detail)
        .join('; ')}`;

  return {
    passed,
    checkedCount: results.length,
    results,
    failures,
    summary,
  };
}
