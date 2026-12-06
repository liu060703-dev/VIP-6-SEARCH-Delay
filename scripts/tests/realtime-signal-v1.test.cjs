'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const Engine = require('../../realtime-signal-engine-v1.js');

const BASE_PRE = {
  symbol: '2330',
  market: 'tse',
  asOfDate: '2026-12-02',
  n_high: 105.0,
  key_low: 98.0,
  hvn_support: 100.0,
  hvn_resist: 112.0,
  atr14: 4.0,
  vol_5d: 2000,
  ma5: 102.5,
  bb_mid: 101.0,
  bb_upper: 110.0,
};

function makeSnap(overrides = {}) {
  return {
    symbol: '2330',
    ts: '2026-12-03T10:30:00+08:00',
    now_minutes: 10 * 60 + 30,
    price: 106.0,
    prev_close: 102.0,
    intraday_high: 106.5,
    intraday_low: 101.5,
    cum_vol: 1800,
    est_vol: 3800,
    est_vwap: 104.5,
    outer_ratio: 0.65,
    ask1: 106.0,
    bid1: 105.8,
    spread_pct: 0.2 / 106.0,
    orb_high: 105.0,
    orb_low: 102.0,
    bar5m_is_red: true,
    bar5m_close: 106.0,
    bar5m_vol: 260,
    bar5m_avg_vol3: 180,
    consec_below_vwap: 0,
    touched_support: false,
    ...overrides,
  };
}

test('IntradayAggregator computes U-shaped VOL_CURVE, ORB, VWAP, outer_ratio, and stale_count >= 3 DATA_STALE', () => {
  // U-curve at 09:15 (15m = 16% of day): 320 lots -> 2000 lots
  assert.equal(Engine.estimateFullVolU('09:15', 320), 2000);
  // U-curve at 13:30 (270m = 100%): 2000 lots -> 2000 lots
  assert.equal(Engine.estimateFullVolU('13:30', 2000), 2000);

  const agg = new Engine.IntradayAggregator('2330');
  const s1 = agg.update('09:10', { z: 103, y: 100, h: 104, l: 101, v: 300, ask1: 103.5, bid1: 103 }, BASE_PRE);
  assert.equal(s1.orb_high, 104);
  assert.equal(s1.orb_low, 101);
  assert.equal(s1.price, 103);

  const s2 = agg.update('09:16', { z: 103.5, y: 100, h: 104.5, l: 101, v: 500, ask1: 104, bid1: 103.5 }, BASE_PRE);
  assert.equal(s2.outer_ratio, 1); // deltaV=200 traded at prev_ask1=103.5

  // 3 consecutive null quotes -> valid_price becomes null (DATA_STALE)
  agg.update('09:17', { z: null, y: 100, h: 104.5, l: 101, v: 500, ask1: 104, bid1: 103.5 }, BASE_PRE);
  agg.update('09:18', { z: null, y: 100, h: 104.5, l: 101, v: 500, ask1: 104, bid1: 103.5 }, BASE_PRE);
  const sStale = agg.update('09:19', { z: null, y: 100, h: 104.5, l: 101, v: 500, ask1: 104, bid1: 103.5 }, BASE_PRE);
  assert.equal(sStale.price, null);
});

test('DaytradeStrategy enforces RED regime, ORB entry, FORCE_CLOSE (CRITICAL), STOP_LOSS_HARD, TAKE_PROFIT, and time stop', () => {
  const dt = new Engine.DaytradeStrategy(Engine.DEFAULT_DUAL_CONFIG.modes.DAYTRADE, 'YELLOW');

  // Empty -> BUY_DAYTRADE
  const buy = dt.evaluate(makeSnap(), BASE_PRE, null);
  assert.equal(buy.action, 'BUY_DAYTRADE');
  assert.equal(buy.mode, 'DAYTRADE');

  // RED regime blocks new daytrade entries
  const dtRed = new Engine.DaytradeStrategy(Engine.DEFAULT_DUAL_CONFIG.modes.DAYTRADE, 'RED');
  const blocked = dtRed.evaluate(makeSnap(), BASE_PRE, null);
  assert.equal(blocked.action, 'WAIT');
  assert.match(blocked.reason, /紅燈/);

  // Position at 13:15 -> FORCE_CLOSE (CRITICAL)
  const pos = { symbol: '2330', mode: 'DAYTRADE', entry_price: 104.0, held_minutes: 10 };
  const fc = dt.evaluate(makeSnap({ now_minutes: 13 * 60 + 15 }), BASE_PRE, pos);
  assert.equal(fc.action, 'FORCE_CLOSE');
  assert.equal(fc.priority, 'CRITICAL');

  // Position hitting 0.6x ATR / ORB low -> STOP_LOSS_HARD (CRITICAL)
  // intraday_high 108 - 0.6*4 = 105.6
  const slh = dt.evaluate(makeSnap({ price: 105.5, intraday_high: 108.0 }), BASE_PRE, pos);
  assert.equal(slh.action, 'STOP_LOSS_HARD');
  assert.equal(slh.priority, 'CRITICAL');

  // Position hitting 1R target (104 + 4 = 108) with weak outer_ratio < 0.48 -> TAKE_PROFIT
  const tp = dt.evaluate(makeSnap({ price: 108.5, intraday_high: 109.0, outer_ratio: 0.44 }), BASE_PRE, pos);
  assert.equal(tp.action, 'TAKE_PROFIT');

  // Time stop is OFF by default (pure soft/hard stops): 50 mins flat remains HOLD
  const tsOff = dt.evaluate(makeSnap({ price: 104.0, intraday_high: 105.0 }), BASE_PRE, { ...pos, held_minutes: 50 });
  assert.equal(tsOff.action, 'HOLD');

  // Optional 45m breakeven time stop: triggers when held >= 45 mins & pnl <= 0, but NEVER kicks out a profitable trade
  const dtTs = new Engine.DaytradeStrategy(
    { ...Engine.DEFAULT_DUAL_CONFIG.modes.DAYTRADE, enable_time_stop: true },
    'YELLOW'
  );
  const tsWin = dtTs.evaluate(makeSnap({ price: 104.5, intraday_high: 105.0 }), BASE_PRE, { ...pos, held_minutes: 50 });
  assert.equal(tsWin.action, 'HOLD', 'profitable trade must not be kicked out by breakeven time stop');
  const tsFlat = dtTs.evaluate(makeSnap({ price: 104.0, intraday_high: 105.0 }), BASE_PRE, { ...pos, held_minutes: 45 });
  assert.equal(tsFlat.action, 'STOP_LOSS_SOFT');
  assert.match(tsFlat.reason, /保本時間停損/);
});

