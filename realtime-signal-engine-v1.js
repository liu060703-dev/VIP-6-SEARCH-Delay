/* ============================================================================
 * 孫悟空STOCK V9.3｜盤中證交所即時買進／賣出訊號引擎 (realtime-signal-engine-v1.js)
 * ----------------------------------------------------------------------------
 * 1:1 忠實移植使用者 Python 規格 evaluate_realtime_signal(now_time, premarket, rt, bar5m, position)：
 *   - 持倉風控（優先）：STOP_LOSS_HARD (KEY_LOW / k*ATR)、STOP_LOSS_SOFT (連2根5分K破VWAP / 13:10失守MA5)、TRIM (1.5ATR+2.5x爆量+高點回吐3%)、HOLD
 *   - 空手進場：時段閘門 (09:20~13:15)、五檔價差閘門 (>0.5% WATCH)、策略A BUY_BREAKOUT、策略B BUY_PULLBACK、WAIT
 * ============================================================================ */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ShitouRealtimeSignalV1 = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SCHEMA = 'shitou-realtime-signal-v1';

  function round2(v) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
  }

  function parseTimeMinutes(nowTime) {
    if (typeof nowTime === 'number' && Number.isFinite(nowTime)) return nowTime;
    if (nowTime && typeof nowTime === 'object' && Number.isFinite(nowTime.hour) && Number.isFinite(nowTime.minute)) {
      return nowTime.hour * 60 + nowTime.minute;
    }
    const s = String(nowTime || '').trim();
    const m = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
    if (m) return Number(m[1]) * 60 + Number(m[2]);
    // Default: current Asia/Taipei HH:MM
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Taipei',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })
        .formatToParts(new Date())
        .map((x) => [x.type, Number(x.value)])
    );
    return (parts.hour || 0) * 60 + (parts.minute || 0);
  }

  const T_0920 = 9 * 60 + 20;
  const T_1000 = 10 * 60;
  const T_1130 = 11 * 60 + 30;
  const T_1310 = 13 * 60 + 10;
  const T_1315 = 13 * 60 + 15;

  /**
   * 1:1 對應 Python evaluate_realtime_signal(now_time, premarket, rt, bar5m, position)
   */
  function evaluateRealtimeSignal({ now_time, premarket, rt, bar5m, position = null }) {
    const nowMin = parseTimeMinutes(now_time);
    const p = rt?.price;
    if (p === null || p === undefined || !Number.isFinite(Number(p)) || Number(p) <= 0) {
      return { action: 'DATA_STALE', reason: '無有效成交價', stop_price: null };
    }
    const price = Number(p);
    const atr = Number(premarket?.ATR14) || 0;
    const ask1 = Number(rt?.ask1) || 0;
    const bid1 = Number(rt?.bid1) || 0;
    const spread_pct = ask1 > 0 && bid1 > 0 ? (ask1 - bid1) / price : 0.0;

    // --- 1. 已持倉：優先檢查風控與出場（賣出邏輯） ---
    if (position !== null && position !== undefined) {
      const k = position.is_daytrade ? 0.6 : 1.5;
      const intradayHigh = Number(rt?.intraday_high) > 0 ? Number(rt.intraday_high) : price;
      const atr_stop = round2(intradayHigh - k * atr);
      const keyLow = Number(premarket?.KEY_LOW) || 0;
      const hard_stop = round2(Math.max(keyLow, atr_stop));

      if (price < keyLow) {
        return {
          action: 'STOP_LOSS_HARD',
          reason: `跌破關鍵結構低點 ${keyLow}`,
          stop_price: hard_stop,
          spread_pct,
          k,
          atr_stop,
        };
      }
      if (price <= atr_stop) {
        return {
          action: 'STOP_LOSS_HARD',
          reason: `觸及 ${k}x ATR 移動停損 ${atr_stop}`,
          stop_price: hard_stop,
          spread_pct,
          k,
          atr_stop,
        };
      }
      if ((Number(bar5m?.consec_below_vwap) || 0) >= 2) {
        return {
          action: 'STOP_LOSS_SOFT',
          reason: '連續2根5分K收破均價線(VWAP)',
          stop_price: hard_stop,
          spread_pct,
          k,
          atr_stop,
        };
      }
      if (nowMin >= T_1310 && Number(premarket?.MA5) > 0 && price < Number(premarket.MA5)) {
        return {
          action: 'STOP_LOSS_SOFT',
          reason: `13:10尾盤確認失守5日線 ${premarket.MA5}`,
          stop_price: hard_stop,
          spread_pct,
          k,
          atr_stop,
        };
      }

      // 分批減碼條件
      const entryPrice = Number(position.entry_price) || price;
      const unrealized = price - entryPrice;
      const pullback_from_high = intradayHigh > 0 ? (intradayHigh - price) / intradayHigh : 0;
      if (
        atr > 0 &&
        unrealized >= 1.5 * atr &&
        Number(rt?.est_vol || 0) >= 2.5 * Number(premarket?.VOL_5D || 0) &&
        Number(premarket?.VOL_5D || 0) > 0 &&
        pullback_from_high >= 0.03
      ) {
        return {
          action: 'TRIM',
          reason: '達獲利目標且爆量留長上影線回吐',
          stop_price: hard_stop,
          spread_pct,
          k,
          atr_stop,
          unrealized: round2(unrealized),
          pullback_from_high,
        };
      }

      return {
        action: 'HOLD',
        reason: '結構與均價線防守有效',
        stop_price: hard_stop,
        spread_pct,
        k,
        atr_stop,
        unrealized: round2(unrealized),
      };
    }

    // --- 2. 空手狀態：檢查進場條件（買進邏輯） ---
    const keyLow = Number(premarket?.KEY_LOW) || null;
    if (!(nowMin >= T_0920 && nowMin <= T_1315)) {
      return {
        action: 'WAIT',
        reason: '非設定進場時段(避開開盤雜訊/收盤撮合)',
        stop_price: keyLow,
        spread_pct,
      };
    }

    if (spread_pct > 0.005) {
      return {
        action: 'WATCH',
        reason: `五檔價差過大(${(spread_pct * 100).toFixed(2)}%)，暫不追價`,
        stop_price: keyLow,
        spread_pct,
      };
    }

    const prevClose = Number(rt?.prev_close) || price;
    const chg_pct = prevClose > 0 ? (price - prevClose) / prevClose : 0;

    // 策略 A：強勢突破
    if (
      nowMin <= T_1130 &&
      price >= Number(premarket?.N_HIGH) &&
      price >= Number(rt?.est_vwap) &&
      chg_pct < 0.07 &&
      Number(premarket?.VOL_5D || 0) > 0 &&
      Number(rt?.est_vol || 0) >= 1.5 * Number(premarket.VOL_5D) &&
      Number(rt?.outer_ratio || 0) >= 0.60 &&
      Boolean(bar5m?.is_red)
    ) {
      return {
        action: 'BUY_BREAKOUT',
        reason: '量價共振突破N字頸線並站穩VWAP',
        stop_price: keyLow,
        spread_pct,
        chg_pct,
      };
    }

    // 策略 B：回測轉強
    if (
      nowMin >= T_1000 &&
      Boolean(bar5m?.touched_support) &&
      Number(bar5m?.close || 0) >= Number(rt?.est_vwap || 0) &&
      Number(bar5m?.vol || 0) > Number(bar5m?.avg_vol_3 || 0) &&
      Number(rt?.outer_ratio || 0) >= 0.55 &&
      price > Number(premarket?.KEY_LOW || 0)
    ) {
      return {
        action: 'BUY_PULLBACK',
        reason: '回測支撐有守且5分K出量重站VWAP',
        stop_price: keyLow,
        spread_pct,
        chg_pct,
      };
    }

    return {
      action: 'WAIT',
      reason: '未達買進觸發條件',
      stop_price: keyLow,
      spread_pct,
      chg_pct,
    };
  }

  /**
   * 從個股已完成日K序列建立盤前快取 (premarket)：
   * N_HIGH, KEY_LOW, HVN_SUPPORT, HVN_RESIST, ATR14, VOL_5D (張), BB_UPPER, BB_MID, MA5
   */
  function computePremarketCache(dailySeries, { excludeDate = '', volumeInShares = true } = {}) {
    const raw = (Array.isArray(dailySeries) ? dailySeries : [])
      .filter((b) => b && Number(b.close) > 0 && (!excludeDate || String(b.date || '').slice(0, 10) !== excludeDate))
      .map((b) => {
        const volRaw = Number(b.volume ?? b.lots ?? 0);
        const volLots = volumeInShares ? volRaw / 1000 : volRaw;
        return {
          date: String(b.date || '').slice(0, 10),
          open: Number(b.open) || Number(b.close),
          high: Number(b.high) || Number(b.close),
          low: Number(b.low) || Number(b.close),
          close: Number(b.close),
          volLots: Number.isFinite(volLots) ? volLots : 0,
        };
      })
      .sort((a, b) => a.date.localeCompare(b.date));

    if (raw.length < 5) return null;
    const n = raw.length;
    const last = raw[n - 1];

    // MA5 & VOL_5D (lots)
    const last5 = raw.slice(-5);
    const MA5 = round2(last5.reduce((s, b) => s + b.close, 0) / last5.length);
    const VOL_5D = Math.round(last5.reduce((s, b) => s + b.volLots, 0) / last5.length);

    // BB(20, 2)
    const win20 = raw.slice(-Math.min(20, n));
    const bbMidRaw = win20.reduce((s, b) => s + b.close, 0) / win20.length;
    const variance = win20.reduce((s, b) => s + (b.close - bbMidRaw) ** 2, 0) / win20.length;
    const BB_MID = round2(bbMidRaw);
    const BB_UPPER = round2(bbMidRaw + 2 * Math.sqrt(variance));

    // ATR(14)
    const trList = [];
    for (let i = Math.max(1, n - 14); i < n; i++) {
      const cur = raw[i];
      const prev = raw[i - 1];
      const tr = Math.max(cur.high - cur.low, Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close));
      trList.push(tr);
    }
    const ATR14 = round2(trList.length ? trList.reduce((s, v) => s + v, 0) / trList.length : last.high - last.low);

    // N_HIGH (10-day breakout neckline high) & KEY_LOW (5-day structural low)
    const win10 = raw.slice(-Math.min(10, n));
    const N_HIGH = round2(Math.max(...win10.map((b) => b.high)));
    const KEY_LOW = round2(Math.min(...last5.map((b) => b.low)));

    // Simple 20-bin Volume Profile over last 60 sessions for HVN_SUPPORT & HVN_RESIST
    const win60 = raw.slice(-Math.min(60, n));
    const minP = Math.min(...win60.map((b) => b.low));
    const maxP = Math.max(...win60.map((b) => b.high));
    const bins = 20;
    const step = (maxP - minP) / bins || 1;
    const hist = new Array(bins).fill(0);
    for (const b of win60) {
      const mid = (b.high + b.low + b.close) / 3;
      const idx = Math.max(0, Math.min(bins - 1, Math.floor((mid - minP) / step)));
      hist[idx] += b.volLots;
    }
    let bestSupVol = -1;
    let HVN_SUPPORT = KEY_LOW;
    let bestResVol = -1;
    let HVN_RESIST = N_HIGH;
    for (let i = 0; i < bins; i++) {
      const binPrice = minP + (i + 0.5) * step;
      if (binPrice <= last.close && hist[i] > bestSupVol) {
        bestSupVol = hist[i];
        HVN_SUPPORT = round2(binPrice);
      }
      if (binPrice > last.close && hist[i] > bestResVol) {
        bestResVol = hist[i];
        HVN_RESIST = round2(binPrice);
      }
    }

    return {
      asOfDate: last.date,
      N_HIGH,
      KEY_LOW,
      HVN_SUPPORT,
      HVN_RESIST,
      ATR14,
      VOL_5D,
      BB_UPPER,
      BB_MID,
      MA5,
    };
  }

  /**
   * 從證交所 MIS 即時報價 + 當日 5 分 K 衍生 rt 與 bar5m 物件
   */
  function deriveRealtimeAndBar5m({ mis, bars5m = [], premarket = null, nowTime = null }) {
    const price = Number(mis?.price) > 0 ? Number(mis.price) : null;
    const prev_close = Number(mis?.prevClose) > 0 ? Number(mis.prevClose) : price || 0;
    const open = Number(mis?.open) > 0 ? Number(mis.open) : price || prev_close;
    const intraday_high = Number(mis?.high) > 0 ? Number(mis.high) : Math.max(price || 0, open || 0);
    const intraday_low = Number(mis?.low) > 0 ? Number(mis.low) : Math.min(price || Infinity, open || Infinity);
    const cumLots = Number(mis?.volumeLots) || 0;
    const ask1 = Number(mis?.asks?.[0]?.price) || 0;
    const bid1 = Number(mis?.bids?.[0]?.price) || 0;

    // Elapsed trading minutes (09:00 .. 13:30 = 270 min) for full-day projected volume est_vol
    const nowMin = parseTimeMinutes(nowTime || mis?.time || '');
    let est_vol = cumLots;
    if (nowMin >= 9 * 60 + 1 && nowMin < 13 * 60 + 30) {
      const elapsed = Math.max(5, nowMin - 9 * 60);
      est_vol = Math.round((cumLots * 270) / elapsed);
    }

    // Build real 5m VWAP, consecutive below VWAP, 5m bar stats, and outer ratio when intraday 5m bars exist
    const valid5m = (Array.isArray(bars5m) ? bars5m : []).filter((b) => Number(b?.close) > 0);
    let est_vwap = price ? round2((intraday_high + intraday_low + price) / 3) : null;
    let consec_below_vwap = 0;
    let bar5mClose = price || 0;
    let bar5mIsRed = price !== null ? price >= open : false;
    let bar5mVol = 0;
    let bar5mAvgVol3 = 0;
    let outer_ratio = 0.5;
    let touched_support = false;

    const supportRef = Math.max(Number(premarket?.HVN_SUPPORT) || 0, Number(premarket?.KEY_LOW) || 0);

    if (valid5m.length >= 1) {
      let pvSum = 0;
      let vSum = 0;
      let upVol = 0;
      let downVol = 0;
      const vwapSeries = [];

      for (const b of valid5m) {
        const o = Number(b.open) || Number(b.close);
        const h = Number(b.high) || Number(b.close);
        const l = Number(b.low) || Number(b.close);
        const c = Number(b.close);
        const v = Math.max(0, Number(b.volumeLots ?? (Number(b.volume || 0) / 1000)) || 0);
        const tp = (h + l + c) / 3;
        pvSum += tp * Math.max(v, 0.001);
        vSum += Math.max(v, 0.001);
        const curVwap = pvSum / vSum;
        vwapSeries.push(curVwap);
        if (c >= o) upVol += v;
        else downVol += v;
      }

      est_vwap = round2(vwapSeries[vwapSeries.length - 1]);
      const lastBar = valid5m[valid5m.length - 1];
      bar5mClose = Number(lastBar.close);
      bar5mIsRed = bar5mClose >= (Number(lastBar.open) || bar5mClose);
      bar5mVol = Math.round(Number(lastBar.volumeLots ?? (Number(lastBar.volume || 0) / 1000)) || 0);

      const prior3 = valid5m.slice(Math.max(0, valid5m.length - 4), valid5m.length - 1);
      bar5mAvgVol3 = prior3.length
        ? Math.round(prior3.reduce((s, b) => s + (Number(b.volumeLots ?? (Number(b.volume || 0) / 1000)) || 0), 0) / prior3.length)
        : bar5mVol;

      for (let i = valid5m.length - 1; i >= 0; i--) {
        if (Number(valid5m[i].close) < vwapSeries[i]) consec_below_vwap += 1;
        else break;
      }

      const recentTouchBars = valid5m.slice(-6);
      const refFloor = Math.max(supportRef, est_vwap || 0);
      touched_support =
        refFloor > 0 &&
        recentTouchBars.some((b) => Number(b.low) <= refFloor * 1.008 && Number(b.close) >= (Number(premarket?.KEY_LOW) || 0));

      const totDirVol = upVol + downVol;
      if (totDirVol > 0) {
        outer_ratio = Math.round((upVol / totDirVol) * 1000) / 1000;
      }
    } else if (price !== null) {
      // Fallback when only MIS snapshot is available (no 5m bars)
      const range = intraday_high - intraday_low;
      const posRatio = range > 0 ? (price - intraday_low) / range : 0.5;
      const bidSum = (mis?.bids || []).reduce((s, x) => s + (Number(x.vol) || 0), 0);
      const askSum = (mis?.asks || []).reduce((s, x) => s + (Number(x.vol) || 0), 0);
      const bookRatio = bidSum + askSum > 0 ? bidSum / (bidSum + askSum) : 0.5;
      outer_ratio = Math.round((posRatio * 0.6 + bookRatio * 0.4) * 1000) / 1000;
      if (supportRef > 0 && intraday_low <= supportRef * 1.008) touched_support = true;
      if (est_vwap && price < est_vwap) consec_below_vwap = 1;
    }

    return {
      rt: {
        price,
        prev_close,
        open,
        est_vwap,
        est_vol,
        cum_vol: cumLots,
        outer_ratio,
        intraday_high,
        intraday_low: Number.isFinite(intraday_low) ? intraday_low : price,
        ask1,
        bid1,
      },
      bar5m: {
        close: bar5mClose,
        is_red: bar5mIsRed,
        vol: bar5mVol,
        avg_vol_3: bar5mAvgVol3,
        consec_below_vwap,
        touched_support,
        barCount: valid5m.length,
      },
    };
  }

  return Object.freeze({
    SCHEMA,
    parseTimeMinutes,
    evaluateRealtimeSignal,
    computePremarketCache,
    deriveRealtimeAndBar5m,
  });
});
