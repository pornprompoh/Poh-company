import { SCREENSHOT_POLICY, type ScreenshotViewport } from '@poh-company/shared';
import type { DesignTokensContract } from '../contracts/contract-schemas.js';
import {
  formatBrowserPageErrorWithStack,
  type DomHealthSnapshot,
  type FailedNetworkRequest,
  type HeadlessBrowserLauncher,
  type PlaywrightBrowserLike,
  type PlaywrightPageLike,
} from '../tools/playwright-qa.tool.js';
import {
  evaluateLayoutAudit,
  type ElementMetricsSnapshot,
  type FailedLocalRequestSnapshot,
  type LayoutAuditResult,
  type OverflowingElementSnapshot,
  type ViewportDomSnapshot,
} from './layout-audit-evaluator.js';

const DEFAULT_AUDIT_NAV_TIMEOUT_MS = 20_000;

interface RawEvaluatedDomMetrics {
  readonly scrollWidth: number;
  readonly scrollHeight: number;
  readonly visibleTextLength: number;
  readonly visibleTextSample: string;
  readonly hasVisibleGraphic: boolean;
  readonly brokenImagesCount: number;
  readonly bodyFontSizePx: number | null;
  readonly bodyColor: string | null;
  readonly bodyBackgroundColor: string | null;
  readonly primaryHeading: ElementMetricsSnapshot | null;
  readonly primaryContainer: ElementMetricsSnapshot | null;
  readonly overflowingElements: readonly OverflowingElementSnapshot[];
  readonly interactiveElements: readonly ElementMetricsSnapshot[];
}

export interface CollectViewportDomParams {
  readonly viewport: ScreenshotViewport;
  readonly width: number;
  readonly height: number;
  readonly targetUrl: string;
  readonly pageErrors: readonly string[];
  readonly consoleErrors: readonly string[];
  readonly failedRequests: readonly FailedNetworkRequest[];
}

export interface AuditUrlWithPlaywrightOptions {
  readonly browserLauncher?: HeadlessBrowserLauncher;
  readonly navigationTimeoutMs?: number;
  readonly viewports?: readonly ScreenshotViewport[];
}

export interface PlaywrightLayoutAuditRunResult {
  readonly audit: LayoutAuditResult;
  readonly snapshots: readonly ViewportDomSnapshot[];
}

function getAuditViewportDimensions(viewport: ScreenshotViewport): { width: number; height: number } {
  return viewport === 390 ? { width: 390, height: 844 } : { width: 1440, height: 900 };
}

function isLocalUrl(candidateUrl: string, targetUrl: string): boolean {
  try {
    const parsed = new URL(candidateUrl);
    const target = new URL(targetUrl);
    return (
      parsed.origin === target.origin ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost'
    );
  } catch {
    return false;
  }
}

function isRawEvaluatedDomMetrics(value: unknown): value is RawEvaluatedDomMetrics {
  return (
    typeof value === 'object' &&
    value !== null &&
    'scrollWidth' in value &&
    'visibleTextLength' in value &&
    'interactiveElements' in value
  );
}

function isLegacyDomHealthSnapshot(value: unknown): value is DomHealthSnapshot {
  return (
    typeof value === 'object' &&
    value !== null &&
    'hasVisibleContent' in value &&
    'hasHorizontalOverflow' in value
  );
}

/**
 * Converts a legacy `DomHealthSnapshot` (e.g., from mock browser tests) into a
 * full `ViewportDomSnapshot` so all Playwright paths flow cleanly through the 6-rule evaluator.
 */