test('SwingStrategy enforces BUY_BREAKOUT, BUY_PULLBACK, KEY_LOW/ATR hard stop, 13:10 MA5/BB_MID, and TRIM', () => {
  const sw = new Engine.SwingStrategy(Engine.DEFAULT_DUAL_CONFIG.modes.SWING, 'GREEN');

  // Strategy A: BUY_BREAKOUT
  const brk = sw.evaluate(makeSnap({ est_vol: 3200, outer_ratio: 0.61 }), BASE_PRE, null);
  assert.equal(brk.action, 'BUY_BREAKOUT');

  // Strategy B: BUY_PULLBACK
  const pb = sw.evaluate(
    makeSnap({
      now_minutes: 10 * 60 + 45,
      price: 104.8,
      est_vwap: 104.5,
      est_vol: 2100,
      outer_ratio: 0.56,
      touched_support: true,
      bar5m_close: 104.8,
      bar5m_vol: 240,
      bar5m_avg_vol3: 150,
    }),
    BASE_PRE,
    null
  );
  assert.equal(pb.action, 'BUY_PULLBACK');

  // Position: 13:10 below MA5 -> STOP_LOSS_SOFT
  const pos = { symbol: '2330', mode: 'SWING', entry_price: 100.0 };
  const eod = sw.evaluate(makeSnap({ now_minutes: 13 * 60 + 12, price: 102.0, intraday_high: 104.0 }), BASE_PRE, pos);
  assert.equal(eod.action, 'STOP_LOSS_SOFT');
  assert.match(eod.reason, /13:10尾盤/);

  // Position: rebound stock above MA5 (102.5) even if below 20MA (108.0) -> HOLD at 13:12 (not falsely exited)
  const eodRebound = sw.evaluate(
    makeSnap({ now_minutes: 13 * 60 + 12, price: 104.0, intraday_high: 105.0 }),
    { ...BASE_PRE, ma5: 102.5, bb_mid: 108.0 },
    pos
  );
  assert.equal(eodRebound.action, 'HOLD');

  // Position: intraday consec_below_vwap >= 2 does NOT prematurely kick out a swing position while daily stops hold
  const vwapDip = sw.evaluate(
    makeSnap({ now_minutes: 11 * 60 + 15, price: 103.5, intraday_high: 105.0, consec_below_vwap: 3 }),
    BASE_PRE,
    pos
  );
  assert.equal(vwapDip.action, 'HOLD');
  assert.match(vwapDip.reason, /盤中連 3 根/);

  // Position: TRIM (gain >= 1.5*ATR=6, est_vol >= 2.5*2000=5000, pullback >= 3%)
  const tr = sw.evaluate(makeSnap({ price: 106.5, intraday_high: 110.5, est_vol: 5200 }), BASE_PRE, pos);
  assert.equal(tr.action, 'TRIM');
});

test('DualModeEngine applies cooldown for NORMAL actions and bypasses cooldown for CRITICAL alerts', () => {
  const engine = new Engine.DualModeEngine({ active_mode: 'BOTH', market_regime: 'GREEN' });
  const snap = makeSnap();
  const t0 = Date.parse('2026-12-03T10:30:00+08:00');

  const r1 = engine.evaluateBoth({ snap, pre: BASE_PRE, positions: {}, nowMs: t0 });
  assert.equal(r1.signals.DAYTRADE.action, 'BUY_DAYTRADE');
  assert.equal(r1.signals.SWING.action, 'BUY_BREAKOUT');
  assert.equal(r1.alerts.length, 2);

  // Within cooldown (1 minute later): NORMAL alerts suppressed
  const r2 = engine.evaluateBoth({ snap, pre: BASE_PRE, positions: {}, nowMs: t0 + 60 * 1000 });
  assert.equal(r2.alerts.length, 0);

  // CRITICAL (FORCE_CLOSE at 13:15) penetrates cooldown immediately
  const critSnap = makeSnap({ now_minutes: 13 * 60 + 15 });
  const posMap = { DAYTRADE: { symbol: '2330', mode: 'DAYTRADE', entry_price: 104.0, held_minutes: 15 } };
  const r3 = engine.evaluateBoth({ snap: critSnap, pre: BASE_PRE, positions: posMap, nowMs: t0 + 70 * 1000 });
  const r4 = engine.evaluateBoth({ snap: critSnap, pre: BASE_PRE, positions: posMap, nowMs: t0 + 80 * 1000 });
  assert.equal(r3.signals.DAYTRADE.action, 'FORCE_CLOSE');
  assert.ok(r3.alerts.some((a) => a.ws_payload.action === 'FORCE_CLOSE'));
  assert.ok(r4.alerts.some((a) => a.ws_payload.action === 'FORCE_CLOSE'));
});

