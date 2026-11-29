import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import vm from 'node:vm';
import {
  COLLECT_DOM_HEALTH_SCRIPT,
  type DomHealthSnapshot,
  PlaywrightQaTool,
} from '../../tools/playwright-qa.tool.js';
import {
  COLLECT_VIEWPORT_DOM_METRICS_SCRIPT,
  auditUrlWithPlaywright,
  collectViewportDomSnapshotFromPage,
} from '../playwright-layout-auditor.js';

interface MockVmElement {
  tagName: string;
  id: string;
  className: string;
  innerText?: string;
  textContent?: string;
  complete?: boolean;
  naturalWidth?: number;
  scrollWidth: number;
  scrollHeight: number;
  parentElement: MockVmElement | null;
  children: MockVmElement[];
  getBoundingClientRect(): {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  };
  _style: {
    display: string;
    visibility: string;
    opacity: string;
    fontSize: string;
    color: string;
    backgroundColor: string;
    textAlign: string;
  };
}

function createMockBrowserGlobal(): Record<string, unknown> {
  const h1: MockVmElement = {
    tagName: 'H1',
    id: 'hero-title',
    className: 'title primary md:text-lg',
    innerText: 'LOVE MOOK',
    scrollWidth: 320,
    scrollHeight: 72,
    parentElement: null,
    children: [],
    getBoundingClientRect: () => ({
      left: 560,
      top: 120,
      right: 880,
      bottom: 192,
      width: 320,
      height: 72,
    }),
    _style: {
      display: 'block',
      visibility: 'visible',
      opacity: '1',
      fontSize: '72px',
      color: 'rgb(255, 255, 255)',
      backgroundColor: 'rgba(0, 0, 0, 0)',
      textAlign: 'center',
    },
  };

  const mainEl: MockVmElement = {
    tagName: 'MAIN',
    id: '',
    className: 'hero-wrap',
    innerText: 'LOVE MOOK',
    scrollWidth: 1440,
    scrollHeight: 900,
    parentElement: null,
    children: [h1],
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      right: 1440,
      bottom: 900,
      width: 1440,
      height: 900,
    }),
    _style: {
      display: 'flex',
      visibility: 'visible',
      opacity: '1',
      fontSize: '16px',
      color: 'rgb(255, 255, 255)',
      backgroundColor: 'rgb(9, 9, 11)',
      textAlign: 'center',
    },
  };
  h1.parentElement = mainEl;

  const bodyEl: MockVmElement = {
    tagName: 'BODY',
    id: '',
    className: '',
    innerText: 'LOVE MOOK',
    scrollWidth: 1440,
    scrollHeight: 900,
    parentElement: null,
    children: [mainEl],
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      right: 1440,
      bottom: 900,
      width: 1440,
      height: 900,
    }),
    _style: {
      display: 'block',
      visibility: 'visible',
      opacity: '1',
      fontSize: '16px',
      color: 'rgb(255, 255, 255)',
      backgroundColor: 'rgb(9, 9, 11)',
      textAlign: 'center',
    },
  };
  mainEl.parentElement = bodyEl;

  const docEl: MockVmElement = {
    tagName: 'HTML',
    id: '',
    className: '',
    scrollWidth: 1440,
    scrollHeight: 900,
    parentElement: null,
    children: [bodyEl],
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      right: 1440,
      bottom: 900,
      width: 1440,
      height: 900,
    }),
    _style: bodyEl._style,
  };

  const goodImg: MockVmElement = {
    tagName: 'IMG',
    id: '',
    className: '',
    complete: true,
    naturalWidth: 120,
    scrollWidth: 120,
    scrollHeight: 80,
    parentElement: mainEl,
    children: [],
    getBoundingClientRect: () => ({
      left: 100,
      top: 220,
      right: 220,
      bottom: 300,
      width: 120,
      height: 80,
    }),
    _style: bodyEl._style,
  };

  const contextObj: Record<string, unknown> = {
    innerWidth: 1440,
    Array,
    Math,
    Number,
    String,
    getComputedStyle: (el: MockVmElement) => el._style,
    document: {
      title: 'Love Mook',
      body: bodyEl,
      documentElement: docEl,
      querySelector: (selector: string) => {
        if (selector === 'h1') return h1;
        if (selector === 'main') return mainEl;
        return null;
      },
      querySelectorAll: (selector: string) => {
        if (selector === 'img') return [goodImg];
        if (selector === 'svg, canvas') return [];
        if (selector.includes('button')) return [h1];
        return [];
      },
    },
  };
  contextObj.globalThis = contextObj;
  return contextObj;
}

