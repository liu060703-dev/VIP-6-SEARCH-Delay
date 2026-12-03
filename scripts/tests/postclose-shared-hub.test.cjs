'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const HUB_PATH = path.join(ROOT, 'data/market/postclose-hub.json');
const TG_PATH = path.join(ROOT, 'data/market/telegram-strategies.json');
const LATEST_PATH = path.join(ROOT, 'data/market/latest.json');
const CHIPS_PATH = path.join(ROOT, 'data/chips/sector-flow.json');
const ETF_PATH = path.join(ROOT, 'data/etf/holdings-latest.json');

test('data/market/postclose-hub.json aligns trade dates across TWSE latest, chips, ETF, and Telegram strategies', () => {
  assert.ok(fs.existsSync(HUB_PATH), 'postclose-hub.json must exist');
  const hub = JSON.parse(fs.readFileSync(HUB_PATH, 'utf8'));
  const tg = JSON.parse(fs.readFileSync(TG_PATH, 'utf8'));
  const latest = JSON.parse(fs.readFileSync(LATEST_PATH, 'utf8'));
  const chips = JSON.parse(fs.readFileSync(CHIPS_PATH, 'utf8'));
  const etf = JSON.parse(fs.readFileSync(ETF_PATH, 'utf8'));

  assert.equal(hub.schema, 'shitou-postclose-hub-v1');
  assert.match(String(hub.tradeDateIso || ''), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(hub.tradeDateIso, String(latest.tradeDateIso || '').slice(0, 10));
  assert.equal(hub.tradeDateIso, tg.tradeDateIso);
  assert.equal(hub.sources.market, String(latest.tradeDateIso || '').slice(0, 10));
  assert.equal(hub.sources.chips, chips.tradeDate);
  assert.equal(hub.sources.etf, etf.tradeDate);
});

test('postclose-hub.json contains all 6 strategy reports and consistent cross-panel byStock index', () => {
  const hub = JSON.parse(fs.readFileSync(HUB_PATH, 'utf8'));
  const requiredReports = ['momentum', 'daytradeLong', 'daytradeShort', 'strong', 'macdPlus', 'aiScreener'];
  for (const key of requiredReports) {
    assert.ok(hub.reports && hub.reports[key], `missing report: ${key}`);
    assert.ok(Array.isArray(hub.reports[key].top), `report ${key}.top must be an array`);
  }

  assert.ok(hub.counts && hub.counts.universe >= 1500, 'universe count must cover TWSE/TPEx market');
  assert.equal(hub.counts.momentum, hub.reports.momentum.totalQualified);
  assert.equal(hub.counts.daytradeLong, hub.reports.daytradeLong.top.length);
  assert.equal(hub.counts.daytradeShort, hub.reports.daytradeShort.top.length);
  assert.equal(hub.counts.strong, hub.reports.strong.totalQualified);
  assert.equal(hub.counts.macdPlus, hub.reports.macdPlus.totalQualified);
  assert.equal(hub.counts.aiScreener, hub.reports.aiScreener.totalQualified);

  assert.ok(hub.byStock && typeof hub.byStock === 'object');
  const stockCodes = Object.keys(hub.byStock);
  assert.ok(stockCodes.length > 0, 'byStock must index active post-close stocks');

  let computedResonance = 0;
  for (const code of stockCodes) {
    assert.match(code, /^[1-9]\d{3}$/, `invalid stock code key: ${code}`);
    const entry = hub.byStock[code];
    assert.ok(Array.isArray(entry.strategies), `byStock[${code}].strategies must be array`);
    if (entry.strategies.length >= 2) computedResonance += 1;
  }
  assert.equal(hub.counts.resonanceStocks, computedResonance, 'counts.resonanceStocks must match byStock multi-strategy count');

  assert.ok(hub.marketChips && Number.isFinite(hub.marketChips.totalYi), 'marketChips summary required');
  assert.ok(hub.etfSummary && hub.etfSummary.etfCount >= 10, 'etfSummary required');
});

test('frontend modules, index.html, and GitHub workflows wire the shared post-close hub', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(html.includes('./postclose-shared-hub-v1.js'), 'index.html must load postclose-shared-hub-v1.js');
  const skipMatches = html.match(/\.pchub-cross-strip,#stockSharedResonanceV93/g) || [];
  assert.equal(skipMatches.length, 3, 'all 3 plain-language DOM walkers must skip shared hub badges');
  const hubJs = fs.readFileSync(path.join(ROOT, 'postclose-shared-hub-v1.js'), 'utf8');
  assert.ok(!hubJs.includes('function renderTopHubBar'), 'top summary card must remain removed');

  const wiredFiles = [
    'main-uptrend-v21-ui.js',
    'strong-momentum-v21-ui.js',
    'daytrade-v2-ui.js',
    'macd-plus-ui-v1.js',
    'ai-screener-v2-ui.js',
    'chips-sector-ui-v1.js',
    'etf-holdings-ui-v1.js',
    'scan-result-cache-v1.js',
  ];
  for (const rel of wiredFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(src.includes('ShitouPostCloseHubV1'), `${rel} must reference ShitouPostCloseHubV1`);
  }

  const tgScript = fs.readFileSync(path.join(ROOT, 'scripts/build-telegram-strategies.cjs'), 'utf8');
  assert.ok(tgScript.includes('build-postclose-hub.cjs'), 'build-telegram-strategies.cjs must delegate to build-postclose-hub.cjs');

  const snapWf = fs.readFileSync(path.join(ROOT, '.github/workflows/update-market-snapshot.yml'), 'utf8');
  assert.ok(snapWf.includes('scripts/build-postclose-hub.cjs'), 'update-market-snapshot.yml must run build-postclose-hub.cjs');
  assert.ok(snapWf.includes('scripts/update-index-snapshot.cjs'), 'update-market-snapshot.yml must refresh TAIEX index');

  const deployWf = fs.readFileSync(path.join(ROOT, '.github/workflows/deploy-cloudflare.yml'), 'utf8');
  assert.ok(deployWf.includes('data/market/postclose-hub.json'), 'deploy-cloudflare.yml must trigger on postclose-hub.json');
});
