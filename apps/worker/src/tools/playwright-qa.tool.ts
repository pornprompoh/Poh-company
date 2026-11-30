import { SCREENSHOT_POLICY, type ScreenshotViewport } from '@poh-company/shared';
import sharp from 'sharp';
import type { ViewportDomSnapshot } from '../verification/layout-audit-evaluator.js';
import { collectViewportDomSnapshotFromPage } from '../verification/playwright-layout-auditor.js';

const DEFAULT_WEBP_QUALITY = 78;
const FALLBACK_WEBP_QUALITY = 60;
const EMERGENCY_WEBP_QUALITY = 45;
const SOFT_MAX_WEBP_BYTES = 1_572_864; // 1.5 MB soft target
const HARD_MAX_WEBP_BYTES = 2_097_152; // 2 MB Supabase bucket limit
const DEFAULT_NAV_TIMEOUT_MS = 20_000;
const MAX_CAPTURE_HEIGHT_PX = 4_000;

export interface DomHealthSnapshot {
  readonly hasVisibleContent: boolean;
  readonly hasHorizontalOverflow: boolean;
  readonly brokenImagesCount: number;
  readonly interactiveElementsCount: number;
  readonly title: string;
  readonly renderedHeight: number;
}

export interface FailedNetworkRequest {
  readonly url: string;
  readonly status: number;
}

export interface ViewportCaptureResult {
  readonly viewport: ScreenshotViewport;
  readonly width: number;
  readonly height: number;
  readonly webpBuffer: Buffer;
  readonly bytes: number;
  readonly consoleErrors: readonly string[];
  readonly consoleWarnings: readonly string[];
  readonly pageErrors: readonly string[];
  readonly failedRequests: readonly FailedNetworkRequest[];
  readonly domHealth: DomHealthSnapshot;
  readonly auditSnapshot?: ViewportDomSnapshot;
}

export interface DomFallbackIssue {
  readonly viewport: ScreenshotViewport;
  readonly severity: 'high' | 'medium';
  readonly category: 'page_error' | 'console_error' | 'empty_content' | 'broken_image' | 'overflow';
  readonly message: string;
}

export interface DomFallbackEvaluation {
  readonly passed: boolean;
  readonly issues: readonly DomFallbackIssue[];
  readonly summary: string;
}

export interface PlaywrightPageLike {
  on(event: 'console', listener: (msg: { type(): string; text(): string }) => void): void;
  on(event: 'pageerror', listener: (err: Error) => void): void;
  on(event: 'response', listener: (res: { url(): string; status(): number }) => void): void;
  goto(url: string, options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle'; timeout?: number }): Promise<unknown>;
  evaluate<T>(fnOrExpression: (() => T) | string): Promise<T>;
  screenshot(options?: { fullPage?: boolean; type?: 'png'; clip?: { x: number; y: number; width: number; height: number } }): Promise<Buffer>;
}

/**
 * Plain JS expression string so TypeScript runners such as `tsx` (esbuild `keepNames`)
 * never inject `__name(...)` wrappers inside browser-evaluated functions.
 */
export const COLLECT_DOM_HEALTH_SCRIPT = `(() => {
  var doc = globalThis.document;
  var winWidth = globalThis.innerWidth;
  var images = Array.from(doc.querySelectorAll('img'));
  var brokenImagesCount = 0;
  for (var i = 0; i < images.length; i += 1) {
    var img = images[i];
    if (img && img.complete === true && img.naturalWidth === 0) {
      brokenImagesCount += 1;
    }
  }
  var interactiveCount = Array.from(
    doc.querySelectorAll('a, button, input, select, textarea, [role="button"]')
  ).length;
  var visibleText = ((doc.body && doc.body.innerText) ? doc.body.innerText : '').trim();
  var renderedHeight = Math.max(
    doc.body ? (doc.body.scrollHeight || 0) : 0,
    doc.documentElement ? (doc.documentElement.scrollHeight || 0) : 0
  );
  return {
    hasVisibleContent: visibleText.length > 0 && renderedHeight > 0,
    hasHorizontalOverflow: (doc.documentElement ? (doc.documentElement.scrollWidth || 0) : 0) > winWidth + 2,
    brokenImagesCount: brokenImagesCount,
    interactiveElementsCount: interactiveCount,
    title: doc.title || '',
    renderedHeight: renderedHeight
  };
})()`;

export interface PlaywrightContextLike {
  newPage(): Promise<PlaywrightPageLike>;
  close(): Promise<void>;
}

export interface PlaywrightBrowserLike {
  newContext(options: { viewport: { width: number; height: number } }): Promise<PlaywrightContextLike>;
  close(): Promise<void>;
}

export type HeadlessBrowserLauncher = () => Promise<PlaywrightBrowserLike>;
export type WebpEncoderFn = (pngBuffer: Buffer) => Promise<Buffer>;

function normalizeBrowserStackFrame(rawUrl: string): string {
  const withoutOrigin = rawUrl.replace(
    /^https?:\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\])(?::\d+)?\//i,
    '',
  );
  return withoutOrigin.replace(/^\//, '');
}