describe('Playwright evaluate bundler safety (__name immunity)', () => {
  it('browser scripts contain no bundler helpers (__name) and execute cleanly in an isolated VM without global __name', () => {
    assert.equal(COLLECT_VIEWPORT_DOM_METRICS_SCRIPT.includes('__name'), false);
    assert.equal(COLLECT_DOM_HEALTH_SCRIPT.includes('__name'), false);

    const metricsCtx = vm.createContext(createMockBrowserGlobal());
    const metrics = vm.runInContext(COLLECT_VIEWPORT_DOM_METRICS_SCRIPT, metricsCtx) as {
      scrollWidth: number;
      visibleTextSample: string;
      hasVisibleGraphic: boolean;
      brokenImagesCount: number;
      primaryHeading: { selector: string; fontSizePx: number; domPath: string } | null;
      interactiveElements: Array<{ selector: string }>;
    };

    assert.equal(metrics.scrollWidth, 1440);
    assert.equal(metrics.visibleTextSample, 'LOVE MOOK');
    assert.equal(metrics.hasVisibleGraphic, true);
    assert.equal(metrics.brokenImagesCount, 0);
    assert.equal(metrics.primaryHeading?.selector, 'h1#hero-title');
    assert.equal(metrics.primaryHeading?.fontSizePx, 72);
    assert.equal(metrics.primaryHeading?.domPath, '0/0');
    assert.equal(metrics.interactiveElements.length, 1);

    const healthCtx = vm.createContext(createMockBrowserGlobal());
    const domHealth = vm.runInContext(COLLECT_DOM_HEALTH_SCRIPT, healthCtx) as DomHealthSnapshot;
    assert.equal(domHealth.hasVisibleContent, true);
    assert.equal(domHealth.hasHorizontalOverflow, false);
    assert.equal(domHealth.brokenImagesCount, 0);
    assert.equal(domHealth.title, 'Love Mook');
  });

  it('collectViewportDomSnapshotFromPage invokes page.evaluate with a clean string script', async () => {
    let receivedArgType = '';
    const snapshot = await collectViewportDomSnapshotFromPage(
      {
        on() {
          return;
        },
        async goto() {
          return null;
        },
        async evaluate<T>(fnOrExpr: (() => T) | string): Promise<T> {
          receivedArgType = typeof fnOrExpr;
          const ctx = vm.createContext(createMockBrowserGlobal());
          return vm.runInContext(String(fnOrExpr), ctx) as T;
        },
        async screenshot() {
          return Buffer.alloc(0);
        },
      },
      {
        viewport: 1440,
        width: 1440,
        height: 900,
        targetUrl: 'http://127.0.0.1:4100',
        pageErrors: [],
        consoleErrors: [],
        failedRequests: [],
      },
    );

    assert.equal(receivedArgType, 'string');
    assert.equal(snapshot.primaryHeading?.fontSizePx, 72);
    assert.equal(snapshot.visibleTextSample, 'LOVE MOOK');
  });

  it('executes both PlaywrightQaTool and auditUrlWithPlaywright cleanly in real headless Chromium under tsx (when Chromium is installed)', async (t) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        [
          '<!doctype html>',
          '<html><head><title>Love Mook Test</title>',
          '<style>',
          'body{margin:0;background:#09090b;color:#ffffff;font-size:16px;display:flex;justify-content:center;align-items:center;min-height:100vh;}',
          'main{text-align:center;}',
          'h1{margin:0;font-size:72px;}',
          '@media(max-width:600px){h1{font-size:48px;}}',
          '</style></head>',
          '<body><main><h1>LOVE MOOK</h1><p>Card content ready</p></main></body></html>',
        ].join(''),
      );
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const url = `http://127.0.0.1:${port}`;

    try {
      const playwrightModule = await import('playwright');
      let browserAvailable = true;
      try {
        const probe = await playwrightModule.chromium.launch({ headless: true });
        await probe.close();
      } catch {
        browserAvailable = false;
      }

      if (!browserAvailable) {
        t.skip('Playwright Chromium binary is not installed in this environment.');
        return;
      }

      const qaTool = new PlaywrightQaTool();
      const captures = await qaTool.captureViewports(url, [1440, 390]);
      assert.equal(captures.length, 2);
      assert.equal(captures[0]?.domHealth.hasVisibleContent, true);
      assert.ok((captures[0]?.auditSnapshot?.visibleTextSample ?? '').includes('LOVE MOOK'));

      const auditRun = await auditUrlWithPlaywright(
        url,
        {
          version: 1,
          typography: { headingDesktopPx: 72, headingMobilePx: 48, bodyPx: 16 },
          layout: { centered: true, allowHorizontalOverflow: false },
        },
        { viewports: [1440, 390] },
      );
      assert.equal(auditRun.audit.passed, true);
      assert.equal(auditRun.snapshots[0]?.primaryHeading?.fontSizePx, 72);
      assert.equal(auditRun.snapshots[1]?.primaryHeading?.fontSizePx, 48);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
