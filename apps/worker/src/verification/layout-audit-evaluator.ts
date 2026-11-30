import type { ScreenshotViewport } from '@poh-company/shared';
import {
  DEFAULT_FONT_SIZE_TOLERANCE_PX,
  type DesignTokensContract,
} from '../contracts/contract-schemas.js';

export interface DomRectSnapshot {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface ElementMetricsSnapshot {
  readonly selector: string;
  readonly tag: string;
  readonly text: string;
  readonly rect: DomRectSnapshot;
  readonly fontSizePx: number | null;
  readonly color: string | null;
  readonly backgroundColor: string | null;
  readonly textAlign?: string | null;
  readonly visible: boolean;
  /** Slash-delimited DOM index chain (e.g. "0/1/3") used to skip ancestor/descendant overlap checks. */
  readonly domPath?: string;
}

export interface OverflowingElementSnapshot {
  readonly selector: string;
  readonly right: number;
  readonly overflowPx: number;
}

export interface FailedLocalRequestSnapshot {
  readonly url: string;
  readonly status: number;
}

export interface ViewportDomSnapshot {
  readonly viewport: ScreenshotViewport;
  readonly width: number;
  readonly height: number;
  readonly scrollWidth: number;
  readonly scrollHeight: number;
  readonly visibleTextLength: number;
  readonly visibleTextSample: string;
  readonly hasVisibleGraphic: boolean;
  readonly brokenImagesCount: number;
  readonly pageErrors: readonly string[];
  readonly consoleErrors: readonly string[];
  readonly failedLocalRequests: readonly FailedLocalRequestSnapshot[];
  readonly bodyFontSizePx: number | null;
  readonly bodyColor: string | null;
  readonly bodyBackgroundColor: string | null;
  readonly primaryHeading: ElementMetricsSnapshot | null;
  readonly primaryContainer: ElementMetricsSnapshot | null;
  readonly overflowingElements: readonly OverflowingElementSnapshot[];
  readonly interactiveElements: readonly ElementMetricsSnapshot[];
}

export type LayoutAuditCategory =
  | 'runtime'
  | 'blank_page'
  | 'overflow'
  | 'typography'
  | 'contrast'
  | 'centering'
  | 'overlap'
  | 'clipping'
  | 'interactive_target';

export type LayoutAuditSeverity = 'error' | 'warning';

export interface LayoutAuditViolation {
  readonly viewport: ScreenshotViewport;
  readonly severity: LayoutAuditSeverity;
  readonly category: LayoutAuditCategory;
  readonly selector?: string;
  readonly message: string;
  readonly expected?: string;
  readonly actual?: string;
  readonly fixHint: string;
}

export interface LayoutAuditResult {
  readonly passed: boolean;
  readonly errorCount: number;
  readonly warningCount: number;
  readonly violations: readonly LayoutAuditViolation[];
  readonly summary: string;
  readonly actionableFeedback: string;
}

const MAX_ACTIONABLE_ITEMS = 8;
const OVERLAP_RATIO_THRESHOLD = 0.25;
const CLIPPING_TOLERANCE_PX = 4;
const OVERFLOW_TOLERANCE_PX = 1;
const INTERACTIVE_TAGS = new Set(['button', 'a', 'input', 'select', 'textarea']);

interface ParsedRgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

function parseCssColor(raw: string | null | undefined): ParsedRgba | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === 'transparent' || trimmed.length === 0) {
    return { r: 0, g: 0, b: 0, a: 0 };
  }

  const rgbMatch =
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0|1|0?\.\d+))?\s*\)$/.exec(
      trimmed,
    );
  if (
    rgbMatch !== null &&
    rgbMatch[1] !== undefined &&
    rgbMatch[2] !== undefined &&
    rgbMatch[3] !== undefined
  ) {
    const a = rgbMatch[4] !== undefined ? Number.parseFloat(rgbMatch[4]) : 1;
    return {
      r: Number.parseInt(rgbMatch[1], 10),
      g: Number.parseInt(rgbMatch[2], 10),
      b: Number.parseInt(rgbMatch[3], 10),
      a: Number.isFinite(a) ? a : 1,
    };
  }

  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(trimmed);
  if (hexMatch !== null && hexMatch[1] !== undefined) {
    const hex = hexMatch[1];
    if (hex.length === 3) {
      return {
        r: Number.parseInt(`${hex[0]}${hex[0]}`, 16),
        g: Number.parseInt(`${hex[1]}${hex[1]}`, 16),
        b: Number.parseInt(`${hex[2]}${hex[2]}`, 16),
        a: 1,
      };
    }
    return {
      r: Number.parseInt(hex.slice(0, 2), 16),
      g: Number.parseInt(hex.slice(2, 4), 16),
      b: Number.parseInt(hex.slice(4, 6), 16),
      a: 1,
    };
  }

  return null;
}

