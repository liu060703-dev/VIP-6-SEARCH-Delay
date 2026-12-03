'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Engine = require('../../realtime-signal-engine-v1.js');

const BASE_PRE = {
  N_HIGH: 105.0,
  KEY_LOW: 98.0,
  HVN_SUPPORT: 100.0,
  HVN_RESIST: 112.0,
  ATR14: 4.0,
  VOL_5D: 2000,
  BB_UPPER: 110.0,
  BB_MID: 101.0,
  MA5: 102.5,
};

const BASE_RT = {
  price: 106.0,
  prev_close: 102.0,
  est_vwap: 104.5,
  est_vol: 3500,
  outer_ratio: 0.65,
  intraday_high: 106.5,
  ask1: 106.0,
  bid1: 105.5,
};

const BASE_BAR5M = {
  close: 106.0,
  is_red: true,
  vol: 260,
  avg_vol_3: 180,
  consec_below_vwap: 0,
  touched_support: false,
};

test('evaluateRealtimeSignal handles DATA_STALE when price is invalid', () => {
  const res = Engine.evaluateRealtimeSignal({
    now_time: '10:00',
    premarket: BASE_PRE,
    rt: { ...BASE_RT, price: null },
    bar5m: BASE_BAR5M,
    position: null,
  });
  assert.equal(res.action, 'DATA_STALE');
  assert.equal(res.stop_price, null);
});

test('evaluateRealtimeSignal position risk branches: STOP_LOSS_HARD, STOP_LOSS_SOFT, TRIM, HOLD', () => {
  // 1. Break KEY_LOW -> STOP_LOSS_HARD
  const r1 = Engine.evaluateRealtimeSignal({
    now_time: '10:15',
    premarket: BASE_PRE,
    rt: { ...BASE_RT, price: 97.5, intraday_high: 103.0 },
    bar5m: BASE_BAR5M,
    position: { entry_price: 100.0, is_daytrade: false },
  });
  assert.equal(r1.action, 'STOP_LOSS_HARD');
  assert.match(r1.reason, /關鍵結構低點/);

  // 2. Touch 0.6x ATR daytrade trailing stop -> STOP_LOSS_HARD
  // intraday_high 108 - 0.6*4 = 105.6
  const r2 = Engine.evaluateRealtimeSignal({
    now_time: '10:30',
    premarket: BASE_PRE,
    rt: { ...BASE_RT, price: 105.5, intraday_high: 108.0 },
    bar5m: BASE_BAR5M,
    position: { entry_price: 103.0, is_daytrade: true },
  });
  assert.equal(r2.action, 'STOP_LOSS_HARD');
  assert.match(r2.reason, /0\.6x ATR/);
  assert.equal(r2.stop_price, 105.6);

  // 3. Consecutive 2x 5m bars below VWAP -> STOP_LOSS_SOFT
  const r3 = Engine.evaluateRealtimeSignal({
    now_time: '11:00',
    premarket: BASE_PRE,
    rt: { ...BASE_RT, price: 103.5, intraday_high: 105.0 },
    bar5m: { ...BASE_BAR5M, consec_below_vwap: 2 },
    position: { entry_price: 101.0, is_daytrade: false },
  });
  assert.equal(r3.action, 'STOP_LOSS_SOFT');
  assert.match(r3.reason, /VWAP/);

  // 4. >= 13:10 and price < MA5 -> STOP_LOSS_SOFT
  const r4 = Engine.evaluateRealtimeSignal({
    now_time: '13:12',
    premarket: BASE_PRE,
    rt: { ...BASE_RT, price: 102.0, intraday_high: 104.0 },
    bar5m: { ...BASE_BAR5M, consec_below_vwap: 0 },
    position: { entry_price: 100.0, is_daytrade: false },
  });
  assert.equal(r4.action, 'STOP_LOSS_SOFT');
  assert.match(r4.reason, /5日線/);

  // 5. Unrealized >= 1.5*ATR + est_vol >= 2.5*VOL_5D + pullback >= 3% -> TRIM
  // entry=100, price=106.5 (+6.5 >= 6.0), high=110.5 (pullback 3.62% >= 3%), swing k=1.5 -> atr_stop=104.5
  const r5 = Engine.evaluateRealtimeSignal({
    now_time: '11:45',
    premarket: BASE_PRE,
    rt: { ...BASE_RT, price: 106.5, intraday_high: 110.5, est_vol: 5200 },
    bar5m: BASE_BAR5M,
    position: { entry_price: 100.0, is_daytrade: false },
  });
  assert.equal(r5.action, 'TRIM');

  // 6. Healthy hold -> HOLD
  const r6 = Engine.evaluateRealtimeSignal({
    now_time: '11:15',
    premarket: BASE_PRE,
    rt: { ...BASE_RT, price: 106.0, intraday_high: 106.5 },
    bar5m: BASE_BAR5M,
    position: { entry_price: 103.0, is_daytrade: false },
  });
  assert.equal(r6.action, 'HOLD');
});

