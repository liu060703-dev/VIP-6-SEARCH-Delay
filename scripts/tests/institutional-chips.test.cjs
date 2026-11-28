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

  assert.ok(Array.isArray(doc.sectors) && doc.sectors.length >= 20, 'official industry sectors required');
  const validQuadrants = new Set(['accelerate', 'weaken', 'bottoming', 'receding']);
  for (const s of doc.sectors) {
    assert.ok(typeof s.name === 'string' && s.name.length > 0);
    assert.ok(validQuadrants.has(s.quadrant), `invalid quadrant ${s.quadrant}`);
    assert.ok(Number.isFinite(s.net1dYi));
    assert.ok(Number.isFinite(s.net5dYi));
    assert.ok(Number.isFinite(s.net20dYi));
    assert.ok(Number.isFinite(s.accelYiPerDay));
    assert.ok(s.stockCount > 0);
    assert.ok(Array.isArray(s.topBuyers1d));
    assert.ok(Array.isArray(s.topSellers1d));
  }

  const qSum = Object.values(doc.quadrantCounts || {}).reduce((a, b) => a + b, 0);
  assert.equal(qSum, doc.sectors.length, 'quadrantCounts must sum to total sectors');
  assert.ok(Array.isArray(doc.topStocks?.buy1d) && doc.topStocks.buy1d.length >= 5);
  assert.ok(Array.isArray(doc.topStocks?.sell1d) && doc.topStocks.sell1d.length >= 5);
});

test('data/chips/stocks-latest.json covers major TWSE & TPEx stocks with 20d series', () => {
  assert.ok(fs.existsSync(STOCKS_PATH), 'stocks-latest.json must exist');
  const doc = JSON.parse(fs.readFileSync(STOCKS_PATH, 'utf8'));

  assert.match(String(doc.tradeDate || ''), /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(doc.stockCount >= 1500, `expected >= 1500 stocks, got ${doc.stockCount}`);
  assert.ok(doc.stocks['2330'], '2330 TSMC must be present');
  assert.ok(doc.stocks['2454'], '2454 MediaTek must be present');
  assert.ok(doc.stocks['6488'], '6488 GlobalWafers (TPEx) must be present');

  for (const code of ['2330', '2454', '6488']) {
    const st = doc.stocks[code];
    assert.ok(typeof st.n === 'string' && st.n.length > 0);
    assert.ok(Number.isFinite(st.f1) && Number.isFinite(st.t1) && Number.isFinite(st.d1) && Number.isFinite(st.tot1));
    assert.ok(Number.isFinite(st.tot5) && Number.isFinite(st.tot20));
    assert.ok(Array.isArray(st.st) && st.st.length === 4);
    assert.ok(Array.isArray(st.s) && st.s.length >= 10);
    assert.equal(st.s[0].length, 6, 'series row [mm/dd, f, t, d, tot, yi]');
  }
});

test('index.html wires chipsSectorShortcut, chips-sector-ui-v1.js, and skips plain-language rewrites', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(html.includes('id="chipsSectorShortcut"'));
  assert.ok(html.includes('id="chipsQuadRail"'));
  assert.ok(html.includes('id="chipsBubbleChartHost"'));
  assert.ok(html.includes('id="chipsSectorSidebar"'));
  assert.ok(html.includes('./chips-sector-ui-v1.js'));
  const skipCount = (html.match(/#chipsSectorShortcut,#stockChipsCardV90/g) || []).length;
  assert.equal(skipCount, 3, 'all 3 plain-language DOM walkers must skip chips containers');
});
