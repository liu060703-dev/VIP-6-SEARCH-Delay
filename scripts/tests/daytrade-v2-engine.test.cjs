'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../../daytrade-v2-engine.js');

function makeSyntheticBars(closes, vol = 3500) {
  return closes.map((c, i) => ({
    date: `2026-10-${String(i + 1).padStart(2, '0')}`,
    open: c - 0.8,
    high: c + 2.2,
    low: c - 1.8,
    close: c,
    volume: vol * 1000,
    lots: vol,
  }));
}

test('roundTwTick aligns to exact Taiwan Stock Exchange tick sizes', () => {
  assert.equal(E.roundTwTick(9.874), 9.87);
  assert.equal(E.roundTwTick(42.13), 42.15);
  assert.equal(E.roundTwTick(88.64), 88.6);
  assert.equal(E.roundTwTick(246.3), 246.5);
  assert.equal(E.roundTwTick(712.6), 713);
  assert.equal(E.roundTwTick(1243), 1245);
});

test('calcPremarketKeyLevels & scoreDaytradeV2 match Python V2 specification', () => {
  const closes = Array.from({ length: 30 }, (_, i) => 118 + i * 0.45);
  closes[29] = 126.5;
  const bars = makeSyntheticBars(closes, 4200);
  const levels = E.calcPremarketKeyLevels(bars, { lookbackHvn: 20, atrPeriod: 5, maxRiskTwd: 3000 });
  assert.ok(levels && levels.atr_value > 0 && levels.stop_loss_pts_06atr > 0);
  assert.equal(levels.last_close, 126.5);

  const res = E.scoreDaytradeV2(
    {
      ticker: '8046',
      name: '範例個股',
      turnover_yi: 6.2,
      atr5_pct: 5.0,
      daytrade_ratio_5d_pct: 48.0,
      vol_ma5_lots: 4200,
      bb_squeeze_expanding: true,
      bullish_ma_5_10_20: true,
      bias_5ma_pct: 2.4,
      rsi5: 66.5,
      vol_ratio: 2.1,
      close_pos: 0.82,
      change_pct: 4.3,
      obv_breakout_20d: true,
      breakout_key_level: true,
      body_ratio: 0.71,
      upper_shadow_ratio: 0.14,
      trust_buy_ratio_pct: 4.1,
      trust_consecutive_buy_days: 3,
      foreign_trust_both_buy: true,
      broker_diff_3d_sum: -210,
      cmf10: 0.18,
      cmf10_rising_2d: true,
      sector_peers_up_3pct: 4,
      is_60d_high: true,
      ret_5d_pct: 8.5,
      nextday_broker_ratio_pct: 5.2,
    },
    levels
  );

  assert.equal(res.gradeChar, 'S');
  assert.ok(res.final_score >= 95);
  assert.equal(res.breakdown['1_volatility_liquidity'], 20);
  assert.equal(res.breakdown['2_trend_bb_expansion'], 20);
  assert.equal(res.breakdown['3_volume_price_tension'], 20);
  assert.equal(res.breakdown['5_chip_purity_cmf'], 20);
});

