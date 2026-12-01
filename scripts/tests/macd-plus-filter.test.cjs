'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const MacdPlus = require('../../macd-plus-filter-v1.js');

function makeTradingDates(count, startDate = '2026-01-01') {
  const out = [];
  const d = new Date(`${startDate}T00:00:00Z`);
  while (out.length < count) {
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) {
      out.push(d.toISOString().slice(0, 10));
    }
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

// Construct a deterministic price series that declines gently and then turns up cleanly
// so MACD(12,26,9) crosses strictly from prev.osc <= 0 to latest.osc > 0 on the final bar.
function makeFreshGoldenCrossBars(dates, { lastLots = 4000, prevLots = 2200 } = {}) {
  const n = dates.length;
  const closes = [];
  for (let i = 0; i < n; i++) {
    if (i < n - 18) {
      closes.push(100 - i * 0.12);
    } else if (i < n - 3) {
      closes.push(closes[i - 1] - 0.35);
    } else if (i === n - 3) {
      closes.push(closes[i - 1] + 0.4);
    } else if (i === n - 2) {
      closes.push(closes[i - 1] + 0.6);
    } else {
      closes.push(closes[i - 1] + 6.5);
    }
  }
  // Tune final close slightly if needed so prev.osc <= 0 and latest.osc > 0 strictly
  const macdCheck = MacdPlus.computeMacd12269(closes.slice(-100));
  if (!macdCheck || !(macdCheck.prev.osc <= 0 && macdCheck.latest.osc > 0)) {
    throw new Error(`Test fixture failed to produce fresh cross: prev=${macdCheck?.prev?.osc}, latest=${macdCheck?.latest?.osc}`);
  }
  return dates.map((date, i) => ({
    date,
    open: Number((closes[i] * 0.99).toFixed(2)),
    high: Number((closes[i] * 1.01).toFixed(2)),
    low: Number((closes[i] * 0.985).toFixed(2)),
    close: Number(closes[i].toFixed(2)),
    volume: (i === n - 1 ? lastLots : prevLots) * 1000,
  }));
}

test('強化 MACD+ accepts valid fresh golden cross, volume 2000..10000 lots inclusive, capital < 50億, and exact weights 35/25/25/15', () => {
  const dates = makeTradingDates(110);
  const bars = makeFreshGoldenCrossBars(dates, { lastLots: 2000, prevLots: 1500 });
  const last = bars.at(-1);
  const resMin = MacdPlus.evaluateMacdPlus({
    quote: { code: '4909', name: '新復興', market: 'TPEx', close: last.close, volume: 2000 * 1000, industryCode: '27', industryName: '通信網路業' },
    capital: { paidInCapitalNtd: 934_000_000, listingDate: '2003-01-02' },
    dailySeries: bars,
    marketCalendarDates: dates,
  });
  assert.equal(resMin.eligible, true);
  assert.equal(resMin.lots, 2000);
  assert.equal(resMin.barsUsed, 100);
  assert.equal(resMin.paidInCapitalYi, 9.34);
  assert.equal(resMin.macd.prevOsc <= 0 && resMin.macd.osc > 0, true);
  const expectedTotal = Math.round(
    (resMin.scores.macd * 0.35 +
      resMin.scores.ma20 * 0.25 +
      resMin.scores.volume * 0.25 +
      resMin.scores.breakoutRisk * 0.15) *
      10
  ) / 10;
  assert.equal(resMin.totalScore, expectedTotal);

  // Upper inclusive volume boundary: 10,000 lots
  const barsMax = makeFreshGoldenCrossBars(dates, { lastLots: 10000, prevLots: 5000 });
  const resMax = MacdPlus.evaluateMacdPlus({
    quote: { code: '1560', name: '中砂', market: 'TWSE', close: barsMax.at(-1).close, volume: 10000 * 1000, industryCode: '05', industryName: '電機機械' },
    capital: { paidInCapitalNtd: 4_999_999_999, listingDate: '2005-01-01' },
    dailySeries: barsMax,
    marketCalendarDates: dates,
  });
  assert.equal(resMax.eligible, true);
  assert.equal(resMax.lots, 10000);
});

test('強化 MACD+ enforces strict exclusions: capital >= 50億 or 0, volume outside [2000, 10000], excluded industries, missing recent market date', () => {
  const dates = makeTradingDates(110);
  const bars = makeFreshGoldenCrossBars(dates, { lastLots: 4000, prevLots: 2500 });
  const baseQuote = { code: '2383', name: '測試電子', market: 'TWSE', close: bars.at(-1).close, volume: 4000 * 1000, industryCode: '28', industryName: '電子零組件業' };

  // Capital exactly 50億 must be rejected (< 50億)
  const cap50 = MacdPlus.evaluateMacdPlus({
    quote: baseQuote,
    capital: { paidInCapitalNtd: 5_000_000_000, listingDate: '2010-01-01' },
    dailySeries: bars,
    marketCalendarDates: dates,
  });
  assert.equal(cap50.eligible, false);
  assert.equal(cap50.rejectReason, 'CAPITAL_OVER_LIMIT');

  // Capital 0 / missing must fail-closed
  const cap0 = MacdPlus.evaluateMacdPlus({
    quote: baseQuote,
    capital: { paidInCapitalNtd: 0, listingDate: '2010-01-01' },
    dailySeries: bars,
    marketCalendarDates: dates,
  });
  assert.equal(cap0.eligible, false);
  assert.equal(cap0.rejectReason, 'CAPITAL_UNAVAILABLE');

  // Volume 1999 lots & 10001 lots rejected
  assert.equal(
    MacdPlus.evaluateMacdPlus({
      quote: { ...baseQuote, volume: 1999 * 1000 },
      capital: { paidInCapitalNtd: 1_000_000_000 },
      dailySeries: bars,
      marketCalendarDates: dates,
    }).rejectReason,
    'VOLUME_OUT_OF_RANGE'
  );
  assert.equal(
    MacdPlus.evaluateMacdPlus({
      quote: { ...baseQuote, volume: 10001 * 1000 },
      capital: { paidInCapitalNtd: 1_000_000_000 },
      dailySeries: bars,
      marketCalendarDates: dates,
    }).rejectReason,
    'VOLUME_OUT_OF_RANGE'
  );

  // Biotech / Finance / Construction are NOW ALLOWED (only fullDelivery & ETF excluded!)
  for (const [indCode, indName] of [['22', '生技醫療'], ['17', '金融保險'], ['14', '建材營造']]) {
    const r = MacdPlus.evaluateMacdPlus({
      quote: { ...baseQuote, industryCode: indCode, industryName: indName },
      capital: { paidInCapitalNtd: 1_000_000_000 },
      dailySeries: bars,
      marketCalendarDates: dates,
    });
    assert.equal(r.eligible, true);
  }

  // Full delivery & ETF must be excluded
  const fullDel = MacdPlus.evaluateMacdPlus({
    quote: { ...baseQuote, fullDelivery: true },
    capital: { paidInCapitalNtd: 1_000_000_000 },
    dailySeries: bars,
    marketCalendarDates: dates,
  });
  assert.equal(fullDel.eligible, false);
  assert.equal(fullDel.rejectReason, 'FULL_DELIVERY');

  const etfByCode = MacdPlus.evaluateMacdPlus({
    quote: { ...baseQuote, code: '0050', name: '元大台灣50' },
    capital: { paidInCapitalNtd: 1_000_000_000 },
    dailySeries: bars,
    marketCalendarDates: dates,
  });
  assert.equal(etfByCode.eligible, false);
  assert.equal(etfByCode.rejectReason, 'ETF_EXCLUDED');

  const etfByName = MacdPlus.evaluateMacdPlus({
    quote: { ...baseQuote, name: '測試高股息ETF' },
    capital: { paidInCapitalNtd: 1_000_000_000 },
    dailySeries: bars,
    marketCalendarDates: dates,
  });
  assert.equal(etfByName.eligible, false);
  assert.equal(etfByName.rejectReason, 'ETF_EXCLUDED');

  // Missing penultimate market session (no forward-fill allowed!)
  const missingPrev = bars.filter((_, i) => i !== bars.length - 2);
  const rGap = MacdPlus.evaluateMacdPlus({
    quote: baseQuote,
    capital: { paidInCapitalNtd: 1_000_000_000 },
    dailySeries: missingPrev,
    marketCalendarDates: dates,
  });
  assert.equal(rGap.eligible, false);
  assert.equal(rGap.rejectReason, 'MISSING_RECENT_MARKET_SESSION');
});

test('強化 MACD+ allows newly listed stocks with >= 50 complete verified bars and scores volume 0 when prior 5-day avg volume is insufficient', () => {
  const fullCal = makeTradingDates(110);
  const ipoDates = fullCal.slice(-55);
  const ipoBars = makeFreshGoldenCrossBars(ipoDates, { lastLots: 3000, prevLots: 1800 });
  // Make one of the prior 5 trading days have 0 volume to trigger insufficient prior-5-day volume -> 0 score
  ipoBars[ipoBars.length - 3].volume = 0;

  const res = MacdPlus.evaluateMacdPlus({
    quote: { code: '7799', name: '新掛牌測試', market: 'TPEx', close: ipoBars.at(-1).close, volume: 3000 * 1000, industryCode: '24', industryName: '半導體業' },
    capital: { paidInCapitalNtd: 600_000_000, listingDate: ipoDates[0] },
    dailySeries: ipoBars,
    marketCalendarDates: fullCal,
  });
  assert.equal(res.eligible, true);
  assert.equal(res.isNewListingEligible, true);
  assert.equal(res.barsUsed, 55);
  assert.equal(res.insufficientPrev5Vol, true);
  assert.equal(res.scores.volume, 0);

  // Same 55 bars for an OLD stock (listed earlier) must be rejected (< 100 bars)
  const oldStock = MacdPlus.evaluateMacdPlus({
    quote: { code: '7798', name: '舊股缺資料', market: 'TPEx', close: ipoBars.at(-1).close, volume: 3000 * 1000, industryCode: '24', industryName: '半導體業' },
    capital: { paidInCapitalNtd: 600_000_000, listingDate: fullCal[0] },
    dailySeries: ipoBars,
    marketCalendarDates: fullCal,
  });
  assert.equal(oldStock.eligible, false);
  assert.equal(oldStock.rejectReason, 'INSUFFICIENT_BARS');
});

test('MACD+ v2 (strategy_macd_plus.py) widens volume to 1,000~25,000 lots, capital to <= 80億, warns on missing capital, and excludes finance/construction/biotech', () => {
  const dates = makeTradingDates(100);
  const bars = makeFreshGoldenCrossBars(dates, { lastLots: 1200, prevLots: 800 });
  const last = bars.at(-1);

  // 1,200 lots + 75億 capital passes v2
  const okRes = MacdPlus.evaluateMacdPlusV2({
    quote: { code: '2383', name: '台光電測試', market: 'TWSE', close: last.close, volume: 1200 * 1000, industryName: '電子零組件業' },
    capital: { paidInCapitalNtd: 7_500_000_000 },
    dailySeries: bars,
    chipEntry: { f1: 300, t1: 120, tot1: 420 },
    regime: { regime: 'GREEN', label: '🟢 綠燈', risk_per_trade: 0.01 },
  });
  assert.equal(okRes.eligible, true);
  assert.equal(okRes.sub_track, 'MACD_FRESH_CROSS_3D');
  assert.equal(okRes.paidInCapitalYi, 75);
  assert.ok(okRes.totalScore >= 60);
  assert.ok(['S', 'A', 'B'].includes(okRes.grade));

  // Missing capital is warned, not hard-rejected
  const missingCap = MacdPlus.evaluateMacdPlusV2({
    quote: { code: '3017', name: '缺股本測試', market: 'TWSE', close: last.close, volume: 3000 * 1000, industryName: '電腦及週邊設備業' },
    capital: null,
    dailySeries: makeFreshGoldenCrossBars(dates, { lastLots: 3000, prevLots: 1500 }),
    chipEntry: { f1: 200, t1: 80, tot1: 280 },
    regime: { regime: 'GREEN', label: '🟢 綠燈', risk_per_trade: 0.01 },
  });
  assert.equal(missingCap.eligible, true);
  assert.equal(missingCap.paidInCapitalYi, null);
  assert.ok(missingCap.notes.some((n) => n.includes('股本缺值')));

  // Capital > 80億 rejected
  const overCap = MacdPlus.checkPreFilterV2(
    { code: '2330', name: '權值測試', close: 100, volume: 3000 * 1000, industryName: '半導體業' },
    { paidInCapitalNtd: 8_100_000_000 }
  );
  assert.equal(overCap.pass, false);

  // Excluded sectors (金融/營建/生技) rejected in v2
  for (const ind of ['金融保險', '建材營造', '生技醫療']) {
    const r = MacdPlus.checkPreFilterV2(
      { code: '2881', name: '排除產業', close: 50, volume: 3000 * 1000, industryName: ind },
      { paidInCapitalNtd: 3_000_000_000 }
    );
    assert.equal(r.pass, false);
  }

  // Volume 18,000 lots allowed in v2 (<= 25,000 lots) instead of rejected
  const hiVolBars = makeFreshGoldenCrossBars(dates, { lastLots: 18000, prevLots: 9000 });
  const hiVolRes = MacdPlus.evaluateMacdPlusV2({
    quote: { code: '2345', name: '高量測試', market: 'TWSE', close: hiVolBars.at(-1).close, volume: 18000 * 1000, industryName: '通信網路業' },
    capital: { paidInCapitalNtd: 3_500_000_000 },
    dailySeries: hiVolBars,
    chipEntry: { f1: 500, t1: 200, tot1: 700 },
    regime: { regime: 'GREEN', label: '🟢 綠燈', risk_per_trade: 0.01 },
  });
  assert.equal(hiVolRes.eligible, true);
  assert.equal(hiVolRes.lots, 18000);
});

test('MACD+ v2 detects above-zero second red-bar expansion (MACD_SECOND_EXPAND) and ranks Top 8 by score desc', () => {
  const dates = makeTradingDates(100);
  const closes = [];
  for (let i = 0; i < dates.length; i++) {
    if (i < 65) closes.push(50);
    else if (i < 96) closes.push(closes[i - 1] + 0.25); // strong uptrend -> dif > 0, dea > 0
    else if (i < 99) closes.push(closes[i - 1] + 0.1); // mild pause -> osc contracts while staying > 0
    else closes.push(closes[i - 1] + 1.2); // re-expansion -> osc[t] > osc[t-1] && osc[t-1] <= osc[t-2]
  }
  const bars = dates.map((date, i) => ({
    date,
    open: Number((closes[i] * 0.985).toFixed(2)),
    high: Number((closes[i] * 1.02).toFixed(2)),
    low: Number((closes[i] * 0.98).toFixed(2)),
    close: Number(closes[i].toFixed(2)),
    volume: (i === dates.length - 1 ? 4500 : 2500) * 1000,
  }));
  const res = MacdPlus.evaluateMacdPlusV2({
    quote: { code: '6187', name: '二次翻紅測試', market: 'TPEx', close: bars.at(-1).close, volume: 4500 * 1000, industryName: '半導體業' },
    capital: { paidInCapitalNtd: 1_500_000_000 },
    dailySeries: bars,
    chipEntry: { f1: 400, t1: 150, tot1: 550 },
    regime: { regime: 'GREEN', label: '🟢 綠燈', risk_per_trade: 0.01 },
  });
  assert.equal(res.eligible, true);
  assert.equal(res.sub_track, 'MACD_SECOND_EXPAND');

  const ranked = MacdPlus.rankMacdPlusV2([
    { eligible: true, code: '1111', totalScore: 72, rr_ratio: 1.5 },
    { eligible: true, code: '2222', totalScore: 84, rr_ratio: 2.1 },
    { eligible: true, code: '3333', totalScore: 72, rr_ratio: 2.4 },
  ], 2);
  assert.deepEqual(
    ranked.top.map((x) => x.code),
    ['2222', '3333']
  );
});