test('index.html, css, and market-worker.mjs wire dual-mode tabs and TWSE_REALTIME route', async () => {
  const root = path.resolve(__dirname, '../..');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.ok(html.includes('id="stockModeTabsV93"'), 'postclose vs realtime subtab switcher required');
  assert.ok(html.includes('id="stockRealtimeBtnV93"'), 'standalone button inside stock tab required');
  assert.ok(html.includes('./realtime-signal-engine-v1.js'));
  assert.ok(html.includes('./realtime-signal-ui-v1.js'));

  const css = fs.readFileSync(path.join(root, 'ux-enhance-v1.css'), 'utf8');
  assert.ok(css.includes('body[data-stock-subtab="postclose"] #stockRealtimeCardV93'));
  assert.ok(css.includes('body[data-stock-subtab="realtime"] #result'));
  assert.ok(css.includes('.rt-dual-tabs'));
  assert.ok(css.includes('.rt-decision-bar'));
  assert.ok(css.includes('.rt-bt-box') && css.includes('.rt-bt-table'), 'backtest panel styles required');
  assert.ok(
    css.includes('body.workspace-v831:not([data-workspace-v831="stock"]) #stockRealtimeRadarV94') &&
      css.includes('body:not([data-stock-subtab="realtime"]) #stockRealtimeRadarV94') &&
      css.includes('.rt-radar-table'),
    'intraday radar must be strictly scoped to stock workspace + realtime subtab'
  );
  assert.ok(css.includes('viewport-mobile .rt-notify-toast') && css.includes('.rt-notify-toast'), 'desktop & mobile notification toast styles required');

  const uiJs = fs.readFileSync(path.join(root, 'realtime-signal-ui-v1.js'), 'utf8');
  assert.ok(uiJs.includes('id="rtDecisionBarV94"'));
  assert.ok(uiJs.includes("title: '買進'") && uiJs.includes("title: '持有'") && uiJs.includes("title: '賣出'"));
  assert.ok(uiJs.includes('id="rtHelpBtnV94"') && uiJs.includes('rtHelpModalV94'), 'realtime help popup button and modal required');
  assert.ok(!uiJs.includes('data-rt-time') && !uiJs.includes('判讀時段'), 'eval time selector must be removed (live-only)');
  assert.ok(uiJs.includes('id="rtBacktestBoxV94"') && uiJs.includes('id="rtBacktestBtnV94"'), 'intraday backtest UI required');
  assert.ok(uiJs.includes('id="rtTimeStopToggleV94"'), 'optional 45m breakeven time-stop toggle required');
  assert.ok(uiJs.includes("host.id = 'stockRealtimeRadarV94'") && uiJs.includes('id="rtRadarScanBtnV94"'), 'multi-stock intraday radar UI required');
  assert.ok(uiJs.includes('id="rtNotifyBtnV95"') && uiJs.includes('id="rtNotifyTestBtnV96"'), 'cross-platform notification toggle and test button required');
  assert.ok(!uiJs.includes('rtRadarPresetBtnV94') && !uiJs.includes('🔥 熱門權值'), 'popular preset button must be removed from radar');
  assert.ok(html.includes('⚡ 即時分析') && !html.includes('⚡ 證交所即時買賣'), 'label must be renamed to 即時分析');
  assert.ok(uiJs.includes('當沖多(核)') && uiJs.includes('當沖空(觀)') && !uiJs.includes("addItems(reps.strong?.top, '強勢')"), 'daytrade radar import must use pure daytrade core + watch candidates without mixing swing stocks');
  const hub = JSON.parse(fs.readFileSync(path.join(root, 'data/market/postclose-hub.json'), 'utf8'));
  assert.ok(Array.isArray(hub.reports?.daytradeLong?.watchCandidates), 'daytradeLong.watchCandidates required');
  assert.ok(Array.isArray(hub.reports?.daytradeShort?.watchCandidates), 'daytradeShort.watchCandidates required');
  assert.ok(html.includes('齊天大聖 QUANT Terminal V9.6'), 'index.html must carry 齊天大聖 QUANT Terminal V9.6 release label');
  assert.ok(html.includes('manifest.webmanifest'), 'index.html must link PWA manifest for mobile notifications');

  const mod = await import(pathToFileURL(path.join(root, 'market-worker.mjs')).href);
  const badCode = await mod.default.fetch(
    new Request('https://vip-6-market-api.liu060703.workers.dev/?market=TWSE_REALTIME&code=BAD!'),
    {}
  );
  assert.equal(badCode.status, 400);
});