test('scoreDaytradeShortV2 enforces Hard Gate and computes short breakdown accurately', () => {
  const part1 = Array.from({ length: 45 }, (_, i) => 98 + i * 0.5);
  const part2 = Array.from({ length: 20 }, (_, i) => 121 - i * 0.65);
  const closes = [...part1, ...part2];
  closes[closes.length - 1] = 108.5;
  const bars = makeSyntheticBars(closes, 5100);
  const mkt = E.checkMarketShortRegime({
    foreignFuturesNetOi: -43500,
    marginMaintRatio: 157.8,
    marginMaint3dChg: -4.6,
    taiexBelow20ma: true,
  });
  assert.equal(mkt.position_size_multiplier, 1.0);

  const levels = E.calcShortPremarketKeyLevels(bars, { sizeMultiplier: mkt.position_size_multiplier });
  assert.ok(levels && levels.ref_stop_price_from_close > levels.last_close);

  // Hard gate: lower shadow >= 0.45 must block
  const blocked = E.scoreDaytradeShortV2(
    { ticker: '2344', name: '測試空', lower_shadow_ratio: 0.46 },
    levels,
    mkt
  );
  assert.equal(blocked.eligible, false);
  assert.equal(blocked.gradeChar, 'BLOCKED');

  // Strong short candidate -> S grade
  const res = E.scoreDaytradeShortV2(
    {
      ticker: '2344',
      name: '空方範例股',
      turnover_yi: 7.4,
      atr5_pct: 5.2,
      daytrade_ratio_5d_pct: 46.5,
      vol_ma5_lots: 5100,
      bb_squeeze_breakdown: true,
      bearish_ma_5_10_20: true,
      bias_5ma_pct: -2.3,
      rsi5: 33.0,
      vol_ratio: 2.2,
      close_pos: 0.18,
      change_pct: -4.8,
      obv_breakdown_20d: true,
      breakdown_key_level: true,
      black_body_ratio: 0.72,
      lower_shadow_ratio: 0.11,
      trust_sell_ratio_pct: 4.5,
      trust_consecutive_sell_days: 3,
      foreign_trust_both_sell: true,
      broker_diff_3d_sum: 340,
      cmf10: -0.19,
      cmf10_falling_2d: true,
      sector_peers_down_3pct: 5,
      margin_up_price_down_3d: true,
      failed_breakout_or_nextday_dump: true,
      short_margin_ratio_pct: 8.5,
      ret_5d_pct: -7.8,
      bias_20ma_pct: -5.2,
    },
    levels,
    mkt
  );
  assert.equal(res.gradeChar, 'S');
  assert.ok(res.final_score >= 90);
});


test('Day-Trade Long V3 hardPrefilterV3, scoreDaytradeV3, and intradayTriggerV3 match Python V3 spec', () => {
  const cfg = E.DEFAULT_RISK_CONFIG_V3;

  // 1. calcPositionLimitV3: 1,000,000 * 0.5% = 5,000 NTD; ATR=4.0 -> stop=2.40 -> floor(5000/2400)=2 lots
  const lim = E.calcPositionLimitV3(100, 4.0, cfg);
  assert.equal(lim.stop_pts, 2.4);
  assert.equal(lim.max_lots, 2);

  // High-priced stock with stop_pts > 5.0 -> 0 lots -> must be rejected by hardPrefilterV3
  const baseRow = {
    close: 100,
    prev_ret_pct: 4.0,
    atr: 4.5, // 4.5% >= 3.5%, stop_pts = 2.7 -> max_lots = 1
    ma5: 97.5, // bias_5ma = 2.56% < 5%
    ma20: 93.0,
    vol_5d_lots: 8000,
    total_vol: 16000,
    last_5m_vol: 1200, // tail_ratio = 7.5% <= 25%
    is_disposition: false,
    is_attention: false,
    can_daytrade: true,
    prev_high: 101.5,
    candle_body_ratio: 0.72,
    upper_shadow_pct: 0.8,
    hvn_above_price: null,
    inst_net_3d_lots: 1200,
    daytrade_ratio_pct: 32.0,
    overnight_broker_vol_pct: 4.0,
  };

  assert.equal(E.hardPrefilterV3({ ...baseRow, vol_5d_lots: 2900 }, cfg).reason, 'REJECT_LOW_LIQUIDITY');
  assert.equal(E.hardPrefilterV3({ ...baseRow, atr: 3.0 }, cfg).reason, 'REJECT_LOW_ATR_PCT');
  assert.equal(E.hardPrefilterV3({ ...baseRow, close: 600, atr: 24.0, ma5: 590 }, cfg).reason, 'REJECT_ZERO_LOT_LIMIT');
  assert.equal(E.hardPrefilterV3({ ...baseRow, prev_ret_pct: 9.8 }, cfg).reason, 'REJECT_RET_OUT_OF_RANGE');
  assert.equal(E.hardPrefilterV3({ ...baseRow, ma5: 94.0 }, cfg).reason, 'REJECT_OVEREXTENDED_5MA');
  assert.equal(E.hardPrefilterV3({ ...baseRow, last_5m_vol: 5000 }, cfg).reason, 'REJECT_TAIL_VOLUME_DISTORTION');

  // Ideal S-grade candidate (100 points)
  const perfect = E.scoreDaytradeV3(baseRow, cfg);
  assert.equal(perfect.eligible, true);
  assert.equal(perfect.grade, 'S');
  assert.equal(perfect.score, 100.0);
  assert.equal(perfect.max_lots, 1);
  assert.equal(perfect.atr_stop_pts, 2.7);
  assert.equal(perfect.ref_stop_price, 97.3);
  assert.deepEqual(perfect.breakdown, {
    波動流動: 20,
    趨勢擴張: 20,
    量價張力: 20,
    突破真空: 20,
    籌碼純度: 20,
  });

  // Rebalance day penalty (-10) & overnight broker penalty (-12)
  const penalized = E.scoreDaytradeV3(
    { ...baseRow, overnight_broker_vol_pct: 14.0 },
    { ...cfg, is_rebalance_day: true }
  );
  assert.equal(penalized.score, 78.0);
  assert.equal(penalized.grade, 'A');

  // Intraday trigger V3
  assert.equal(
    E.intradayTriggerV3({
      prev_close: 100, open_price: 99.5, curr_price: 100.2, vwap: 99.8,
      first_5m_high: 100.0, first_5m_low: 99.2, atr: 4.0, sector_strong_count: 3, cfg,
    }).action,
    'ABORT'
  );
  const entry = E.intradayTriggerV3({
    prev_close: 100, open_price: 101.2, curr_price: 102.5, vwap: 101.8,
    first_5m_high: 102.0, first_5m_low: 100.9, atr: 4.0, sector_strong_count: 3, cfg,
  });
  assert.equal(entry.action, 'ENTRY_LONG');
  assert.equal(entry.dynamic_stop, 101.49); // max(100.9, 101.8*0.997=101.4946, 102.5-2.4=100.1)
});


