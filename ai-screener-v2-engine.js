/* 修正版策略：AI篩選 v2 核心引擎 (UMD: Browser + Node)
 * 忠實對應 strategy_ai_screener_v2.py：
 * - 流動性門檻 5日均成交值 >= 1億元
 * - 量比採用「5日成交量中位數」，避免單日 MSCI / 政策天量污染
 * - 依大盤燈號 (GREEN/YELLOW/RED) 套用均線硬門檻與清單 A/B 配額
 * - 雙軌分流：清單 A (蓄勢待發組) / 清單 B (強勢初動組)
 * - 100分評分卡：RS與族群(25) + 結構量價(30) + 籌碼純度(25) + 乖離與RR(20) + 異常扣分(上限-15)
 * - S (>=80) / A (70~79.9) / B (60~69.9) / DROP (<60)
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ShitouAiScreenerV2 = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SCHEMA = 'AI_SCREENER_V2';

  function round(v, d = 2) {
    if (!Number.isFinite(v)) return null;
    const f = 10 ** d;
    return Math.round(v * f) / f;
  }

  function median(arr) {
    if (!arr || !arr.length) return 0;
    const sorted = [...arr].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  function mean(arr) {
    if (!arr || !arr.length) return 0;
    return arr.reduce((s, x) => s + x, 0) / arr.length;
  }

  function stdPop(arr) {
    if (!arr || arr.length < 2) return 0;
    const m = mean(arr);
    return Math.sqrt(arr.reduce((s, x) => s + (x - m) ** 2, 0) / arr.length);
  }

  function detectMarketRegime(taiexBars) {
    const valid = (Array.isArray(taiexBars) ? taiexBars : []).filter((b) => b && Number(b.close) > 0);
    if (valid.length < 26) {
      return {
        regime: 'YELLOW',
        label: '🟡 黃燈（中性整理）',
        allow_track_b: true,
        track_a_quota_ratio: 0.6,
        max_bias_atr: 1.5,
        risk_per_trade: 0.0075,
      };
    }
    const closes = valid.map((b) => Number(b.close));
    const n = closes.length;
    const closeNow = closes[n - 1];
    const ma20Now = mean(closes.slice(n - 20, n));
    const ma20Prev5 = mean(closes.slice(n - 25, n - 5));
    const slope5 = ma20Prev5 > 0 ? (ma20Now - ma20Prev5) / ma20Prev5 : 0;

    if (closeNow >= ma20Now && slope5 >= 0.001) {
      return {
        regime: 'GREEN',
        label: '🟢 綠燈（多頭順勢）',
        allow_track_b: true,
        track_a_quota_ratio: 0.4,
        max_bias_atr: 1.8,
        risk_per_trade: 0.01,
      };
    }
    if (closeNow < ma20Now && slope5 < -0.001) {
      return {
        regime: 'RED',
        label: '🔴 紅燈（防禦偏空）',
        allow_track_b: false,
        track_a_quota_ratio: 1.0,
        max_bias_atr: 1.2,
        risk_per_trade: 0.005,
      };
    }
    return {
      regime: 'YELLOW',
      label: '🟡 黃燈（震盪整理）',
      allow_track_b: true,
      track_a_quota_ratio: 0.6,
      max_bias_atr: 1.5,
      risk_per_trade: 0.0075,
    };
  }

  function scoreToGrade(score) {
    if (score >= 80) return 'S';
    if (score >= 70) return 'A';
    if (score >= 60) return 'B';
    return 'DROP';
  }

  function calcPositionSize(capital, riskPerTrade, triggerPrice, stopLoss) {
    const riskPerShare = triggerPrice - stopLoss;
    if (!(riskPerShare > 0) || !(capital > 0) || !(riskPerTrade > 0)) return 0;
    const maxRiskNtd = capital * riskPerTrade;
    const lots = Math.floor(maxRiskNtd / (riskPerShare * 1000));
    return Math.max(0, lots) * 1000;
  }

  function estimateOverheadHvnResistance(bars, lookback = 60, bins = 24) {
    const recent = bars.slice(-Math.min(lookback, bars.length));
    if (recent.length < 15) return null;
    const lastClose = recent[recent.length - 1].close;
    const maxHigh = Math.max(...recent.map((b) => b.high));
    // 創 60 日高無明顯上方套牢壓 (Blue-Sky)
    if (lastClose >= maxHigh * 0.995) return null;

    const minLow = Math.min(...recent.map((b) => b.low));
    const span = maxHigh - minLow;
    if (!(span > 0)) return null;
    const binSize = span / bins;
    const volBins = new Array(bins).fill(0);

    for (const b of recent) {
      const tp = (b.high + b.low + b.close) / 3;
      const idx = Math.max(0, Math.min(bins - 1, Math.floor((tp - minLow) / binSize)));
      volBins[idx] += b.vol_lots;
    }

    let bestPrice = null;
    let bestVol = 0;
    for (let i = 0; i < bins; i++) {
      const center = minLow + (i + 0.5) * binSize;
      if (center > lastClose * 1.015 && volBins[i] > bestVol) {
        bestVol = volBins[i];
        bestPrice = center;
      }
    }
    return bestPrice !== null ? round(bestPrice, 2) : null;
  }

  function computeCommonIndicators(rawBars, taiexMap, volumeInShares = true) {
    const bars = (Array.isArray(rawBars) ? rawBars : [])
      .filter((b) => b && Number(b.close) > 0 && Number(b.high) > 0 && Number(b.low) > 0)
      .map((b) => {
        const volRaw = Math.max(0, Number(b.volume || 0));
        const volLots = volumeInShares ? volRaw / 1000 : volRaw;
        const close = Number(b.close);
        const open = Number(b.open || close);
        const high = Number(b.high);
        const low = Number(b.low);
        const turnover = Number(b.tradeValue || 0) > 0 ? Number(b.tradeValue) : close * (volumeInShares ? volRaw : volRaw * 1000);
        return { date: String(b.date || ''), open, high, low, close, vol_lots: volLots, turnover };
      });

    const n = bars.length;
    if (n < 60) return null;

    // True Range & ATR(14)
    const tr = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      if (i === 0) tr[i] = bars[i].high - bars[i].low;
      else {
        const pc = bars[i - 1].close;
        tr[i] = Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - pc), Math.abs(bars[i].low - pc));
      }
    }
    const atr14 = mean(tr.slice(n - 14, n));

    const closes = bars.map((b) => b.close);
    const ma5 = mean(closes.slice(n - 5, n));
    const ma10 = mean(closes.slice(n - 10, n));
    const ma20 = mean(closes.slice(n - 20, n));
    const ma20Prev5 = mean(closes.slice(n - 25, n - 5));
    const ma20_slope5 = ma20Prev5 > 0 ? (ma20 - ma20Prev5) / ma20Prev5 : 0;

    // BB width 60-day percentile
    const bbWidths = [];
    for (let i = Math.max(19, n - 60); i < n; i++) {
      const slice = closes.slice(i - 19, i + 1);
      const m = mean(slice);
      const sd = stdPop(slice);
      bbWidths.push(m > 0 ? (4 * sd) / m : 0);
    }
    const currBbWidth = bbWidths[bbWidths.length - 1];
    const rankCount = bbWidths.filter((w) => w <= currBbWidth).length;
    const bb_width_pct60 = bbWidths.length > 0 ? rankCount / bbWidths.length : 0.5;

    const last = bars[n - 1];
    const prev = bars[n - 2];
    const pct_chg = prev.close > 0 ? (last.close - prev.close) / prev.close : 0;
    const range = last.high - last.low;
    const close_pos = range > 0 ? (last.close - last.low) / range : 0.5;

    const volMa20 = mean(bars.slice(n - 20, n).map((b) => b.vol_lots));
    const vol_ma20_ratio = volMa20 > 0 ? last.vol_lots / volMa20 : 1.0;

    const prev5Vols = bars.slice(n - 6, n - 1).map((b) => b.vol_lots);
    const volMed5 = median(prev5Vols);
    const vol_med5_ratio = volMed5 > 0 ? last.vol_lots / volMed5 : 1.0;

    const turnover_ma5 = mean(bars.slice(n - 5, n).map((b) => b.turnover));
    const high20 = Math.max(...bars.slice(n - 20, n).map((b) => b.high));
    const prev_high10 = Math.max(...bars.slice(n - 11, n - 1).map((b) => b.high));
    const low10 = Math.min(...bars.slice(n - 10, n).map((b) => b.low));

    // OBV
    let obvAcc = 0;
    const obvArr = [0];
    for (let i = 1; i < n; i++) {
      if (bars[i].close > bars[i - 1].close) obvAcc += bars[i].vol_lots;
      else if (bars[i].close < bars[i - 1].close) obvAcc -= bars[i].vol_lots;
      obvArr.push(obvAcc);
    }
    const obv = obvArr[n - 1];
    const obv_high20 = Math.max(...obvArr.slice(n - 20, n));
    const obv_ma5 = mean(obvArr.slice(n - 5, n));

    // RS Line & 20-day excess return vs TAIEX
    const rsArr = [];
    for (let i = Math.max(0, n - 21); i < n; i++) {
      const tx = taiexMap?.get?.(bars[i].date);
      if (tx > 0) rsArr.push(bars[i].close / tx);
    }
    const rs_line = rsArr.length ? rsArr[rsArr.length - 1] : 1;
    const rs_high20 = rsArr.length ? Math.max(...rsArr) : 1;

    const stockRet20 = bars[n - 21]?.close > 0 ? (last.close - bars[n - 21].close) / bars[n - 21].close : 0;
    const txNow = taiexMap?.get?.(last.date);
    const txPrev20 = taiexMap?.get?.(bars[n - 21]?.date);
    const taiexRet20 = txNow > 0 && txPrev20 > 0 ? (txNow - txPrev20) / txPrev20 : 0;
    const excess_ret20 = stockRet20 - taiexRet20;

    const bias_atr = atr14 > 0 ? (last.close - ma20) / atr14 : 0;

    return {
      bars,
      row: {
        date: last.date,
        open: last.open,
        high: last.high,
        low: last.low,
        close: last.close,
        vol_lots: last.vol_lots,
        turnover: last.turnover,
        turnover_ma5,
        ma5,
        ma10,
        ma20,
        ma20_slope5,
        atr14,
        bias_atr,
        bb_width_pct60,
        vol_ma20_ratio,
        vol_med5_ratio,
        high20,
        prev_high10,
        low10,
        pct_chg,
        close_pos,
        obv,
        obv_high20,
        obv_ma5,
        rs_line,
        rs_high20,
        excess_ret20,
      },
    };
  }

  function classifyAiTrack(row, regime) {
    const distToHigh20 = row.high20 > 0 ? (row.high20 - row.close) / row.high20 : 1.0;

    const isTrackA =
      row.bb_width_pct60 <= 0.45 &&
      row.vol_ma20_ratio <= 0.85 &&
      distToHigh20 >= 0.0 &&
      distToHigh20 <= 0.06;

    const nearOrOverHigh = row.close > row.prev_high10 || distToHigh20 <= 0.02;
    const isTrackB =
      Boolean(regime.allow_track_b) &&
      nearOrOverHigh &&
      row.vol_med5_ratio >= 1.3 &&
      row.pct_chg >= 0.02 &&
      row.pct_chg <= 0.08 &&
      row.close_pos >= 0.6;

    if (isTrackB) return 'TRACK_B_BREAKOUT';
    if (isTrackA) return 'TRACK_A_SQUEEZE';
    return null;
  }

  function evaluateStock({ rawBars, meta, taiexMap, regime, capital = 1000000, volumeInShares = true }) {
    if (!Array.isArray(rawBars) || rawBars.length < 60) {
      return { eligible: false, stage: 'HARD_GATE', reason: 'K線資料不足60日' };
    }
    const computed = computeCommonIndicators(rawBars, taiexMap, volumeInShares);
    if (!computed) {
      return { eligible: false, stage: 'HARD_GATE', reason: '指標資料不足' };
    }
    const { bars, row } = computed;

    // 1. 硬門檻
    if (meta.isDisposition) return { eligible: false, stage: 'HARD_GATE', reason: '全額交割/處置股排除' };
    if (row.close < 10) return { eligible: false, stage: 'HARD_GATE', reason: '低於10元雞蛋水餃股排除' };
    if (row.pct_chg >= 0.095 && row.close_pos >= 0.99) return { eligible: false, stage: 'HARD_GATE', reason: '漲停鎖死排除' };
    if (row.turnover_ma5 < 1e8) return { eligible: false, stage: 'HARD_GATE', reason: '5日均成交值低於1億' };

    let maOk = false;
    if (regime.regime === 'GREEN') {
      maOk = row.close >= row.ma20 && row.ma20_slope5 >= -0.001;
    } else if (regime.regime === 'YELLOW') {
      maOk = row.close >= row.ma20 && (row.ma5 >= row.ma10 * 0.995 || row.ma20_slope5 >= -0.001);
    } else {
      maOk = row.close >= row.ma20;
    }
    if (!maOk) return { eligible: false, stage: 'HARD_GATE', reason: '未達燈號均線條件' };
    if (row.bias_atr > regime.max_bias_atr + 0.7) {
      return { eligible: false, stage: 'HARD_GATE', reason: `正乖離嚴重超標(>${(regime.max_bias_atr + 0.7).toFixed(1)} ATR)` };
    }

    // 2. 雙軌分流
    const track = classifyAiTrack(row, regime);
    if (!track) {
      return { eligible: false, stage: 'PATTERN', reason: '未符合清單A壓縮或清單B初動' };
    }

    // 3. 100 分評分卡
    const breakdown = {};
    const notes = [];

    // (1) RS 與族群共振 (25)
    const rsNewHigh = row.rs_line >= row.rs_high20 * 0.995;
    const sRs = row.excess_ret20 > 0.05 && rsNewHigh ? 15.0 : row.excess_ret20 > 0 ? 9.0 : 2.0;
    const sSector = meta.sector_strong_count >= 3 ? 10.0 : meta.sector_strong_count === 2 ? 6.0 : 2.0;
    breakdown['RS與族群(25)'] = sRs + sSector;

    // (2) K線、OBV 與結構純度 (30)
    const sKbar = row.close_pos >= 0.8 ? 10.0 : row.close_pos >= 0.65 ? 7.0 : 4.0;
    const sObv = row.obv >= row.obv_high20 * 0.995 ? 10.0 : row.obv >= row.obv_ma5 ? 6.0 : 1.0;
    const sPat =
      track === 'TRACK_A_SQUEEZE'
        ? row.bb_width_pct60 <= 0.25 && row.vol_ma20_ratio <= 0.65
          ? 10.0
          : 6.0
        : row.vol_med5_ratio >= 1.4 && row.vol_med5_ratio <= 2.6 && row.pct_chg >= 0.03 && row.pct_chg <= 0.065
          ? 10.0
          : 6.0;
    breakdown['結構量價(30)'] = sKbar + sObv + sPat;

    // (3) 台股籌碼純度 (25)
    const volLots = Math.max(row.vol_lots, 1.0);
    const trustShare = Number(meta.trust_net_buy || 0) / volLots;
    const trustFresh =
      meta.trust_buy_streak >= 1 && meta.trust_buy_streak <= 3 && trustShare >= 0.04 && trustShare <= 0.18;
    const coBuy = Number(meta.foreign_net_buy || 0) > 0 && Number(meta.trust_net_buy || 0) > 0;
    const sInst = trustFresh || coBuy ? 15.0 : Number(meta.inst_net_buy || 0) > 0 ? 9.0 : 2.0;

    const dtRatio = meta.day_trade_ratio !== undefined ? Number(meta.day_trade_ratio) : 0.32;
    const marginChg = meta.margin_chg_pct !== undefined ? Number(meta.margin_chg_pct) : 0.0;
    const sClean =
      dtRatio < 0.35 && marginChg <= 0.0 ? 10.0 : dtRatio <= 0.48 && marginChg < 0.02 ? 6.0 : 3.0;
    breakdown['籌碼純度(25)'] = sInst + sClean;

    // (4) 乖離位階與 RR 空間 (20)
    const needWait = row.bias_atr > regime.max_bias_atr || row.pct_chg > 0.065;
    const actionTag = needWait ? 'WAIT_PULLBACK' : 'BUY';
    if (needWait) notes.push('漲幅或乖離偏高，分流為等回測紅K中值/VWAP');

    const sBias = row.bias_atr >= 0.1 && row.bias_atr <= 0.9 ? 10.0 : row.bias_atr <= regime.max_bias_atr ? 6.0 : 2.0;

    let triggerPrice, stopLoss, rrTarget;
    if (track === 'TRACK_A_SQUEEZE') {
      triggerPrice = round(row.high20 * 1.002, 2);
      stopLoss = round(Math.max(row.low10, triggerPrice - 1.2 * row.atr14), 2);
      rrTarget = 2.5;
    } else {
      const redMid = (row.open + row.close) / 2.0;
      triggerPrice = round(redMid, 2);
      stopLoss = round(Math.max(row.low, triggerPrice - 1.5 * row.atr14), 2);
      rrTarget = 2.0;
    }

    const resistance = estimateOverheadHvnResistance(bars);
    const riskDist = Math.max(triggerPrice - stopLoss, 0.01);
    let rrRatio, sRr;
    if (resistance === null) {
      rrRatio = round((3.0 * row.atr14) / riskDist, 2);
      sRr = 8.0;
      notes.push('創60日高無套牢壓(Blue-Sky)');
    } else {
      rrRatio = round(Math.max(resistance - triggerPrice, 0.0) / riskDist, 2);
      sRr = rrRatio >= rrTarget ? 10.0 : rrRatio >= 1.5 ? 6.0 : 2.0;
    }
    breakdown['乖離與RR(20)'] = sBias + sRr;

    // (5) 異常扣分
    let penalty = 0.0;
    if (meta.event_vol_distortion) {
      penalty += 10.0;
      notes.push('事件換股量能失真扣分');
    }
    if (meta.high_nextday_broker) {
      penalty += 8.0;
      notes.push('隔日沖分點集中警戒');
    }
    if (row.pct_chg > 0.065) penalty += 4.0;
    penalty = Math.min(penalty, 15.0);
    breakdown['異常扣分'] = -penalty;

    const totalScore = Math.max(0.0, round(Object.values(breakdown).reduce((s, v) => s + v, 0), 1));
    const grade = scoreToGrade(totalScore);
    if (grade === 'DROP') {
      return { eligible: false, stage: 'GRADE', reason: '總分未滿60分(DROP)' };
    }

    const suggestedShares = calcPositionSize(capital, regime.risk_per_trade, triggerPrice, stopLoss);
    return {
      eligible: true,
      strategy: 'AI篩選',
      ticker: meta.ticker,
      code: meta.ticker,
      name: meta.name,
      market: meta.market || 'TWSE',
      sector: meta.sector || '',
      sub_track: track,
      action_tag: actionTag,
      score: totalScore,
      grade,
      close: round(row.close, 2),
      pct_chg_pct: round(row.pct_chg * 100, 2),
      bias_atr: round(row.bias_atr, 2),
      vol_med5_ratio: round(row.vol_med5_ratio, 2),
      turnover_ma5_yi: round(row.turnover_ma5 / 1e8, 2),
      trigger_price: triggerPrice,
      stop_loss: stopLoss,
      resistance,
      rr_ratio: rrRatio,
      suggested_shares: suggestedShares,
      suggested_lots: Math.floor(suggestedShares / 1000),
      score_breakdown: breakdown,
      notes,
    };
  }

  function selectWithQuota(candidates, regime, topN = 8) {
    const trackA = candidates.filter((r) => r.sub_track === 'TRACK_A_SQUEEZE').sort((a, b) => b.score - a.score);
    const trackB = candidates.filter((r) => r.sub_track === 'TRACK_B_BREAKOUT').sort((a, b) => b.score - a.score);
    const quotaA = Math.round(topN * Number(regime.track_a_quota_ratio ?? 0.5));
    const quotaB = Math.max(0, topN - quotaA);

    const selected = [...trackA.slice(0, quotaA), ...trackB.slice(0, quotaB)];
    if (selected.length < topN) {
      const picked = new Set(selected.map((r) => r.ticker));
      const pool = [...trackA, ...(regime.allow_track_b ? trackB : [])]
        .filter((r) => !picked.has(r.ticker))
        .sort((a, b) => b.score - a.score);
      selected.push(...pool.slice(0, topN - selected.length));
    }
    selected.sort((a, b) => b.score - a.score || (b.rr_ratio || 0) - (a.rr_ratio || 0));
    return selected;
  }

  return Object.freeze({
    SCHEMA,
    detectMarketRegime,
    scoreToGrade,
    calcPositionSize,
    estimateOverheadHvnResistance,
    computeCommonIndicators,
    classifyAiTrack,
    evaluateStock,
    selectWithQuota,
  });
});
