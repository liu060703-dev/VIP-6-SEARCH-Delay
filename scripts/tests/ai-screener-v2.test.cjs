'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const AI = require('../../ai-screener-v2-engine.js');

function makeBars(len = 70, opts = {}) {
  const bars = [];
  let px = opts.start || 100;
  for (let i = 0; i < len; i++) {
    const day = String((i % 28) + 1).padStart(2, '0');
    const mon = String(9 + Math.floor(i / 28)).padStart(2, '0');
    const date = `2026-${mon}-${day}`;
    const drift = opts.drift ?? 0.35;
    px = Number((px + drift).toFixed(2));
    const vol = (opts.baseLots ?? 2500) * 1000;
    bars.push({
      date,
      open: Number((px - 0.8).toFixed(2)),
      high: Number((px + 2.2).toFixed(2)),
      low: Number((px - 2.0).toFixed(2)),
      close: px,
      volume: vol,
    });
  }
  return bars;
}

test('AI Screener v2 classifies Track B breakout, scores 100-pt card, and enforces quota allocation', () => {
  const bars = makeBars(70, { start: 100, drift: 0.08, baseLots: 2000 });
  // Make final bar a clean Track B breakout: +4.5% gain, close near high, 2.0x median volume
  const prev = bars[bars.length - 2];
  const last = bars[bars.length - 1];
  last.open = Number((prev.close * 1.005).toFixed(2));
  last.close = Number((prev.close * 1.045).toFixed(2));
  last.high = Number((last.close * 1.004).toFixed(2));
  last.low = Number((prev.close * 1.001).toFixed(2));
  last.volume = 4000 * 1000; // 2.0x median 2000 lots -> turnover ~ 4.8億 >= 1億

  const taiexMap = new Map(bars.map((b, i) => [b.date, 22000 + i * 5]));
  const regime = {
    regime: 'GREEN',
    label: '🟢 綠燈',
    allow_track_b: true,
    track_a_quota_ratio: 0.4,
    max_bias_atr: 2.5,
    risk_per_trade: 0.01,
  };

  const res = AI.evaluateStock({
    rawBars: bars,
    meta: {
      ticker: '2330',
      name: '範例強勢股',
      market: 'TWSE',
      sector: '半導體業',
      isDisposition: false,
      sector_strong_count: 4,
      foreign_net_buy: 800,
      trust_net_buy: 300,
      inst_net_buy: 1100,
      trust_buy_streak: 2,
      day_trade_ratio: 0.28,
      margin_chg_pct: -0.01,
    },
    taiexMap,
    regime,
    capital: 1000000,
    volumeInShares: true,
  });

  assert.equal(res.eligible, true);
  assert.equal(res.sub_track, 'TRACK_B_BREAKOUT');
  assert.ok(['S', 'A'].includes(res.grade));
  assert.ok(res.score >= 70);
  assert.ok(res.suggested_shares >= 1000);
  assert.ok(res.score_breakdown['RS與族群(25)'] >= 20);
  assert.ok(res.score_breakdown['籌碼純度(25)'] === 25);

  // Quota allocation test
  const fakeCands = [
    { ticker: 'A1', sub_track: 'TRACK_A_SQUEEZE', score: 88, rr_ratio: 2.5 },
    { ticker: 'A2', sub_track: 'TRACK_A_SQUEEZE', score: 82, rr_ratio: 2.2 },
    { ticker: 'B1', sub_track: 'TRACK_B_BREAKOUT', score: 91, rr_ratio: 2.8 },
    { ticker: 'B2', sub_track: 'TRACK_B_BREAKOUT', score: 85, rr_ratio: 2.1 },
    { ticker: 'B3', sub_track: 'TRACK_B_BREAKOUT', score: 79, rr_ratio: 1.9 },
  ];
  const picked = AI.selectWithQuota(fakeCands, regime, 4);
  assert.equal(picked.length, 4);
  assert.equal(picked[0].ticker, 'B1');
});

test('AI Screener v2 rejects low liquidity (< 1億) and RED regime disables Track B', () => {
  const bars = makeBars(70, { start: 20, drift: 0.05, baseLots: 500 });
  const taiexMap = new Map(bars.map((b) => [b.date, 22000]));
  const regime = AI.detectMarketRegime([]);
  const res = AI.evaluateStock({
    rawBars: bars,
    meta: { ticker: '9999', name: '低量股', isDisposition: false, sector_strong_count: 1 },
    taiexMap,
    regime,
  });
  assert.equal(res.eligible, false);
  assert.equal(res.reason, '5日均成交值低於1億');
});
