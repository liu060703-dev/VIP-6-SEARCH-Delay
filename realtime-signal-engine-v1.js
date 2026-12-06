/* ============================================================================
 * 孫悟空STOCK V9.3｜雙模式盤中證交所即時買賣引擎 (realtime-signal-engine-v1.js)
 * ----------------------------------------------------------------------------
 * 1:1 移植使用者 Python 雙模式架構：
 *   1. IntradayAggregator：
 *      - 台股 U 型量能曲線預估全天量 (VOL_CURVE: 15m=16% .. 270m=100%)
 *      - 近似 VWAP、內外盤比 (prev_ask1 / prev_bid1 逐筆歸類)、連續無效報價 stale_count >= 3 -> DATA_STALE
 *      - 09:00–09:15 ORB 開盤區間高／低 (orb_high / orb_low)
 *      - 支撐區 ±0.5% 觸及偵測 (VWAP / HVN_SUPPORT)
 *      - 5 分 K 切分、前 3 根均量與連破 VWAP 統計
 *   2. DaytradeStrategy（⚡ 當沖即時模式）：
 *      - 持倉優先序：13:15 FORCE_CLOSE (CRITICAL) > 0.6x ATR / ORB_LOW STOP_LOSS_HARD (CRITICAL)
 *                    > 1R 達標且外盤轉弱(<48%) TAKE_PROFIT > 時間停損 (30分未發動0.3ATR) > 連2根5分K破VWAP > HOLD
 *      - 空手進場：大盤紅燈防禦 > 09:15–11:30 時窗 > 價差 ≤0.35% > 破ORB高＋站VWAP＋漲幅<6.5%＋U型量≥1.8x＋外盤≥62%＋紅5分K -> BUY_DAYTRADE
 *   3. SwingStrategy（📈 波段即時模式）：
 *      - 持倉優先序：破 KEY_LOW STOP_LOSS_HARD (CRITICAL) > 1.5x ATR STOP_LOSS_HARD (CRITICAL)
 *                    > 13:10 尾盤確認破 MA5 / 20MA中軌 STOP_LOSS_SOFT > 連2根5分K破VWAP > 1.5ATR+2.5x爆量+3%回吐 TRIM > HOLD
 *      - 空手進場：大盤紅燈防禦 > 價差 ≤0.50% > 劇本A BUY_BREAKOUT (09:20–11:30 破N字頸線) / 劇本B BUY_PULLBACK (10:00–13:15 回測支撐補量站VWAP)
 *   4. DualModeEngine：雙模式調度＋防抖冷卻 (CRITICAL 穿透冷卻)＋專屬推播格式 (ws_payload / telegram_text)
 * ============================================================================ */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ShitouRealtimeSignalV1 = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SCHEMA = 'shitou-realtime-dualmode-v3';

  // 台股開盤後累積分鐘對應的全日量占比（經驗 U 型曲線簡表）
  const VOL_CURVE = Object.freeze([
    [15, 0.16],
    [30, 0.25],
    [60, 0.38],
    [90, 0.48],
    [120, 0.56],
    [150, 0.64],
    [180, 0.72],
    [210, 0.80],
    [240, 0.89],
    [270, 1.00],
  ]);

  const DEFAULT_DUAL_CONFIG = Object.freeze({
    active_mode: 'BOTH', // "DAYTRADE" | "SWING" | "BOTH"
    market_regime: 'YELLOW', // "GREEN" | "YELLOW" | "RED"
    modes: Object.freeze({
      DAYTRADE: Object.freeze({
        enabled: true,
        alert_prefix: '⚡[當沖即時]',
        alert_channel: 'daytrade',
        entry_window: ['09:15', '11:30'],
        force_close_time: '13:15',
        atr_stop_k: 0.6,
        atr_target_k: 1.0,
        enable_time_stop: false,
        time_stop_minutes: 45,
        time_stop_min_atr_gain: 0,
        vwap_break_bars: 2,
        max_spread_pct: 0.0035,
        max_intraday_chg: 0.065,
        min_dist_to_limit_up_pct: 0.035,
        max_vwap_chase_pct: 0.022,
        max_same_side_stops_per_day: 1,
        min_vol_ratio: 1.8,
        min_outer_ratio: 0.62,
        min_outer_ratio_vwap: 0.58,
        cooldown_minutes: 5,
        regime_direction_map: Object.freeze({
          GREEN: Object.freeze(['LONG']),
          YELLOW: Object.freeze(['LONG', 'SHORT']),
          RED: Object.freeze(['SHORT']),
        }),
        short: Object.freeze({
          entry_window: ['09:15', '11:30'],
          atr_stop_k: 0.6,
          atr_target_k: 1.0,
          min_vol_ratio: 1.8,
          min_inner_ratio_orb: 0.62,
          min_inner_ratio_vwap: 0.58,
          vwap_reclaim_bars: 2,
          enforce_flat_restriction: true,
          block_near_limit_up_pct: 0.035,
          max_short_entry_chg: 0.065,
          max_drop_chg: -0.055,
          force_cover_near_limit_up_pct: 0.025,
          force_cover_chg: 0.075,
        }),
      }),
      SWING: Object.freeze({
        enabled: true,
        alert_prefix: '📈[波段即時]',
        alert_channel: 'swing',
        breakout_window: ['09:20', '11:30'],
        pullback_window: ['10:00', '13:15'],
        eod_confirm_time: '13:10',
        atr_stop_k: 1.5,
        atr_trim_k: 1.5,
        trim_vol_ratio: 2.5,
        trim_pullback_pct: 0.03,
        vwap_break_bars: 2,
        max_spread_pct: 0.005,
        max_intraday_chg: 0.07,
        min_vol_ratio_breakout: 1.5,
        min_outer_ratio_breakout: 0.60,
        min_outer_ratio_pullback: 0.55,
        cooldown_minutes: 10,
      }),
    }),
  });

  const ACTIONABLE = new Set([
    'BUY_DAYTRADE',
    'BUY_VWAP_PULLBACK',
    'SHORT_ORB_BREAK',
    'SHORT_VWAP_REJECT',
    'BUY_BREAKOUT',
    'BUY_PULLBACK',
    'TRIM',
    'TAKE_PROFIT',
    'STOP_LOSS_SOFT',
    'STOP_LOSS_HARD',
    'FORCE_CLOSE',
    'FORCE_COVER_SQUEEZE',
  ]);

  /**
   * 將引擎訊號正規化為明顯三態決策：BUY（買進）／ HOLD（持有）／ SELL（賣出）
   */
  function mapActionToDecision3(action, extra = {}) {
    const act = String(action || 'WAIT').toUpperCase();
    const side = String(extra?.side || 'LONG').toUpperCase();
    if (act === 'BUY_DAYTRADE' || act === 'BUY_VWAP_PULLBACK' || act === 'BUY_BREAKOUT' || act === 'BUY_PULLBACK') {
      const detail =
        act === 'BUY_DAYTRADE'
          ? '當沖作多進場'
          : act === 'BUY_VWAP_PULLBACK'
          ? '當沖回測VWAP低接'
          : '波段買進進場';
      return { key: 'BUY', label: '買進', detail };
    }
    if (
      act === 'SHORT_ORB_BREAK' ||
      act === 'SHORT_VWAP_REJECT' ||
      act === 'STOP_LOSS_HARD' ||
      act === 'STOP_LOSS_SOFT' ||
      act === 'FORCE_CLOSE' ||
      act === 'FORCE_COVER_SQUEEZE' ||
      act === 'TAKE_PROFIT' ||
      act === 'TRIM'
    ) {
      let detail = '賣出／出場';
      if (act === 'SHORT_ORB_BREAK' || act === 'SHORT_VWAP_REJECT') detail = '當沖放空賣出';
      else if (act === 'FORCE_COVER_SQUEEZE') detail = '防標借強制回補';
      else if (act === 'FORCE_CLOSE') detail = side === 'SHORT' ? '13:15空單回補' : '13:15多單平倉';
      else if (act === 'TAKE_PROFIT') detail = side === 'SHORT' ? '空單達標回補' : '達1R獲利了結';
      else if (act === 'TRIM') detail = '波段分批減碼';
      else if (act === 'STOP_LOSS_HARD') detail = side === 'SHORT' ? '空單硬停損回補' : '觸及硬停損賣出';
      else if (act === 'STOP_LOSS_SOFT') detail = side === 'SHORT' ? '空單軟停損回補' : '轉弱軟停損賣出';
      return { key: 'SELL', label: '賣出', detail };
    }
    return {
      key: 'HOLD',
      label: '持有',
      detail: act === 'HOLD' ? (side === 'SHORT' ? '空單續抱防守' : '多單續抱防守') : '觀望／維持現狀',
    };
  }

  function round2(v) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
  }

  function round3(v) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : null;
  }

  /**
   * 以 K 棒收盤位置 CLV = (收-低)/(高-低) 結合紅黑 K 方向估算單根 5 分 K 的主動外盤買氣比例
   */
  function estimateBarBuyFraction(open, high, low, close) {
    const o = Number(open) || Number(close) || 0;
    const h = Number(high) || Number(close) || 0;
    const l = Number(low) || Number(close) || 0;
    const c = Number(close) || 0;
    if (h > l) {
      const clv = (c - l) / (h - l);
      const dirBias = c > o ? 0.1 : c < o ? -0.1 : 0;
      return Math.max(0.08, Math.min(0.92, clv + dirBias));
    }
    if (c > o) return 0.72;
    if (c < o) return 0.28;
    return 0.5;
  }

  function parseHhmmMinutes(hhmm) {
    if (typeof hhmm === 'number' && Number.isFinite(hhmm)) return hhmm;
    if (hhmm instanceof Date) {
      const p = Object.fromEntries(
        new Intl.DateTimeFormat('en-US', {
          timeZone: 'Asia/Taipei',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        })
          .formatToParts(hhmm)
          .map((x) => [x.type, Number(x.value)])
      );
      return (p.hour || 0) * 60 + (p.minute || 0);
    }
    if (hhmm && typeof hhmm === 'object' && Number.isFinite(hhmm.hour) && Number.isFinite(hhmm.minute)) {
      return hhmm.hour * 60 + hhmm.minute;
    }
    const s = String(hhmm || '').trim();
    const m = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
    if (m) return Number(m[1]) * 60 + Number(m[2]);
    return parseHhmmMinutes(new Date());
  }

  function estimateFullVolU(nowMinutes, cumVol) {
    const mins = parseHhmmMinutes(nowMinutes) - 9 * 60;
    const cv = Math.max(0, Number(cumVol) || 0);
    if (mins <= 0) return cv;
    let ratio = 1.0;
    for (const [m, r] of VOL_CURVE) {
      if (mins <= m) {
        ratio = r;
        break;
      }
    }
    return Math.round((cv / Math.max(ratio, 0.05)) * 10) / 10;
  }

  /**
   * 維護單檔個股的近似 VWAP、內外盤比、U 型預估量、ORB 區間與 5 分 K 狀態
   */
  class IntradayAggregator {
    constructor(symbol) {
      this.symbol = String(symbol || '');
      this.last_price = null;
      this.stale_count = 0;
      this.prev_vol = 0;
      this.prev_ask1 = 0;
      this.prev_bid1 = 0;
      this.cum_pv = 0;
      this.outer_vol = 0;
      this.inner_vol = 0;
      this.orb_high = 0;
      this.orb_low = Infinity;

      this.cur_bucket = null;
      this.bar_open = 0;
      this.bar_high = 0;
      this.bar_low = Infinity;
      this.bar_close = 0;
      this.bar_vol = 0;
      this.closed_bar_vols = [];
      this.consec_below_vwap = 0;
      this.consec_above_vwap = 0;
      this.touched_support = false;
      this.was_below_vwap = false;
      this.touched_vwap_from_below = false;
      this.was_above_vwap = false;
      this.touched_vwap_from_above = false;
    }

    /**
     * 從歷史 5 分 K 陣列預熱聚合器（網頁首次點擊或重整時立刻重建真實 ORB、VWAP、連破/連站VWAP、回測支撐／反彈遇壓與 5 分 K 均量）
     */
    seedFrom5mBars(bars5m, pre, prevClose = 0) {
      const list = (Array.isArray(bars5m) ? bars5m : []).filter((b) => Number(b?.close) > 0);
      if (!list.length) return;
      let pvSum = 0;
      let vSum = 0;
      const recentFlows = [];
      const vols = [];
      const vwapSeries = [];
      let consecBelowRun = 0;
      let consecAboveRun = 0;
      let lastTouchBelowIdx = -99;
      let lastTouchAboveIdx = -99;

      for (let idx = 0; idx < list.length; idx++) {
        const b = list[idx];
        const tMin = parseHhmmMinutes(b.time || '09:00');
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

        const buyFrac = estimateBarBuyFraction(o, h, l, c);
        recentFlows.push({ buy: v * buyFrac, sell: v * (1 - buyFrac) });
        if (recentFlows.length > 6) recentFlows.shift();

        // 09:00–09:15 ORB 區間（前 3 根 5分K：09:00, 09:05, 09:10；09:15 為 09:15–09:20 第一根發動棒）
        if (tMin >= 9 * 60 && tMin < 9 * 60 + 15) {
          this.orb_high = Math.max(this.orb_high, h);
          this.orb_low = Math.min(this.orb_low, l);
        }

        // 支撐觸及 (±0.5%)
        const hvnSup = Number(pre?.hvn_support || pre?.HVN_SUPPORT || 0);
        if (
          Math.abs(l - curVwap) / Math.max(curVwap, 1e-6) <= 0.005 ||
          (hvnSup > 0 && Math.abs(l - hvnSup) / Math.max(hvnSup, 1e-6) <= 0.005)
        ) {
          this.touched_support = true;
        }

        // 若已連續 2 根深度破線／站線 (>0.8%)，重置原方向結構旗標，避免把深破後的反抽誤認成「回測有守」
        if (consecBelowRun >= 2) this.was_above_vwap = false;
        if (consecAboveRun >= 2) this.was_below_vwap = false;

        // 空方追蹤：曾跌破 VWAP 0.4% 以上，後續反彈觸及 VWAP 壓力帶 (-0.4%..+1.2%) 且收於 VWAP 之下
        if (l < curVwap * 0.996 || c < curVwap * 0.996) {
          this.was_below_vwap = true;
        }
        if (this.was_below_vwap && h >= curVwap * 0.996 && h <= curVwap * 1.012 && c < curVwap) {
          lastTouchBelowIdx = idx;
        }
        // 多方追蹤：曾站上 VWAP 0.4% 以上，後續拉回觸及 VWAP 支撐帶 (-1.2%..+0.4%) 未深破且收於 VWAP 之上
        if (h > curVwap * 1.004 || c > curVwap * 1.004) {
          this.was_above_vwap = true;
        }
        if (this.was_above_vwap && l >= curVwap * 0.988 && l <= curVwap * 1.004 && c > curVwap) {
          lastTouchAboveIdx = idx;
        }

        if (c < curVwap * 0.992) {
          consecBelowRun += 1;
          consecAboveRun = 0;
        } else if (c > curVwap * 1.008) {
          consecAboveRun += 1;
          consecBelowRun = 0;
        } else {
          consecBelowRun = 0;
          consecAboveRun = 0;
        }
        vols.push(Math.round(v));
      }

      this.touched_vwap_from_below = list.length - 1 - lastTouchBelowIdx <= 2;
      this.touched_vwap_from_above = list.length - 1 - lastTouchAboveIdx <= 2;

      const upVol = recentFlows.reduce((s, f) => s + f.buy, 0);
      const downVol = recentFlows.reduce((s, f) => s + f.sell, 0);
      const last = list[list.length - 1];
      this.cum_pv = pvSum;
      this.prev_vol = Math.round(vSum);
      this.outer_vol = Math.round(upVol);
      this.inner_vol = Math.round(downVol);
      this.last_price = Number(last.close);
      this.bar_open = Number(last.open) || Number(last.close);
      this.bar_high = Number(last.high) || Number(last.close);
      this.bar_low = Number(last.low) || Number(last.close);
      this.bar_close = Number(last.close);
      this.bar_vol = vols[vols.length - 1] || 0;
      this.closed_bar_vols = vols.slice(Math.max(0, vols.length - 6), Math.max(0, vols.length - 1));
      this.cur_bucket = Math.floor(parseHhmmMinutes(last.time || '13:25') / 5);

      let consecBelow = 0;
      for (let i = list.length - 1; i >= 0; i--) {
        if (Number(list[i].close) < vwapSeries[i]) consecBelow += 1;
        else break;
      }
      this.consec_below_vwap = consecBelow;

      let consecAbove = 0;
      for (let i = list.length - 1; i >= 0; i--) {
        if (Number(list[i].close) > vwapSeries[i]) consecAbove += 1;
        else break;
      }
      this.consec_above_vwap = consecAbove;

      if (!this.orb_high && prevClose > 0) {
        this.orb_high = Number(list[0].high) || prevClose;
        this.orb_low = Number(list[0].low) || prevClose;
      }
    }

    update(nowInput, raw, pre) {
      const nowMin = parseHhmmMinutes(nowInput);
      const tsIso = nowInput instanceof Date ? nowInput.toISOString() : new Date().toISOString();
      const rawZ = raw?.z !== undefined ? raw.z : raw?.price;
      let price = rawZ !== null && rawZ !== undefined && Number.isFinite(Number(rawZ)) && Number(rawZ) > 0 ? Number(rawZ) : null;
      const prevClose = Number(raw?.y ?? raw?.prevClose ?? 0) || 0;
      const rawH = Number(raw?.h ?? raw?.high ?? 0) || 0;
      const rawL = Number(raw?.l ?? raw?.low ?? 0) || 0;
      const limit_up = Number(raw?.u ?? raw?.upperLimit ?? raw?.limit_up ?? 0) || (prevClose > 0 ? round2(prevClose * 1.1) : 0);
      const limit_down = Number(raw?.w ?? raw?.lowerLimit ?? raw?.limit_down ?? 0) || (prevClose > 0 ? round2(prevClose * 0.9) : 0);
      const cumVol = Math.max(0, Math.round(Number(raw?.v ?? raw?.volumeLots ?? 0) || 0));
      const ask1 = Number(raw?.ask1 ?? raw?.asks?.[0]?.price ?? 0) || 0;
      const bid1 = Number(raw?.bid1 ?? raw?.bids?.[0]?.price ?? 0) || 0;

      if (price === null) {
        this.stale_count += 1;
        price = this.last_price !== null ? this.last_price : prevClose;
      } else {
        this.stale_count = 0;
        this.last_price = price;
      }

      const validPrice = this.stale_count >= 3 ? null : price;
      const deltaV = Math.max(0, cumVol - this.prev_vol);

      if (deltaV > 0 && price && price > 0) {
        this.cum_pv += deltaV * price;
        if (this.prev_ask1 > 0 && price >= this.prev_ask1) {
          this.outer_vol += deltaV;
        } else if (this.prev_bid1 > 0 && price <= this.prev_bid1) {
          this.inner_vol += deltaV;
        }
      }

      const denomVol = Math.max(cumVol, this.prev_vol);
      const est_vwap = denomVol > 0 && this.cum_pv > 0 ? round2(this.cum_pv / denomVol) : round2(price || prevClose);
      const totalClassified = this.outer_vol + this.inner_vol;
      const outer_ratio = totalClassified > 0 ? round3(this.outer_vol / totalClassified) : 0.5;
      const inner_ratio = round3(Math.max(0, Math.min(1, 1 - outer_ratio)));

      // 09:00–09:15 ORB 區間
      if (nowMin <= 9 * 60 + 15 && price) {
        this.orb_high = Math.max(this.orb_high, rawH || price);
        this.orb_low = Math.min(this.orb_low, rawL || price);
      }

      // 支撐觸及 (±0.5%)
      const hvnSup = Number(pre?.hvn_support ?? pre?.HVN_SUPPORT ?? 0);
      if (
        price &&
        ((est_vwap > 0 && Math.abs(price - est_vwap) / Math.max(est_vwap, 1e-6) <= 0.005) ||
          (hvnSup > 0 && Math.abs(price - hvnSup) / Math.max(hvnSup, 1e-6) <= 0.005))
      ) {
        this.touched_support = true;
      }

      // 5 分 K 切分與收棒統計（多空同步追蹤）
      const bucket = Math.floor(nowMin / 5);
      if (this.cur_bucket === null) {
        this.cur_bucket = bucket;
        this.bar_open = price || prevClose;
        this.bar_high = price || prevClose;
      } else if (bucket !== this.cur_bucket && deltaV > 0) {
        this.closed_bar_vols.push(this.bar_vol);
        this.closed_bar_vols = this.closed_bar_vols.slice(-5);
        if (this.bar_close < est_vwap) this.consec_below_vwap += 1;
        else this.consec_below_vwap = 0;
        if (this.bar_close > est_vwap) this.consec_above_vwap += 1;
        else this.consec_above_vwap = 0;
        this.cur_bucket = bucket;
        this.bar_open = price || this.bar_close;
        this.bar_high = price || this.bar_close;
        this.bar_vol = 0;
      }

      this.bar_high = Math.max(this.bar_high, price || 0);
      if (price && price > 0) this.bar_low = Math.min(this.bar_low, price);
      this.bar_close = price || this.bar_close;
      this.bar_vol += deltaV;

      // 若已連破／連站 VWAP >= 2 根且深度超過 0.8%，重置原方向追蹤避免假回測
      if (this.consec_below_vwap >= 2 && price && est_vwap > 0 && price < est_vwap * 0.992) {
        this.was_above_vwap = false;
        this.touched_vwap_from_above = false;
      }
      if (this.consec_above_vwap >= 2 && price && est_vwap > 0 && price > est_vwap * 1.008) {
        this.was_below_vwap = false;
        this.touched_vwap_from_below = false;
      }

      // 空方追蹤：跌破 VWAP 後反彈觸及 VWAP 壓力帶 (-0.4%..+1.2%) 遇壓旗標
      if (price && est_vwap > 0 && price < est_vwap * 0.996) {
        this.was_below_vwap = true;
      }
      if (
        this.was_below_vwap &&
        est_vwap > 0 &&
        this.bar_high >= est_vwap * 0.996 &&
        this.bar_high <= est_vwap * 1.012 &&
        price < est_vwap
      ) {
        this.touched_vwap_from_below = true;
      }
      // 多方追蹤：站上 VWAP 後拉回觸及 VWAP 支撐帶 (-1.2%..+0.4%) 守穩旗標
      if (price && est_vwap > 0 && price > est_vwap * 1.004) {
        this.was_above_vwap = true;
      }
      if (
        this.was_above_vwap &&
        est_vwap > 0 &&
        this.bar_low >= est_vwap * 0.988 &&
        this.bar_low <= est_vwap * 1.004 &&
        price > est_vwap
      ) {
        this.touched_vwap_from_above = true;
      }

      const tail3 = this.closed_bar_vols.slice(-3);
      const avgVol3 = tail3.length ? Math.round(tail3.reduce((s, v) => s + v, 0) / tail3.length) : 0;

      if (cumVol > this.prev_vol) this.prev_vol = cumVol;
      this.prev_ask1 = ask1;
      this.prev_bid1 = bid1;

      const spread_pct = price && ask1 > 0 && bid1 > 0 ? (ask1 - bid1) / price : 0.0;

      return {
        symbol: this.symbol,
        ts: tsIso,
        now_minutes: nowMin,
        price: validPrice,
        prev_close: prevClose,
        limit_up,
        limit_down,
        intraday_high: rawH || (price || 0),
        intraday_low: rawL || (price || 0),
        cum_vol: cumVol,
        est_vol: estimateFullVolU(nowMin, cumVol),
        est_vwap,
        outer_ratio,
        inner_ratio,
        ask1,
        bid1,
        spread_pct,
        orb_high: round2(this.orb_high || rawH || price || 0),
        orb_low: round2(this.orb_low !== Infinity ? this.orb_low : rawL || price || 0),
        bar5m_is_red: this.bar_close >= this.bar_open,
        bar5m_high: round2(this.bar_high),
        bar5m_close: round2(this.bar_close),
        bar5m_vol: this.bar_vol,
        bar5m_avg_vol3: avgVol3,
        consec_below_vwap: this.consec_below_vwap,
        consec_above_vwap: this.consec_above_vwap,
        touched_support: this.touched_support,
        touched_vwap_from_below: this.touched_vwap_from_below,
        touched_vwap_from_above: this.touched_vwap_from_above,
        stale_count: this.stale_count,
      };
    }
  }

  /**
   * 策略 1：⚡ 雙向當沖即時模式 (DaytradeStrategy：多空雙向＋大盤燈號自動切換＋防標借避雷)
   */
  class DaytradeStrategy {
    constructor(modeCfg = DEFAULT_DUAL_CONFIG.modes.DAYTRADE, marketRegime = 'YELLOW') {
      this.cfg = {
        ...DEFAULT_DUAL_CONFIG.modes.DAYTRADE,
        ...(modeCfg || {}),
        regime_direction_map: {
          ...DEFAULT_DUAL_CONFIG.modes.DAYTRADE.regime_direction_map,
          ...(modeCfg?.regime_direction_map || {}),
        },
        short: {
          ...DEFAULT_DUAL_CONFIG.modes.DAYTRADE.short,
          ...(modeCfg?.short || {}),
        },
      };
      this.market_regime = String(marketRegime || 'YELLOW').toUpperCase();
    }

    _allowedSides(directionOverride = null) {
      if (directionOverride === 'LONG') return ['LONG'];
      if (directionOverride === 'SHORT') return ['SHORT'];
      if (directionOverride === 'BOTH') return ['LONG', 'SHORT'];
      const routing = this.cfg.regime_direction_map || {
        GREEN: ['LONG'],
        YELLOW: ['LONG', 'SHORT'],
        RED: ['SHORT'],
      };
      return Array.from(routing[this.market_regime] || ['LONG']);
    }

    static distToLimitUp(price, limitUp) {
      const lu = Number(limitUp) || 0;
      if (lu <= 0) return 1.0;
      return (lu - Number(price || 0)) / lu;
    }

    evaluate(snap, pre, pos = null, opts = {}) {
      const p = snap?.price;
      if (p === null || p === undefined || !Number.isFinite(Number(p)) || Number(p) <= 0) {
        return {
          mode: 'DAYTRADE',
          symbol: snap?.symbol || '',
          action: 'DATA_STALE',
          reason: '連續無效報價',
          price: 0,
          stop_price: null,
          target_price: null,
          priority: 'NORMAL',
          extra: { side: pos?.side ? String(pos.side).toUpperCase() : 'LONG' },
        };
      }

      // 1. 已有持倉：依多空方向分派風控管理
      if (pos !== null && pos !== undefined) {
        const side = String(pos.side || 'LONG').toUpperCase();
        if (side === 'SHORT') return this._manageShortPosition(snap, pre, pos);
        return this._manageLongPosition(snap, pre, pos);
      }

      // 2. 空手狀態：依大盤燈號決定評估多方、空方或雙向
      const price = Number(p);
      const allowed = this._allowedSides(opts?.directionOverride || null);
      if (Number(snap.spread_pct) > this.cfg.max_spread_pct) {
        return {
          mode: 'DAYTRADE',
          symbol: snap.symbol,
          action: 'WATCH',
          reason: `五檔價差過寬(${(snap.spread_pct * 100).toFixed(2)}%)防滑價`,
          price,
          stop_price: null,
          target_price: null,
          priority: 'NORMAL',
          extra: { side: allowed[0] || 'LONG', allowed_sides: allowed },
        };
      }

      // 大盤 RED 優先／專屬走放空；YELLOW 則先檢查強訊號方向（並尊重單日同向停損上限）
      const sideStops = opts?.sideStopCounts || null;
      const maxSideStops = Number(this.cfg.max_same_side_stops_per_day) || 0;
      let blockedReason = '';

      if (allowed.includes('SHORT')) {
        if (sideStops && maxSideStops > 0 && (Number(sideStops.SHORT) || 0) >= maxSideStops) {
          blockedReason = `今日放空已停損 ${sideStops.SHORT} 次，暫停同向追空防雙巴`;
        } else {
          const shortSig = this._evaluateShortEntry(snap, pre);
          shortSig.extra = { ...(shortSig.extra || {}), allowed_sides: allowed };
          if (String(shortSig.action || '').startsWith('SHORT_')) return shortSig;
          if (allowed.length === 1 && allowed[0] === 'SHORT') return shortSig;
        }
      }

      if (allowed.includes('LONG')) {
        if (sideStops && maxSideStops > 0 && (Number(sideStops.LONG) || 0) >= maxSideStops) {
          blockedReason = `今日做多已停損 ${sideStops.LONG} 次，暫停同向追高防雙巴`;
        } else {
          const longSig = this._evaluateLongEntry(snap, pre);
          longSig.extra = { ...(longSig.extra || {}), allowed_sides: allowed };
          return longSig;
        }
      }

      return {
        mode: 'DAYTRADE',
        symbol: snap.symbol,
        action: 'WAIT',
        reason: blockedReason || `大盤 ${this.market_regime} 暫無符合方向之訊號`,
        price,
        stop_price: null,
        target_price: null,
        priority: 'NORMAL',
        extra: { side: allowed[0] || 'LONG', allowed_sides: allowed },
      };
    }

    // ---------- 空單持倉管理（防鎖漲停標借最優先） ----------
    _manageShortPosition(snap, pre, pos) {
      const price = Number(snap.price);
      const nowMin = parseHhmmMinutes(snap.now_minutes ?? snap.ts);
      const scfg = this.cfg.short;
      const atr = Number(pre?.atr14 ?? pre?.ATR14 ?? 0) || 0;
      const hvnSupport = Number(pre?.hvn_support ?? pre?.HVN_SUPPORT ?? 0) || 0;
      const forceCloseMin = parseHhmmMinutes(this.cfg.force_close_time);

      const prevClose = Math.max(Number(snap.prev_close) || price, 1e-6);
      const limitUp = Number(snap.limit_up) > 0 ? Number(snap.limit_up) : round2(prevClose * 1.1);
      const distLu = DaytradeStrategy.distToLimitUp(price, limitUp);
      const chgPct = (price - prevClose) / prevClose;
      const innerRatio = Number.isFinite(Number(snap.inner_ratio))
        ? Number(snap.inner_ratio)
        : round3(Math.max(0, Math.min(1, 1 - (Number(snap.outer_ratio) || 0.5))));

      const entryPrice = Number(pos.entry_price) || price;
      // 修正：優先以「進場後的持倉低點」計算移動停損，避免被進場前的開盤低點一檔洗出
      const refLow =
        Number(pos.lowest_since_entry) > 0
          ? Math.min(Number(pos.lowest_since_entry), entryPrice, price)
          : Number(snap.intraday_low) > 0
          ? Number(snap.intraday_low)
          : price;
      const atrStop = round2(refLow + scfg.atr_stop_k * atr);
      const orbHigh = Number(snap.orb_high) || 0;
      const validOrbHigh = orbHigh > entryPrice ? orbHigh : 0;
      const hardStop = round2(validOrbHigh > 0 ? Math.min(validOrbHigh, atrStop) : atrStop);
      const target = round2(Math.max(hvnSupport, entryPrice - scfg.atr_target_k * atr));

      // [熔斷 1] 近漲停鎖死防標借：最高優先權立即強制回補
      if (
        distLu <= scfg.force_cover_near_limit_up_pct ||
        chgPct >= scfg.force_cover_chg ||
        (limitUp > 0 && Number(snap.ask1) === 0 && price >= limitUp * 0.99)
      ) {
        return {
          mode: 'DAYTRADE',
          symbol: snap.symbol,
          action: 'FORCE_COVER_SQUEEZE',
          reason: `急拉距漲停僅 ${(distLu * 100).toFixed(1)}%（漲幅 ${(chgPct * 100).toFixed(1)}%），防鎖死標借費立即市價回補`,
          price,
          stop_price: hardStop,
          target_price: target,
          priority: 'CRITICAL',
          extra: { side: 'SHORT', dist_lu: distLu, limit_up: limitUp },
        };
      }

      // [熔斷 2] 13:15 當沖空單強制回補
      if (nowMin >= forceCloseMin) {
        return {
          mode: 'DAYTRADE',
          symbol: snap.symbol,
          action: 'FORCE_CLOSE',
          reason: `達 ${this.cfg.force_close_time} 空單強制結清，避免留倉借券風險`,
          price,
          stop_price: hardStop,
          target_price: target,
          priority: 'CRITICAL',
          extra: { side: 'SHORT', dist_lu: distLu, limit_up: limitUp },
        };
      }

      // [熔斷 3] 觸及 0.6x ATR 或突破開盤高點硬停損
      if (price >= hardStop) {
        return {
          mode: 'DAYTRADE',
          symbol: snap.symbol,
          action: 'STOP_LOSS_HARD',
          reason: `空單觸及硬停損回補價 ${hardStop}（${scfg.atr_stop_k}x ATR/ORB高點）`,
          price,
          stop_price: hardStop,
          target_price: target,
          priority: 'CRITICAL',
          extra: { side: 'SHORT', dist_lu: distLu, limit_up: limitUp },
        };
      }

      // [停利] 達 1R 或下方 HVN 支撐且賣壓轉弱（內盤比跌破 48%）
      if (price <= target && innerRatio < 0.48) {
        return {
          mode: 'DAYTRADE',
          symbol: snap.symbol,
          action: 'TAKE_PROFIT',
          reason: `觸及下方目標 ${target} 且殺盤動能鈍化（內盤比 ${(innerRatio * 100).toFixed(0)}%）`,
          price,
          stop_price: hardStop,
          target_price: target,
          priority: 'NORMAL',
          extra: { side: 'SHORT', dist_lu: distLu, limit_up: limitUp },
        };
      }

      // [軟停損] 可選 45 分鐘保本時間停損（僅虧損／打平時觸發，不洗出獲利單）or 連續 2 根 5 分 K 收盤站上 VWAP
      if (this.cfg.enable_time_stop) {
        const heldMins = Number.isFinite(Number(pos.held_minutes))
          ? Number(pos.held_minutes)
          : pos.entry_time
          ? Math.max(0, nowMin - parseHhmmMinutes(pos.entry_time))
          : 0;
        const minGain = Number(this.cfg.time_stop_min_atr_gain) || 0;
        const threshold = minGain > 0 ? minGain * atr : 0;
        if (heldMins >= this.cfg.time_stop_minutes && entryPrice - price <= threshold) {
          return {
            mode: 'DAYTRADE',
            symbol: snap.symbol,
            action: 'STOP_LOSS_SOFT',
            reason: `空單持倉逾 ${Math.floor(heldMins)} 分鐘未獲利（保本時間停損回補）`,
            price,
            stop_price: hardStop,
            target_price: target,
            priority: 'NORMAL',
            extra: { side: 'SHORT', dist_lu: distLu, limit_up: limitUp },
          };
        }
      }
      if ((Number(snap.consec_above_vwap) || 0) >= scfg.vwap_reclaim_bars) {
        return {
          mode: 'DAYTRADE',
          symbol: snap.symbol,
          action: 'STOP_LOSS_SOFT',
          reason: `連續 ${snap.consec_above_vwap} 根5分K站回VWAP，空方慣性失效`,
          price,
          stop_price: hardStop,
          target_price: target,
          priority: 'NORMAL',
          extra: { side: 'SHORT', dist_lu: distLu, limit_up: limitUp },
        };
      }

      return {
        mode: 'DAYTRADE',
        symbol: snap.symbol,
        action: 'HOLD',
        reason: '空方慣性有效，續抱觀察下方支撐',
        price,
        stop_price: hardStop,
        target_price: target,
        priority: 'NORMAL',
        extra: { side: 'SHORT', dist_lu: distLu, limit_up: limitUp },
      };
    }

    // ---------- 空手放空進場檢核（含避雷與雙劇本） ----------
    _evaluateShortEntry(snap, pre) {
      const price = Number(snap.price);
      const nowMin = parseHhmmMinutes(snap.now_minutes ?? snap.ts);
      const scfg = this.cfg.short;
      const [startMin, endMin] = scfg.entry_window.map(parseHhmmMinutes);
      const prevClose = Math.max(Number(snap.prev_close) || price, 1e-6);
      const limitUp = Number(snap.limit_up) > 0 ? Number(snap.limit_up) : round2(prevClose * 1.1);
      const distLu = DaytradeStrategy.distToLimitUp(price, limitUp);
      const chgPct = (price - prevClose) / prevClose;
      const innerRatio = Number.isFinite(Number(snap.inner_ratio))
        ? Number(snap.inner_ratio)
        : round3(Math.max(0, Math.min(1, 1 - (Number(snap.outer_ratio) || 0.5))));
      const atr = Number(pre?.atr14 ?? pre?.ATR14 ?? 0) || 0;
      const vol5d = Number(pre?.vol_5d ?? pre?.VOL_5D ?? 0) || 0;
      const hvnSupport = Number(pre?.hvn_support ?? pre?.HVN_SUPPORT ?? 0) || 0;
      const canDaytradeShort = pre?.can_daytrade_short !== undefined ? Boolean(pre.can_daytrade_short) : true;
      const isDisposition = Boolean(pre?.is_disposition);
      const belowFlatRestricted = Boolean(pre?.below_flat_restricted);

      const targetPx = round2(Math.max(hvnSupport, price - scfg.atr_target_k * atr));
      const vwapRef = Number(snap.est_vwap) > 0 ? Number(snap.est_vwap) : price;
      const vwapStop = round2(Math.min(vwapRef * 1.003, price + scfg.atr_stop_k * atr));

      if (!(nowMin >= startMin && nowMin <= endMin)) {
        return {
          mode: 'DAYTRADE',
          symbol: snap.symbol,
          action: 'WAIT',
          reason: `非當沖放空時窗（${scfg.entry_window.join('–')}）`,
          price,
          stop_price: vwapStop,
          target_price: targetPx,
          priority: 'NORMAL',
          extra: { side: 'SHORT', dist_lu: distLu, limit_up: limitUp },
        };
      }

      // --- 防標借／限空令硬性避雷檢查 ---
      if (!canDaytradeShort || isDisposition) {
        return {
          mode: 'DAYTRADE',
          symbol: snap.symbol,
          action: 'WAIT',
          reason: '標的禁先賣後買或處置股，跳過放空',
          price,
          stop_price: null,
          target_price: null,
          priority: 'NORMAL',
          extra: { side: 'SHORT', dist_lu: distLu, limit_up: limitUp },
        };
      }
      if (scfg.enforce_flat_restriction && belowFlatRestricted && price < prevClose) {
        return {
          mode: 'DAYTRADE',
          symbol: snap.symbol,
          action: 'WAIT',
          reason: '受平盤下限空令限制，禁止平盤下放空',
          price,
          stop_price: null,
          target_price: null,
          priority: 'NORMAL',
          extra: { side: 'SHORT', dist_lu: distLu, limit_up: limitUp },
        };
      }
      if (distLu <= scfg.block_near_limit_up_pct || chgPct >= scfg.max_short_entry_chg) {
        return {
          mode: 'DAYTRADE',
          symbol: snap.symbol,
          action: 'WAIT',
          reason: `距漲停僅 ${(distLu * 100).toFixed(1)}%（漲幅 ${(chgPct * 100).toFixed(1)}%），防嘎空鎖死禁止放空`,
          price,
          stop_price: null,
          target_price: null,
          priority: 'NORMAL',
          extra: { side: 'SHORT', dist_lu: distLu, limit_up: limitUp },
        };
      }
      if (chgPct <= scfg.max_drop_chg) {
        return {
          mode: 'DAYTRADE',
          symbol: snap.symbol,
          action: 'WAIT',
          reason: `跌幅已達 ${(chgPct * 100).toFixed(1)}%，過度超跌不追空`,
          price,
          stop_price: null,
          target_price: null,
          priority: 'NORMAL',
          extra: { side: 'SHORT', dist_lu: distLu, limit_up: limitUp },
        };
      }

      // --- 劇本 S1：破 ORB 低點空（順勢破底） ---
      const orbStopCandidates = [Number(snap.orb_high), vwapRef, price + scfg.atr_stop_k * atr].filter((v) => Number.isFinite(v) && v > 0);
      const orbStop = round2(orbStopCandidates.length ? Math.min(...orbStopCandidates) : price + scfg.atr_stop_k * atr);
      if (
        Number(snap.orb_low) > 0 &&
        price < Number(snap.orb_low) &&
        price < vwapRef &&
        !Boolean(snap.bar5m_is_red) &&
        vol5d > 0 &&
        Number(snap.est_vol) >= scfg.min_vol_ratio * vol5d &&
        innerRatio >= scfg.min_inner_ratio_orb
      ) {
        return {
          mode: 'DAYTRADE',
          symbol: snap.symbol,
          action: 'SHORT_ORB_BREAK',
          reason: `帶量跌破ORB低點(${snap.orb_low})＋壓於VWAP下＋內盤倒貨(${(innerRatio * 100).toFixed(0)}%)`,
          price,
          stop_price: orbStop,
          target_price: targetPx,
          priority: 'NORMAL',
          extra: { side: 'SHORT', dist_lu: distLu, limit_up: limitUp },
        };
      }

      // --- 劇本 S2：反彈不過 VWAP 空（測壓轉弱） ---
      if (
        Boolean(snap.touched_vwap_from_below) &&
        Number(snap.bar5m_close) < vwapRef &&
        !Boolean(snap.bar5m_is_red) &&
        innerRatio >= scfg.min_inner_ratio_vwap &&
        Number(snap.bar5m_vol) > Number(snap.bar5m_avg_vol3)
      ) {
        return {
          mode: 'DAYTRADE',
          symbol: snap.symbol,
          action: 'SHORT_VWAP_REJECT',
          reason: `反彈觸及VWAP(${vwapRef})不過收黑＋出量賣壓接手`,
          price,
          stop_price: vwapStop,
          target_price: targetPx,
          priority: 'NORMAL',
          extra: { side: 'SHORT', dist_lu: distLu, limit_up: limitUp },
        };
      }

      return {
        mode: 'DAYTRADE',
        symbol: snap.symbol,
        action: 'WAIT',
        reason: this.market_regime === 'RED' ? '大盤紅燈僅允許放空，目前未達放空進場劇本條件' : '未達放空進場劇本條件',
        price,
        stop_price: vwapStop,
        target_price: targetPx,
        priority: 'NORMAL',
        extra: { side: 'SHORT', dist_lu: distLu, limit_up: limitUp },
      };
    }

    // ---------- 多單持倉管理 ----------
    _manageLongPosition(snap, pre, pos) {
      const price = Number(snap.price);
      const nowMin = parseHhmmMinutes(snap.now_minutes ?? snap.ts);
      const forceCloseMin = parseHhmmMinutes(this.cfg.force_close_time);
      const atr = Number(pre?.atr14 ?? pre?.ATR14 ?? 0) || 0;
      const entryPrice = Number(pos.entry_price) || price;
      // 修正：優先以「進場後的持倉高點」計算移動停損，避免被進場前的早盤尖峰高點誤洗出
      const refHigh =
        Number(pos.highest_since_entry) > 0
          ? Math.max(Number(pos.highest_since_entry), entryPrice, price)
          : Number(snap.intraday_high) > 0
          ? Number(snap.intraday_high)
          : price;
      const atrStop = round2(refHigh - this.cfg.atr_stop_k * atr);
      const orbLow = Number(snap.orb_low) || 0;
      const validOrbLow = orbLow > 0 && orbLow < entryPrice ? orbLow : 0;
      const hardStop = round2(validOrbLow > 0 ? Math.max(validOrbLow, atrStop) : atrStop);
      const target = round2(entryPrice + this.cfg.atr_target_k * atr);

      if (nowMin >= forceCloseMin) {
        return {
          mode: 'DAYTRADE',
          symbol: snap.symbol,
          action: 'FORCE_CLOSE',
          reason: `達 ${this.cfg.force_close_time} 多單強制結清`,
          price,
          stop_price: hardStop,
          target_price: target,
          priority: 'CRITICAL',
          extra: { side: 'LONG' },
        };
      }
      if (price <= hardStop) {
        return {
          mode: 'DAYTRADE',
          symbol: snap.symbol,
          action: 'STOP_LOSS_HARD',
          reason: `多單觸及硬停損 ${hardStop} (${this.cfg.atr_stop_k}x ATR/ORB低點)`,
          price,
          stop_price: hardStop,
          target_price: target,
          priority: 'CRITICAL',
          extra: { side: 'LONG' },
        };
      }
      if (price >= target && Number(snap.outer_ratio) < 0.48) {
        return {
          mode: 'DAYTRADE',
          symbol: snap.symbol,
          action: 'TAKE_PROFIT',
          reason: `達 1R 目標 ${target} 且買氣轉弱`,
          price,
          stop_price: hardStop,
          target_price: target,
          priority: 'NORMAL',
          extra: { side: 'LONG' },
        };
      }

      if (this.cfg.enable_time_stop) {
        const heldMins = Number.isFinite(Number(pos.held_minutes))
          ? Number(pos.held_minutes)
          : pos.entry_time
          ? Math.max(0, nowMin - parseHhmmMinutes(pos.entry_time))
          : 0;
        const minGain = Number(this.cfg.time_stop_min_atr_gain) || 0;
        const threshold = minGain > 0 ? minGain * atr : 0;
        if (heldMins >= this.cfg.time_stop_minutes && price - entryPrice <= threshold) {
          return {
            mode: 'DAYTRADE',
            symbol: snap.symbol,
            action: 'STOP_LOSS_SOFT',
            reason: `多單持倉逾 ${Math.floor(heldMins)} 分鐘未獲利（保本時間停損）`,
            price,
            stop_price: hardStop,
            target_price: target,
            priority: 'NORMAL',
            extra: { side: 'LONG' },
          };
        }
      }
      if ((Number(snap.consec_below_vwap) || 0) >= this.cfg.vwap_break_bars) {
        return {
          mode: 'DAYTRADE',
          symbol: snap.symbol,
          action: 'STOP_LOSS_SOFT',
          reason: `連續 ${snap.consec_below_vwap} 根5分K破均價線`,
          price,
          stop_price: hardStop,
          target_price: target,
          priority: 'NORMAL',
          extra: { side: 'LONG' },
        };
      }

      return {
        mode: 'DAYTRADE',
        symbol: snap.symbol,
        action: 'HOLD',
        reason: '多方動能與防守有效',
        price,
        stop_price: hardStop,
        target_price: target,
        priority: 'NORMAL',
        extra: { side: 'LONG' },
      };
    }

    // ---------- 空手做多進場檢核 ----------
    _evaluateLongEntry(snap, pre) {
      const price = Number(snap.price);
      const nowMin = parseHhmmMinutes(snap.now_minutes ?? snap.ts);
      const [startMin, endMin] = this.cfg.entry_window.map(parseHhmmMinutes);
      const atr = Number(pre?.atr14 ?? pre?.ATR14 ?? 0) || 0;
      const vol5d = Number(pre?.vol_5d ?? pre?.VOL_5D ?? 0) || 0;
      const stopPx = round2(Math.max(Number(snap.orb_low) || 0, price - this.cfg.atr_stop_k * atr));
      const targetPx = round2(price + this.cfg.atr_target_k * atr);

      if (!(nowMin >= startMin && nowMin <= endMin)) {
        return {
          mode: 'DAYTRADE',
          symbol: snap.symbol,
          action: 'WAIT',
          reason: `非當沖做多時窗 (${this.cfg.entry_window.join('–')})`,
          price,
          stop_price: snap.orb_low,
          target_price: targetPx,
          priority: 'NORMAL',
          extra: { side: 'LONG' },
        };
      }

      const prevClose = Math.max(Number(snap.prev_close) || price, 1e-6);
      const chgPct = (price - prevClose) / prevClose;
      const limitUp = Number(snap.limit_up) > 0 ? Number(snap.limit_up) : round2(prevClose * 1.1);
      const distLu = DaytradeStrategy.distToLimitUp(price, limitUp);
      const minDistLu = Number(this.cfg.min_dist_to_limit_up_pct) || 0.035;
      const vwapRef = Number(snap.est_vwap) > 0 ? Number(snap.est_vwap) : price;
      const vwapStretchPct = vwapRef > 0 ? (price - vwapRef) / vwapRef : 0;
      const maxVwapChase = Number(this.cfg.max_vwap_chase_pct) || 0.022;

      // 距漲停過近（上檔空間受限、風險報酬比極差）不追高做多
      if (limitUp > 0 && distLu <= minDistLu) {
        return {
          mode: 'DAYTRADE',
          symbol: snap.symbol,
          action: 'WAIT',
          reason: `距漲停僅 ${(distLu * 100).toFixed(1)}%（上檔空間受限），不追高做多`,
          price,
          stop_price: stopPx,
          target_price: targetPx,
          priority: 'NORMAL',
          extra: { side: 'LONG', dist_lu: distLu, limit_up: limitUp },
        };
      }

      // --- 劇本 L1：帶量突破 ORB 高點多（順勢突破，且距 VWAP 未過度拉開乖離） ---
      if (
        price >= vwapRef &&
        price >= Number(snap.orb_high) &&
        chgPct < this.cfg.max_intraday_chg &&
        vwapStretchPct <= maxVwapChase &&
        vol5d > 0 &&
        Number(snap.est_vol) >= this.cfg.min_vol_ratio * vol5d &&
        Number(snap.outer_ratio) >= this.cfg.min_outer_ratio &&
        Boolean(snap.bar5m_is_red)
      ) {
        return {
          mode: 'DAYTRADE',
          symbol: snap.symbol,
          action: 'BUY_DAYTRADE',
          reason: '帶量突破ORB高點＋站穩VWAP＋外盤強勢',
          price,
          stop_price: stopPx,
          target_price: targetPx,
          priority: 'NORMAL',
          extra: { side: 'LONG' },
        };
      }

      // --- 劇本 L2：回測 VWAP 守穩轉強低接多（與空方 S2 對稱，無須追高突破） ---
      const vwapLongStop = round2(Math.max(vwapRef * 0.997, price - this.cfg.atr_stop_k * atr));
      const minOuterVwap = Number(this.cfg.min_outer_ratio_vwap) || 0.58;
      if (
        Boolean(snap.touched_vwap_from_above) &&
        Number(snap.bar5m_close) > vwapRef &&
        Boolean(snap.bar5m_is_red) &&
        chgPct < this.cfg.max_intraday_chg &&
        Number(snap.outer_ratio) >= minOuterVwap &&
        Number(snap.bar5m_vol) > Number(snap.bar5m_avg_vol3)
      ) {
        return {
          mode: 'DAYTRADE',
          symbol: snap.symbol,
          action: 'BUY_VWAP_PULLBACK',
          reason: `回測VWAP(${vwapRef})有守收紅＋出量買盤承接`,
          price,
          stop_price: vwapLongStop,
          target_price: targetPx,
          priority: 'NORMAL',
          extra: { side: 'LONG' },
        };
      }

      return {
        mode: 'DAYTRADE',
        symbol: snap.symbol,
        action: 'WAIT',
        reason: '等待當沖做多發動條件',
        price,
        stop_price: stopPx,
        target_price: targetPx,
        priority: 'NORMAL',
        extra: { side: 'LONG' },
      };
    }

    // ---------- 多空差異化推播格式 ----------
    formatAlert(sig, snap) {
      const side = String(sig?.extra?.side || 'LONG').toUpperCase();
      const dec3 = mapActionToDecision3(sig.action, sig.extra);
      let tgText;
      if (side === 'SHORT') {
        const distLu =
          sig?.extra?.dist_lu !== undefined
            ? Number(sig.extra.dist_lu)
            : DaytradeStrategy.distToLimitUp(sig.price, snap.limit_up);
        const innerPct = (
          (Number.isFinite(Number(snap.inner_ratio)) ? Number(snap.inner_ratio) : 1 - Number(snap.outer_ratio || 0.5)) *
          100
        ).toFixed(0);
        tgText = [
          `🔻[當沖放空｜大盤:${this.market_regime}] ${sig.symbol}｜${sig.action}【${dec3.label}】`,
          `現價: ${sig.price}｜VWAP: ${snap.est_vwap}｜內盤比: ${innerPct}%`,
          `回補停損: ${sig.stop_price ?? '—'}｜下看支撐: ${sig.target_price ?? '—'}｜距漲停緩衝: ${(distLu * 100).toFixed(1)}%`,
          `必回補時間: ${this.cfg.force_close_time}｜原因: ${sig.reason}`,
        ].join('\n');
      } else {
        tgText = [
          `${this.cfg.alert_prefix} ${sig.symbol}｜${sig.action}【${dec3.label}】`,
          `現價: ${sig.price}｜VWAP: ${snap.est_vwap}｜外盤比: ${(Number(snap.outer_ratio || 0) * 100).toFixed(0)}%`,
          `停損: ${sig.stop_price ?? '—'}｜1R目標: ${sig.target_price ?? '—'}｜必平倉: ${this.cfg.force_close_time}`,
          `原因: ${sig.reason}`,
        ].join('\n');
      }
      return {
        channel: this.cfg.alert_channel,
        ws_payload: {
          mode: 'DAYTRADE',
          side,
          decision3: dec3.key,
          symbol: sig.symbol,
          action: sig.action,
          price: sig.price,
          vwap: snap.est_vwap,
          stop: sig.stop_price,
          target: sig.target_price,
          limit_up: snap.limit_up,
          market_regime: this.market_regime,
          force_close: this.cfg.force_close_time,
          reason: sig.reason,
          ts: snap.ts,
        },
        telegram_text: tgText,
      };
    }
  }

  /**
   * 策略 2：📈 波段即時模式 (SwingStrategy)
   */
  class SwingStrategy {
    constructor(modeCfg = DEFAULT_DUAL_CONFIG.modes.SWING, marketRegime = 'YELLOW') {
      this.cfg = { ...DEFAULT_DUAL_CONFIG.modes.SWING, ...(modeCfg || {}) };
      this.market_regime = String(marketRegime || 'YELLOW').toUpperCase();
    }

    evaluate(snap, pre, pos = null) {
      const p = snap?.price;
      if (p === null || p === undefined || !Number.isFinite(Number(p)) || Number(p) <= 0) {
        return { mode: 'SWING', symbol: snap?.symbol || '', action: 'DATA_STALE', reason: '連續無效報價', price: 0, stop_price: null, target_price: null, priority: 'NORMAL' };
      }
      const price = Number(p);
      const nowMin = parseHhmmMinutes(snap.now_minutes ?? snap.ts);
      const eodMin = parseHhmmMinutes(this.cfg.eod_confirm_time);
      const [boStart, boEnd] = this.cfg.breakout_window.map(parseHhmmMinutes);
      const [pbStart, pbEnd] = this.cfg.pullback_window.map(parseHhmmMinutes);
      const atr = Number(pre?.atr14 ?? pre?.ATR14 ?? 0) || 0;
      const vol5d = Number(pre?.vol_5d ?? pre?.VOL_5D ?? 0) || 0;
      const nHigh = Number(pre?.n_high ?? pre?.N_HIGH ?? 0) || 0;
      const keyLow = Number(pre?.key_low ?? pre?.KEY_LOW ?? 0) || 0;
      const hvnResist = Number(pre?.hvn_resist ?? pre?.HVN_RESIST ?? 0) || null;
      const ma5 = Number(pre?.ma5 ?? pre?.MA5 ?? 0) || 0;
      const bbMid = Number(pre?.bb_mid ?? pre?.BB_MID ?? 0) || 0;

      // --- 已持倉：日線結構硬停損 > ATR追蹤 > 13:10尾盤MA5確認 > 爆量長上影減碼（盤中5分K破VWAP不強制洗出波段單） ---
      if (pos !== null && pos !== undefined) {
        const atrStop = round2(snap.intraday_high - this.cfg.atr_stop_k * atr);
        const hardStop = round2(Math.max(keyLow, atrStop));

        if (price < keyLow) {
          return {
            mode: 'SWING',
            symbol: snap.symbol,
            action: 'STOP_LOSS_HARD',
            reason: `破日線關鍵結構低點 ${keyLow}`,
            price,
            stop_price: hardStop,
            target_price: hvnResist,
            priority: 'CRITICAL',
          };
        }
        if (price <= atrStop) {
          return {
            mode: 'SWING',
            symbol: snap.symbol,
            action: 'STOP_LOSS_HARD',
            reason: `觸及波段 ${this.cfg.atr_stop_k}x ATR 移動停損 ${atrStop}`,
            price,
            stop_price: hardStop,
            target_price: hvnResist,
            priority: 'CRITICAL',
          };
        }
        const lostEodLine = ma5 > 0 ? price < ma5 : bbMid > 0 && price < bbMid;
        if (nowMin >= eodMin && lostEodLine) {
          return {
            mode: 'SWING',
            symbol: snap.symbol,
            action: 'STOP_LOSS_SOFT',
            reason: ma5 > 0 ? `13:10尾盤確認失守 MA5(${ma5})` : `13:10尾盤確認失守中軌(${bbMid})`,
            price,
            stop_price: hardStop,
            target_price: hvnResist,
            priority: 'NORMAL',
          };
        }

        const entryPrice = Number(pos.entry_price) || price;
        const pullback = (snap.intraday_high - price) / Math.max(snap.intraday_high, 1e-6);
        if (
          atr > 0 &&
          price - entryPrice >= this.cfg.atr_trim_k * atr &&
          vol5d > 0 &&
          Number(snap.est_vol) >= this.cfg.trim_vol_ratio * vol5d &&
          pullback >= this.cfg.trim_pullback_pct
        ) {
          return {
            mode: 'SWING',
            symbol: snap.symbol,
            action: 'TRIM',
            reason: '波段達標且爆量留長上影線，建議分批減碼',
            price,
            stop_price: hardStop,
            target_price: hvnResist,
            priority: 'NORMAL',
          };
        }

        const intradaySoftWarn = (Number(snap.consec_below_vwap) || 0) >= this.cfg.vwap_break_bars;
        return {
          mode: 'SWING',
          symbol: snap.symbol,
          action: 'HOLD',
          reason: intradaySoftWarn
            ? `波段續抱（盤中連 ${snap.consec_below_vwap} 根5分K壓於VWAP下，仍守日線防守 ${hardStop}）`
            : '波段多頭結構與尾盤防守有效',
          price,
          stop_price: hardStop,
          target_price: hvnResist,
          priority: 'NORMAL',
        };
      }

      // --- 空手：波段進場檢核 ---
      if (this.market_regime === 'RED') {
        return { mode: 'SWING', symbol: snap.symbol, action: 'WAIT', reason: '大盤紅燈防禦，暫停波段新倉', price, stop_price: keyLow, target_price: hvnResist, priority: 'NORMAL' };
      }
      if (Number(snap.spread_pct) > this.cfg.max_spread_pct) {
        return {
          mode: 'SWING',
          symbol: snap.symbol,
          action: 'WATCH',
          reason: `流動性價差過大(${(snap.spread_pct * 100).toFixed(2)}%)`,
          price,
          stop_price: keyLow,
          target_price: hvnResist,
          priority: 'NORMAL',
        };
      }

      const prevClose = Math.max(Number(snap.prev_close) || price, 1e-6);
      const chgPct = (price - prevClose) / prevClose;

      // 劇本 A：N 字強勢突破
      if (
        nowMin >= boStart &&
        nowMin <= boEnd &&
        nHigh > 0 &&
        price >= nHigh &&
        price >= Number(snap.est_vwap) &&
        chgPct < this.cfg.max_intraday_chg &&
        vol5d > 0 &&
        Number(snap.est_vol) >= this.cfg.min_vol_ratio_breakout * vol5d &&
        Number(snap.outer_ratio) >= this.cfg.min_outer_ratio_breakout &&
        Boolean(snap.bar5m_is_red)
      ) {
        return {
          mode: 'SWING',
          symbol: snap.symbol,
          action: 'BUY_BREAKOUT',
          reason: `帶量突破日線N字頸線 ${nHigh}`,
          price,
          stop_price: keyLow,
          target_price: hvnResist,
          priority: 'NORMAL',
        };
      }

      // 劇本 B：回測支撐轉強低接
      if (
        nowMin >= pbStart &&
        nowMin <= pbEnd &&
        Boolean(snap.touched_support) &&
        Number(snap.bar5m_close) >= Number(snap.est_vwap) &&
        Number(snap.bar5m_vol) > Number(snap.bar5m_avg_vol3) &&
        Number(snap.outer_ratio) >= this.cfg.min_outer_ratio_pullback &&
        price > keyLow
      ) {
        return {
          mode: 'SWING',
          symbol: snap.symbol,
          action: 'BUY_PULLBACK',
          reason: '回測支撐區有守＋5分K補量重站VWAP',
          price,
          stop_price: keyLow,
          target_price: hvnResist,
          priority: 'NORMAL',
        };
      }

      return { mode: 'SWING', symbol: snap.symbol, action: 'WAIT', reason: '未達波段進場條件', price, stop_price: keyLow, target_price: hvnResist, priority: 'NORMAL' };
    }

    formatAlert(sig, snap, pre) {
      const nHigh = pre?.n_high ?? pre?.N_HIGH ?? '—';
      const ma5 = pre?.ma5 ?? pre?.MA5 ?? '—';
      const hvnRes = pre?.hvn_resist ?? pre?.HVN_RESIST ?? '—';
      const dec3 = mapActionToDecision3(sig.action, sig.extra);
      const tgText = [
        `${this.cfg.alert_prefix} ${sig.symbol}｜${sig.action}【${dec3.label}】 (大盤:${this.market_regime})`,
        `現價: ${sig.price}｜N字頸線: ${nHigh}｜VWAP: ${snap.est_vwap}`,
        `結構停損: ${sig.stop_price ?? '—'}｜尾盤MA5: ${ma5}｜上方HVN壓力: ${hvnRes}`,
        `診斷: ${sig.reason}`,
      ].join('\n');
      return {
        channel: this.cfg.alert_channel,
        ws_payload: {
          mode: 'SWING',
          decision3: dec3.key,
          symbol: sig.symbol,
          action: sig.action,
          price: sig.price,
          n_high: nHigh,
          stop: sig.stop_price,
          ma5_eod: ma5,
          hvn_resist: hvnRes,
          market_regime: this.market_regime,
          reason: sig.reason,
          ts: snap.ts,
        },
        telegram_text: tgText,
      };
    }
  }

  /**
   * 雙模式調度引擎（含防抖冷卻機制，CRITICAL 穿透冷卻）
   */
  class DualModeEngine {
    constructor(config = DEFAULT_DUAL_CONFIG) {
      this.config = {
        ...DEFAULT_DUAL_CONFIG,
        ...(config || {}),
        modes: {
          DAYTRADE: { ...DEFAULT_DUAL_CONFIG.modes.DAYTRADE, ...(config?.modes?.DAYTRADE || {}) },
          SWING: { ...DEFAULT_DUAL_CONFIG.modes.SWING, ...(config?.modes?.SWING || {}) },
        },
      };
      this.cooldownMap = new Map();
      this.strategies = this._buildStrategies();
    }

    _buildStrategies() {
      const active = this.config.active_mode;
      const regime = this.config.market_regime;
      const out = {};
      const list = active === 'BOTH' ? ['DAYTRADE', 'SWING'] : [active];
      for (const m of list) {
        if (!this.config.modes[m]?.enabled) continue;
        out[m] = m === 'DAYTRADE' ? new DaytradeStrategy(this.config.modes[m], regime) : new SwingStrategy(this.config.modes[m], regime);
      }
      return out;
    }

    canEmit(mode, sig, nowMs = Date.now()) {
      if (!ACTIONABLE.has(sig?.action)) return false;
      if (sig.priority === 'CRITICAL') return true;
      const key = `${mode}:${sig.symbol}:${sig.action}`;
      const cdMs = (Number(this.config.modes[mode]?.cooldown_minutes) || 5) * 60 * 1000;
      const last = this.cooldownMap.get(key);
      if (last !== undefined && nowMs - last < cdMs) return false;
      this.cooldownMap.set(key, nowMs);
      return true;
    }

    evaluateBoth({ snap, pre, positions = {}, nowMs = Date.now() }) {
      const signals = {};
      const alerts = [];
      for (const [mode, strat] of Object.entries(this.strategies)) {
        const pos = positions[mode] || null;
        const sig = strat.evaluate(snap, pre, pos);
        signals[mode] = sig;
        if (this.canEmit(mode, sig, nowMs)) {
          alerts.push(strat.formatAlert(sig, snap, pre));
        }
      }
      return { signals, alerts };
    }
  }

  /**
   * 從個股已完成日K序列建立盤前快取 (PremarketCache)
   * 同時保留小寫 (n_high, key_low...) 與大寫別名 (N_HIGH, KEY_LOW...) 方便跨模組使用
   */
  function computePremarketCache(
    dailySeries,
    {
      symbol = '',
      market = 'tse',
      excludeDate = '',
      volumeInShares = true,
      can_daytrade_short = true,
      is_disposition = false,
      below_flat_restricted = null,
    } = {}
  ) {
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
    const prev2 = n >= 2 ? raw[n - 2] : null;
    const prevChgPct = prev2 && prev2.close > 0 ? (last.close - prev2.close) / prev2.close : 0;
    const inferredFlatRestricted = prevChgPct <= -0.095;
    const effectiveFlatRestricted = below_flat_restricted === null ? inferredFlatRestricted : Boolean(below_flat_restricted);

    const last5 = raw.slice(-5);
    const ma5 = round2(last5.reduce((s, b) => s + b.close, 0) / last5.length);
    const vol_5d = Math.round(last5.reduce((s, b) => s + b.volLots, 0) / last5.length);

    const win20 = raw.slice(-Math.min(20, n));
    const bbMidRaw = win20.reduce((s, b) => s + b.close, 0) / win20.length;
    const variance = win20.reduce((s, b) => s + (b.close - bbMidRaw) ** 2, 0) / win20.length;
    const bb_mid = round2(bbMidRaw);
    const bb_upper = round2(bbMidRaw + 2 * Math.sqrt(variance));

    const trList = [];
    for (let i = Math.max(1, n - 14); i < n; i++) {
      const cur = raw[i];
      const prev = raw[i - 1];
      trList.push(Math.max(cur.high - cur.low, Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close)));
    }
    const atr14 = round2(trList.length ? trList.reduce((s, v) => s + v, 0) / trList.length : last.high - last.low);

    const win10 = raw.slice(-Math.min(10, n));
    const n_high = round2(Math.max(...win10.map((b) => b.high)));
    const key_low = round2(Math.min(...last5.map((b) => b.low)));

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
    let hvn_support = key_low;
    let bestResVol = -1;
    let hvn_resist = n_high;
    for (let i = 0; i < bins; i++) {
      const binPrice = minP + (i + 0.5) * step;
      if (binPrice <= last.close && hist[i] > bestSupVol) {
        bestSupVol = hist[i];
        hvn_support = round2(binPrice);
      }
      if (binPrice > last.close && hist[i] > bestResVol) {
        bestResVol = hist[i];
        hvn_resist = round2(binPrice);
      }
    }

    return {
      symbol,
      market,
      asOfDate: last.date,
      n_high,
      key_low,
      hvn_support,
      hvn_resist,
      atr14,
      vol_5d,
      ma5,
      bb_mid,
      bb_upper,
      can_daytrade_short: Boolean(can_daytrade_short),
      is_disposition: Boolean(is_disposition),
      below_flat_restricted: effectiveFlatRestricted,
      // Uppercase aliases
      N_HIGH: n_high,
      KEY_LOW: key_low,
      HVN_SUPPORT: hvn_support,
      HVN_RESIST: hvn_resist,
      ATR14: atr14,
      VOL_5D: vol_5d,
      MA5: ma5,
      BB_MID: bb_mid,
      BB_UPPER: bb_upper,
    };
  }

  /**
   * 一次從 TWSE MIS 報價 + 當日 5分K（+ 可選既有 aggregator）產生標準 MarketSnapshot
   */
  function buildSnapshotFromMisAnd5m({ mis, bars5m = [], premarket = null, nowTime = null, aggregator = null }) {
    const code = String(mis?.code || premarket?.symbol || '');
    const agg = aggregator || new IntradayAggregator(code);
    if (!aggregator && Array.isArray(bars5m) && bars5m.length) {
      agg.seedFrom5mBars(bars5m, premarket, Number(mis?.prevClose) || 0);
    }
    const snap = agg.update(
      nowTime || mis?.time || new Date(),
      {
        z: mis?.price,
        y: mis?.prevClose,
        u: mis?.upperLimit,
        w: mis?.lowerLimit,
        h: mis?.high,
        l: mis?.low,
        v: mis?.volumeLots,
        ask1: mis?.asks?.[0]?.price || 0,
        bid1: mis?.bids?.[0]?.price || 0,
      },
      premarket
    );
    return { snap, aggregator: agg, barCount: Array.isArray(bars5m) ? bars5m.length : 0 };
  }

  const ENTRY_ACTIONS = new Set(['BUY_DAYTRADE', 'BUY_VWAP_PULLBACK', 'SHORT_ORB_BREAK', 'SHORT_VWAP_REJECT', 'BUY_BREAKOUT', 'BUY_PULLBACK']);
  const EXIT_ACTIONS = new Set(['TAKE_PROFIT', 'TRIM', 'STOP_LOSS_SOFT', 'STOP_LOSS_HARD', 'FORCE_CLOSE', 'FORCE_COVER_SQUEEZE']);

  /**
   * 當日 5分K 逐根時間與訊號回測引擎（零前視偏差）：
   * - 逐根重播當日 09:00–13:25 的 5 分 K，真實重建 ORB、VWAP、U 型預估量、外／內盤比、連破／連站 VWAP、回測支撐與反彈遇壓
   * - 自動擷取當日所有觸發的進場與出場訊號時間點、價位、方向、原因與單筆損益
   * - 可選傳入 manualEntryTime（如 "09:20"）與 manualEntrySide（"LONG" | "SHORT"）模擬指定時間點進場後的出場觸發時間
   */
  function replayIntradaySignals({
    bars5m = [],
    mis = null,
    premarket = null,
    mode = 'DAYTRADE',
    marketRegime = 'YELLOW',
    directionOverride = null,
    manualEntryTime = '',
    manualEntrySide = 'LONG',
    enableTimeStop = undefined,
    config = null,
  } = {}) {
    const modeKey = String(mode || 'DAYTRADE').toUpperCase() === 'SWING' ? 'SWING' : 'DAYTRADE';
    const regime = String(marketRegime || 'YELLOW').toUpperCase();
    const symbol = String(mis?.code || premarket?.symbol || '');
    const list = (Array.isArray(bars5m) ? bars5m : [])
      .filter((b) => b && Number(b.close) > 0 && b.time)
      .map((b) => ({
        time: String(b.time).slice(0, 5),
        min: parseHhmmMinutes(String(b.time).slice(0, 5)),
        open: Number(b.open) || Number(b.close),
        high: Number(b.high) || Number(b.close),
        low: Number(b.low) || Number(b.close),
        close: Number(b.close),
        volLots: Math.max(0, Math.round(Number(b.volumeLots ?? (Number(b.volume || 0) / 1000)) || 0)),
      }))
      .sort((a, b) => a.min - b.min);

    if (!list.length) {
      return {
        symbol,
        mode: modeKey,
        marketRegime: regime,
        barCount: 0,
        firstTime: null,
        lastTime: null,
        events: [],
        trades: [],
        timeline: [],
        openPosition: null,
        summary: {
          entryCount: 0,
          exitCount: 0,
          trimCount: 0,
          tradeCount: 0,
          winCount: 0,
          totalPnlPct: 0,
          availableTimes: [],
        },
      };
    }

    const prevClose = Number(mis?.prevClose) > 0 ? Number(mis.prevClose) : list[0].open;
    const limitUp = Number(mis?.upperLimit) > 0 ? Number(mis.upperLimit) : round2(prevClose * 1.1);
    const limitDown = Number(mis?.lowerLimit) > 0 ? Number(mis.lowerLimit) : round2(prevClose * 0.9);
    const hvnSup = Number(premarket?.hvn_support ?? premarket?.HVN_SUPPORT ?? 0) || 0;

    const dtCfg =
      modeKey === 'DAYTRADE'
        ? {
            ...DEFAULT_DUAL_CONFIG.modes.DAYTRADE,
            ...(config || {}),
            ...(enableTimeStop !== undefined ? { enable_time_stop: Boolean(enableTimeStop) } : {}),
          }
        : null;
    const strat =
      modeKey === 'DAYTRADE'
        ? new DaytradeStrategy(dtCfg, regime)
        : new SwingStrategy(config || DEFAULT_DUAL_CONFIG.modes.SWING, regime);

    let pvSum = 0;
    let volSum = 0;
    const recentFlows = [];
    let orbHigh = 0;
    let orbLow = Infinity;
    let intradayHigh = 0;
    let intradayLow = Infinity;
    let consecBelow = 0;
    let consecAbove = 0;
    let deepBelowRun = 0;
    let deepAboveRun = 0;
    let lastTouchSupportIdx = -99;
    let wasBelowVwap = false;
    let lastTouchVwapIdx = -99;
    let wasAboveVwap = false;
    let lastTouchVwapAboveIdx = -99;
    const closedVols = [];

    const events = [];
    const trades = [];
    const timeline = [];
    const sideStopCounts = { LONG: 0, SHORT: 0 };
    let pos = null;
    const wantManual = Boolean(manualEntryTime && /^\d{1,2}:\d{2}$/.test(manualEntryTime));
    const manualMin = wantManual ? parseHhmmMinutes(manualEntryTime) : -1;
    const manualSide = modeKey === 'SWING' ? 'LONG' : String(manualEntrySide || 'LONG').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';
    let manualTriggered = false;

    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      const tp = (b.high + b.low + b.close) / 3;
      const vWeight = Math.max(b.volLots, 0.001);
      pvSum += tp * vWeight;
      volSum += b.volLots;
      const estVwap = round2(pvSum / Math.max(volSum, 0.001));

      // 近 6 根（30 分鐘）CLV 收盤位置加權滑動外／內盤估算，避免開盤洗盤量拖慢盤中轉折判讀
      const buyFrac = estimateBarBuyFraction(b.open, b.high, b.low, b.close);
      recentFlows.push({ buy: b.volLots * buyFrac, sell: b.volLots * (1 - buyFrac) });
      if (recentFlows.length > 6) recentFlows.shift();
      const winBuy = recentFlows.reduce((s, f) => s + f.buy, 0);
      const winSell = recentFlows.reduce((s, f) => s + f.sell, 0);
      const totCls = winBuy + winSell;
      const outerRatio = totCls > 0 ? round3(winBuy / totCls) : 0.5;
      const innerRatio = round3(Math.max(0, Math.min(1, 1 - outerRatio)));

      intradayHigh = Math.max(intradayHigh, b.high);
      intradayLow = Math.min(intradayLow, b.low);
      // 09:00–09:15 ORB 區間只含前 3 根 5 分 K（09:00、09:05、09:10）；09:15 為 09:15–09:20 第一根突破棒
      if (b.min >= 9 * 60 && b.min < 9 * 60 + 15) {
        orbHigh = Math.max(orbHigh, b.high);
        orbLow = Math.min(orbLow, b.low);
      }

      if (
        (estVwap > 0 && Math.abs(b.low - estVwap) / estVwap <= 0.005) ||
        (hvnSup > 0 && Math.abs(b.low - hvnSup) / hvnSup <= 0.005)
      ) {
        lastTouchSupportIdx = i;
      }
      // 若先前已連 2 根深度破線／站線 (>0.8%)，重置原方向追蹤，避免把深破後反抽誤認成「回測有守」
      if (deepBelowRun >= 2) wasAboveVwap = false;
      if (deepAboveRun >= 2) wasBelowVwap = false;

      if (estVwap > 0 && (b.low < estVwap * 0.996 || b.close < estVwap * 0.996)) {
        wasBelowVwap = true;
      }
      if (wasBelowVwap && estVwap > 0 && b.high >= estVwap * 0.996 && b.high <= estVwap * 1.012 && b.close < estVwap) {
        lastTouchVwapIdx = i;
      }
      if (estVwap > 0 && (b.high > estVwap * 1.004 || b.close > estVwap * 1.004)) {
        wasAboveVwap = true;
      }
      if (wasAboveVwap && estVwap > 0 && b.low >= estVwap * 0.988 && b.low <= estVwap * 1.004 && b.close > estVwap) {
        lastTouchVwapAboveIdx = i;
      }
      const touchedSupport = i - lastTouchSupportIdx <= 2;
      const touchedVwapFromBelow = wasBelowVwap && i - lastTouchVwapIdx <= 2;
      const touchedVwapFromAbove = wasAboveVwap && i - lastTouchVwapAboveIdx <= 2;

      if (b.close < estVwap) consecBelow += 1;
      else consecBelow = 0;
      if (b.close > estVwap) consecAbove += 1;
      else consecAbove = 0;
      if (estVwap > 0 && b.close < estVwap * 0.992) deepBelowRun += 1;
      else deepBelowRun = 0;
      if (estVwap > 0 && b.close > estVwap * 1.008) deepAboveRun += 1;
      else deepAboveRun = 0;

      const tail3 = closedVols.slice(-3);
      const avgVol3 = tail3.length ? Math.round(tail3.reduce((s, v) => s + v, 0) / tail3.length) : 0;

      const snap = {
        symbol,
        ts: `${mis?.date || 'today'}T${b.time}:00+08:00`,
        now_minutes: b.min,
        price: b.close,
        prev_close: prevClose,
        limit_up: limitUp,
        limit_down: limitDown,
        intraday_high: intradayHigh,
        intraday_low: intradayLow,
        cum_vol: volSum,
        est_vol: estimateFullVolU(b.min, volSum),
        est_vwap: estVwap,
        outer_ratio: outerRatio,
        inner_ratio: innerRatio,
        ask1: b.close,
        bid1: b.close,
        spread_pct: 0,
        orb_high: round2(orbHigh || intradayHigh),
        orb_low: round2(orbLow !== Infinity ? orbLow : intradayLow),
        bar5m_is_red: b.close >= b.open,
        bar5m_high: round2(b.high),
        bar5m_close: round2(b.close),
        bar5m_vol: b.volLots,
        bar5m_avg_vol3: avgVol3,
        consec_below_vwap: consecBelow,
        consec_above_vwap: consecAbove,
        touched_support: touchedSupport,
        touched_vwap_from_below: touchedVwapFromBelow,
        touched_vwap_from_above: touchedVwapFromAbove,
        stale_count: 0,
      };

      // 若指定手動進場時間點，於該根 5分K 開啟模擬倉位
      if (wantManual && !manualTriggered && pos === null && b.min >= manualMin) {
        manualTriggered = true;
        pos = {
          symbol,
          mode: modeKey,
          side: manualSide,
          entry_price: b.close,
          entry_time: b.time,
          entry_min: b.min,
          highest_since_entry: b.close,
          lowest_since_entry: b.close,
          held_minutes: 0,
          trimmed: false,
        };
        events.push({
          time: b.time,
          type: 'ENTRY',
          side: manualSide,
          action: manualSide === 'SHORT' ? 'MANUAL_SHORT' : 'MANUAL_BUY',
          decision: manualSide === 'SHORT' ? '賣出' : '買進',
          price: b.close,
          stop_price: null,
          target_price: null,
          vwap: estVwap,
          outer_ratio: outerRatio,
          inner_ratio: innerRatio,
          priority: 'NORMAL',
          reason: `指定模擬進場（${b.time} ${manualSide === 'SHORT' ? '放空' : '做多'} @ ${b.close}）`,
        });
        timeline.push({ time: b.time, close: b.close, vwap: estVwap, vol: b.volLots, outer_ratio: outerRatio, action: pos.side === 'SHORT' ? 'MANUAL_SHORT' : 'MANUAL_BUY', side: pos.side });
        closedVols.push(b.volLots);
        continue;
      }

      if (pos !== null) {
        pos.held_minutes = Math.max(0, b.min - pos.entry_min);
        pos.highest_since_entry = Math.max(Number(pos.highest_since_entry) || pos.entry_price, b.high, b.close);
        pos.lowest_since_entry = Math.min(Number(pos.lowest_since_entry) || pos.entry_price, b.low, b.close);
      }

      const sig =
        modeKey === 'DAYTRADE'
          ? strat.evaluate(snap, premarket, pos, { directionOverride, sideStopCounts })
          : strat.evaluate(snap, premarket, pos);
      const dec3 = mapActionToDecision3(sig.action, sig.extra);
      const sigSide = String(sig?.extra?.side || pos?.side || 'LONG').toUpperCase();

      // 空手且非指定模擬模式時，自動偵測進場訊號
      if (pos === null && !wantManual && ENTRY_ACTIONS.has(sig.action)) {
        pos = {
          symbol,
          mode: modeKey,
          side: sigSide,
          entry_price: b.close,
          entry_time: b.time,
          entry_min: b.min,
          highest_since_entry: b.close,
          lowest_since_entry: b.close,
          held_minutes: 0,
          trimmed: false,
        };
        events.push({
          time: b.time,
          type: 'ENTRY',
          side: sigSide,
          action: sig.action,
          decision: dec3.label,
          price: b.close,
          stop_price: sig.stop_price,
          target_price: sig.target_price,
          vwap: estVwap,
          outer_ratio: outerRatio,
          inner_ratio: innerRatio,
          priority: sig.priority || 'NORMAL',
          reason: sig.reason,
        });
      } else if (pos !== null && EXIT_ACTIONS.has(sig.action)) {
        if (sig.action === 'TRIM' && pos.trimmed) {
          // 同一筆波段倉位只記錄第一次減碼訊號，避免重複刷屏
        } else {
          const pnlPts = pos.side === 'SHORT' ? round2(pos.entry_price - b.close) : round2(b.close - pos.entry_price);
          const pnlPct = pos.entry_price > 0 ? round2((pnlPts / pos.entry_price) * 100) : 0;
          const ev = {
            time: b.time,
            type: sig.action === 'TRIM' ? 'TRIM' : 'EXIT',
            side: pos.side,
            action: sig.action,
            decision: dec3.label,
            price: b.close,
            entry_price: pos.entry_price,
            entry_time: pos.entry_time,
            held_minutes: pos.held_minutes,
            pnl_pts: pnlPts,
            pnl_pct: pnlPct,
            stop_price: sig.stop_price,
            target_price: sig.target_price,
            vwap: estVwap,
            outer_ratio: outerRatio,
            inner_ratio: innerRatio,
            priority: sig.priority || 'NORMAL',
            reason: sig.reason,
          };
          events.push(ev);
          if (sig.action === 'TRIM') {
            pos.trimmed = true;
          } else {
            if ((sig.action === 'STOP_LOSS_HARD' || sig.action === 'STOP_LOSS_SOFT') && pnlPts < 0) {
              sideStopCounts[pos.side] = (Number(sideStopCounts[pos.side]) || 0) + 1;
            }
            trades.push({
              side: pos.side,
              entry_time: pos.entry_time,
              entry_price: pos.entry_price,
              exit_time: b.time,
              exit_price: b.close,
              held_minutes: pos.held_minutes,
              exit_action: sig.action,
              pnl_pts: pnlPts,
              pnl_pct: pnlPct,
            });
            pos = null;
          }
        }
      }

      timeline.push({
        time: b.time,
        close: b.close,
        vwap: estVwap,
        vol: b.volLots,
        outer_ratio: outerRatio,
        action: sig.action,
        side: sigSide,
      });
      closedVols.push(b.volLots);
    }

    let openPosition = null;
    if (pos !== null) {
      const lastBar = list[list.length - 1];
      const pnlPts = pos.side === 'SHORT' ? round2(pos.entry_price - lastBar.close) : round2(lastBar.close - pos.entry_price);
      const pnlPct = pos.entry_price > 0 ? round2((pnlPts / pos.entry_price) * 100) : 0;
      openPosition = {
        side: pos.side,
        entry_time: pos.entry_time,
        entry_price: pos.entry_price,
        last_time: lastBar.time,
        last_price: lastBar.close,
        held_minutes: Math.max(0, lastBar.min - pos.entry_min),
        pnl_pts: pnlPts,
        pnl_pct: pnlPct,
      };
    }

    const totalPnlPct = round2(
      trades.reduce((s, t) => s + (Number(t.pnl_pct) || 0), 0) + (openPosition ? Number(openPosition.pnl_pct) || 0 : 0)
    );

    return {
      symbol,
      mode: modeKey,
      marketRegime: regime,
      barCount: list.length,
      firstTime: list[0].time,
      lastTime: list[list.length - 1].time,
      events,
      trades,
      timeline,
      openPosition,
      summary: {
        entryCount: events.filter((e) => e.type === 'ENTRY').length,
        exitCount: events.filter((e) => e.type === 'EXIT').length,
        trimCount: events.filter((e) => e.type === 'TRIM').length,
        tradeCount: trades.length,
        winCount: trades.filter((t) => Number(t.pnl_pct) > 0).length,
        totalPnlPct,
        availableTimes: list.filter((b) => b.min >= 9 * 60 + 15 && b.min <= 13 * 60 + 10).map((b) => b.time),
      },
    };
  }

  /**
   * 盤中多檔當沖雷達：解析使用者輸入的多檔股票代號（去重、維持順序、預設上限 12 檔）
   */
  function parseRadarCodes(input, maxCount = 12) {
    const tokens = Array.isArray(input)
      ? input
      : String(input || '')
          .split(/[\s,，、;；/|]+/)
          .filter(Boolean);
    const seen = new Set();
    const out = [];
    const cap = Math.max(1, Math.min(20, Number(maxCount) || 12));
    for (const raw of tokens) {
      const m = String(raw || '')
        .trim()
        .match(/^([0-9]{4,6}[A-Za-z]?)$/);
      if (!m) continue;
      const code = m[1].toUpperCase();
      if (seen.has(code)) continue;
      seen.add(code);
      out.push(code);
      if (out.length >= cap) break;
    }
    return out;
  }

  /**
   * 盤中多檔波段雷達：結合「每日篩選策略（主升段／強勢飆股／MACD+／AI篩選）」之觸發價、呼吸帶停損、跳空上限與操作標籤，
   * 以及盤中即時 SwingStrategy（N字頸線、VWAP、U型預估量、外盤比）產出波段雷達訊號。
   */
  function evaluateSwingRadarSignal(snap, pre, strategyPlan = null, marketRegime = 'YELLOW') {
    const regime = String(marketRegime || 'YELLOW').toUpperCase();
    const p = snap?.price;
    if (p === null || p === undefined || !Number.isFinite(Number(p)) || Number(p) <= 0) {
      return {
        mode: 'SWING',
        symbol: snap?.symbol || '',
        action: 'DATA_STALE',
        reason: '連續無效報價',
        price: 0,
        trigger_price: null,
        stop_price: null,
        max_gap_up_price: null,
        priority: 'NORMAL',
        extra: { side: 'LONG' },
      };
    }

    const price = Number(p);
    const prevClose = Math.max(Number(snap.prev_close) || price, 1e-6);
    const openPx = Number(snap.open) > 0 ? Number(snap.open) : price;
    const vwap = Number(snap.est_vwap) > 0 ? Number(snap.est_vwap) : 0;
    const vol5d = Number(pre?.vol_5d ?? pre?.VOL_5D ?? 0) || 0;
    const volRatio = vol5d > 0 ? round2((Number(snap.est_vol) || 0) / vol5d) : 0;
    const outerRatio = Number.isFinite(Number(snap.outer_ratio)) ? Number(snap.outer_ratio) : 0.5;
    const chgPct = (price - prevClose) / prevClose;

    const planTrigger = Number(strategyPlan?.triggerPrice);
    const planStop = Number(strategyPlan?.stopLoss);
    const planMaxGap = Number(strategyPlan?.maxGapUpPrice);
    const planActionTag = String(strategyPlan?.actionTag || '').toUpperCase();

    const nHigh = Number(pre?.n_high ?? pre?.N_HIGH ?? 0) || 0;
    const keyLow = Number(pre?.key_low ?? pre?.KEY_LOW ?? 0) || 0;
    const ma5 = Number(pre?.ma5 ?? pre?.MA5 ?? 0) || 0;
    const atr = Number(pre?.atr14 ?? pre?.ATR14 ?? 0) || 0;

    const triggerPrice = Number.isFinite(planTrigger) && planTrigger > 0 ? round2(planTrigger) : nHigh > 0 ? round2(nHigh) : null;
    const degeneratePlanStop =
      Number.isFinite(planStop) && triggerPrice && planStop >= triggerPrice * 0.995;
    const fallbackStop =
      keyLow > 0 && (!triggerPrice || keyLow < triggerPrice * 0.995)
        ? round2(keyLow)
        : triggerPrice
        ? round2(triggerPrice - Math.max(atr * 1.2, triggerPrice * 0.03))
        : keyLow > 0
        ? round2(keyLow)
        : null;
    const stopLoss =
      Number.isFinite(planStop) && planStop > 0 && !degeneratePlanStop ? round2(planStop) : fallbackStop;
    const maxGapUpPrice =
      Number.isFinite(planMaxGap) && planMaxGap > 0 ? round2(planMaxGap) : round2(prevClose * 1.035);

    const swStrat = new SwingStrategy(DEFAULT_DUAL_CONFIG.modes.SWING, regime);
    const baseSig = swStrat.evaluate(snap, pre, null);

    const baseExtra = {
      side: 'LONG',
      planActionTag: planActionTag || 'WAIT_PULLBACK',
      volRatio,
      outerRatio,
      baseSwingAction: baseSig.action,
    };

    // 1. 跌破篩選策略停損／結構低點：優先警示（CRITICAL）
    if (stopLoss && price < stopLoss) {
      return {
        mode: 'SWING',
        symbol: snap.symbol,
        action: 'SWING_STOP_BREAK',
        reason: `跌破篩選策略防守停損 ${stopLoss}，放棄進場／既有波段單留意停損`,
        price,
        trigger_price: triggerPrice,
        stop_price: stopLoss,
        max_gap_up_price: maxGapUpPrice,
        priority: 'CRITICAL',
        extra: baseExtra,
      };
    }

    // 2. 大盤紅燈防禦：不開啟波段新倉
    if (regime === 'RED') {
      return {
        mode: 'SWING',
        symbol: snap.symbol,
        action: 'WAIT',
        reason: '大盤紅燈防禦，暫停波段新倉（僅保留停損監控）',
        price,
        trigger_price: triggerPrice,
        stop_price: stopLoss,
        max_gap_up_price: maxGapUpPrice,
        priority: 'NORMAL',
        extra: baseExtra,
      };
    }

    // 3. 價差過寬觀望
    if (Number(snap.spread_pct) > swStrat.cfg.max_spread_pct) {
      return {
        mode: 'SWING',
        symbol: snap.symbol,
        action: 'WATCH',
        reason: `五檔價差過寬(${(snap.spread_pct * 100).toFixed(2)}%)，防追價滑價`,
        price,
        trigger_price: triggerPrice,
        stop_price: stopLoss,
        max_gap_up_price: maxGapUpPrice,
        priority: 'NORMAL',
        extra: baseExtra,
      };
    }

    // 4. 開盤跳空或盤中急噴逾 +3.5% 上限（篩選策略不追高紀律）
    const overGapLimit = maxGapUpPrice > 0 && price > maxGapUpPrice;
    if (overGapLimit && (chgPct >= 0.035 || planActionTag === 'WAIT_PULLBACK')) {
      return {
        mode: 'SWING',
        symbol: snap.symbol,
        action: 'SWING_GAP_OVERHEAT',
        reason: `現價逾策略追價上限 ${maxGapUpPrice}（+${(chgPct * 100).toFixed(1)}%），嚴守不追高、等回測 VWAP/支撐`,
        price,
        trigger_price: triggerPrice,
        stop_price: stopLoss,
        max_gap_up_price: maxGapUpPrice,
        priority: 'NORMAL',
        extra: baseExtra,
      };
    }

    // 5. 原生 SwingStrategy 盤中突破／回測訊號直接採納
    if (baseSig.action === 'BUY_BREAKOUT') {
      return {
        ...baseSig,
        trigger_price: triggerPrice,
        stop_price: stopLoss ?? baseSig.stop_price,
        max_gap_up_price: maxGapUpPrice,
        extra: baseExtra,
      };
    }
    if (baseSig.action === 'BUY_PULLBACK') {
      return {
        ...baseSig,
        trigger_price: triggerPrice,
        stop_price: stopLoss ?? baseSig.stop_price,
        max_gap_up_price: maxGapUpPrice,
        extra: baseExtra,
      };
    }

    const aboveVwap = vwap > 0 ? price >= vwap : true;
    const redMomentum = Boolean(snap.bar5m_is_red) || price >= openPx;

    // 6. 篩選策略「直接進場 BUY」達標突破確認
    if (
      planActionTag !== 'WAIT_PULLBACK' &&
      triggerPrice &&
      price >= triggerPrice &&
      price <= maxGapUpPrice &&
      aboveVwap &&
      volRatio >= 1.2 &&
      outerRatio >= 0.56 &&
      redMomentum
    ) {
      return {
        mode: 'SWING',
        symbol: snap.symbol,
        action: 'SWING_BUY_TRIGGER',
        reason: `站上篩選策略觸發價 ${triggerPrice}＋站穩VWAP＋量比 ${volRatio.toFixed(2)}x／外盤 ${(outerRatio * 100).toFixed(0)}%`,
        price,
        trigger_price: triggerPrice,
        stop_price: stopLoss,
        max_gap_up_price: maxGapUpPrice,
        priority: 'NORMAL',
        extra: baseExtra,
      };
    }

    // 7. 篩選策略「等回測低接」回測支撐／觸發區守穩轉強
    const refAnchor = triggerPrice || ma5 || vwap;
    const nearAnchor =
      refAnchor > 0 && price >= refAnchor * 0.985 && price <= refAnchor * 1.015;
    const nearVwapSupport = vwap > 0 && price >= vwap * 0.995 && price <= vwap * 1.012 && Boolean(snap.touched_vwap_from_above || snap.touched_support);
    if (
      (nearAnchor || nearVwapSupport) &&
      aboveVwap &&
      outerRatio >= 0.56 &&
      redMomentum &&
      (!stopLoss || price > stopLoss * 1.005)
    ) {
      return {
        mode: 'SWING',
        symbol: snap.symbol,
        action: 'SWING_PULLBACK_ENTRY',
        reason: `回測策略低接區（觸發 ${triggerPrice ?? '—'}／VWAP ${vwap || '—'}）守穩收紅＋外盤 ${(outerRatio * 100).toFixed(0)}%`,
        price,
        trigger_price: triggerPrice,
        stop_price: stopLoss,
        max_gap_up_price: maxGapUpPrice,
        priority: 'NORMAL',
        extra: baseExtra,
      };
    }

    // 8. 逼近策略觸發價（距觸發價 <= 2.0% 且守在防守之上）
    if (triggerPrice && price < triggerPrice && (triggerPrice - price) / triggerPrice <= 0.02) {
      const distPct = (((triggerPrice - price) / triggerPrice) * 100).toFixed(2);
      return {
        mode: 'SWING',
        symbol: snap.symbol,
        action: 'SWING_NEAR_TRIGGER',
        reason: `距篩選策略觸發價 ${triggerPrice} 僅差 ${distPct}%，留意盤中出量轉強`,
        price,
        trigger_price: triggerPrice,
        stop_price: stopLoss,
        max_gap_up_price: maxGapUpPrice,
        priority: 'NORMAL',
        extra: baseExtra,
      };
    }

    return {
      mode: 'SWING',
      symbol: snap.symbol,
      action: 'WAIT',
      reason: triggerPrice
        ? `等待切入位階（策略觸發 ${triggerPrice}／防守 ${stopLoss ?? '—'}）`
        : baseSig.reason || '等待波段策略觸發條件',
      price,
      trigger_price: triggerPrice,
      stop_price: stopLoss,
      max_gap_up_price: maxGapUpPrice,
      priority: 'NORMAL',
      extra: baseExtra,
    };
  }

  /**
   * 盤中多檔雷達（當沖 / 波段共用）優先排序分數：
   * - Tier 3 (3000+): 即時觸發買進或放空（含當沖與波段篩選策略觸發）
   * - Tier 2.4 (2400+): 波段跌破策略防守停損（SWING_STOP_BREAK，優先警示）
   * - Tier 2 (2000+): 爆量（當沖 ≥1.8x／波段 ≥1.5x）或當日 5分K 回測已出現進場訊號
   * - Tier 1 (1000+): 逼近策略觸發價（SWING_NEAR_TRIGGER）、量比 ≥1.2x 或外／內盤力道 ≥60%
   * - Tier 0 (0+):    其餘等待或過熱不追高標的，依共振策略數與量能倍數排列；錯誤列排最底 (-1)
   */
  function scoreRadarRow(row) {
    if (!row || row.error) return -1;
    const act = String(row.action || 'WAIT').toUpperCase();
    const isSwing = String(row.radarMode || '').toUpperCase() === 'SWING';
    const volRatio = Number.isFinite(Number(row.volRatio)) ? Number(row.volRatio) : 0;
    const outer = Number.isFinite(Number(row.outerRatio)) ? Number(row.outerRatio) : 0.5;
    const inner = Number.isFinite(Number(row.innerRatio)) ? Number(row.innerRatio) : 1 - outer;
    const domFlow = Math.max(outer, inner);
    const btEntries = Number(row.backtestEntries) || 0;
    const absPct = Math.abs(Number(row.pct) || 0);
    const resCount = Number(row.strategyCount) || 0;

    const isTrigger =
      act === 'BUY_DAYTRADE' ||
      act === 'BUY_VWAP_PULLBACK' ||
      act === 'SHORT_ORB_BREAK' ||
      act === 'SHORT_VWAP_REJECT' ||
      act === 'BUY_BREAKOUT' ||
      act === 'BUY_PULLBACK' ||
      act === 'SWING_BUY_TRIGGER' ||
      act === 'SWING_PULLBACK_ENTRY';
    const isStopBreak = act === 'SWING_STOP_BREAK';
    const isNearTrigger = act === 'SWING_NEAR_TRIGGER';
    const surgeThreshold = isSwing ? 1.5 : 1.8;
    const isVolSurge = volRatio >= surgeThreshold;

    let tier = 0;
    if (isTrigger) tier = 3;
    else if (isStopBreak) tier = 2.4;
    else if (isVolSurge || btEntries > 0) tier = 2;
    else if (isNearTrigger || volRatio >= 1.2 || domFlow >= 0.6) tier = 1;

    return Math.round(
      tier * 1000 +
        (isVolSurge ? 180 : 0) +
        (isNearTrigger ? 120 : 0) +
        resCount * 45 +
        Math.min(volRatio, 10) * 40 +
        btEntries * 35 +
        domFlow * 50 +
        Math.min(absPct, 10) * 3
    );
  }

  function sortRadarRows(rows) {
    return [...(Array.isArray(rows) ? rows : [])].sort((a, b) => {
      const sa = scoreRadarRow(a);
      const sb = scoreRadarRow(b);
      if (sb !== sa) return sb - sa;
      return String(a?.code || '').localeCompare(String(b?.code || ''));
    });
  }

  return Object.freeze({
    SCHEMA,
    VOL_CURVE,
    DEFAULT_DUAL_CONFIG,
    ACTIONABLE,
    mapActionToDecision3,
    parseHhmmMinutes,
    estimateFullVolU,
    IntradayAggregator,
    DaytradeStrategy,
    SwingStrategy,
    DualModeEngine,
    computePremarketCache,
    buildSnapshotFromMisAnd5m,
    replayIntradaySignals,
    evaluateSwingRadarSignal,
    parseRadarCodes,
    scoreRadarRow,
    sortRadarRows,
  });
});