test('evaluateRealtimeSignal empty-position entry branches: time gate, spread WATCH, BUY_BREAKOUT, BUY_PULLBACK, WAIT', () => {
  // Outside 09:20 ~ 13:15 -> WAIT
  const early = Engine.evaluateRealtimeSignal({
    now_time: '09:10',
    premarket: BASE_PRE,
    rt: BASE_RT,
    bar5m: BASE_BAR5M,
    position: null,
  });
  assert.equal(early.action, 'WAIT');
  assert.match(early.reason, /非設定進場時段/);

  // Spread > 0.5% -> WATCH
  const wide = Engine.evaluateRealtimeSignal({
    now_time: '10:15',
    premarket: BASE_PRE,
    rt: { ...BASE_RT, ask1: 107.0, bid1: 105.5 }, // 1.5/106 = 1.4%
    bar5m: BASE_BAR5M,
    position: null,
  });
  assert.equal(wide.action, 'WATCH');
  assert.match(wide.reason, /五檔價差過大/);

  // Strategy A: BUY_BREAKOUT
  const brk = Engine.evaluateRealtimeSignal({
    now_time: '10:30',
    premarket: BASE_PRE,
    rt: BASE_RT,
    bar5m: BASE_BAR5M,
    position: null,
  });
  assert.equal(brk.action, 'BUY_BREAKOUT');

  // Strategy A blocked if chg_pct >= 7%
  const chased = Engine.evaluateRealtimeSignal({
    now_time: '10:30',
    premarket: BASE_PRE,
    rt: { ...BASE_RT, price: 110.0, prev_close: 102.0 }, // +7.84%
    bar5m: BASE_BAR5M,
    position: null,
  });
  assert.equal(chased.action, 'WAIT');

  // Strategy B: BUY_PULLBACK (after 10:00, touched_support, close >= vwap, vol > avg_vol_3, outer >= 0.55)
  const pb = Engine.evaluateRealtimeSignal({
    now_time: '10:45',
    premarket: BASE_PRE,
    rt: { ...BASE_RT, price: 104.8, est_vwap: 104.5, est_vol: 2100, outer_ratio: 0.56 },
    bar5m: { close: 104.8, is_red: true, vol: 220, avg_vol_3: 150, consec_below_vwap: 0, touched_support: true },
    position: null,
  });
  assert.equal(pb.action, 'BUY_PULLBACK');
});

test('computePremarketCache and deriveRealtimeAndBar5m compute valid metrics from daily & 5m bars', () => {
  const daily = Array.from({ length: 30 }, (_, i) => ({
    date: `2026-11-${String((i % 28) + 1).padStart(2, '0')}`,
    open: 100 + i * 0.4,
    high: 102 + i * 0.4,
    low: 99 + i * 0.4,
    close: 101 + i * 0.4,
    volume: 2500000, // 2500 lots in shares
  }));
  const pre = Engine.computePremarketCache(daily, { volumeInShares: true });
  assert.ok(pre && pre.ATR14 > 0);
  assert.equal(pre.VOL_5D, 2500);
  assert.ok(pre.N_HIGH >= pre.KEY_LOW);
  assert.ok(pre.BB_UPPER > pre.BB_MID);

  const derived = Engine.deriveRealtimeAndBar5m({
    mis: {
      price: 112.5,
      prevClose: 111.0,
      open: 111.5,
      high: 113.0,
      low: 111.0,
      volumeLots: 1800,
      time: '10:30:00',
      bids: [{ price: 112.0, vol: 50 }],
      asks: [{ price: 112.5, vol: 30 }],
    },
    bars5m: [
      { open: 111.5, high: 112.0, low: 111.0, close: 111.8, volumeLots: 200 },
      { open: 111.8, high: 112.2, low: 111.6, close: 112.0, volumeLots: 180 },
      { open: 112.0, high: 112.6, low: 111.9, close: 112.3, volumeLots: 190 },
      { open: 112.3, high: 113.0, low: 112.2, close: 112.5, volumeLots: 260 },
    ],
    premarket: pre,
    nowTime: '10:30',
  });
  assert.equal(derived.rt.price, 112.5);
  assert.ok(derived.rt.est_vol > 1800);
  assert.ok(derived.rt.est_vwap > 111 && derived.rt.est_vwap < 113);
  assert.equal(derived.bar5m.is_red, true);
  assert.equal(derived.bar5m.consec_below_vwap, 0);
});

test('index.html and market-worker.mjs wire stockRealtimeBtnV93, realtime modules, and TWSE_REALTIME route', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { pathToFileURL } = require('node:url');
  const root = path.resolve(__dirname, '../..');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.ok(html.includes('id="stockModeTabsV93"'), 'postclose vs realtime subtab switcher required');
  assert.ok(html.includes('id="stockRealtimeBtnV93"'), 'standalone button inside stock tab required');
  assert.ok(html.includes('./realtime-signal-engine-v1.js'), 'realtime engine script required');
  assert.ok(html.includes('./realtime-signal-ui-v1.js'), 'realtime UI script required');
  const css = fs.readFileSync(path.join(root, 'ux-enhance-v1.css'), 'utf8');
  assert.ok(css.includes('body[data-stock-subtab="postclose"] #stockRealtimeCardV93'), 'postclose subtab must hide realtime card');
  assert.ok(css.includes('body[data-stock-subtab="realtime"] #result'), 'realtime subtab must hide postclose result');

  const mod = await import(pathToFileURL(path.join(root, 'market-worker.mjs')).href);
  const badCode = await mod.default.fetch(
    new Request('https://vip-6-market-api.liu060703.workers.dev/?market=TWSE_REALTIME&code=BAD!'),
    {}
  );
  assert.equal(badCode.status, 400);
});