test('DaytradeStrategy supports bidirectional SHORT entries (S1/S2), regime routing, anti-squeeze guardrails, and short position management', () => {
  // 1. RED regime routes exclusively to SHORT (blocks LONG) and emits SHORT_ORB_BREAK (S1)
  const dtRed = new Engine.DaytradeStrategy(Engine.DEFAULT_DUAL_CONFIG.modes.DAYTRADE, 'RED');
  const s1 = dtRed.evaluate(
    makeSnap({
      price: 99.5,
      prev_close: 102.0,
      limit_up: 112.0,
      limit_down: 92.0,
      est_vwap: 101.0,
      orb_high: 102.5,
      orb_low: 100.5,
      est_vol: 4000,
      outer_ratio: 0.32,
      inner_ratio: 0.68,
      bar5m_is_red: false,
      bar5m_close: 99.5,
    }),
    BASE_PRE,
    null
  );
  assert.equal(s1.action, 'SHORT_ORB_BREAK');
  assert.equal(s1.extra.side, 'SHORT');
  assert.equal(Engine.mapActionToDecision3(s1.action, s1.extra).key, 'SELL');
  const alertS1 = dtRed.formatAlert(s1, makeSnap({ est_vwap: 101.0, inner_ratio: 0.68, limit_up: 112.0 }), BASE_PRE);
  assert.match(alertS1.telegram_text, /當沖放空/);
  assert.equal(alertS1.ws_payload.side, 'SHORT');

  // 2. S2: SHORT_VWAP_REJECT (touched_vwap_from_below + black 5m bar + inner >= 58% + vol > avg3)
  const s2 = dtRed.evaluate(
    makeSnap({
      price: 100.8,
      prev_close: 102.0,
      limit_up: 112.0,
      est_vwap: 101.2,
      orb_low: 100.0,
      outer_ratio: 0.38,
      inner_ratio: 0.62,
      bar5m_is_red: false,
      bar5m_close: 100.8,
      bar5m_vol: 300,
      bar5m_avg_vol3: 180,
      touched_vwap_from_below: true,
    }),
    BASE_PRE,
    null
  );
  assert.equal(s2.action, 'SHORT_VWAP_REJECT');

  // 3. Guardrails: disposition / below_flat_restricted / near limit-up / over-drop
  const blockedDisp = dtRed.evaluate(makeSnap({ price: 99.5, orb_low: 100.5 }), { ...BASE_PRE, is_disposition: true }, null);
  assert.equal(blockedDisp.action, 'WAIT');
  assert.match(blockedDisp.reason, /處置股/);

  const blockedFlat = dtRed.evaluate(
    makeSnap({ price: 100.0, prev_close: 102.0 }),
    { ...BASE_PRE, below_flat_restricted: true },
    null
  );
  assert.equal(blockedFlat.action, 'WAIT');
  assert.match(blockedFlat.reason, /平盤下限空/);

  const blockedLU = dtRed.evaluate(makeSnap({ price: 109.5, prev_close: 102.0, limit_up: 112.0 }), BASE_PRE, null);
  assert.equal(blockedLU.action, 'WAIT');
  assert.match(blockedLU.reason, /距漲停/);

  // 4. Short position management: FORCE_COVER_SQUEEZE (CRITICAL) > FORCE_CLOSE (CRITICAL) > STOP_LOSS_HARD > TAKE_PROFIT > STOP_LOSS_SOFT
  const shortPos = { symbol: '2330', mode: 'DAYTRADE', side: 'SHORT', entry_price: 102.0, held_minutes: 10 };
  const squeeze = dtRed.evaluate(
    makeSnap({ price: 110.0, prev_close: 102.0, limit_up: 112.0, intraday_low: 101.0 }),
    BASE_PRE,
    shortPos
  );
  assert.equal(squeeze.action, 'FORCE_COVER_SQUEEZE');
  assert.equal(squeeze.priority, 'CRITICAL');

  const shortClose = dtRed.evaluate(
    makeSnap({ now_minutes: 13 * 60 + 15, price: 101.0, prev_close: 102.0, limit_up: 112.0, intraday_low: 100.5 }),
    BASE_PRE,
    shortPos
  );
  assert.equal(shortClose.action, 'FORCE_CLOSE');
  assert.equal(shortClose.priority, 'CRITICAL');

  const shortHard = dtRed.evaluate(
    makeSnap({ price: 103.5, prev_close: 102.0, limit_up: 112.0, intraday_low: 100.5, orb_high: 103.0 }),
    BASE_PRE,
    shortPos
  );
  assert.equal(shortHard.action, 'STOP_LOSS_HARD');
  assert.equal(shortHard.priority, 'CRITICAL');

  const shortTp = dtRed.evaluate(
    makeSnap({ price: 99.5, prev_close: 102.0, limit_up: 112.0, intraday_low: 99.0, inner_ratio: 0.42, outer_ratio: 0.58 }),
    BASE_PRE,
    shortPos
  );
  assert.equal(shortTp.action, 'TAKE_PROFIT');

  const shortReclaim = dtRed.evaluate(
    makeSnap({ price: 101.5, prev_close: 102.0, limit_up: 112.0, intraday_low: 100.5, consec_above_vwap: 2 }),
    BASE_PRE,
    shortPos
  );
  assert.equal(shortReclaim.action, 'STOP_LOSS_SOFT');
  assert.match(shortReclaim.reason, /站回VWAP/);

  // 5. IntradayAggregator tracks inner_ratio, limit_up/down, touched_vwap_from_below, consec_above_vwap
  const agg = new Engine.IntradayAggregator('2330');
  agg.update('09:20', { z: 100.0, y: 100.0, u: 110.0, w: 90.0, h: 100.5, l: 99.5, v: 500, ask1: 100.2, bid1: 100.0 }, BASE_PRE);
  agg.update('09:22', { z: 99.0, y: 100.0, u: 110.0, w: 90.0, h: 100.5, l: 99.0, v: 700, ask1: 99.2, bid1: 99.0 }, BASE_PRE);
  const reb = agg.update('09:24', { z: 99.8, y: 100.0, u: 110.0, w: 90.0, h: 100.5, l: 99.0, v: 900, ask1: 100.0, bid1: 99.8 }, BASE_PRE);
  assert.equal(reb.limit_up, 110.0);
  assert.equal(reb.limit_down, 90.0);
  assert.ok(reb.inner_ratio >= 0 && reb.inner_ratio <= 1);
  assert.equal(reb.touched_vwap_from_below, true);
});

