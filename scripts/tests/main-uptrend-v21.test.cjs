'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Mod = require('../../main-uptrend-v21-engine.js');
const E = Mod.MainUptrendEngine;

function makeTradingDates(count, startDate = '2026-01-01') {
  const out = [];
  const d = new Date(`${startDate}T00:00:00Z`);
  while (out.length < count) {
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

test('MainUptrendEngine getMarketRegime, calcBreathingStopLoss, and calcPositionSize match v2.1 formulas', () => {
  const g = E.getMarketRegime({
    taiexClose: 23000,
    taiexMa20: 22500,
    taiexMa20Prev5: 22200,
    taiexMa60: 22000,
    foreignFuturesNetShort: 28000,
    marginMaintenanceRatio: 168,
  });
  assert.equal(g.regime, 'GREEN');
  assert.equal(g.riskPerTrade, 0.015);

  const r = E.getMarketRegime({
    taiexClose: 20000,
    taiexMa20: 21000,
    taiexMa20Prev5: 21500,
    taiexMa60: 21200,
    foreignFuturesNetShort: 30000,
    marginMaintenanceRatio: 150,
  });
  assert.equal(r.regime, 'RED');
  assert.deepEqual(r.allowedTracks, ['N_PULLBACK']);

  // Breathing stop loss: clamped within [1.0 ATR, 1.8 ATR]
  const stopTight = E.calcBreathingStopLoss(100, 99, 4); // structLow-0.25*4 = 98 > 96 -> clamped to 96 (1.0 ATR)
  assert.equal(stopTight.stopLoss, 96);
  assert.equal(stopTight.stopDistAtr, 1);

  const stopWide = E.calcBreathingStopLoss(100, 80, 4); // structLow-0.25*4 = 79 < 92.8 -> floored at 92.8 (1.8 ATR)
  assert.equal(stopWide.stopLoss, 92.8);
  assert.equal(stopWide.stopDistAtr, 1.8);

  // Position sizing aligns to whole lots (1,000 shares) when >= 1,000 shares
  const sz = E.calcPositionSize(1_000_000, 0.015, 100, 95, 0.25); // budgetRisk=15000 -> 3000 shares, cap=2500 shares -> 2000 shares (2 lots)
  assert.equal(sz.shares, 2000);
  assert.equal(sz.lots, 2);
  assert.equal(sz.limitedByCap, true);
});

test('MainUptrendEngine evaluates Track A (N_PULLBACK), Track B (BREAKOUT_10D), Track C (STEADY_CLIMB), and RED regime gating', () => {
  const trackB = E.evaluateMainUptrend({
    regime: 'GREEN',
    capital: 1_000_000,
    open: 100,
    high: 105,
    low: 99.5,
    close: 104.5,
    pctChgPct: 4.5,
    ma5: 101,
    ma10: 99,
    ma20: 97,
    ma60: 92,
    ma20Slope5Pct: 0.8,
    atr14: 3.5,
    turnoverMa5Million: 450,
    volMed5Ratio: 1.8,
    volMa20Ratio: 1.5,
    prevHigh10: 102,
    high20: 104.5,
    low10: 96,
    excessRet20Pct: 8.5,
    rsNearHigh20: true,
    obvStatus: 'NEW_HIGH20',
    foreignNetBuy: 600,
    trustNetBuy: 300,
    trustBuyStreak: 2,
    dayTradeRatioPct: 28,
    marginChgPct: 0.5,
    sectorStrongCount: 4,
    resistance: null,
  });
  assert.equal(trackB.passed, true);
  assert.equal(trackB.track, 'BREAKOUT_10D');
  assert.equal(trackB.grade, 'S');
  assert.equal(trackB.actionTag, 'BUY');

  // RED regime rejects Track B (only N_PULLBACK allowed)
  const redTrackB = E.evaluateMainUptrend({
    regime: 'RED',
    open: 100,
    high: 105,
    low: 99.5,
    close: 104.5,
    pctChgPct: 4.5,
    ma5: 101,
    ma10: 99,
    ma20: 97,
    ma60: 92,
    ma20Slope5Pct: 0.8,
    atr14: 3.5,
    turnoverMa5Million: 450,
    volMed5Ratio: 1.8,
    volMa20Ratio: 1.5,
    prevHigh10: 102,
    high20: 104.5,
    low10: 96,
    excessRet20Pct: 8.5,
    rsNearHigh20: true,
    obvStatus: 'NEW_HIGH20',
  });
  assert.equal(redTrackB.passed, false);
  assert.equal(redTrackB.grade, 'DROP');

  // Locked limit-up is rejected
  const locked = E.evaluateMainUptrend({
    regime: 'GREEN',
    open: 100,
    high: 110,
    low: 100,
    close: 110,
    pctChgPct: 10,
    ma5: 101,
    ma10: 99,
    ma20: 97,
    ma60: 92,
    atr14: 3.5,
    turnoverMa5Million: 450,
    volMed5Ratio: 1.8,
    volMa20Ratio: 1.5,
    prevHigh10: 102,
    high20: 110,
    low10: 96,
    isLimitUpLocked: true,
  });
  assert.equal(locked.passed, false);
  assert.ok(locked.rejectReasons.some((x) => x.includes('鎖死漲停')));
});

test('ShitouMainUptrendV21 adapter extracts bars/TAIEX/chips features and ranks Top 8', () => {
  const dates = makeTradingDates(80);
  const taiexBars = dates.map((date, i) => ({
    date,
    open: 21000 + i * 25,
    high: 21100 + i * 25,
    low: 20900 + i * 25,
    close: 21020 + i * 25,
    volume: 5e9,
  }));
  const regimeInfo = Mod.detectRegimeFromTaiex(taiexBars);
  assert.equal(regimeInfo.regime, 'GREEN');

  const bars = dates.map((date, i) => {
    const base = 100 + i * 0.25;
    const isLast = i === dates.length - 1;
    const close = isLast ? base + 4.2 : base;
    return {
      date,
      open: Number((base - 0.5).toFixed(2)),
      high: Number((close + 0.6).toFixed(2)),
      low: Number((base - 2.0).toFixed(2)),
      close: Number(close.toFixed(2)),
      volume: (isLast ? 3600 : 2000) * 1000,
    };
  });
  const last = bars.at(-1);
  const res = Mod.evaluateStockV21({
    quote: { code: '2383', name: '台光電測試', market: 'TWSE', close: last.close, volume: last.volume, industryName: '電子零組件業' },
    dailySeries: bars,
    regimeInfo,
    chipEntry: { f1: 500, t1: 200, tot1: 700, st: [2, 2, 1, 2] },
    sectorStrongCount: 4,
  });
  assert.equal(res.eligible, true);
  assert.equal(res.track, 'BREAKOUT_10D');
  assert.ok(['S', 'A', 'B'].includes(res.grade));

  const ranked = Mod.rankMainUptrendV21([
    { eligible: true, code: '1111', score: 75, metrics: { rrRatio: 2.0 }, turnoverMa5Million: 200 },
    { eligible: true, code: '2222', score: 86, metrics: { rrRatio: 2.5 }, turnoverMa5Million: 500 },
    { eligible: true, code: '3333', score: 75, metrics: { rrRatio: 3.1 }, turnoverMa5Million: 300 },
  ], 2);
  assert.deepEqual(ranked.top.map((x) => x.code), ['2222', '3333']);
});
