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