test('replayIntradaySignals captures exact intraday entry/exit timestamps, PnL, and manual entry simulation', () => {
  const misBase = {
    code: '2330',
    date: '2026-12-04',
    prevClose: 102.0,
    limitUp: 112.0,
    limitDown: 92.0,
    bids: [{ price: 105.0, vol: 50 }],
    asks: [{ price: 105.1, vol: 50 }],
  };

  // 1. DAYTRADE LONG: ORB 09:00-09:15 high=104, 09:20 breakout red bar with heavy vol -> 13:15 FORCE_CLOSE
  const longBars = [
    { time: '09:00', open: 102.0, high: 103.5, low: 101.8, close: 103.0, volume: 220000 },
    { time: '09:05', open: 103.0, high: 104.0, low: 102.5, close: 103.5, volume: 240000 },
    { time: '09:10', open: 103.5, high: 104.0, low: 102.8, close: 103.8, volume: 240000 },
    { time: '09:20', open: 103.9, high: 106.0, low: 103.9, close: 105.8, volume: 500000 },
    { time: '09:25', open: 105.8, high: 107.0, low: 105.6, close: 106.8, volume: 300000 },
    { time: '13:15', open: 106.5, high: 107.0, low: 106.2, close: 106.6, volume: 180000 },
  ];
  const rLong = Engine.replayIntradaySignals({
    bars5m: longBars,
    mis: misBase,
    premarket: BASE_PRE,
    mode: 'DAYTRADE',
    marketRegime: 'GREEN',
  });
  assert.equal(rLong.barCount, 6);
  assert.equal(rLong.summary.entryCount, 1);
  assert.equal(rLong.summary.exitCount, 1);
  assert.equal(rLong.events[0].type, 'ENTRY');
  assert.equal(rLong.events[0].time, '09:20');
  assert.equal(rLong.events[0].action, 'BUY_DAYTRADE');
  assert.equal(rLong.events[1].type, 'EXIT');
  assert.equal(rLong.events[1].time, '13:15');
  assert.equal(rLong.events[1].action, 'FORCE_CLOSE');
  assert.ok(rLong.events[1].pnl_pct > 0);
  assert.equal(rLong.openPosition, null);

  // 2. DAYTRADE SHORT (RED regime): ORB low=101.0, 09:20 heavy breakdown black bar -> 13:15 FORCE_CLOSE
  const shortBars = [
    { time: '09:00', open: 102.0, high: 102.5, low: 101.2, close: 101.5, volume: 250000 },
    { time: '09:05', open: 101.5, high: 102.0, low: 101.0, close: 101.2, volume: 250000 },
    { time: '09:10', open: 101.2, high: 101.8, low: 101.0, close: 101.1, volume: 250000 },
    { time: '09:20', open: 101.0, high: 101.1, low: 99.4, close: 99.5, volume: 550000 },
    { time: '09:25', open: 99.5, high: 99.6, low: 98.8, close: 98.9, volume: 260000 },
    { time: '13:15', open: 98.8, high: 99.0, low: 98.4, close: 98.5, volume: 180000 },
  ];
  const rShort = Engine.replayIntradaySignals({
    bars5m: shortBars,
    mis: misBase,
    premarket: BASE_PRE,
    mode: 'DAYTRADE',
    marketRegime: 'RED',
  });
  assert.equal(rShort.summary.entryCount, 1);
  assert.equal(rShort.events[0].time, '09:20');
  assert.equal(rShort.events[0].action, 'SHORT_ORB_BREAK');
  assert.equal(rShort.events[0].side, 'SHORT');
  assert.equal(rShort.events[1].time, '13:15');
  assert.equal(rShort.events[1].action, 'FORCE_CLOSE');
  assert.ok(rShort.events[1].pnl_pct > 0, 'short profit should be positive when price drops');

  // 3. Manual entry time simulation: enter LONG at 09:20 on falling day -> hits hard stop at 09:25
  const fallBars = [
    { time: '09:00', open: 103.0, high: 104.0, low: 102.5, close: 103.5, volume: 200000 },
    { time: '09:20', open: 103.5, high: 103.8, low: 103.0, close: 103.2, volume: 150000 },
    { time: '09:25', open: 103.0, high: 103.1, low: 100.0, close: 100.2, volume: 260000 },
    { time: '13:15', open: 100.2, high: 100.5, low: 100.0, close: 100.3, volume: 100000 },
  ];
  const rManual = Engine.replayIntradaySignals({
    bars5m: fallBars,
    mis: misBase,
    premarket: BASE_PRE,
    mode: 'DAYTRADE',
    marketRegime: 'YELLOW',
    manualEntryTime: '09:20',
    manualEntrySide: 'LONG',
  });
  assert.equal(rManual.events[0].action, 'MANUAL_BUY');
  assert.equal(rManual.events[0].time, '09:20');
  assert.equal(rManual.events[1].type, 'EXIT');
  assert.equal(rManual.events[1].time, '09:25');
  assert.equal(rManual.events[1].action, 'STOP_LOSS_HARD');
  assert.ok(rManual.events[1].pnl_pct < 0);

  // 4. SWING mode breakout at 09:20 -> 13:10 EOD soft stop when falling below MA5 & BB_MID (101.0)
  const swingBars = [
    { time: '09:00', open: 103.0, high: 104.5, low: 102.5, close: 104.0, volume: 260000 },
    { time: '09:20', open: 104.2, high: 106.2, low: 104.1, close: 106.0, volume: 650000 },
    { time: '13:10', open: 101.2, high: 101.4, low: 100.4, close: 100.5, volume: 180000 },
  ];
  const rSwing = Engine.replayIntradaySignals({
    bars5m: swingBars,
    mis: misBase,
    premarket: BASE_PRE,
    mode: 'SWING',
    marketRegime: 'GREEN',
  });
  assert.equal(rSwing.events[0].time, '09:20');
  assert.equal(rSwing.events[0].action, 'BUY_BREAKOUT');
  assert.equal(rSwing.events[1].time, '13:10');
  assert.equal(rSwing.events[1].action, 'STOP_LOSS_SOFT');
});

