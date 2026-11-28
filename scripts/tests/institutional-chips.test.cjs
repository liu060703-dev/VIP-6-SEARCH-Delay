'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const SECTOR_PATH = path.join(ROOT, 'data/chips/sector-flow.json');
const STOCKS_PATH = path.join(ROOT, 'data/chips/stocks-latest.json');

test('data/chips/sector-flow.json has valid TWSE/TPEx institutional sector structure', () => {
  assert.ok(fs.existsSync(SECTOR_PATH), 'sector-flow.json must exist');
  const doc = JSON.parse(fs.readFileSync(SECTOR_PATH, 'utf8'));

  assert.match(String(doc.tradeDate || ''), /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(Array.isArray(doc.dates) && doc.dates.length >= 10, 'at least 10 trading dates');
  assert.ok(doc.marketSummary && doc.marketSummary.latest, 'marketSummary.latest required');
  assert.ok(Number.isFinite(doc.marketSummary.latest.foreignYi));
  assert.ok(Number.isFinite(doc.marketSummary.latest.trustYi));
  assert.ok(Number.isFinite(doc.marketSummary.latest.dealerYi));
  assert.ok(Number.isFinite(doc.marketSummary.latest.totalYi));
  assert.ok(Array.isArray(doc.marketSummary.history10d) && doc.marketSummary.history10d.length >= 5);

  assert.ok(Array.isArray(doc.sectors) && doc.sectors.length >= 20, 'reclassified fine sectors required');
  assert.ok(Array.isArray(doc.officialSectors) && doc.officialSectors.length >= 30, 'official industry sectors required');
  const validQuadrants = new Set(['accelerate', 'weaken', 'bottoming', 'receding']);
  for (const list of [doc.sectors, doc.officialSectors]) {
    for (const s of list) {
      assert.ok(typeof s.name === 'string' && s.name.length > 0);
      assert.doesNotMatch(s.name, /^\d+$/, `raw numeric industry code must not leak: ${s.name}`);
      assert.ok(validQuadrants.has(s.quadrant), `invalid quadrant ${s.quadrant}`);
      assert.ok(Number.isFinite(s.net1dYi));
      assert.ok(Number.isFinite(s.net5dYi));
      assert.ok(Number.isFinite(s.net20dYi));
      assert.ok(Number.isFinite(s.accelYiPerDay));
      assert.ok(s.stockCount > 0);
      assert.ok(Array.isArray(s.topBuyers1d));
      assert.ok(Array.isArray(s.topSellers1d));
    }
  }

  const fineNames = new Set(doc.sectors.map((s) => s.name));
  for (const expected of ['晶圓代工', 'DRAM / 記憶體', 'IC 設計', 'ABF 載板 / PCB', 'AI 伺服器 / EMS', '矽光子 / 光通訊', '散熱與機構軸承']) {
    assert.ok(fineNames.has(expected), `expected fine sector ${expected}`);
  }

  const qSum = Object.values(doc.quadrantCounts || {}).reduce((a, b) => a + b, 0);
  assert.equal(qSum, doc.sectors.length, 'quadrantCounts must sum to total fine sectors');
  const offQSum = Object.values(doc.officialQuadrantCounts || {}).reduce((a, b) => a + b, 0);
  assert.equal(offQSum, doc.officialSectors.length, 'officialQuadrantCounts must sum to total official sectors');
  assert.ok(Array.isArray(doc.topStocks?.buy1d) && doc.topStocks.buy1d.length >= 5);
  assert.ok(Array.isArray(doc.topStocks?.sell1d) && doc.topStocks.sell1d.length >= 5);
});

test('data/chips/stocks-latest.json covers major TWSE & TPEx stocks with accurate market/industry/sector', () => {
  assert.ok(fs.existsSync(STOCKS_PATH), 'stocks-latest.json must exist');
  const doc = JSON.parse(fs.readFileSync(STOCKS_PATH, 'utf8'));

  assert.match(String(doc.tradeDate || ''), /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(doc.stockCount >= 1500, `expected >= 1500 stocks, got ${doc.stockCount}`);
  assert.ok(doc.stocks['2330'], '2330 TSMC must be present');
  assert.ok(doc.stocks['2454'], '2454 MediaTek must be present');
  assert.ok(doc.stocks['3081'], '3081 LandMark (TPEx) must be present');
  assert.ok(doc.stocks['6488'], '6488 GlobalWafers (TPEx) must be present');

  assert.equal(doc.stocks['2330'].m, 'TWSE');
  assert.equal(doc.stocks['2330'].ind, '半導體業');
  assert.equal(doc.stocks['2330'].sec, '晶圓代工');

  assert.equal(doc.stocks['3081'].m, 'TPEX');
  assert.equal(doc.stocks['3081'].ind, '通信網路業');
  assert.equal(doc.stocks['3081'].sec, '矽光子 / 光通訊');

  if (doc.stocks['9103']) {
    assert.equal(doc.stocks['9103'].ind, '存託憑證', 'TDR code 91 must be normalized to 存託憑證');
  }

  for (const code of ['2330', '2454', '3081', '6488']) {
    const st = doc.stocks[code];
    assert.ok(typeof st.n === 'string' && st.n.length > 0);
    assert.ok(st.m === 'TWSE' || st.m === 'TPEX');
    assert.ok(typeof st.ind === 'string' && st.ind.length > 0 && !/^\d+$/.test(st.ind));
    assert.ok(typeof st.sec === 'string' && st.sec.length > 0);
    assert.ok(Number.isFinite(st.f1) && Number.isFinite(st.t1) && Number.isFinite(st.d1) && Number.isFinite(st.tot1));
    assert.ok(Number.isFinite(st.tot5) && Number.isFinite(st.tot20));
    assert.ok(Array.isArray(st.st) && st.st.length === 4);
    assert.ok(Array.isArray(st.s) && st.s.length >= 10);
    assert.equal(st.s[0].length, 6, 'series row [mm/dd, f, t, d, tot, yi]');
  }
});

test('index.html wires chipsSectorShortcut, stockMarketIndustryBadgeV91, chips-sector-ui-v1.js, and skips plain-language rewrites', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(html.includes('id="chipsSectorShortcut"'));
  assert.ok(html.includes('id="stockMarketIndustryBadgeV91"'));
  assert.ok(html.includes('id="chipsQuadRail"'));
  assert.ok(html.includes('id="chipsBubbleChartHost"'));
  assert.ok(html.includes('id="chipsSectorSidebar"'));
  assert.ok(html.includes('./chips-sector-ui-v1.js'));
  const skipCount = (html.match(/#chipsSectorShortcut,#etfHoldingsShortcut,#stockKlineCardV92,#stockChipsCardV90,#stockMarketIndustryBadgeV91/g) || []).length;
  assert.equal(skipCount, 3, 'all 3 plain-language DOM walkers must skip chips, etf, kline & stock identity badge');
});