export function normalizeLegacyCaptureToSnapshot(params: {
  readonly viewport: ScreenshotViewport;
  readonly width: number;
  readonly height: number;
  readonly targetUrl?: string;
  readonly domHealth: DomHealthSnapshot;
  readonly pageErrors: readonly string[];
  readonly consoleErrors: readonly string[];
  readonly failedRequests: readonly FailedNetworkRequest[];
}): ViewportDomSnapshot {
  const failedLocalRequests: FailedLocalRequestSnapshot[] = params.failedRequests
    .filter((req) =>
      params.targetUrl !== undefined ? isLocalUrl(req.url, params.targetUrl) : true,
    )
    .map((req) => ({ url: req.url, status: req.status }));

  const overflowPx = params.domHealth.hasHorizontalOverflow ? 48 : 0;

  return {
    viewport: params.viewport,
    width: params.width,
    height: params.height,
    scrollWidth: params.width + overflowPx,
    scrollHeight: params.domHealth.renderedHeight,
    visibleTextLength: params.domHealth.hasVisibleContent ? 120 : 0,
    visibleTextSample: params.domHealth.hasVisibleContent ? params.domHealth.title || 'content' : '',
    hasVisibleGraphic: false,
    brokenImagesCount: params.domHealth.brokenImagesCount,
    pageErrors: params.pageErrors,
    consoleErrors: params.consoleErrors,
    failedLocalRequests,
    bodyFontSizePx: null,
    bodyColor: null,
    bodyBackgroundColor: null,
    primaryHeading: null,
    primaryContainer: null,
    overflowingElements:
      overflowPx > 0
        ? [{ selector: 'documentElement', right: params.width + overflowPx, overflowPx }]
        : [],
    interactiveElements: [],
  };
}

/**
 * Plain JS expression evaluated inside Chromium so transpilers like `tsx` (esbuild `keepNames`)
 * never inject host-only helpers such as `__name(...)` into browser-serialized functions.
 */