test('parseRadarCodes and sortRadarRows prioritize live triggers, >=1.8x volume surges, and intraday hits', () => {
  assert.deepEqual(Engine.parseRadarCodes('2330, 2317 2330、2454; invalid! 0050', 4), ['2330', '2317', '2454', '0050']);

  const ranked = Engine.sortRadarRows([
    { code: '1101', action: 'WAIT', volRatio: 0.7, outerRatio: 0.48, backtestEntries: 0, pct: 0.2 },
    { code: '2317', action: 'WAIT', volRatio: 2.35, outerRatio: 0.64, backtestEntries: 0, pct: 3.1 },
    { code: '2330', action: 'WAIT', volRatio: 0.65, outerRatio: 0.49, backtestEntries: 2, pct: -2.3 },
    { code: '4919', action: 'BUY_DAYTRADE', volRatio: 2.1, outerRatio: 0.68, backtestEntries: 1, pct: 4.5 },
    { code: '3029', action: 'SHORT_ORB_BREAK', volRatio: 1.9, outerRatio: 0.30, innerRatio: 0.70, backtestEntries: 1, pct: -3.2 },
    { code: '9999', error: 'timeout' },
  ]);

  assert.deepEqual(
    ranked.map((r) => r.code),
    ['4919', '3029', '2317', '2330', '1101', '9999']
  );
});

test('ORB boundary excludes 09:15 bar, rolling CLV flow reacts to reversals, and L2 BUY_VWAP_PULLBACK triggers', () => {
  const misBase = { code: '4919', date: '2026-12-04', prevClose: 100.0, limitUp: 110.0, limitDown: 90.0 };
  const pre = { ...BASE_PRE, symbol: '4919', vol_5d: 2000, atr14: 3.0 };

  // 1. 09:15 bar breaks above 09:00-09:10 ORB high (102.0) -> triggers immediately at 09:15 (not absorbed into ORB)
  const orbBars = [
    { time: '09:00', open: 100.0, high: 101.8, low: 99.8, close: 101.0, volume: 220000 },
    { time: '09:05', open: 101.0, high: 102.0, low: 100.5, close: 101.5, volume: 220000 },
    { time: '09:10', open: 101.5, high: 101.9, low: 101.0, close: 101.6, volume: 220000 },
    { time: '09:15', open: 101.7, high: 103.6, low: 101.6, close: 103.5, volume: 450000 },
    { time: '13:15', open: 104.5, high: 105.0, low: 104.2, close: 104.8, volume: 180000 },
  ];
  const rOrb = Engine.replayIntradaySignals({
    bars5m: orbBars,
    mis: misBase,
    premarket: pre,
    mode: 'DAYTRADE',
    marketRegime: 'GREEN',
  });
  assert.equal(rOrb.events[0].time, '09:15', '09:15 breakout bar must trigger immediately without ORB lag');
  assert.equal(rOrb.events[0].action, 'BUY_DAYTRADE');

  // 2. L2 BUY_VWAP_PULLBACK: rally above VWAP, pull back to touch VWAP, then red volume expansion bar -> BUY_VWAP_PULLBACK
  const dt = new Engine.DaytradeStrategy(Engine.DEFAULT_DUAL_CONFIG.modes.DAYTRADE, 'GREEN');
  const l2 = dt.evaluate(
    makeSnap({
      price: 103.2,
      prev_close: 100.0,
      est_vwap: 102.6,
      orb_high: 104.5, // below ORB high so L1 does NOT trigger
      est_vol: 2100, // below 1.8x so L1 does NOT trigger
      outer_ratio: 0.60,
      bar5m_is_red: true,
      bar5m_close: 103.2,
      bar5m_vol: 320,
      bar5m_avg_vol3: 180,
      touched_vwap_from_above: true,
    }),
    pre,
    null
  );
  assert.equal(l2.action, 'BUY_VWAP_PULLBACK');
  assert.equal(Engine.mapActionToDecision3(l2.action, l2.extra).key, 'BUY');
});

