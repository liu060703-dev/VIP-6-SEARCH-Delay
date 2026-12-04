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
  const skipMatches = html.match(/\.pchub-cross-strip,#stockSharedResonanceV93,#postCloseFetchBtnV93,#postCloseToastV93,#stockRealtimeBtnV93,#stockRealtimeCardV93/g) || [];
  assert.equal(skipMatches.length, 3, 'all 3 plain-language DOM walkers must skip shared hub badges, one-click fetch & stock realtime UI');
  const hubJs = fs.readFileSync(path.join(ROOT, 'postclose-shared-hub-v1.js'), 'utf8');
  assert.ok(!hubJs.includes('function renderTopHubBar'), 'top summary card must remain removed');
  assert.ok(!hubJs.includes('function ensureManualFetchModal'), 'popup modal must remain removed (one-click button only)');
  assert.ok(hubJs.includes('postCloseFetchBtnV93'), 'header one-click manual post-close fetch button must be wired');
  assert.ok(hubJs.includes('runOneClickManualFetch'), 'one-click manual fetch handler must be exported');
  assert.ok(hubJs.includes('fetchLiveTwsePostClose'), 'live TWSE post-close fetch client must be exported');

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
  assert.ok(snapWf.includes('force_refresh'), 'update-market-snapshot.yml must support manual force_refresh input');

  const deployWf = fs.readFileSync(path.join(ROOT, '.github/workflows/deploy-cloudflare.yml'), 'utf8');
  assert.ok(deployWf.includes('data/market/postclose-hub.json'), 'deploy-cloudflare.yml must trigger on postclose-hub.json');

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['postclose:fetch'], 'node scripts/manual-postclose-fetch.cjs');
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts/manual-postclose-fetch.cjs')));
});

test('market-worker.mjs exposes POSTCLOSE_STATUS, POSTCLOSE_LIVE_FETCH, and POSTCLOSE_REFRESH with CORS POST support', async () => {
  const { pathToFileURL } = require('node:url');
  const mod = await import(pathToFileURL(path.join(ROOT, 'market-worker.mjs')).href);
  const worker = mod.default;

  // OPTIONS CORS allows GET, POST, OPTIONS
  const optRes = await worker.fetch(
    new Request('https://vip-6-market-api.liu060703.workers.dev/?market=POSTCLOSE_REFRESH', {
      method: 'OPTIONS',
      headers: { Origin: 'https://vip-6-search-delay.liu060703.workers.dev' },
    }),
    {}
  );
  assert.equal(optRes.status, 204);
  assert.match(optRes.headers.get('Access-Control-Allow-Methods') || '', /POST/);

  // POSTCLOSE_REFRESH rejects GET with 405
  const badGet = await worker.fetch(
    new Request('https://vip-6-market-api.liu060703.workers.dev/?market=POSTCLOSE_REFRESH', { method: 'GET' }),
    {}
  );
  assert.equal(badGet.status, 405);

  // POSTCLOSE_REFRESH without GITHUB_ACTIONS_TOKEN returns graceful TOKEN_MISSING + actionsUrl
  const noTok = await worker.fetch(
    new Request('https://vip-6-market-api.liu060703.workers.dev/?market=POSTCLOSE_REFRESH', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: true }),
    }),
    { GITHUB_REPO: 'liu060703-dev/VIP-6-SEARCH-Delay' }
  );
  assert.equal(noTok.status, 200);
  const noTokJson = await noTok.json();
  assert.equal(noTokJson.ok, false);
  assert.equal(noTokJson.code, 'TOKEN_MISSING');
  assert.match(String(noTokJson.actionsUrl || ''), /github\.com\/liu060703-dev\/VIP-6-SEARCH-Delay/);
});