export const COLLECT_VIEWPORT_DOM_METRICS_SCRIPT = `(() => {
  var win = globalThis;
  var doc = win.document;
  var vw = win.innerWidth;

  function parsePx(value) {
    if (typeof value !== 'string') return null;
    var n = Number.parseFloat(value);
    return Number.isFinite(n) ? n : null;
  }

  function buildSelector(el) {
    var tag = (el.tagName || 'div').toLowerCase();
    if (typeof el.id === 'string' && el.id.trim().length > 0) {
      return tag + '#' + el.id.trim();
    }
    var rawClass = '';
    if (typeof el.className === 'string') {
      rawClass = el.className;
    } else if (el.className && typeof el.className.baseVal === 'string') {
      rawClass = el.className.baseVal;
    }
    var classes = rawClass
      .trim()
      .split(/\\s+/)
      .filter(function (c) { return c.length > 0 && c.indexOf(':') === -1; })
      .slice(0, 2);
    return classes.length > 0 ? tag + '.' + classes.join('.') : tag;
  }

  function buildDomPath(el) {
    var indices = [];
    var current = el;
    var depth = 0;
    while (current !== null && current.parentElement !== null && depth < 32) {
      var siblings = Array.from(current.parentElement.children);
      var idx = siblings.indexOf(current);
      indices.push(idx >= 0 ? idx : 0);
      current = current.parentElement;
      depth += 1;
    }
    return indices.reverse().join('/');
  }

  function isVisibleEl(el, style) {
    if (style.display === 'none' || style.visibility === 'hidden') {
      return false;
    }
    var opacity = Number.parseFloat(style.opacity || '1');
    if (Number.isFinite(opacity) && opacity <= 0.01) {
      return false;
    }
    return true;
  }

  function toMetrics(el) {
    var rect = el.getBoundingClientRect();
    var style = win.getComputedStyle(el);
    return {
      selector: buildSelector(el),
      tag: (el.tagName || 'div').toLowerCase(),
      text: ((el.innerText !== undefined && el.innerText !== null ? el.innerText : (el.textContent || '')) + '').trim().slice(0, 80),
      rect: {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height
      },
      fontSizePx: parsePx(style.fontSize),
      color: style.color || null,
      backgroundColor: style.backgroundColor || null,
      textAlign: style.textAlign || null,
      visible: isVisibleEl(el, style),
      domPath: buildDomPath(el)
    };
  }

  var images = Array.from(doc.querySelectorAll('img'));
  var brokenImagesCount = 0;
  var hasLoadedImage = false;
  for (var i = 0; i < images.length; i += 1) {
    var img = images[i];
    if (img.complete === true && img.naturalWidth === 0) {
      brokenImagesCount += 1;
    } else if ((img.naturalWidth || 0) > 0) {
      hasLoadedImage = true;
    }
  }

  var hasVisibleGraphic = hasLoadedImage;
  if (!hasVisibleGraphic) {
    var graphics = Array.from(doc.querySelectorAll('svg, canvas'));
    for (var j = 0; j < graphics.length; j += 1) {
      var gRect = graphics[j].getBoundingClientRect();
      if (gRect.width > 0 && gRect.height > 0) {
        hasVisibleGraphic = true;
        break;
      }
    }
  }

  var bodyEl = doc.body;
  var bodyStyle = bodyEl !== null ? win.getComputedStyle(bodyEl) : null;
  var visibleTextRaw = (bodyEl && bodyEl.innerText ? bodyEl.innerText : '').trim();

  var headingEl =
    doc.querySelector('h1') ||
    doc.querySelector('[role="heading"]') ||
    doc.querySelector('h2');
  var primaryHeading = headingEl !== null ? toMetrics(headingEl) : null;

  var containerEl =
    doc.querySelector('main') ||
    doc.querySelector('[role="main"]') ||
    doc.querySelector('#app') ||
    doc.querySelector('#root') ||
    (bodyEl !== null ? (Array.from(bodyEl.children)[0] || null) : null);
  var primaryContainer = containerEl !== null ? toMetrics(containerEl) : null;

  var interactiveNodes = Array.from(
    doc.querySelectorAll('h1, h2, button, a, input, select, textarea, [role="button"]')
  ).slice(0, 40);
  var interactiveElements = interactiveNodes.map(function (node) { return toMetrics(node); });

  var overflowingElements = [];
  var scrollWidth = doc.documentElement ? doc.documentElement.scrollWidth : vw;
  if (scrollWidth > vw + 1) {
    var candidates = Array.from(doc.querySelectorAll('body *')).slice(0, 200);
    for (var k = 0; k < candidates.length; k += 1) {
      var el = candidates[k];
      var elStyle = win.getComputedStyle(el);
      if (!isVisibleEl(el, elStyle)) continue;
      var elRect = el.getBoundingClientRect();
      if (elRect.right > vw + 2 && elRect.width > 0 && elRect.height > 0) {
        overflowingElements.push({
          selector: buildSelector(el),
          right: Math.round(elRect.right),
          overflowPx: Math.round(elRect.right - vw)
        });
      }
    }
    overflowingElements.sort(function (a, b) { return b.overflowPx - a.overflowPx; });
  }

  return {
    scrollWidth: scrollWidth,
    scrollHeight: Math.max(bodyEl ? (bodyEl.scrollHeight || 0) : 0, doc.documentElement ? (doc.documentElement.scrollHeight || 0) : 0),
    visibleTextLength: visibleTextRaw.length,
    visibleTextSample: visibleTextRaw.slice(0, 1500),
    hasVisibleGraphic: hasVisibleGraphic,
    brokenImagesCount: brokenImagesCount,
    bodyFontSizePx: parsePx(bodyStyle ? bodyStyle.fontSize : undefined),
    bodyColor: bodyStyle ? (bodyStyle.color || null) : null,
    bodyBackgroundColor: bodyStyle ? (bodyStyle.backgroundColor || null) : null,
    primaryHeading: primaryHeading,
    primaryContainer: primaryContainer,
    overflowingElements: overflowingElements.slice(0, 5),
    interactiveElements: interactiveElements
  };
})()`;

/**
 * Collects rich deterministic DOM metrics from an already-loaded Playwright page.
 * Gracefully degrades to legacy snapshot normalization if a mock `page.evaluate` returns
 * only `DomHealthSnapshot`.
 */