test('evaluateSwingRadarSignal evaluates screening strategy trigger, pullback, overheat cap, near-trigger, and stop break', () => {
  const planBuy = {
    code: '2474',
    actionTag: 'BUY',
    triggerPrice: 199.4,
    stopLoss: 189.82,
    maxGapUpPrice: 205.97,
    strategies: ['🚀主升'],
  };
  const planWait = {
    code: '2548',
    actionTag: 'WAIT_PULLBACK',
    triggerPrice: 97.35,
    stopLoss: 94.74,
    maxGapUpPrice: 101.53,
    strategies: ['🚀主升'],
  };
  const preBuy = { ...BASE_PRE, symbol: '2474', n_high: 204.0, key_low: 188.0, vol_5d: 2000, ma5: 196.0 };
  const preWait = { ...BASE_PRE, symbol: '2548', n_high: 100.0, key_low: 93.0, vol_5d: 2000, ma5: 96.5 };

  // 1. Direct BUY screening strategy trigger hit with VWAP + vol + outer ratio confirmation
  const trig = Engine.evaluateSwingRadarSignal(
    makeSnap({
      symbol: '2474',
      ts: '10:05',
      price: 201.0,
      prev_close: 199.0,
      est_vwap: 199.8,
      est_vol: 2800, // 1.4x
      outer_ratio: 0.62,
      bar5m_is_red: true,
    }),
    preBuy,
    planBuy,
    'YELLOW'
  );
  assert.equal(trig.action, 'SWING_BUY_TRIGGER');
  assert.equal(trig.trigger_price, 199.4);
  assert.equal(trig.stop_price, 189.82);

  // 2. WAIT_PULLBACK screening strategy pulls back to trigger zone & bounces above VWAP
  const pb = Engine.evaluateSwingRadarSignal(
    makeSnap({
      symbol: '2548',
      ts: '10:30',
      price: 97.8,
      prev_close: 98.1,
      est_vwap: 97.5,
      est_vol: 2200,
      outer_ratio: 0.60,
      bar5m_is_red: true,
    }),
    preWait,
    planWait,
    'YELLOW'
  );
  assert.equal(pb.action, 'SWING_PULLBACK_ENTRY');

  // 3. Gap up above +3.5% cap -> SWING_GAP_OVERHEAT (no chasing)
  const overheat = Engine.evaluateSwingRadarSignal(
    makeSnap({
      symbol: '2548',
      ts: '09:30',
      price: 103.5,
      prev_close: 98.1,
      est_vwap: 102.0,
      est_vol: 4000,
      outer_ratio: 0.70,
      bar5m_is_red: true,
    }),
    preWait,
    planWait,
    'YELLOW'
  );
  assert.equal(overheat.action, 'SWING_GAP_OVERHEAT');

  // 4. Within 2% below trigger -> SWING_NEAR_TRIGGER
  const near = Engine.evaluateSwingRadarSignal(
    makeSnap({
      symbol: '2474',
      ts: '10:15',
      price: 197.0,
      prev_close: 199.0,
      est_vwap: 198.2,
      est_vol: 1800,
      outer_ratio: 0.50,
      bar5m_is_red: false,
    }),
    preBuy,
    planBuy,
    'YELLOW'
  );
  assert.equal(near.action, 'SWING_NEAR_TRIGGER');

  // 5. Breaks screening strategy stop loss -> SWING_STOP_BREAK (CRITICAL)
  const stopHit = Engine.evaluateSwingRadarSignal(
    makeSnap({
      symbol: '2548',
      ts: '11:00',
      price: 94.5,
      prev_close: 98.1,
      est_vwap: 96.0,
      est_vol: 2500,
      outer_ratio: 0.35,
      bar5m_is_red: false,
    }),
    preWait,
    planWait,
    'YELLOW'
  );
  assert.equal(stopHit.action, 'SWING_STOP_BREAK');
  assert.equal(stopHit.priority, 'CRITICAL');

  // 6. RED regime blocks new swing entries (WAIT) while keeping stop alerts active
  const redWait = Engine.evaluateSwingRadarSignal(
    makeSnap({ symbol: '2474', ts: '10:05', price: 201.0, prev_close: 199.0, est_vwap: 199.8, est_vol: 2800, outer_ratio: 0.62 }),
    preBuy,
    planBuy,
    'RED'
  );
  assert.equal(redWait.action, 'WAIT');

  // 7. sortRadarRows ranks SWING triggers > SWING_STOP_BREAK > SWING_NEAR_TRIGGER > WAIT > error
  const sorted = Engine.sortRadarRows([
    { radarMode: 'SWING', code: '1101', action: 'WAIT', volRatio: 0.8, outerRatio: 0.5, strategyCount: 1 },
    { radarMode: 'SWING', code: '2474', action: 'SWING_NEAR_TRIGGER', volRatio: 1.1, outerRatio: 0.55, strategyCount: 1 },
    { radarMode: 'SWING', code: '2548', action: 'SWING_STOP_BREAK', volRatio: 1.3, outerRatio: 0.35, strategyCount: 1 },
    { radarMode: 'SWING', code: '4919', action: 'SWING_BUY_TRIGGER', volRatio: 1.6, outerRatio: 0.64, strategyCount: 2 },
    { radarMode: 'SWING', code: '9999', error: 'timeout' },
  ]);
  assert.deepEqual(
    sorted.map((r) => r.code),
    ['4919', '2548', '2474', '1101', '9999']
  );

  // 8. UI wiring & plain-language walker exemption check
  const rootDir = path.resolve(__dirname, '../..');
  const uiSrc = fs.readFileSync(path.join(rootDir, 'realtime-signal-ui-v1.js'), 'utf8');
  assert.match(uiSrc, /data-rt-radar-mode="SWING"/);
  assert.match(uiSrc, /data-rt-swing-src=/);
  assert.match(uiSrc, /盤中多檔波段雷達/);
  assert.match(uiSrc, /id="rtNotifyTestBtnV96"/);
  assert.match(uiSrc, /id="rtRadarNotifyTestBtnV96"/);
  assert.match(uiSrc, /testRealtimeNotification/);
  assert.doesNotMatch(uiSrc, /rt-desktop-notify-only/, 'notification controls must be available on mobile too');
  assert.ok(fs.existsSync(path.join(rootDir, 'manifest.webmanifest')));
  assert.ok(fs.existsSync(path.join(rootDir, 'sw-notify.js')));
  const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  const radarSkipMatches = html.match(/#stockPanelHeadingV93,\.strategy-action-pill,\.strategy-action-text,#stockRealtimeRadarV94/g) || [];
  assert.equal(radarSkipMatches.length, 3);
});

test('DaytradeStrategy uses position-scoped trailing stops, filters deep VWAP breakdowns, and enforces anti-chase & same-side stop caps', () => {
  const pre3605 = { ...BASE_PRE, symbol: '3605', atr14: 9.66, vol_5d: 7120, hvn_support: 121.38 };
  const dt = new Engine.DaytradeStrategy(Engine.DEFAULT_DUAL_CONFIG.modes.DAYTRADE, 'YELLOW');

  // 1. Short position with lowest_since_entry=126.0 must NOT be stopped out by pre-entry intraday_low=122.5
  const shortPos = {
    symbol: '3605',
    mode: 'DAYTRADE',
    side: 'SHORT',
    entry_price: 128.0,
    lowest_since_entry: 126.0,
    held_minutes: 25,
  };
  const holdShort = dt.evaluate(
    makeSnap({
      symbol: '3605',
      now_minutes: 11 * 60 + 45,
      price: 128.5,
      prev_close: 125.5,
      limit_up: 138.0,
      intraday_low: 122.5,
      orb_high: 133.0,
      est_vwap: 129.83,
      consec_above_vwap: 0,
    }),
    pre3605,
    shortPos
  );
  assert.equal(holdShort.action, 'HOLD', 'pre-entry opening low must not falsely trigger STOP_LOSS_HARD on a later short');

  // 2. Long entry blocked when too close to limit-up (<=3.5%) or stretched >2.2% above VWAP
  const nearLuLong = dt.evaluate(
    makeSnap({
      symbol: '3605',
      now_minutes: 10 * 60 + 5,
      price: 133.5,
      prev_close: 125.5,
      limit_up: 138.0,
      est_vwap: 130.15,
      orb_high: 133.0,
      est_vol: 33000,
      outer_ratio: 0.72,
      bar5m_is_red: true,
    }),
    pre3605,
    null
  );
  assert.equal(nearLuLong.action, 'WAIT');
  assert.match(nearLuLong.reason, /距漲停/);

  const stretchedLong = dt.evaluate(
    makeSnap({
      symbol: '2330',
      now_minutes: 10 * 60 + 5,
      price: 105.0,
      prev_close: 100.0,
      limit_up: 110.0, // distLu = 4.55% > 3.5%
      est_vwap: 102.2, // stretch = +2.74% > 2.2%
      orb_high: 104.5,
      est_vol: 5000,
      outer_ratio: 0.72,
      bar5m_is_red: true,
    }),
    BASE_PRE,
    null
  );
  assert.equal(stretchedLong.action, 'WAIT', 'stretched breakout >2.2% above VWAP should not be chased');

  // 3. Same-side stop-loss cap blocks repeated LONG re-entry after 1 losing stop, while still permitting SHORT
  const cappedLong = dt.evaluate(makeSnap(), BASE_PRE, null, { sideStopCounts: { LONG: 1, SHORT: 0 } });
  assert.equal(cappedLong.action, 'WAIT');
  assert.match(cappedLong.reason, /今日做多已停損/);

  // 4. Deep VWAP breakdown (>0.8% below VWAP for 2 bars + low < -1.2%) must NOT falsely trigger L2 BUY_VWAP_PULLBACK
  const deadCatBars = [
    { time: '09:00', open: 125.5, high: 127.5, low: 122.5, close: 125.5, volume: 0 },
    { time: '09:05', open: 125.5, high: 132.5, low: 124.5, close: 132.5, volume: 3153000 },
    { time: '09:10', open: 132.0, high: 133.0, low: 129.0, close: 130.5, volume: 1862000 },
    { time: '09:15', open: 130.5, high: 131.0, low: 127.0, close: 127.5, volume: 1411000 },
    { time: '09:20', open: 127.5, high: 129.5, low: 127.0, close: 128.5, volume: 976000 },
    { time: '09:25', open: 128.5, high: 131.0, low: 127.5, close: 130.0, volume: 1551000 },
  ];
  const rDeadCat = Engine.replayIntradaySignals({
    bars5m: deadCatBars,
    mis: { code: '3605', date: '2026-12-04', prevClose: 125.5, upperLimit: 138.0, lowerLimit: 113.0 },
    premarket: pre3605,
    mode: 'DAYTRADE',
    marketRegime: 'YELLOW',
  });
  assert.equal(rDeadCat.summary.entryCount, 0, 'deep breakdown bounce back across VWAP must not trigger BUY_VWAP_PULLBACK');
});
