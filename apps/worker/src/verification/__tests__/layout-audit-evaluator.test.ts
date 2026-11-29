import assert from 'node:assert/strict';
import test from 'node:test';
import type { DesignTokensContract } from '../../contracts/contract-schemas.js';
import {
  evaluateLayoutAudit,
  type ElementMetricsSnapshot,
  type ViewportDomSnapshot,
} from '../layout-audit-evaluator.js';

function makeHealthySnapshot(
  viewport: 1440 | 390,
  overrides: Partial<ViewportDomSnapshot> = {},
): ViewportDomSnapshot {
  const width = viewport === 390 ? 390 : 1440;
  const height = viewport === 390 ? 844 : 900;
  const headingPx = viewport === 390 ? 48 : 72;
  const headingWidth = viewport === 390 ? 180 : 300;
  const headingLeft = (width - headingWidth) / 2;

  const primaryHeading: ElementMetricsSnapshot = {
    selector: 'h1',
    tag: 'h1',
    text: 'Hi',
    rect: {
      left: headingLeft,
      top: 120,
      right: headingLeft + headingWidth,
      bottom: 120 + headingPx,
      width: headingWidth,
      height: headingPx,
    },
    fontSizePx: headingPx,
    color: 'rgb(248, 250, 252)',
    backgroundColor: 'rgba(0, 0, 0, 0)',
    textAlign: 'center',
    visible: true,
    domPath: '0/0/0',
  };

  return {
    viewport,
    width,
    height,
    scrollWidth: width,
    scrollHeight: height,
    visibleTextLength: 42,
    visibleTextSample: 'Hi Welcome to Poh-company',
    hasVisibleGraphic: false,
    brokenImagesCount: 0,
    pageErrors: [],
    consoleErrors: [],
    failedLocalRequests: [],
    bodyFontSizePx: 16,
    bodyColor: 'rgb(248, 250, 252)',
    bodyBackgroundColor: 'rgb(9, 9, 11)',
    primaryHeading,
    primaryContainer: {
      selector: 'main',
      tag: 'main',
      text: 'Hi',
      rect: { left: 20, top: 40, right: width - 20, bottom: 500, width: width - 40, height: 460 },
      fontSizePx: 16,
      color: 'rgb(248, 250, 252)',
      backgroundColor: 'rgba(0, 0, 0, 0)',
      textAlign: 'center',
      visible: true,
      domPath: '0/0',
    },
    overflowingElements: [],
    interactiveElements: [
      primaryHeading,
      {
        selector: 'button#cta',
        tag: 'button',
        text: 'Start',
        rect: { left: 40, top: 260, right: 160, bottom: 304, width: 120, height: 44 },
        fontSizePx: 16,
        color: 'rgb(255, 255, 255)',
        backgroundColor: 'rgb(56, 189, 248)',
        visible: true,
        domPath: '0/0/1',
      },
    ],
    ...overrides,
  };
}

const SAMPLE_TOKENS: DesignTokensContract = {
  version: 1,
  typography: {
    headingDesktopPx: 72,
    headingMobilePx: 48,
    bodyPx: 16,
  },
  layout: {
    centered: true,
    allowHorizontalOverflow: false,
  },
  requiredTextSnippets: ['Hi'],
};

test('evaluateLayoutAudit passes cleanly when 1440px and 390px satisfy all 6 rules', () => {
  const result = evaluateLayoutAudit(
    [makeHealthySnapshot(1440), makeHealthySnapshot(390)],
    SAMPLE_TOKENS,
  );
  assert.equal(result.passed, true);
  assert.equal(result.errorCount, 0);
  assert.equal(result.violations.length, 0);
});

test('Rule 1 catches blank page, uncaught pageErrors, consoleErrors, failedLocalRequests, and missing text snippet', () => {
  const bad = makeHealthySnapshot(1440, {
    visibleTextLength: 0,
    visibleTextSample: '',
    hasVisibleGraphic: false,
    brokenImagesCount: 2,
    pageErrors: ['ReferenceError: app is not defined'],
    consoleErrors: ['Failed to load resource'],
    failedLocalRequests: [{ url: 'http://127.0.0.1:4100/app.js', status: 404 }],
  });

  const result = evaluateLayoutAudit([bad], SAMPLE_TOKENS);
  assert.equal(result.passed, false);
  assert.ok(result.violations.some((v) => v.category === 'blank_page'));
  assert.ok(result.violations.some((v) => v.message.includes('ReferenceError')));
  assert.ok(result.violations.some((v) => v.message.includes('HTTP 404')));
  assert.ok(result.violations.some((v) => v.message.includes('broken <img>')));
});

test('Rule 2 catches horizontal overflow with exact px and offending selector', () => {
  const overflowSnap = makeHealthySnapshot(390, {
    scrollWidth: 462,
    overflowingElements: [{ selector: 'div.hero-card', right: 462, overflowPx: 72 }],
  });

  const result = evaluateLayoutAudit([overflowSnap], SAMPLE_TOKENS);
  assert.equal(result.passed, false);
  const violation = result.violations.find((v) => v.category === 'overflow');
  assert.ok(violation !== undefined);
  assert.equal(violation.viewport, 390);
  assert.equal(violation.selector, 'div.hero-card');
  assert.ok(result.actionableFeedback.includes('div.hero-card'));
  assert.ok(result.actionableFeedback.includes('+72px'));
});

