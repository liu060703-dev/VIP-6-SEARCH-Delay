'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const S = require('../../strategy-enhance-v1.js');

test('evaluateMarketRegime classifies bull tailwind and computes market breadth', () => {
  const dailySeries = Array.from({ length: 65 }, (_, i) => ({
    date: `2026-09-${String((i % 28) + 1).padStart(2, '0')}`,
    open: 20000 + i * 30,
    high: 20100 + i * 30,
    low: 19900 + i * 30,
    close: 20050 + i * 30,
    volume: 1e9,
  }));
  const marketDoc = {
    tradeDateIso: '2026-11-27',
    rows: [
      { code: '2330', pct: 2.5 },
      { code: '2454', pct: 1.8 },
      { code: '2317', pct: 0.9 },
      { code: '1101', pct: -0.4 },
    ],
  };
  const r = S.evaluateMarketRegime({ closeDate: '2026-11-27', close: 21970, dailySeries }, marketDoc);
  assert.equal(r.code, 'BULL_TAILWIND');
  assert.equal(r.advancers, 3);
  assert.equal(r.decliners, 1);
  assert.equal(r.breadthRatio, 0.75);
});

test('evaluateLiquidity uses NTD turnover so high-priced stocks with low lot count still pass', () => {
  // 200 shares * 5000 NTD = 1,000,000? Wait: 200,000 shares (200 lots) * 1500 NTD = 300,000,000 NTD (3億)
  const highPriceStock = { code: '5274', close: 1500, volume: 200000, tradeValue: 300000000 };
  const liq = S.evaluateLiquidity(highPriceStock, null);
  assert.equal(liq.tier, 'HIGH');
  assert.equal(liq.passesStandard, true);
  assert.equal(liq.formattedToday, '3.00 億');
});

test('scoreAndRankCandidates ranks by composite score & RS rather than ticker code, and honors industry toggle', () => {
  const rows = [
    { code: '1101', name: '台泥', market: 'TWSE', industryCode: '01', industryName: '水泥工業', open: 25, high: 25.5, low: 24.9, close: 25.3, pct: 1.2, closePos: 0.67, volume: 2e6, tradeValue: 5e7 },
    { code: '2881', name: '富邦金', market: 'TWSE', industryCode: '17', industryName: '金融保險業', open: 88, high: 92, low: 88, close: 91.8, pct: 4.3, closePos: 0.95, volume: 5e6, tradeValue: 4.5e8 },
    { code: '6669', name: '緯穎', market: 'TWSE', industryCode: '25', industryName: '電腦及週邊設備業', open: 2400, high: 2520, low: 2390, close: 2510, pct: 4.5, closePos: 0.92, volume: 2e5, tradeValue: 5e8 },
  ];
  const excl = S.scoreAndRankCandidates(rows, { minTurnoverNtd: 3e7, includeFinancial: false, mode: 'BALANCED' });
  assert.equal(excl.candidates.some((c) => c.code === '2881'), false);
  assert.equal(excl.candidates[0].code, '6669'); // 6669 beats 1101 despite higher ticker code

  const incl = S.scoreAndRankCandidates(rows, { minTurnoverNtd: 3e7, includeFinancial: true, mode: 'BALANCED' });
  assert.equal(incl.candidates.some((c) => c.code === '2881'), true);
});