test('daily unified capture runs at Taipei 20:00 (UTC 12:00) and force-latest overlay merges all 5 static datasets cleanly', () => {
  const snapWf = fs.readFileSync(path.join(ROOT, '.github/workflows/update-market-snapshot.yml'), 'utf8');
  assert.match(snapWf, /cron:\s*'0 12 \* \* 1-5'/, 'master workflow must run at Taipei 20:00 (UTC 12:00)');

  const tgCfg = fs.readFileSync(path.join(ROOT, 'cloudflare/telegram-bot/cloudflare.config.ts'), 'utf8');
  assert.match(tgCfg, /15,45 12-14 \* \* 1-5/, 'Telegram Bot cron must run after 20:00 Taipei capture');

  const chipsUi = fs.readFileSync(path.join(ROOT, 'chips-sector-ui-v1.js'), 'utf8');
  const etfUi = fs.readFileSync(path.join(ROOT, 'etf-holdings-ui-v1.js'), 'utf8');
  const uxJs = fs.readFileSync(path.join(ROOT, 'ux-enhance-v1.js'), 'utf8');
  assert.ok(chipsUi.includes('reloadBoard'), 'ShitouChipsUiV1 must expose reloadBoard for static UI refresh');
  assert.ok(etfUi.includes('reloadBoard'), 'ShitouEtfHoldingsUiV1 must expose reloadBoard for static UI refresh');
  assert.ok(uxJs.includes('reloadRegimeBanner'), 'ShitouUxEnhanceV1 must expose reloadRegimeBanner for top 5-KPI bar refresh');

  const hubApi = require('../../postclose-shared-hub-v1.js');
  assert.equal(typeof hubApi.applyOverlayToDataset, 'function');
  assert.equal(typeof hubApi.refreshAllStaticViews, 'function');

  const overlayNew = {
    ok: true,
    tradeDate: '20261204',
    tradeDateIso: '2026-12-04',
    fetchedAt: '2026-12-04T13:30:00Z',
    counts: { total: 1960 },
    taiex: { date: '2026-12-04', open: 42100, high: 42350, low: 42050, close: 42300.5, volume: 9876543210, completed: true, change: 257.41, pct: 0.61 },
    marketChips: { date: '2026-12-04', foreignYi: 120.5, trustYi: 25.3, dealerYi: 14.2, totalYi: 160.0 },
    rows: [{ code: '2330', name: '台積電', market: 'TWSE', open: 2320, high: 2350, low: 2310, close: 2345, change: 30, pct: 1.3, volume: 35000000, tradeValue: 81000000000 }],
    chipsByCode: { '2330': [5000, 800, 200, 6000] },
  };

  // 1. latest.json preserves industry and upgrades date + closePos
  const latestMerged = hubApi.applyOverlayToDataset(
    'data/market/latest.json',
    { tradeDate: '20261203', tradeDateIso: '2026-12-03', rows: [{ code: '2330', industry: '半導體業', close: 2315 }] },
    overlayNew
  );
  assert.equal(latestMerged.tradeDateIso, '2026-12-04');
  assert.equal(latestMerged.rows[0].industry, '半導體業');
  assert.equal(latestMerged.rows[0].close, 2345);
  assert.equal(latestMerged.rows[0].closePos, 0.875);

  // 2. TAIEX.json appends valid completed bar with volume > 0 & updates calendar
  const taiexMerged = hubApi.applyOverlayToDataset(
    'data/index/TAIEX.json',
    {
      closeDate: '2026-12-03',
      close: 42043.09,
      tradingCalendar: { dates: ['2026-12-02', '2026-12-03'] },
      dailySeries: [{ date: '2026-12-03', open: 41800, high: 42100, low: 41700, close: 42043.09, volume: 8000000000, completed: true }],
      dailySeriesMeta: { lastDate: '2026-12-03', count: 1, onlyCompletedBars: true },
    },
    overlayNew
  );
  assert.equal(taiexMerged.closeDate, '2026-12-04');
  assert.equal(taiexMerged.dailySeries.length, 2);
  assert.equal(taiexMerged.dailySeries[1].volume, 9876543210);
  assert.equal(taiexMerged.dailySeriesMeta.lastDate, '2026-12-04');
  assert.ok(taiexMerged.tradingCalendar.dates.includes('2026-12-04'));

  // 3. stocks-latest.json & sector-flow.json update chips
  const stocksMerged = hubApi.applyOverlayToDataset(
    'data/chips/stocks-latest.json',
    { tradeDate: '2026-12-03', stocks: { '2330': { close: 2315, f1: 100, t1: 10, d1: 5, tot1: 115, s: [['2026-12-03', 100, 10, 5, 115]] } } },
    overlayNew
  );
  assert.equal(stocksMerged.tradeDate, '2026-12-04');
  assert.equal(stocksMerged.stocks['2330'].tot1, 6000);
  assert.equal(stocksMerged.stocks['2330'].s.at(-1)[0], '2026-12-04');

  const sectorMerged = hubApi.applyOverlayToDataset(
    'data/chips/sector-flow.json',
    { tradeDate: '2026-12-03', marketSummary: { latest: { date: '2026-12-03', totalYi: 50 }, daily: [{ date: '2026-12-03', totalYi: 50 }] } },
    overlayNew
  );
  assert.equal(sectorMerged.tradeDate, '2026-12-04');
  assert.equal(sectorMerged.marketSummary.latest.totalYi, 160.0);
  assert.equal(sectorMerged.marketSummary.daily.length, 2);

  // 4. postclose-hub.json clears older-day precomputed reports so strategies recompute on 2026-12-04
  const hubMerged = hubApi.applyOverlayToDataset(
    'data/market/postclose-hub.json',
    { tradeDate: '20261203', tradeDateIso: '2026-12-03', reports: { momentum: { top: [{ code: '2330' }] } }, byStock: { '2330': { chips: { tot1: 10 } } } },
    overlayNew
  );
  assert.equal(hubMerged.tradeDateIso, '2026-12-04');
  assert.deepEqual(hubMerged.reports, {});
  assert.equal(hubMerged.byStock['2330'].chips.tot1, 6000);

  // 5. Anti-rollback: older overlay date never overwrites newer static file
  const rolled = hubApi.applyOverlayToDataset(
    'data/market/latest.json',
    { tradeDate: '20261204', tradeDateIso: '2026-12-04', rows: [{ code: '2330', close: 2345 }] },
    { ...overlayNew, tradeDate: '20261202', tradeDateIso: '2026-12-02' }
  );
  assert.equal(rolled.tradeDateIso, '2026-12-04');
});
