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

  const SCHEMA = 'shitou-realtime-dualmode-v2';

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
        time_stop_minutes: 30,
        time_stop_min_atr_gain: 0.3,
        vwap_break_bars: 2,
        max_spread_pct: 0.0035,
        max_intraday_chg: 0.065,
        min_vol_ratio: 1.8,
        min_outer_ratio: 0.62,
        cooldown_minutes: 5,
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
    'BUY_BREAKOUT',
    'BUY_PULLBACK',
    'TRIM',
    'TAKE_PROFIT',
    'STOP_LOSS_SOFT',
    'STOP_LOSS_HARD',
    'FORCE_CLOSE',
  ]);

  function round2(v) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
  }

  function round3(v) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : null;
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
      this.bar_close = 0;
      this.bar_vol = 0;
      this.closed_bar_vols = [];
      this.consec_below_vwap = 0;
      this.touched_support = false;
    }

    /**
     * 從歷史 5 分 K 陣列預熱聚合器（網頁首次點擊或重整時立刻重建真實 ORB、VWAP、連破VWAP、回測支撐與 5 分 K 均量）
     */
    seedFrom5mBars(bars5m, pre, prevClose = 0) {
      const list = (Array.isArray(bars5m) ? bars5m : []).filter((b) => Number(b?.close) > 0);
      if (!list.length) return;
      let pvSum = 0;
      let vSum = 0;
      let upVol = 0;
      let downVol = 0;
      const vols = [];
      const vwapSeries = [];

      for (const b of list) {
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

        if (c >= o) upVol += v;
        else downVol += v;

        // 09:00–09:15 ORB 區間（前 3 根 5分K：09:00, 09:05, 09:10）
        if (tMin >= 9 * 60 && tMin <= 9 * 60 + 15) {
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
        vols.push(Math.round(v));
      }

      const last = list[list.length - 1];
      this.cum_pv = pvSum;
      this.prev_vol = Math.round(vSum);
      this.outer_vol = Math.round(upVol);
      this.inner_vol = Math.round(downVol);
      this.last_price = Number(last.close);
      this.bar_open = Number(last.open) || Number(last.close);
      this.bar_close = Number(last.close);
      this.bar_vol = vols[vols.length - 1] || 0;
      this.closed_bar_vols = vols.slice(Math.max(0, vols.length - 6), Math.max(0, vols.length - 1));
      this.cur_bucket = Math.floor(parseHhmmMinutes(last.time || '13:25') / 5);

      let consec = 0;
      for (let i = list.length - 1; i >= 0; i--) {
        if (Number(list[i].close) < vwapSeries[i]) consec += 1;
        else break;
      }
      this.consec_below_vwap = consec;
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

      // 5 分 K 切分與收棒統計
      const bucket = Math.floor(nowMin / 5);
      if (this.cur_bucket === null) {
        this.cur_bucket = bucket;
        this.bar_open = price || prevClose;
      } else if (bucket !== this.cur_bucket && deltaV > 0) {
        this.closed_bar_vols.push(this.bar_vol);
        this.closed_bar_vols = this.closed_bar_vols.slice(-5);
        if (this.bar_close < est_vwap) this.consec_below_vwap += 1;
        else this.consec_below_vwap = 0;
        this.cur_bucket = bucket;
        this.bar_open = price || this.bar_close;
        this.bar_vol = 0;
      }

      this.bar_close = price || this.bar_close;
      this.bar_vol += deltaV;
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
        intraday_high: rawH || (price || 0),
        intraday_low: rawL || (price || 0),
        cum_vol: cumVol,
        est_vol: estimateFullVolU(nowMin, cumVol),
        est_vwap,
        outer_ratio,
        ask1,
        bid1,
        spread_pct,
        orb_high: round2(this.orb_high || rawH || price || 0),
        orb_low: round2(this.orb_low !== Infinity ? this.orb_low : rawL || price || 0),
        bar5m_is_red: this.bar_close >= this.bar_open,
        bar5m_close: round2(this.bar_close),
        bar5m_vol: this.bar_vol,
        bar5m_avg_vol3: avgVol3,
        consec_below_vwap: this.consec_below_vwap,
        touched_support: this.touched_support,
        stale_count: this.stale_count,
      };
    }
  }

  /**
   * 策略 1：⚡ 當沖即時模式 (DaytradeStrategy)
   */
  class DaytradeStrategy {
    constructor(modeCfg = DEFAULT_DUAL_CONFIG.modes.DAYTRADE, marketRegime = 'YELLOW') {
      this.cfg = { ...DEFAULT_DUAL_CONFIG.modes.DAYTRADE, ...(modeCfg || {}) };
      this.market_regime = String(marketRegime || 'YELLOW').toUpperCase();
    }

    evaluate(snap, pre, pos = null) {
      const p = snap?.price;
      if (p === null || p === undefined || !Number.isFinite(Number(p)) || Number(p) <= 0) {
        return { mode: 'DAYTRADE', symbol: snap?.symbol || '', action: 'DATA_STALE', reason: '連續無效報價', price: 0, stop_price: null, target_price: null, priority: 'NORMAL' };
      }
      const price = Number(p);
      const nowMin = parseHhmmMinutes(snap.now_minutes ?? snap.ts);
      const forceCloseMin = parseHhmmMinutes(this.cfg.force_close_time);
      const [startMin, endMin] = this.cfg.entry_window.map(parseHhmmMinutes);
      const atr = Number(pre?.atr14 ?? pre?.ATR14 ?? 0) || 0;
      const vol5d = Number(pre?.vol_5d ?? pre?.VOL_5D ?? 0) || 0;

      // --- 已持倉：強制平倉 > 硬停損 > 1R買氣轉弱停利 > 時間停損 > 均價破線 ---
      if (pos !== null && pos !== undefined) {
        const atrStop = round2(snap.intraday_high - this.cfg.atr_stop_k * atr);
        const hardStop = round2(Math.max(Number(snap.orb_low) || 0, atrStop));
        const entryPrice = Number(pos.entry_price) || price;
        const target = round2(entryPrice + this.cfg.atr_target_k * atr);

        if (nowMin >= forceCloseMin) {
          return {
            mode: 'DAYTRADE',
            symbol: snap.symbol,
            action: 'FORCE_CLOSE',
            reason: `達 ${this.cfg.force_close_time} 當沖強制結清`,
            price,
            stop_price: hardStop,
            target_price: target,
            priority: 'CRITICAL',
          };
        }
        if (price <= hardStop) {
          return {
            mode: 'DAYTRADE',
            symbol: snap.symbol,
            action: 'STOP_LOSS_HARD',
            reason: `觸及當沖硬停損 ${hardStop} (${this.cfg.atr_stop_k}x ATR/ORB低點)`,
            price,
            stop_price: hardStop,
            target_price: target,
            priority: 'CRITICAL',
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
          };
        }

        const heldMins = Number.isFinite(Number(pos.held_minutes))
          ? Number(pos.held_minutes)
          : pos.entry_time
          ? Math.max(0, (nowMin - parseHhmmMinutes(pos.entry_time)))
          : 0;
        if (heldMins >= this.cfg.time_stop_minutes && price - entryPrice < this.cfg.time_stop_min_atr_gain * atr) {
          return {
            mode: 'DAYTRADE',
            symbol: snap.symbol,
            action: 'STOP_LOSS_SOFT',
            reason: `持倉逾 ${Math.floor(heldMins)} 分鐘未發動(時間停損)`,
            price,
            stop_price: hardStop,
            target_price: target,
            priority: 'NORMAL',
          };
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
          };
        }

        return {
          mode: 'DAYTRADE',
          symbol: snap.symbol,
          action: 'HOLD',
          reason: '當沖動能與防守有效',
          price,
          stop_price: hardStop,
          target_price: target,
          priority: 'NORMAL',
        };
      }

      // --- 空手：當沖進場檢核 ---
      if (this.market_regime === 'RED') {
        return { mode: 'DAYTRADE', symbol: snap.symbol, action: 'WAIT', reason: '大盤紅燈防禦，暫停當沖做多', price, stop_price: snap.orb_low, target_price: null, priority: 'NORMAL' };
      }
      if (!(nowMin >= startMin && nowMin <= endMin)) {
        return { mode: 'DAYTRADE', symbol: snap.symbol, action: 'WAIT', reason: `非當沖進場時窗 (${this.cfg.entry_window.join('–')})`, price, stop_price: snap.orb_low, target_price: null, priority: 'NORMAL' };
      }
      if (Number(snap.spread_pct) > this.cfg.max_spread_pct) {
        return {
          mode: 'DAYTRADE',
          symbol: snap.symbol,
          action: 'WATCH',
          reason: `價差過寬(${(snap.spread_pct * 100).toFixed(2)}%)防滑價`,
          price,
          stop_price: snap.orb_low,
          target_price: null,
          priority: 'NORMAL',
        };
      }

      const prevClose = Math.max(Number(snap.prev_close) || price, 1e-6);
      const chgPct = (price - prevClose) / prevClose;
      const stopPx = round2(Math.max(Number(snap.orb_low) || 0, price - this.cfg.atr_stop_k * atr));
      const targetPx = round2(price + this.cfg.atr_target_k * atr);

      if (
        price >= Number(snap.est_vwap) &&
        price >= Number(snap.orb_high) &&
        chgPct < this.cfg.max_intraday_chg &&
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
        };
      }

      return { mode: 'DAYTRADE', symbol: snap.symbol, action: 'WAIT', reason: '等待當沖發動條件', price, stop_price: stopPx, target_price: targetPx, priority: 'NORMAL' };
    }

    formatAlert(sig, snap) {
      const tgText = [
        `${this.cfg.alert_prefix} ${sig.symbol}｜${sig.action}`,
        `現價: ${sig.price}｜VWAP: ${snap.est_vwap}｜外盤比: ${(Number(snap.outer_ratio || 0) * 100).toFixed(0)}%`,
        `停損: ${sig.stop_price ?? '—'}｜1R目標: ${sig.target_price ?? '—'}｜必平倉: ${this.cfg.force_close_time}`,
        `原因: ${sig.reason}`,
      ].join('\n');
      return {
        channel: this.cfg.alert_channel,
        ws_payload: {
          mode: 'DAYTRADE',
          symbol: sig.symbol,
          action: sig.action,
          price: sig.price,
          vwap: snap.est_vwap,
          stop: sig.stop_price,
          target: sig.target_price,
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

      // --- 已持倉：日線結構硬停損 > ATR追蹤 > 13:10尾盤確認 > 連破VWAP > 爆量長上影減碼 ---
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
        if (nowMin >= eodMin && ((ma5 > 0 && price < ma5) || (bbMid > 0 && price < bbMid))) {
          return {
            mode: 'SWING',
            symbol: snap.symbol,
            action: 'STOP_LOSS_SOFT',
            reason: `13:10尾盤確認失守 MA5(${ma5})/中軌(${bbMid})`,
            price,
            stop_price: hardStop,
            target_price: hvnResist,
            priority: 'NORMAL',
          };
        }
        if ((Number(snap.consec_below_vwap) || 0) >= this.cfg.vwap_break_bars) {
          return {
            mode: 'SWING',
            symbol: snap.symbol,
            action: 'STOP_LOSS_SOFT',
            reason: `連續 ${snap.consec_below_vwap} 根5分K破VWAP轉弱`,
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

        return {
          mode: 'SWING',
          symbol: snap.symbol,
          action: 'HOLD',
          reason: '波段多頭結構與尾盤防守有效',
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
      const tgText = [
        `${this.cfg.alert_prefix} ${sig.symbol}｜${sig.action} (大盤:${this.market_regime})`,
        `現價: ${sig.price}｜N字頸線: ${nHigh}｜VWAP: ${snap.est_vwap}`,
        `結構停損: ${sig.stop_price ?? '—'}｜尾盤MA5: ${ma5}｜上方HVN壓力: ${hvnRes}`,
        `診斷: ${sig.reason}`,
      ].join('\n');
      return {
        channel: this.cfg.alert_channel,
        ws_payload: {
          mode: 'SWING',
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
  function computePremarketCache(dailySeries, { symbol = '', market = 'tse', excludeDate = '', volumeInShares = true } = {}) {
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

  return Object.freeze({
    SCHEMA,
    VOL_CURVE,
    DEFAULT_DUAL_CONFIG,
    ACTIONABLE,
    parseHhmmMinutes,
    estimateFullVolU,
    IntradayAggregator,
    DaytradeStrategy,
    SwingStrategy,
    DualModeEngine,
    computePremarketCache,
    buildSnapshotFromMisAnd5m,
  });
});
