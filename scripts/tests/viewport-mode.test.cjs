'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '../..');
const VIEWPORT_JS = fs.readFileSync(path.join(ROOT, 'viewport-mode-v90.js'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'ux-enhance-v1.css'), 'utf8');

function runViewportScript({ width = 1600, ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', coarse = false, search = '' }) {
  const storage = new Map();
  const classes = new Set();
  const docEl = { clientWidth: width, dataset: {} };
  const body = {
    dataset: {},
    classList: {
      toggle: (cls, flag) => {
        if (flag) classes.add(cls);
        else classes.delete(cls);
      },
    },
    append: () => {},
  };
  const sandbox = {
    navigator: { userAgent: ua, userAgentData: { mobile: /Mobile|iPhone|Android/i.test(ua) } },
    innerWidth: width,
    location: { search },
    URLSearchParams,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
    },
    matchMedia: (q) => ({ matches: q.includes('coarse') ? coarse : false }),
    addEventListener: () => {},
    scrollTo: () => {},
    MutationObserver: class { observe() {} },
    document: {
      readyState: 'complete',
      documentElement: docEl,
      body,
      getElementById: () => null,
      querySelector: () => null,
      createElement: () => ({
        setAttribute() {},
        addEventListener() {},
        querySelector: () => null,
        querySelectorAll: () => [],
        prepend() {},
      }),
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(VIEWPORT_JS, sandbox);
  return { api: sandbox.SunWukongViewportV90, classes, docEl, body };
}

test('viewport-mode-v90 auto-detects 16:9 desktop vs mobile devices and supports manual switching', () => {
  const desktop = runViewportScript({ width: 1600, ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' });
  assert.equal(desktop.api.getMode(), 'desktop');
  assert.ok(desktop.classes.has('viewport-desktop'));
  assert.ok(!desktop.classes.has('viewport-mobile'));

  const iphone = runViewportScript({ width: 390, ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148' });
  assert.equal(iphone.api.getMode(), 'mobile');
  assert.ok(iphone.classes.has('viewport-mobile'));

  const narrowWindow = runViewportScript({ width: 760, ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' });
  assert.equal(narrowWindow.api.getMode(), 'mobile');

  // Manual toggle switches cleanly
  desktop.api.toggleMode();
  assert.equal(desktop.api.getMode(), 'mobile');
  assert.ok(desktop.classes.has('viewport-mobile'));
  desktop.api.toggleMode();
  assert.equal(desktop.api.getMode(), 'desktop');
});

test('ux-enhance-v1.css implements Kachi x Gold palette, 16:9 widescreen shell, and mobile dock', () => {
  assert.ok(CSS.includes('#12162e'), 'Kachi Indigo #12162E required');
  assert.ok(CSS.includes('#c9a23f'), 'Standard Wa-Gold #C9A23F required');
  assert.ok(CSS.includes('#f4f1ea'), 'Washi Off-White #F4F1EA required');
  assert.ok(CSS.includes('max-width: 1660px'), '16:9 widescreen container required');
  assert.ok(CSS.includes('.viewport-mobile .mobile-bottom-dock'), 'dedicated mobile bottom dock required');
  assert.ok(CSS.includes('grid-template-columns: repeat(4, minmax(0, 1fr))'), 'mobile bottom dock must have 4 slots');
  assert.ok(CSS.includes('html body.ui-polish-v1.viewport-mobile .up-nav {\n  display: none !important;'), 'mobile top nav must be hidden');
  assert.ok(CSS.includes('#stockReportActionsPanel label[data-elliott-toggle-wrap="true"]'), 'stock wave toggle must be hidden');
  assert.ok(!VIEWPORT_JS.includes('data-mdock="macdplus"'), 'mobile bottom dock must only contain 4 items (大盤/個股/籌碼/策略)');
  assert.ok(VIEWPORT_JS.includes('mobileStockSheetV90') && VIEWPORT_JS.includes('data-msheet-stock="realtime"') && VIEWPORT_JS.includes('⚡ 即時分析'), 'mobile stock dock must open sheet with 盤後分析 and 即時分析');
  assert.ok(CSS.includes('viewport-mobile #stockModeTabsV93'), 'mobile mode must hide redundant top stock mode tabs');
  assert.ok(CSS.includes('.indicator-shadow-box'), 'strategy indicator shadow card must remain hidden');
  assert.ok(CSS.includes('.industry-radar-v47'), 'momentum/daytrade industry radar card must remain hidden');
  assert.ok(CSS.includes('.daytrade-key-legend'), 'daytrade key legend block must remain hidden');
});