function isInvisibleSameColor(
  fgRaw: string | null | undefined,
  bgRaw: string | null | undefined,
): boolean {
  const fg = parseCssColor(fgRaw);
  const bg = parseCssColor(bgRaw);
  if (fg === null || bg === null || fg.a < 0.05 || bg.a < 0.05) {
    return false;
  }
  const delta = Math.abs(fg.r - bg.r) + Math.abs(fg.g - bg.g) + Math.abs(fg.b - bg.b);
  return delta <= 12;
}

function isAncestorOrDescendant(a: ElementMetricsSnapshot, b: ElementMetricsSnapshot): boolean {
  if (a.domPath === undefined || b.domPath === undefined) {
    return false;
  }
  if (a.domPath === b.domPath) {
    return true;
  }
  return a.domPath.startsWith(`${b.domPath}/`) || b.domPath.startsWith(`${a.domPath}/`);
}

function computeIntersectionArea(a: DomRectSnapshot, b: DomRectSnapshot): number {
  const xOverlap = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const yOverlap = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return xOverlap * yOverlap;
}

function evaluateViewportSnapshot(
  snapshot: ViewportDomSnapshot,
  designTokens: DesignTokensContract | null,
  violations: LayoutAuditViolation[],
): void {
  const vp = snapshot.viewport;

  // --------------------------------------------------------------------------
  // Rule 1: Zero Blank Screen + Zero Uncaught Runtime / Console / Local 4xx-5xx
  // --------------------------------------------------------------------------
  for (const pageErr of snapshot.pageErrors) {
    violations.push({
      viewport: vp,
      severity: 'error',
      category: 'runtime',
      message: pageErr.startsWith('Uncaught pageerror')
        ? pageErr
        : `Uncaught pageerror: ${pageErr}`,
      fixHint: 'Fix the uncaught runtime JavaScript error in client script.',
    });
  }

  for (const consoleErr of snapshot.consoleErrors) {
    violations.push({
      viewport: vp,
      severity: 'error',
      category: 'runtime',
      message: `Console error: ${consoleErr}`,
      fixHint: 'Resolve the browser console error on initial render.',
    });
  }

  for (const req of snapshot.failedLocalRequests) {
    violations.push({
      viewport: vp,
      severity: 'error',
      category: 'runtime',
      message: `Local asset/API request failed with HTTP ${req.status}: ${req.url}`,
      fixHint: 'Ensure the requested static file or API route exists and returns 2xx.',
    });
  }

  if (snapshot.brokenImagesCount > 0) {
    violations.push({
      viewport: vp,
      severity: 'error',
      category: 'runtime',
      selector: 'img',
      message: `${snapshot.brokenImagesCount} broken <img> element(s) failed to load.`,
      fixHint: 'Fix invalid image src paths or replace with valid local assets/SVG.',
    });
  }

  if (snapshot.visibleTextLength === 0 && !snapshot.hasVisibleGraphic) {
    violations.push({
      viewport: vp,
      severity: 'error',
      category: 'blank_page',
      selector: 'body',
      message: 'Blank page detected (no visible text and no rendered graphic/canvas/svg).',
      fixHint: 'Render visible HTML content inside body on initial page load.',
    });
  }

  if (designTokens?.requiredTextSnippets !== undefined && snapshot.visibleTextSample.length > 0) {
    const sampleLower = snapshot.visibleTextSample.toLowerCase();
    for (const snippet of designTokens.requiredTextSnippets) {
      if (!sampleLower.includes(snippet.toLowerCase())) {
        violations.push({
          viewport: vp,
          severity: 'error',
          category: 'blank_page',
          selector: 'body',
          message: `Required text "${snippet}" from DESIGN_TOKENS.json is not visible.`,
          expected: `Visible text containing "${snippet}"`,
          actual: 'Missing from rendered text',
          fixHint: `Ensure "${snippet}" is rendered visibly in the page DOM.`,
        });
      }
    }
  }

  // --------------------------------------------------------------------------
  // Rule 2: Horizontal Overflow Detection
  // --------------------------------------------------------------------------
  const allowOverflow = designTokens?.layout?.allowHorizontalOverflow === true;
  const overflowPx = Math.round(snapshot.scrollWidth - snapshot.width);
  if (!allowOverflow && snapshot.scrollWidth > snapshot.width + OVERFLOW_TOLERANCE_PX) {
    const topOffender = snapshot.overflowingElements[0];
    const selectorLabel = topOffender?.selector ?? 'documentElement';
    violations.push({
      viewport: vp,
      severity: 'error',
      category: 'overflow',
      selector: selectorLabel,
      message: `Horizontal overflow detected: scrollWidth=${Math.round(snapshot.scrollWidth)}px exceeds viewport ${snapshot.width}px by ${overflowPx}px${
        topOffender !== undefined ? ` (offender: ${topOffender.selector}, right=${Math.round(topOffender.right)}px)` : ''
      }.`,
      expected: `<= ${snapshot.width}px`,
      actual: `${Math.round(snapshot.scrollWidth)}px (+${overflowPx}px)`,
      fixHint: `Constrain ${selectorLabel} with max-width: 100%, box-sizing: border-box, or responsive flex/grid wrapping.`,
    });
  }

  // --------------------------------------------------------------------------
  // Rule 3: Typography & Color Contrast Sanity vs DESIGN_TOKENS.json
  // --------------------------------------------------------------------------
  const expectedHeadingPx =
    vp === 1440
      ? designTokens?.typography?.headingDesktopPx
      : designTokens?.typography?.headingMobilePx;

  if (
    expectedHeadingPx !== undefined &&
    snapshot.primaryHeading !== null &&
    snapshot.primaryHeading.visible &&
    snapshot.primaryHeading.fontSizePx !== null
  ) {
    const actualPx = Math.round(snapshot.primaryHeading.fontSizePx * 10) / 10;
    const diff = Math.abs(actualPx - expectedHeadingPx);
    if (diff > DEFAULT_FONT_SIZE_TOLERANCE_PX) {
      const mediaHint =
        vp === 390
          ? `Add/update @media (max-width: 768px) rule to set ${snapshot.primaryHeading.selector} font-size: ${expectedHeadingPx}px.`
          : `Set ${snapshot.primaryHeading.selector} font-size: ${expectedHeadingPx}px for desktop 1440px.`;
      violations.push({
        viewport: vp,
        severity: 'error',
        category: 'typography',
        selector: snapshot.primaryHeading.selector,
        message: `${snapshot.primaryHeading.selector} font-size is ${actualPx}px, expected ${expectedHeadingPx}px (±${DEFAULT_FONT_SIZE_TOLERANCE_PX}px) per DESIGN_TOKENS.json.`,
        expected: `${expectedHeadingPx}px (±${DEFAULT_FONT_SIZE_TOLERANCE_PX}px)`,
        actual: `${actualPx}px`,
        fixHint: mediaHint,
      });
    }
  }

  if (
    designTokens?.typography?.bodyPx !== undefined &&
    snapshot.bodyFontSizePx !== null &&
    Math.abs(snapshot.bodyFontSizePx - designTokens.typography.bodyPx) >
      DEFAULT_FONT_SIZE_TOLERANCE_PX
  ) {
    const actualBodyPx = Math.round(snapshot.bodyFontSizePx * 10) / 10;
    violations.push({
      viewport: vp,
      severity: 'warning',
      category: 'typography',
      selector: 'body',
      message: `body font-size is ${actualBodyPx}px, expected ${designTokens.typography.bodyPx}px (±${DEFAULT_FONT_SIZE_TOLERANCE_PX}px).`,
      expected: `${designTokens.typography.bodyPx}px`,
      actual: `${actualBodyPx}px`,
      fixHint: `Set body font-size to ${designTokens.typography.bodyPx}px.`,
    });
  }

  // Invisible text check (foreground matches background)
  const effectiveHeadingBg =
    snapshot.primaryHeading?.backgroundColor !== null &&
    snapshot.primaryHeading?.backgroundColor !== undefined &&
    (parseCssColor(snapshot.primaryHeading.backgroundColor)?.a ?? 0) >= 0.05
      ? snapshot.primaryHeading.backgroundColor
      : snapshot.bodyBackgroundColor;

  if (
    snapshot.primaryHeading !== null &&
    snapshot.primaryHeading.visible &&
    isInvisibleSameColor(snapshot.primaryHeading.color, effectiveHeadingBg)
  ) {
    violations.push({
      viewport: vp,
      severity: 'error',
      category: 'contrast',
      selector: snapshot.primaryHeading.selector,
      message: `${snapshot.primaryHeading.selector} text color (${snapshot.primaryHeading.color ?? 'unknown'}) blends invisibly into background (${effectiveHeadingBg ?? 'unknown'}).`,
      fixHint: `Increase contrast between ${snapshot.primaryHeading.selector} color and background.`,
    });
  } else if (
    snapshot.visibleTextLength > 0 &&
    isInvisibleSameColor(snapshot.bodyColor, snapshot.bodyBackgroundColor)
  ) {
    violations.push({
      viewport: vp,
      severity: 'error',
      category: 'contrast',
      selector: 'body',
      message: `body text color (${snapshot.bodyColor ?? 'unknown'}) matches background color (${snapshot.bodyBackgroundColor ?? 'unknown'}).`,
      fixHint: 'Set contrasting text and background colors on body.',
    });
  }

  // --------------------------------------------------------------------------
  // Rule 4: Layout Centering Verification (when layout.centered === true)
  // --------------------------------------------------------------------------
  if (designTokens?.layout?.centered === true) {
    const centerTarget =
      snapshot.primaryHeading !== null && snapshot.primaryHeading.visible
        ? snapshot.primaryHeading
        : snapshot.primaryContainer !== null && snapshot.primaryContainer.visible
          ? snapshot.primaryContainer
          : null;

    if (centerTarget !== null && centerTarget.rect.width > 0) {
      const spansAlmostFullWidth = centerTarget.rect.width >= snapshot.width * 0.92;
      const isTextCentered = centerTarget.textAlign === 'center';

      if (!spansAlmostFullWidth || !isTextCentered) {
        const elementCenterX = (centerTarget.rect.left + centerTarget.rect.right) / 2;
        const viewportCenterX = snapshot.width / 2;
        const deltaX = Math.round(Math.abs(elementCenterX - viewportCenterX));
        const toleranceX = Math.max(24, Math.round(snapshot.width * 0.06));

        if (deltaX > toleranceX) {
          violations.push({
            viewport: vp,
            severity: 'error',
            category: 'centering',
            selector: centerTarget.selector,
            message: `${centerTarget.selector} horizontal center is at ${Math.round(elementCenterX)}px, off-center by ${deltaX}px from viewport center ${Math.round(viewportCenterX)}px (tolerance ±${toleranceX}px).`,
            expected: `centerX ≈ ${Math.round(viewportCenterX)}px (±${toleranceX}px)`,
            actual: `centerX = ${Math.round(elementCenterX)}px (left=${Math.round(centerTarget.rect.left)}px, right=${Math.round(centerTarget.rect.right)}px)`,
            fixHint: `Center ${centerTarget.selector} with margin-inline: auto, text-align: center, or parent flex justify-content: center.`,
          });
        }
      }
    }
  }

  // --------------------------------------------------------------------------
  // Rule 5 & Rule 6: Overlap, Off-Screen Clipping & Interactive Target Sanity
  // --------------------------------------------------------------------------
  const visibleElements = snapshot.interactiveElements.filter((el) => el.visible);
  let overlapCount = 0;

  for (let i = 0; i < visibleElements.length; i += 1) {
    const el = visibleElements[i]!;
    const isInteractiveControl = INTERACTIVE_TAGS.has(el.tag.toLowerCase());

    // Rule 6: Zero-sized visible interactive control
    if (isInteractiveControl && (el.rect.width <= 0 || el.rect.height <= 0)) {
      violations.push({
        viewport: vp,
        severity: 'error',
        category: 'interactive_target',
        selector: el.selector,
        message: `Visible interactive element ${el.selector} has zero clickable area (${Math.round(el.rect.width)}x${Math.round(el.rect.height)}px).`,
        expected: 'width > 0 and height > 0',
        actual: `${Math.round(el.rect.width)}x${Math.round(el.rect.height)}px`,
        fixHint: `Give ${el.selector} explicit padding/min-height or hide it with display: none if unused.`,
      });
      continue;
    }

    // Rule 5b: Off-screen left/right clipping on interactive controls
    if (
      isInteractiveControl &&
      (el.rect.right > snapshot.width + CLIPPING_TOLERANCE_PX ||
        el.rect.left < -CLIPPING_TOLERANCE_PX)
    ) {
      violations.push({
        viewport: vp,
        severity: 'error',
        category: 'clipping',
        selector: el.selector,
        message: `Interactive element ${el.selector} is clipped outside viewport (left=${Math.round(el.rect.left)}px, right=${Math.round(el.rect.right)}px, viewport=${snapshot.width}px).`,
        expected: `0px..${snapshot.width}px`,
        actual: `${Math.round(el.rect.left)}px..${Math.round(el.rect.right)}px`,
        fixHint: `Keep ${el.selector} inside the ${snapshot.width}px viewport using responsive width/flex-wrap.`,
      });
    }

    // Rule 5a: Pairwise overlap check between non-ancestor/descendant visible elements
    const areaA = el.rect.width * el.rect.height;
    if (areaA <= 0) {
      continue;
    }
    for (let j = i + 1; j < visibleElements.length && overlapCount < 3; j += 1) {
      const other = visibleElements[j]!;
      const areaB = other.rect.width * other.rect.height;
      if (areaB <= 0 || isAncestorOrDescendant(el, other)) {
        continue;
      }
      const intersection = computeIntersectionArea(el.rect, other.rect);
      const smallerArea = Math.min(areaA, areaB);
      const overlapRatio = intersection / smallerArea;
      if (overlapRatio > OVERLAP_RATIO_THRESHOLD) {
        overlapCount += 1;
        const pct = Math.round(overlapRatio * 100);
        violations.push({
          viewport: vp,
          severity: 'error',
          category: 'overlap',
          selector: `${el.selector} <-> ${other.selector}`,
          message: `Elements ${el.selector} and ${other.selector} overlap by ${pct}% of the smaller element area.`,
          expected: '0% overlap between sibling controls/headings',
          actual: `${pct}% overlap`,
          fixHint: `Add spacing/gap or fix absolute positioning between ${el.selector} and ${other.selector}.`,
        });
      }
    }
  }
}