test('Day-Trade V4 unified watchlist, DailyRiskState, N-pullback entry, and position manager match Python V4 spec', () => {
  const cfg = E.DEFAULT_V4_CONFIG;

  const baseRow = {
    close: 120.0,
    prev_ret_pct: 3.2,
    atr: 5.4, // 4.5% in [3.5, 8.0]
    ma5: 117.0,
    ma20: 112.0,
    vol_5d_lots: 9000,
    total_vol: 18000,
    last_5m_vol: 1000, // tail 5.5% <= 25%, regular/vol_5d = 1.89 >= 1.2
    is_disposition: false,
    is_attention: false,
    can_daytrade: true,
    hvn_above: 127.0, // > 1.8R net
    inst_net_3d_lots: 1500,
    candle_body_ratio: 0.7,
    upper_shadow_ratio: 0.1,
  };

  assert.equal(E.buildUnifiedWatchlistV4({ ...baseRow, close: 28 }, false).reason, 'REJECT_PRICE_BAND');
  assert.equal(E.buildUnifiedWatchlistV4({ ...baseRow, close: 350 }, false).reason, 'REJECT_PRICE_BAND');
  assert.equal(E.buildUnifiedWatchlistV4({ ...baseRow, vol_5d_lots: 4500 }, false).reason, 'REJECT_LOW_LIQUIDITY');
  assert.equal(E.buildUnifiedWatchlistV4({ ...baseRow, atr: 3.0 }, false).reason, 'REJECT_ATR_BAND');
  assert.equal(E.buildUnifiedWatchlistV4({ ...baseRow, total_vol: 10000, last_5m_vol: 0 }, false).reason, 'REJECT_NO_HEAT');
  assert.equal(E.buildUnifiedWatchlistV4(baseRow, false).passed, true);

  const scored = E.scoreDaytradeLongV4(baseRow, cfg, false);
  assert.equal(scored.eligible, true);
  assert.equal(scored.grade, 'S');
  assert.ok(scored.net_rr >= 1.8);
  assert.ok(scored.max_lots >= 1);

  // DailyRiskState lock on 2 consecutive losses
  const st = E.createDailyRiskStateV4();
  st.recordTrade(-2000, cfg);
  assert.equal(st.is_locked, false);
  st.recordTrade(-1500, cfg);
  assert.equal(st.is_locked, true);

  // evaluateIntradayNPullbackV4
  const freshState = E.createDailyRiskStateV4();
  assert.equal(
    E.evaluateIntradayNPullbackV4({ hhmm: 910, txf_price: 23100, txf_vwap: 23000, stock: {}, state: freshState, cfg }).action,
    'WAIT'
  );
  const entry = E.evaluateIntradayNPullbackV4({
    hhmm: 935,
    txf_price: 23100,
    txf_vwap: 23000, // +0.43% -> LONG_ONLY
    stock: {
      price: 102.0,
      open: 100.8,
      prev_close: 99.0, // +3.03%
      txf_ret_pct: 0.4, // RS = +2.63% >= 1.5%
      sector_ret_pct: 1.2,
      vwap: 100.9,
      day_high: 106.5,
      pullback_low: 101.0, // near VWAP [100.6, 101.7]
      prev_5m_open: 101.2,
      curr_5m_vol: 600,
      avg_5m_vol: 400,
      hvn_above: 106.5,
    },
    state: freshState,
    cfg,
  });
  assert.equal(entry.action, 'ENTRY_LONG');
  assert.ok(entry.net_rr >= 1.8);
  assert.ok(entry.lots >= 1);

  // managePositionV4
  assert.equal(
    E.managePositionV4({
      hhmm: 1230, side: 'LONG', curr_price: 103, ma10_5m: 102.5,
      pos: { entry: 102, stop: 100.6, target_1_half: 104.1, breakeven_stop: 102.41, partial_taken: false },
    }).action,
    'EXIT_ALL'
  );
  assert.equal(
    E.managePositionV4({
      hhmm: 1030, side: 'LONG', curr_price: 104.5, ma10_5m: 103.5,
      pos: { entry: 102, stop: 100.6, target_1_half: 104.1, breakeven_stop: 102.41, partial_taken: false },
    }).action,
    'TAKE_HALF_AND_BREAKEVEN'
  );
});

