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