function formatActionableFeedback(violations: readonly LayoutAuditViolation[]): string {
  if (violations.length === 0) {
    return 'All 6 deterministic Playwright layout & design-token checks passed across all viewports.';
  }

  const sorted = [...violations].sort((a, b) => {
    if (a.severity === b.severity) {
      return 0;
    }
    return a.severity === 'error' ? -1 : 1;
  });

  const topItems = sorted.slice(0, MAX_ACTIONABLE_ITEMS);
  const lines = topItems.map((v) => {
    const target = v.selector !== undefined ? ` (${v.selector})` : '';
    const metrics =
      v.actual !== undefined && v.expected !== undefined
        ? ` actual=${v.actual}, expected=${v.expected}.`
        : '';
    return `- [${v.viewport}px][${v.severity.toUpperCase()}] ${v.category}${target}: ${v.message}${metrics} Fix: ${v.fixHint}`;
  });

  if (sorted.length > topItems.length) {
    lines.push(`- ... and ${sorted.length - topItems.length} additional layout audit item(s).`);
  }

  return lines.join('\n');
}

/**
 * Pure deterministic 6-rule Layout & Design Token Evaluator (zero Playwright dependency).
 */
export function evaluateLayoutAudit(
  snapshots: readonly ViewportDomSnapshot[],
  designTokens: DesignTokensContract | null,
): LayoutAuditResult {
  const violations: LayoutAuditViolation[] = [];

  for (const snapshot of snapshots) {
    evaluateViewportSnapshot(snapshot, designTokens, violations);
  }

  const errorCount = violations.filter((v) => v.severity === 'error').length;
  const warningCount = violations.filter((v) => v.severity === 'warning').length;
  const passed = errorCount === 0;
  const viewportList = snapshots.map((s) => `${s.viewport}px`).join(', ');

  const summary = passed
    ? `Deterministic Layout Audit passed across ${viewportList || 'all viewports'}${
        warningCount > 0 ? ` (${warningCount} warning(s))` : ''
      }.`
    : `Deterministic Layout Audit found ${errorCount} blocking error(s) across ${viewportList}: ${violations
        .filter((v) => v.severity === 'error')
        .slice(0, 2)
        .map((v) => `[${v.viewport}px] ${v.category}: ${v.message}`)
        .join('; ')}`;

  return {
    passed,
    errorCount,
    warningCount,
    violations,
    summary,
    actionableFeedback: formatActionableFeedback(violations),
  };
}