export async function collectViewportDomSnapshotFromPage(
  page: PlaywrightPageLike,
  params: CollectViewportDomParams,
): Promise<ViewportDomSnapshot> {
  const evaluated = await page.evaluate<RawEvaluatedDomMetrics | DomHealthSnapshot>(
    COLLECT_VIEWPORT_DOM_METRICS_SCRIPT,
  );

  if (isRawEvaluatedDomMetrics(evaluated)) {
    const failedLocalRequests: FailedLocalRequestSnapshot[] = params.failedRequests
      .filter((req) => isLocalUrl(req.url, params.targetUrl))
      .map((req) => ({ url: req.url, status: req.status }));

    return {
      viewport: params.viewport,
      width: params.width,
      height: params.height,
      scrollWidth: evaluated.scrollWidth,
      scrollHeight: evaluated.scrollHeight,
      visibleTextLength: evaluated.visibleTextLength,
      visibleTextSample: evaluated.visibleTextSample,
      hasVisibleGraphic: evaluated.hasVisibleGraphic,
      brokenImagesCount: evaluated.brokenImagesCount,
      pageErrors: params.pageErrors,
      consoleErrors: params.consoleErrors,
      failedLocalRequests,
      bodyFontSizePx: evaluated.bodyFontSizePx,
      bodyColor: evaluated.bodyColor,
      bodyBackgroundColor: evaluated.bodyBackgroundColor,
      primaryHeading: evaluated.primaryHeading,
      primaryContainer: evaluated.primaryContainer,
      overflowingElements: evaluated.overflowingElements,
      interactiveElements: evaluated.interactiveElements,
    };
  }

  if (isLegacyDomHealthSnapshot(evaluated)) {
    return normalizeLegacyCaptureToSnapshot({
      viewport: params.viewport,
      width: params.width,
      height: params.height,
      targetUrl: params.targetUrl,
      domHealth: evaluated,
      pageErrors: params.pageErrors,
      consoleErrors: params.consoleErrors,
      failedRequests: params.failedRequests,
    });
  }

  throw new Error('Playwright layout auditor received an unexpected DOM evaluation result.');
}

async function defaultAuditBrowserLauncher(): Promise<PlaywrightBrowserLike> {
  const playwrightModule = await import('playwright');
  const browser = await playwrightModule.chromium.launch({ headless: true });
  return browser as unknown as PlaywrightBrowserLike;
}

/**
 * Standalone Playwright Layout & Design Token Auditor:
 * Launches headless Chromium across `1440x900` and `390x844`, collects DOM metrics + runtime errors,
 * guarantees browser/context teardown in `finally`, and evaluates all 6 deterministic rules.
 */
export async function auditUrlWithPlaywright(
  targetUrl: string,
  designTokens: DesignTokensContract | null,
  options: AuditUrlWithPlaywrightOptions = {},
): Promise<PlaywrightLayoutAuditRunResult> {
  const launcher = options.browserLauncher ?? defaultAuditBrowserLauncher;
  const navigationTimeoutMs = options.navigationTimeoutMs ?? DEFAULT_AUDIT_NAV_TIMEOUT_MS;
  const viewports = options.viewports ?? SCREENSHOT_POLICY.viewports;

  const browser = await launcher();
  const snapshots: ViewportDomSnapshot[] = [];

  try {
    for (const viewport of viewports) {
      const dims = getAuditViewportDimensions(viewport);
      const context = await browser.newContext({ viewport: dims });
      try {
        const page = await context.newPage();
        const consoleErrors: string[] = [];
        const pageErrors: string[] = [];
        const failedRequests: FailedNetworkRequest[] = [];

        page.on('console', (msg) => {
          if (msg.type() === 'error') {
            consoleErrors.push(msg.text());
          }
        });
        page.on('pageerror', (err) => {
          pageErrors.push(formatBrowserPageErrorWithStack(err));
        });
        page.on('response', (res) => {
          const status = res.status();
          if (status >= 400) {
            failedRequests.push({ url: res.url(), status });
          }
        });

        await page.goto(targetUrl, {
          waitUntil: 'networkidle',
          timeout: navigationTimeoutMs,
        });

        const snapshot = await collectViewportDomSnapshotFromPage(page, {
          viewport,
          width: dims.width,
          height: dims.height,
          targetUrl,
          pageErrors,
          consoleErrors,
          failedRequests,
        });
        snapshots.push(snapshot);
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }

  return {
    audit: evaluateLayoutAudit(snapshots, designTokens),
    snapshots,
  };
}