test('Rule 3 catches Desktop/Mobile font-size mismatch outside ±2px tolerance and invisible same-color text', () => {
  const wrongMobileFont = makeHealthySnapshot(390, {
    primaryHeading: {
      selector: 'h1',
      tag: 'h1',
      text: 'Hi',
      rect: { left: 105, top: 120, right: 285, bottom: 192, width: 180, height: 72 },
      fontSizePx: 72, // expected 48px at 390px!
      color: 'rgb(9, 9, 11)', // blends into body bg rgb(9, 9, 11)!
      backgroundColor: 'rgba(0, 0, 0, 0)',
      textAlign: 'center',
      visible: true,
      domPath: '0/0/0',
    },
  });

  const result = evaluateLayoutAudit([wrongMobileFont], SAMPLE_TOKENS);
  assert.equal(result.passed, false);
  const typo = result.violations.find((v) => v.category === 'typography' && v.severity === 'error');
  assert.ok(typo !== undefined);
  assert.ok(typo.message.includes('72px'));
  assert.ok(typo.message.includes('48px'));
  assert.ok(typo.fixHint.includes('@media'));

  const contrast = result.violations.find((v) => v.category === 'contrast');
  assert.ok(contrast !== undefined);
});

test('Rule 4 catches off-center heading when layout.centered=true without false-failing full-width text-align:center', () => {
  const offCenter = makeHealthySnapshot(1440, {
    primaryHeading: {
      selector: 'h1',
      tag: 'h1',
      text: 'Hi',
      rect: { left: 20, top: 100, right: 220, bottom: 172, width: 200, height: 72 },
      fontSizePx: 72,
      color: 'rgb(255, 255, 255)',
      backgroundColor: 'rgba(0, 0, 0, 0)',
      textAlign: 'left',
      visible: true,
      domPath: '0/0/0',
    },
  });
  const failRes = evaluateLayoutAudit([offCenter], SAMPLE_TOKENS);
  assert.equal(failRes.passed, false);
  assert.ok(failRes.violations.some((v) => v.category === 'centering'));

  const fullWidthCentered = makeHealthySnapshot(1440, {
    primaryHeading: {
      selector: 'h1',
      tag: 'h1',
      text: 'Hi',
      rect: { left: 0, top: 100, right: 1440, bottom: 172, width: 1440, height: 72 },
      fontSizePx: 72,
      color: 'rgb(255, 255, 255)',
      backgroundColor: 'rgba(0, 0, 0, 0)',
      textAlign: 'center',
      visible: true,
      domPath: '0/0/0',
    },
  });
  const passRes = evaluateLayoutAudit([fullWidthCentered], SAMPLE_TOKENS);
  assert.equal(passRes.passed, true);
});

test('Rules 5 & 6 catch overlapping sibling buttons, off-screen clipping, zero-sized interactive target, and ignore ancestor/descendant nesting', () => {
  const layoutBugs = makeHealthySnapshot(390, {
    interactiveElements: [
      {
        selector: 'button#primary',
        tag: 'button',
        text: 'Save',
        rect: { left: 20, top: 200, right: 140, bottom: 244, width: 120, height: 44 },
        fontSizePx: 16,
        color: 'rgb(255,255,255)',
        backgroundColor: 'rgb(0,0,0)',
        visible: true,
        domPath: '0/0/1',
      },
      {
        selector: 'button#overlap',
        tag: 'button',
        text: 'Cancel',
        rect: { left: 30, top: 205, right: 150, bottom: 249, width: 120, height: 44 },
        fontSizePx: 16,
        color: 'rgb(255,255,255)',
        backgroundColor: 'rgb(0,0,0)',
        visible: true,
        domPath: '0/0/2',
      },
      {
        selector: 'a.offscreen',
        tag: 'a',
        text: 'More',
        rect: { left: 350, top: 320, right: 430, bottom: 356, width: 80, height: 36 },
        fontSizePx: 14,
        color: 'rgb(255,255,255)',
        backgroundColor: 'rgba(0,0,0,0)',
        visible: true,
        domPath: '0/0/3',
      },
      {
        selector: 'button.zero',
        tag: 'button',
        text: '',
        rect: { left: 20, top: 400, right: 20, bottom: 400, width: 0, height: 0 },
        fontSizePx: 14,
        color: 'rgb(255,255,255)',
        backgroundColor: 'rgba(0,0,0,0)',
        visible: true,
        domPath: '0/0/4',
      },
      // Ancestor/descendant pair sharing exact bounds must NOT trigger overlap
      {
        selector: 'a.card-link',
        tag: 'a',
        text: 'Card',
        rect: { left: 20, top: 500, right: 200, bottom: 560, width: 180, height: 60 },
        fontSizePx: 14,
        color: 'rgb(255,255,255)',
        backgroundColor: 'rgba(0,0,0,0)',
        visible: true,
        domPath: '0/0/5',
      },
      {
        selector: 'h2.card-title',
        tag: 'h2',
        text: 'Card',
        rect: { left: 20, top: 500, right: 200, bottom: 560, width: 180, height: 60 },
        fontSizePx: 20,
        color: 'rgb(255,255,255)',
        backgroundColor: 'rgba(0,0,0,0)',
        visible: true,
        domPath: '0/0/5/0',
      },
    ],
  });

  const result = evaluateLayoutAudit([layoutBugs], SAMPLE_TOKENS);
  assert.equal(result.passed, false);
  const overlaps = result.violations.filter((v) => v.category === 'overlap');
  assert.equal(overlaps.length, 1);
  assert.ok(overlaps[0]?.selector?.includes('button#primary'));
  assert.ok(result.violations.some((v) => v.category === 'clipping' && v.selector === 'a.offscreen'));
  assert.ok(
    result.violations.some((v) => v.category === 'interactive_target' && v.selector === 'button.zero'),
  );
});