test('Day-Trade Long V5 enforces common pool hard gates and classifies L1 breakout & L2 pullback models', () => {
  const mkDates = (cnt) => {
    const out = [];
    const d = new Date('2026-01-01T00:00:00Z');
    while (out.length < cnt) {
      if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.push(d.toISOString().slice(0, 10));
      d.setUTCDate(d.getUTCDate() + 1);
    }
    return out;
  };
  const dates = mkDates(40);

  // L1: Strong breakout continuation (+5%, closePos >= 0.70, volMed5Ratio >= 1.5x, instNetBuy > 0, sector >= 2)
  const l1Bars = dates.map((date, i) => {
    const base = 100 + i * 0.25;
    const isLast = i === dates.length - 1;
    const close = isLast ? base * 1.05 : base;
    return {
      date,
      open: Number((base * 0.99).toFixed(2)),
      high: Number((isLast ? close * 1.008 : base * 1.025).toFixed(2)),
      low: Number((base * 0.975).toFixed(2)),
      close: Number(close.toFixed(2)),
      volume: (isLast ? 8000 : 3500) * 1000,
    };
  });
  const l1Res = E.evaluateDaytradeLongV5({
    quote: { code: '2383', name: 'L1突破測試', market: 'TWSE', close: l1Bars.at(-1).close, volume: l1Bars.at(-1).volume, tradeValue: 9e8, industryName: '電子零組件業' },
    dailySeries: l1Bars,
    chipEntry: { f1: 1200, t1: 500, tot1: 1700, st: [2, 2, 0, 2] },
    capitalEntry: { paidInCapitalNtd: 2_000_000_000 }, // 20萬張流通股 -> 8000張 = 4% 週轉率 >= 3%
    turnoverRank: 25,
    sectorStrongCount: 3,
  });
  assert.equal(l1Res.eligible, true);
  assert.equal(l1Res.model, 'L1');
  assert.ok(['S', 'A', 'B'].includes(l1Res.gradeChar));

  // Common pool rejects low price (<20) and low turnover rate (<3%)
  const lowPrice = E.evaluateDaytradeLongV5({
    quote: { code: '2383', name: '低價測試', market: 'TWSE', close: 18.5, volume: 8000 * 1000, tradeValue: 6e8 },
    dailySeries: l1Bars,
    turnoverRank: 20,
    sectorStrongCount: 3,
  });
  assert.equal(lowPrice.eligible, false);

  const lowTurnoverRate = E.evaluateDaytradeLongV5({
    quote: { code: '2383', name: '低週轉測試', market: 'TWSE', close: l1Bars.at(-1).close, volume: l1Bars.at(-1).volume, tradeValue: 9e8 },
    dailySeries: l1Bars,
    chipEntry: { f1: 1200, t1: 500, tot1: 1700 },
    capitalEntry: { paidInCapitalNtd: 50_000_000_000 }, // 500萬張 -> 0.16% < 3%
    turnoverRank: 25,
    sectorStrongCount: 3,
  });
  assert.equal(lowTurnoverRate.eligible, false);

  // L2: Recent 5d surge >= 5% red bar + today volume shrinks <= 0.75x + flat [-2%,+2%] + closePos >= 0.55 + holds MA5
  const l2Bars = dates.map((date, i) => {
    const base = i < dates.length - 3 ? 100 + i * 0.2 : i === dates.length - 3 ? 114.5 : i === dates.length - 2 ? 115.0 : 115.6;
    const isSurge = i === dates.length - 3;
    const isLast = i === dates.length - 1;
    return {
      date,
      open: Number((isSurge ? 108.5 : base * 0.99).toFixed(2)),
      high: Number((isSurge ? 115.0 : base * 1.015).toFixed(2)),
      low: Number((isSurge ? 108.0 : base * 0.975).toFixed(2)),
      close: Number(base.toFixed(2)),
      volume: (isSurge ? 12000 : isLast ? 4500 : 7500) * 1000,
    };
  });
  const l2Res = E.evaluateDaytradeLongV5({
    quote: { code: '3017', name: 'L2回測測試', market: 'TWSE', close: l2Bars.at(-1).close, volume: l2Bars.at(-1).volume, tradeValue: 5.2e8, industryName: '電腦及週邊設備業' },
    dailySeries: l2Bars,
    chipEntry: { f1: 200, t1: 100, tot1: 300, st: [1, 1, 0, 1] },
    capitalEntry: { paidInCapitalNtd: 1_200_000_000 }, // 12萬張 -> 4500張 = 3.75% >= 3%
    turnoverRank: 55,
    sectorStrongCount: 2,
  });
  assert.equal(l2Res.eligible, true);
  assert.equal(l2Res.model, 'L2');
});

