import { SCREENSHOT_POLICY, type ScreenshotViewport } from '@poh-company/shared';
import type { DesignTokensContract } from '../contracts/contract-schemas.js';
import type {
  DomHealthSnapshot,
  FailedNetworkRequest,
  HeadlessBrowserLauncher,
  PlaywrightBrowserLike,
  PlaywrightPageLike,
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
 * Collects rich deterministic DOM metrics from an already-loaded Playwright page.
 * Gracefully degrades to legacy snapshot normalization if a mock `page.evaluate` returns
 * only `DomHealthSnapshot`.
 */
export async function collectViewportDomSnapshotFromPage(
  page: PlaywrightPageLike,
  params: CollectViewportDomParams,
): Promise<ViewportDomSnapshot> {
  const evaluated = await page.evaluate<RawEvaluatedDomMetrics | DomHealthSnapshot>(() => {
    interface BrowserRect {
      left: number;
      top: number;
      right: number;
      bottom: number;
      width: number;
      height: number;
    }
    interface BrowserStyle {
      display: string;
      visibility: string;
      opacity: string;
      fontSize: string;
      color: string;
      backgroundColor: string;
      textAlign: string;
    }
    interface BrowserElement {
      tagName: string;
      id: string;
      className: string | { baseVal?: string };
      innerText?: string;
      textContent?: string | null;
      complete?: boolean;
      naturalWidth?: number;
      parentElement: BrowserElement | null;
      children: Iterable<BrowserElement>;
      getBoundingClientRect(): BrowserRect;
    }
    interface BrowserDoc {
      body: (BrowserElement & { scrollHeight: number }) | null;
      documentElement: (BrowserElement & { scrollWidth: number; scrollHeight: number }) | null;
      querySelector(selector: string): BrowserElement | null;
      querySelectorAll(selector: string): Iterable<BrowserElement>;
    }
    interface BrowserWindow {
      document: BrowserDoc;
      innerWidth: number;
      getComputedStyle(el: BrowserElement): BrowserStyle;
    }

    const win = globalThis as unknown as BrowserWindow;
    const doc = win.document;
    const vw = win.innerWidth;

    const parsePx = (value: string | undefined): number | null => {
      if (typeof value !== 'string') return null;
      const n = Number.parseFloat(value);
      return Number.isFinite(n) ? n : null;
    };

    const buildSelector = (el: BrowserElement): string => {
      const tag = (el.tagName || 'div').toLowerCase();
      if (typeof el.id === 'string' && el.id.trim().length > 0) {
        return `${tag}#${el.id.trim()}`;
      }
      const rawClass =
        typeof el.className === 'string'
          ? el.className
          : typeof el.className?.baseVal === 'string'
            ? el.className.baseVal
            : '';
      const classes = rawClass
        .trim()
        .split(/\s+/)
        .filter((c) => c.length > 0 && !c.includes(':'))
        .slice(0, 2);
      return classes.length > 0 ? `${tag}.${classes.join('.')}` : tag;
    };

    const buildDomPath = (el: BrowserElement): string => {
      const indices: number[] = [];
      let current: BrowserElement | null = el;
      let depth = 0;
      while (current !== null && current.parentElement !== null && depth < 32) {
        const siblings = Array.from(current.parentElement.children);
        const idx = siblings.indexOf(current);
        indices.push(idx >= 0 ? idx : 0);
        current = current.parentElement;
        depth += 1;
      }
      return indices.reverse().join('/');
    };

    const isVisibleEl = (el: BrowserElement, style: BrowserStyle): boolean => {
      if (style.display === 'none' || style.visibility === 'hidden') {
        return false;
      }
      const opacity = Number.parseFloat(style.opacity || '1');
      if (Number.isFinite(opacity) && opacity <= 0.01) {
        return false;
      }
      return true;
    };

    const toMetrics = (el: BrowserElement): ElementMetricsSnapshot => {
      const rect = el.getBoundingClientRect();
      const style = win.getComputedStyle(el);
      return {
        selector: buildSelector(el),
        tag: (el.tagName || 'div').toLowerCase(),
        text: (el.innerText ?? el.textContent ?? '').trim().slice(0, 80),
        rect: {
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
        },
        fontSizePx: parsePx(style.fontSize),
        color: style.color || null,
        backgroundColor: style.backgroundColor || null,
        textAlign: style.textAlign || null,
        visible: isVisibleEl(el, style),
        domPath: buildDomPath(el),
      };
    };

    const images = Array.from(doc.querySelectorAll('img'));
    let brokenImagesCount = 0;
    let hasLoadedImage = false;
    for (const img of images) {
      if (img.complete === true && img.naturalWidth === 0) {
        brokenImagesCount += 1;
      } else if ((img.naturalWidth ?? 0) > 0) {
        hasLoadedImage = true;
      }
    }

    let hasVisibleGraphic = hasLoadedImage;
    if (!hasVisibleGraphic) {
      const graphics = Array.from(doc.querySelectorAll('svg, canvas'));
      for (const g of graphics) {
        const r = g.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          hasVisibleGraphic = true;
          break;
        }
      }
    }

    const bodyEl = doc.body;
    const bodyStyle = bodyEl !== null ? win.getComputedStyle(bodyEl) : null;
    const visibleTextRaw = (bodyEl?.innerText ?? '').trim();

    const headingEl =
      doc.querySelector('h1') ??
      doc.querySelector('[role="heading"]') ??
      doc.querySelector('h2');
    const primaryHeading = headingEl !== null ? toMetrics(headingEl) : null;

    const containerEl =
      doc.querySelector('main') ??
      doc.querySelector('[role="main"]') ??
      doc.querySelector('#app') ??
      doc.querySelector('#root') ??
      (bodyEl !== null ? Array.from(bodyEl.children)[0] ?? null : null);
    const primaryContainer = containerEl !== null ? toMetrics(containerEl) : null;

    const interactiveNodes = Array.from(
      doc.querySelectorAll('h1, h2, button, a, input, select, textarea, [role="button"]'),
    ).slice(0, 40);
    const interactiveElements = interactiveNodes.map((node) => toMetrics(node));

    const overflowingElements: OverflowingElementSnapshot[] = [];
    const scrollWidth = doc.documentElement?.scrollWidth ?? vw;
    if (scrollWidth > vw + 1) {
      const candidates = Array.from(doc.querySelectorAll('body *')).slice(0, 200);
      for (const el of candidates) {
        const style = win.getComputedStyle(el);
        if (!isVisibleEl(el, style)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.right > vw + 2 && rect.width > 0 && rect.height > 0) {
          overflowingElements.push({
            selector: buildSelector(el),
            right: Math.round(rect.right),
            overflowPx: Math.round(rect.right - vw),
          });
        }
      }
      overflowingElements.sort((a, b) => b.overflowPx - a.overflowPx);
    }

    return {
      scrollWidth,
      scrollHeight: Math.max(bodyEl?.scrollHeight ?? 0, doc.documentElement?.scrollHeight ?? 0),
      visibleTextLength: visibleTextRaw.length,
      visibleTextSample: visibleTextRaw.slice(0, 1_500),
      hasVisibleGraphic,
      brokenImagesCount,
      bodyFontSizePx: parsePx(bodyStyle?.fontSize),
      bodyColor: bodyStyle?.color ?? null,
      bodyBackgroundColor: bodyStyle?.backgroundColor ?? null,
      primaryHeading,
      primaryContainer,
      overflowingElements: overflowingElements.slice(0, 5),
      interactiveElements,
    };
  });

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
          pageErrors.push(err.message);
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