/**
 * Formats an uncaught browser `pageerror` with the first project `file:line` stack frame
 * so downstream error parsers and coding agents can jump straight to the offending line.
 */
export function formatBrowserPageErrorWithStack(err: Error): string {
  const message = err.message || String(err);
  const stack = typeof err.stack === 'string' ? err.stack : '';
  if (stack.length > 0) {
    const lines = stack.split(/\r?\n/);
    for (const line of lines) {
      const frameMatch =
        /(https?:\/\/[^\s)]+?\.(?:mjs|cjs|js|ts|tsx|jsx)|\/?[A-Za-z0-9_./-]+\.(?:mjs|cjs|js|ts|tsx|jsx)):(\d+)(?::(\d+))?/i.exec(
          line,
        );
      if (frameMatch !== null && frameMatch[1] !== undefined && frameMatch[2] !== undefined) {
        const cleanFile = normalizeBrowserStackFrame(frameMatch[1]);
        if (
          cleanFile.length > 0 &&
          !cleanFile.includes('node_modules/') &&
          !cleanFile.startsWith('playwright')
        ) {
          return `Uncaught pageerror at ${cleanFile}:${frameMatch[2]}: ${message}`;
        }
      }
    }
  }
  return message.startsWith('Uncaught pageerror') ? message : `Uncaught pageerror: ${message}`;
}

export interface PlaywrightQaToolOptions {
  readonly browserLauncher?: HeadlessBrowserLauncher;
  readonly webpEncoder?: WebpEncoderFn;
  readonly navigationTimeoutMs?: number;
}

function getViewportDimensions(viewport: ScreenshotViewport): { width: number; height: number } {
  if (viewport === 390) {
    return { width: 390, height: 844 };
  }
  return { width: 1440, height: 900 };
}

export async function encodePngToWebp(
  pngBuffer: Buffer,
  options: { readonly quality?: number; readonly maxBytes?: number } = {},
): Promise<Buffer> {
  const initialQuality = options.quality ?? DEFAULT_WEBP_QUALITY;
  const hardLimit = options.maxBytes ?? HARD_MAX_WEBP_BYTES;

  let webp = await sharp(pngBuffer).webp({ quality: initialQuality }).toBuffer();
  if (webp.byteLength <= SOFT_MAX_WEBP_BYTES && webp.byteLength <= hardLimit) {
    return webp;
  }

  webp = await sharp(pngBuffer).webp({ quality: FALLBACK_WEBP_QUALITY }).toBuffer();
  if (webp.byteLength <= hardLimit) {
    return webp;
  }

  webp = await sharp(pngBuffer)
    .resize({ height: MAX_CAPTURE_HEIGHT_PX, withoutEnlargement: true, fit: 'inside' })
    .webp({ quality: EMERGENCY_WEBP_QUALITY })
    .toBuffer();

  if (webp.byteLength > hardLimit) {
    throw new Error(
      `Compressed WebP screenshot (${webp.byteLength} bytes) exceeds bucket limit (${hardLimit} bytes).`,
    );
  }

  return webp;
}

async function defaultHeadlessBrowserLauncher(): Promise<PlaywrightBrowserLike> {
  const playwrightModule = await import('playwright');
  const browser = await playwrightModule.chromium.launch({ headless: true });
  return browser as unknown as PlaywrightBrowserLike;
}