test('convergeDaytradeCoreV5 filters HVN space < 2x stop, prioritizes cluster resonance & key-level proximity, and caps to core 3', () => {
  const mkItem = (code, industry, pct, score, stopPts, spacePct, keyDist) => ({
    code,
    industry,
    close: 100,
    pct,
    evalResult: {
      final_score: score,
      tags: ['L1・強勢突破續航'],
      premarket_key_levels: {
        '1_prev_high': 100 + keyDist,
        '3_stop_loss_pts_06atr': stopPts,
        overhead_space_pct: spacePct,
      },
      metricsV5: { keyLevelDistPct: keyDist },
    },
  });

  const pool = [
    // Lone wolf with highest raw score (95) -> should lose to cluster resonance (>=2 in same industry)
    mkItem('1111', '水泥工業', 6.5, 95, 1.5, 5.0, 0.2),
    // HVN space < 2x stop (space 2.0% / stop 1.5% = 1.33x < 2.0x) -> must be rejected
    mkItem('2222', '半導體業', 7.0, 92, 1.5, 2.0, 0.1),
    // Cluster (電子零組件業, 2 stocks passing HVN>=2x): 3333 leader (+5.5%) > 4444 follower (+3.2%)
    mkItem('4444', '電子零組件業', 3.2, 82, 1.5, 4.5, 0.4),
    mkItem('3333', '電子零組件業', 5.5, 80, 1.5, null, 0.3), // Blue-sky vacuum passes >=2x
    // Another lone wolf with wider distance to key level
    mkItem('5555', '鋼鐵工業', 4.0, 88, 1.5, 4.0, 1.8),
  ];

  const conv = E.convergeDaytradeCoreV5(pool, 'long', 3);
  assert.equal(conv.rrRejected.length, 1);
  assert.equal(conv.rrRejected[0].item.code, '2222');
  assert.equal(conv.core.length, 3);
  // Cluster leader 3333 first, cluster #2 4444 second, closest lone wolf 1111 third!
  assert.deepEqual(
    conv.core.map((x) => x.code),
    ['3333', '4444', '1111']
  );
  assert.ok(conv.core[0].evalResult.tags.some((t) => t.includes('族群共振(2檔入榜)')));
});

test('Day-Trade Short V5 excludes limit-down & short-suspended stocks and classifies S1 lightning-rod/overheat & S2 breakdown models', () => {
  const mkDates = (cnt) => {
    const out = [];
    const d = new Date('2026-01-01T00:00:00Z');
    while (out.length < cnt) {
      if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.push(d.toISOString().slice(0, 10));
      d.setUTCDate(d.getUTCDate() + 1);
    }
    return out;
  };
  const dates = mkDates(40);

  // S1: Overheat surge (>=2.2 ATR or >=20% 5d), lightning-rod upper shadow (closePos <= 0.45, upperShadow > body), vol >= 2.5x, inst dump
  const s1Bars = dates.map((date, i) => {
    const base = i < dates.length - 6 ? 100 : i < dates.length - 1 ? 100 + (i - (dates.length - 6)) * 5.0 : 124;
    const isLast = i === dates.length - 1;
    return {
      date,
      open: Number((isLast ? 123.5 : base * 0.99).toFixed(2)),
      high: Number((isLast ? 132.0 : base * 1.025).toFixed(2)),
      low: Number((isLast ? 122.0 : base * 0.975).toFixed(2)),
      close: Number(base.toFixed(2)),
      volume: (isLast ? 14000 : 4000) * 1000,
    };
  });
  const s1Res = E.evaluateDaytradeShortV5({
    quote: { code: '2383', name: 'S1避雷針測試', market: 'TWSE', close: s1Bars.at(-1).close, volume: s1Bars.at(-1).volume, tradeValue: 1.7e9, industryName: '電子零組件業' },
    dailySeries: s1Bars,
    chipEntry: { f1: -1200, t1: -400, tot1: -1600, st: [-2, -2, 0, -2] },
    capitalEntry: { paidInCapitalNtd: 3_000_000_000 }, // 30萬張 -> 14000張 = 4.67% >= 3%
    turnoverRank: 15,
    marginChgPct: 6.5,
  });
  assert.equal(s1Res.eligible, true);
  assert.equal(s1Res.model, 'S1');

  // Short-suspended stock must be rejected
  const suspRes = E.evaluateDaytradeShortV5({
    quote: { code: '2383', name: '停券測試', market: 'TWSE', close: s1Bars.at(-1).close, volume: s1Bars.at(-1).volume, tradeValue: 1.7e9 },
    dailySeries: s1Bars,
    capitalEntry: { paidInCapitalNtd: 3_000_000_000 },
    isShortSuspended: true,
  });
  assert.equal(suspRes.eligible, false);
  assert.match(suspRes.rejectReason, /停券/);

  // S2: Breaks below MA20 & prevLow10 with -5.5% long black bar (closePos <= 0.30), vol >= 1.4x, OBV weak, inst sell, sectorWeak >= 2
  const s2Bars = dates.map((date, i) => {
    const base = i < dates.length - 1 ? 105 : 99.2;
    const isLast = i === dates.length - 1;
    return {
      date,
      open: Number((isLast ? 104.8 : base * 1.01).toFixed(2)),
      high: Number((isLast ? 105.0 : base * 1.028).toFixed(2)),
      low: Number((isLast ? 98.5 : base * 0.975).toFixed(2)),
      close: Number(base.toFixed(2)),
      volume: (isLast ? 9000 : 4000) * 1000,
    };
  });
  const s2Res = E.evaluateDaytradeShortV5({
    quote: { code: '3017', name: 'S2破線轉空測試', market: 'TWSE', close: s2Bars.at(-1).close, volume: s2Bars.at(-1).volume, tradeValue: 9e8, industryName: '電腦及週邊設備業' },
    dailySeries: s2Bars,
    chipEntry: { f1: -1500, t1: -500, tot1: -2000, st: [-3, -2, 0, -3] },
    capitalEntry: { paidInCapitalNtd: 2_000_000_000 }, // 20萬張 -> 9000張 = 4.5% >= 3%
    turnoverRank: 30,
    sectorWeakCount: 4,
  });
  assert.equal(s2Res.eligible, true);
  assert.equal(s2Res.model, 'S2');
  assert.equal(s2Res.metricsV5.brokeMa20FirstBar, true);
});