export function evaluateDomFallback(
  captures: readonly ViewportCaptureResult[],
): DomFallbackEvaluation {
  const issues: DomFallbackIssue[] = [];

  for (const capture of captures) {
    for (const pageErr of capture.pageErrors) {
      issues.push({
        viewport: capture.viewport,
        severity: 'high',
        category: 'page_error',
        message: pageErr.startsWith('Uncaught pageerror')
          ? `${pageErr} (${capture.viewport}px)`
          : `Uncaught page error (${capture.viewport}px): ${pageErr}`,
      });
    }

    for (const consoleErr of capture.consoleErrors) {
      issues.push({
        viewport: capture.viewport,
        severity: 'high',
        category: 'console_error',
        message: `Console error (${capture.viewport}px): ${consoleErr}`,
      });
    }

    if (!capture.domHealth.hasVisibleContent) {
      issues.push({
        viewport: capture.viewport,
        severity: 'high',
        category: 'empty_content',
        message: `Blank or empty visible content detected at ${capture.viewport}px.`,
      });
    }

    if (capture.domHealth.brokenImagesCount > 0) {
      issues.push({
        viewport: capture.viewport,
        severity: 'high',
        category: 'broken_image',
        message: `${capture.domHealth.brokenImagesCount} broken image(s) detected at ${capture.viewport}px.`,
      });
    }

    if (capture.viewport === 390 && capture.domHealth.hasHorizontalOverflow) {
      issues.push({
        viewport: capture.viewport,
        severity: 'high',
        category: 'overflow',
        message: 'Horizontal overflow detected on Mobile 390px viewport.',
      });
    }
  }

  const passed = issues.length === 0;
  const summary = passed
    ? `DOM & Console fallback check passed across ${captures.map((c) => `${c.viewport}px`).join(', ')}.`
    : `DOM & Console fallback check found ${issues.length} issue(s): ${issues
        .slice(0, 3)
        .map((i) => i.message)
        .join('; ')}`;

  return { passed, issues, summary };
}

export class PlaywrightQaTool {
  private readonly browserLauncher: HeadlessBrowserLauncher;
  private readonly webpEncoder: WebpEncoderFn;
  private readonly navigationTimeoutMs: number;

  public constructor(options: PlaywrightQaToolOptions = {}) {
    this.browserLauncher = options.browserLauncher ?? defaultHeadlessBrowserLauncher;
    this.webpEncoder = options.webpEncoder ?? ((png) => encodePngToWebp(png));
    this.navigationTimeoutMs = options.navigationTimeoutMs ?? DEFAULT_NAV_TIMEOUT_MS;
  }

  public async captureViewports(
    targetUrl: string,
    viewports: readonly ScreenshotViewport[] = SCREENSHOT_POLICY.viewports,
  ): Promise<ViewportCaptureResult[]> {
    const browser = await this.browserLauncher();
    const results: ViewportCaptureResult[] = [];

    try {
      for (const viewport of viewports) {
        const dims = getViewportDimensions(viewport);
        const context = await browser.newContext({ viewport: dims });

        try {
          const page = await context.newPage();
          const consoleErrors: string[] = [];
          const consoleWarnings: string[] = [];
          const pageErrors: string[] = [];
          const failedRequests: FailedNetworkRequest[] = [];

          page.on('console', (msg) => {
            const type = msg.type();
            if (type === 'error') {
              consoleErrors.push(msg.text());
            } else if (type === 'warning') {
              consoleWarnings.push(msg.text());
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
            timeout: this.navigationTimeoutMs,
          });

          const domHealth = await page.evaluate<DomHealthSnapshot>(COLLECT_DOM_HEALTH_SCRIPT);

          const auditSnapshot = await collectViewportDomSnapshotFromPage(page, {
            viewport,
            width: dims.width,
            height: dims.height,
            targetUrl,
            pageErrors,
            consoleErrors,
            failedRequests,
          });

          const captureHeight = Math.min(
            Math.max(domHealth.renderedHeight, dims.height),
            MAX_CAPTURE_HEIGHT_PX,
          );
          const pngBuffer =
            domHealth.renderedHeight > MAX_CAPTURE_HEIGHT_PX
              ? await page.screenshot({
                  type: 'png',
                  clip: { x: 0, y: 0, width: dims.width, height: captureHeight },
                })
              : await page.screenshot({
                  type: 'png',
                  fullPage: true,
                });

          const webpBuffer = await this.webpEncoder(pngBuffer);

          results.push({
            viewport,
            width: dims.width,
            height: dims.height,
            webpBuffer,
            bytes: webpBuffer.byteLength,
            consoleErrors,
            consoleWarnings,
            pageErrors,
            failedRequests,
            domHealth,
            auditSnapshot,
          });
        } finally {
          await context.close();
        }
      }

      return results;
    } finally {
      await browser.close();
    }
  }
}
