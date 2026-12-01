/* 孫悟空STOCK 9.2LX｜當沖多（DAYTRADE_COMPONENTS_V2）＆ 當沖空（DAYTRADE_SHORT_V2）核心評分與關鍵價引擎 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ShitouDayTradeV2Engine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SCHEMA_LONG = 'DAYTRADE_COMPONENTS_V2';
  const SCHEMA_SHORT = 'DAYTRADE_SHORT_V2';

  function roundTwTick(price) {
    const p = Number(price);
    if (!Number.isFinite(p) || p <= 0) return 0;
    let tick = 5.0;
    if (p < 10) tick = 0.01;
    else if (p < 50) tick = 0.05;
    else if (p < 100) tick = 0.1;
    else if (p < 500) tick = 0.5;
    else if (p < 1000) tick = 1.0;
    return Number((Math.round(p / tick) * tick).toFixed(2));
  }

  function percentileLinear(arr, pct) {
    if (!arr.length) return 0;
    const sorted = [...arr].sort((a, b) => a - b);
    const idx = (pct / 100) * (sorted.length - 1);
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  }

  function computeTrSeries(bars) {
    const tr = new Array(bars.length).fill(0);
    for (let i = 0; i < bars.length; i++) {
      const h = Number(bars[i].high);
      const l = Number(bars[i].low);
      if (i === 0) {
        tr[i] = Math.max(0, h - l);
      } else {
        const pc = Number(bars[i - 1].close);
        tr[i] = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
      }
    }
    return tr;
  }

  function computeWilderRsi(closes, period = 5) {
    if (closes.length <= period) return 50;
    let avgGain = 0;
    let avgLoss = 0;
    for (let i = 1; i <= period; i++) {
      const diff = closes[i] - closes[i - 1];
      if (diff > 0) avgGain += diff;
      else avgLoss -= diff;
    }
    avgGain /= period;
    avgLoss /= period;
    for (let i = period + 1; i < closes.length; i++) {
      const diff = closes[i] - closes[i - 1];
      const gain = diff > 0 ? diff : 0;
      const loss = diff < 0 ? -diff : 0;
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
    }
    if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
    const rs = avgGain / avgLoss;
    return Number((100 - 100 / (1 + rs)).toFixed(2));
  }

  function computeCmf(bars, period = 10, endIndex = bars.length - 1) {
    const start = endIndex - period + 1;
    if (start < 0) return 0;
    let mfvSum = 0;
    let volSum = 0;
    for (let i = start; i <= endIndex; i++) {
      const b = bars[i];
      const h = Number(b.high);
      const l = Number(b.low);
      const c = Number(b.close);
      const v = Number(b.lots ?? b.volume ?? 0);
      const span = h - l;
      const mfm = span > 0 ? ((c - l) - (h - c)) / span : 0;
      mfvSum += mfm * v;
      volSum += v;
    }
    return volSum > 0 ? Number((mfvSum / volSum).toFixed(4)) : 0;
  }

  function buildVolumeProfile(vpBars, hvnBins = 24) {
    let priceMin = Infinity;
    let priceMax = -Infinity;
    for (const b of vpBars) {
      if (b.low < priceMin) priceMin = b.low;
      if (b.high > priceMax) priceMax = b.high;
    }
    if (!(priceMax > priceMin)) return null;
    const step = (priceMax - priceMin) / hvnBins;
    const edges = Array.from({ length: hvnBins + 1 }, (_, i) => priceMin + i * step);
    const centers = Array.from({ length: hvnBins }, (_, i) => (edges[i] + edges[i + 1]) / 2);
    const profile = new Array(hvnBins).fill(0);
    for (const b of vpBars) {
      const lo = Number(b.low);
      const hi = Number(b.high);
      const vol = Number(b.lots ?? b.volume ?? 0);
      const hits = [];
      for (let i = 0; i < hvnBins; i++) {
        if (edges[i + 1] >= lo && edges[i] <= hi) hits.push(i);
      }
      if (hits.length > 0) {
        const share = vol / hits.length;
        for (const idx of hits) profile[idx] += share;
      }
    }
    return { centers, profile };
  }

  function findNearestOverheadHvn(vpBars, lastClose, hvnBins = 24, hvnPercentile = 70.0) {
    const vp = buildVolumeProfile(vpBars, hvnBins);
    if (!vp) return null;
    const threshold = percentileLinear(vp.profile, hvnPercentile);
    let nearest = null;
    for (let i = 0; i < hvnBins; i++) {
      if (vp.profile[i] >= threshold && vp.centers[i] > lastClose * 1.005) {
        if (nearest === null || vp.centers[i] < nearest) nearest = vp.centers[i];
      }
    }
    return nearest === null ? null : roundTwTick(nearest);
  }

  function findNearestSupportHvn(vpBars, lastClose, hvnBins = 24, hvnPercentile = 70.0) {
    const vp = buildVolumeProfile(vpBars, hvnBins);
    if (!vp) return null;
    const threshold = percentileLinear(vp.profile, hvnPercentile);
    let nearest = null;
    for (let i = 0; i < hvnBins; i++) {
      if (vp.profile[i] >= threshold && vp.centers[i] < lastClose * 0.995) {
        if (nearest === null || vp.centers[i] > nearest) nearest = vp.centers[i];
      }
    }
    return nearest === null ? null : roundTwTick(nearest);
  }

  function calcPremarketKeyLevels(bars, opts = {}) {
    const lookbackHvn = opts.lookbackHvn ?? 20;
    const atrPeriod = opts.atrPeriod ?? 5;
    const hvnBins = opts.hvnBins ?? 24;
    const hvnPercentile = opts.hvnPercentile ?? 70.0;
    const maxRiskTwd = opts.maxRiskTwd ?? 3000.0;
    if (!Array.isArray(bars) || bars.length < Math.max(lookbackHvn, atrPeriod + 1)) {
      return null;
    }

    const last = bars[bars.length - 1];
    const lastClose = Number(last.close);
    const prevHigh = Number(last.high);
    const tr = computeTrSeries(bars);
    const trSlice = tr.slice(-atrPeriod);
    const atrVal = trSlice.reduce((s, v) => s + v, 0) / atrPeriod;
    const atrPct = lastClose > 0 ? (atrVal / lastClose) * 100 : 0;
    const stopLossPts = Number((atrVal * 0.6).toFixed(2));
    const refStopPrice = roundTwTick(Math.max(0.01, lastClose - stopLossPts));
    const riskPerLot = stopLossPts * 1000;
    const suggestedMaxLots = riskPerLot > 0 ? Math.floor(maxRiskTwd / riskPerLot) : 0;

    const overheadHvnPrice = findNearestOverheadHvn(bars.slice(-lookbackHvn), lastClose, hvnBins, hvnPercentile);
    const overheadSpacePct =
      overheadHvnPrice !== null && lastClose > 0
        ? Number((((overheadHvnPrice - lastClose) / lastClose) * 100).toFixed(2))
        : null;

    return {
      last_close: Number(lastClose.toFixed(2)),
      prev_high: Number(prevHigh.toFixed(2)),
      overhead_hvn_price: overheadHvnPrice,
      overhead_space_pct: overheadSpacePct,
      atr_value: Number(atrVal.toFixed(2)),
      atr_pct: Number(atrPct.toFixed(2)),
      stop_loss_pts_06atr: stopLossPts,
      ref_stop_price_from_close: refStopPrice,
      suggested_max_lots: suggestedMaxLots,
    };
  }

  function checkMarketShortRegime({
    foreignFuturesNetOi = null,
    marginMaintRatio = null,
    marginMaint3dChg = null,
    taiexBelow20ma = false,
  } = {}) {
    let riskSignals = 0;
    const reasons = [];

    if (Number.isFinite(foreignFuturesNetOi)) {
      if (foreignFuturesNetOi <= -40000) {
        riskSignals += 2;
        reasons.push(`外資期貨淨空單高檔(${foreignFuturesNetOi.toLocaleString()}口)`);
      } else if (foreignFuturesNetOi <= -32000) {
        riskSignals += 1;
        reasons.push(`外資期貨淨空單偏高(${foreignFuturesNetOi.toLocaleString()}口)`);
      }
    }

    if (Number.isFinite(marginMaintRatio)) {
      const chg = Number.isFinite(marginMaint3dChg) ? marginMaint3dChg : 0;
      if (marginMaintRatio < 160.0 || chg <= -3.5) {
        riskSignals += 2;
        reasons.push(`融資維持率轉弱(${marginMaintRatio.toFixed(1)}%, 3日${chg >= 0 ? '+' : ''}${chg.toFixed(1)}%)`);
      } else if (marginMaintRatio < 165.0) {
        riskSignals += 1;
        reasons.push(`融資維持率警戒(${marginMaintRatio.toFixed(1)}%)`);
      }
    }

    if (taiexBelow20ma) {
      riskSignals += 1;
      reasons.push('大盤跌破20MA');
    }

    const hasMacroInputs = Number.isFinite(foreignFuturesNetOi) || Number.isFinite(marginMaintRatio);
    let regime;
    let sizeMult;
    if (!hasMacroInputs) {
      // Static snapshot mode: derive conservative regime from TAIEX vs 20MA
      if (taiexBelow20ma) {
        regime = 'SELECTIVE_SHORT（大盤弱於20MA｜精選空方）';
        sizeMult = 0.8;
      } else {
        regime = 'SELECTIVE_SHORT（大盤站上20MA｜嚴控部位）';
        sizeMult = 0.5;
      }
    } else if (riskSignals >= 4) {
      regime = 'ACTIVE_SHORT（積極空方）';
      sizeMult = 1.0;
    } else if (riskSignals >= 2) {
      regime = 'SELECTIVE_SHORT（精選空方）';
      sizeMult = 0.6;
    } else {
      regime = 'STANDBY（大盤偏多，僅觀察不主動空）';
      sizeMult = 0.0;
    }

    return {
      regime,
      risk_signals: riskSignals,
      position_size_multiplier: sizeMult,
      reasons,
    };
  }

  function calcShortPremarketKeyLevels(bars, opts = {}) {
    const lookbackHvn = opts.lookbackHvn ?? 20;
    const fallbackLookbackHvn = opts.fallbackLookbackHvn ?? 60;
    const atrPeriod = opts.atrPeriod ?? 5;
    const hvnBins = opts.hvnBins ?? 24;
    const hvnPercentile = opts.hvnPercentile ?? 70.0;
    const maxRiskTwd = opts.maxRiskTwd ?? 3000.0;
    const sizeMultiplier = opts.sizeMultiplier ?? 1.0;
    if (!Array.isArray(bars) || bars.length < Math.max(lookbackHvn, atrPeriod + 1)) {
      return null;
    }

    const last = bars[bars.length - 1];
    const lastClose = Number(last.close);
    const prevLow = Number(last.low);
    const tr = computeTrSeries(bars);
    const trSlice = tr.slice(-atrPeriod);
    const atrVal = trSlice.reduce((s, v) => s + v, 0) / atrPeriod;
    const atrPct = lastClose > 0 ? (atrVal / lastClose) * 100 : 0;
    const stopLossPts = Number((atrVal * 0.6).toFixed(2));
    const refStopPrice = roundTwTick(lastClose + stopLossPts);

    const effectiveRisk = maxRiskTwd * Math.max(0, sizeMultiplier);
    const riskPerLot = stopLossPts * 1000;
    const suggestedMaxLots = riskPerLot > 0 ? Math.floor(effectiveRisk / riskPerLot) : 0;

    let hvnSource = `${lookbackHvn}D`;
    let supportHvnPrice = findNearestSupportHvn(bars.slice(-lookbackHvn), lastClose, hvnBins, hvnPercentile);
    if (supportHvnPrice === null && bars.length >= fallbackLookbackHvn) {
      supportHvnPrice = findNearestSupportHvn(bars.slice(-fallbackLookbackHvn), lastClose, hvnBins, hvnPercentile);
      hvnSource = supportHvnPrice !== null ? `${fallbackLookbackHvn}D_fallback` : '真空(無60日支撐)';
    } else if (supportHvnPrice === null) {
      hvnSource = `真空(無${lookbackHvn}日支撐)`;
    }

    const downsideSpacePct =
      supportHvnPrice !== null && lastClose > 0
        ? Number((((lastClose - supportHvnPrice) / lastClose) * 100).toFixed(2))
        : null;

    return {
      last_close: Number(lastClose.toFixed(2)),
      prev_low: Number(prevLow.toFixed(2)),
      support_hvn_price: supportHvnPrice,
      support_hvn_source: hvnSource,
      downside_space_pct: downsideSpacePct,
      atr_value: Number(atrVal.toFixed(2)),
      atr_pct: Number(atrPct.toFixed(2)),
      stop_loss_pts_06atr: stopLossPts,
      ref_stop_price_from_close: refStopPrice,
      suggested_max_lots: suggestedMaxLots,
    };
  }

  function scoreDaytradeV2(feat, keyLevels) {
    // === 構面 1：波動與流動性 (20) ===
    let d1 = 0;
    if (feat.turnover_yi >= 5.0) d1 += 6;
    else if (feat.turnover_yi >= 3.0) d1 += 4;
    else if (feat.turnover_yi >= 1.5) d1 += 2;

    const atr5Pct = feat.atr5_pct > 0 ? feat.atr5_pct : keyLevels.atr_pct;
    if (atr5Pct >= 4.0 && atr5Pct <= 7.5) d1 += 8;
    else if (atr5Pct >= 3.0 && atr5Pct < 4.0) d1 += 5;
    else if (atr5Pct > 7.5) d1 += 4;

    if (feat.daytrade_ratio_5d_pct >= 35.0 && feat.daytrade_ratio_5d_pct <= 60.0) d1 += 4;
    else if (feat.daytrade_ratio_5d_pct >= 25.0 && feat.daytrade_ratio_5d_pct < 35.0) d1 += 2;

    if (feat.vol_ma5_lots >= 3000) d1 += 2;
    else if (feat.vol_ma5_lots >= 2000) d1 += 1;

    // === 構面 2：短趨勢與布林擴張 (20) ===
    let d2 = 0;
    if (feat.bb_squeeze_expanding) d2 += 7;
    else if (feat.riding_bb_upper) d2 += 5;

    if (feat.bullish_ma_5_10_20) d2 += 5;
    else if (feat.above_ma5_rising) d2 += 3;

    if (feat.bias_5ma_pct >= 0.0 && feat.bias_5ma_pct <= 3.5) d2 += 5;
    else if (feat.bias_5ma_pct > 3.5 && feat.bias_5ma_pct <= 5.5) d2 += 2;

    if (feat.rsi5 >= 58.0 && feat.rsi5 <= 76.0) d2 += 3;
    else if (feat.rsi5 >= 50.0 && feat.rsi5 < 58.0) d2 += 1.5;

    // === 構面 3：量價結構與收盤張力 (20) ===
    let d3 = 0;
    if (feat.vol_ratio >= 1.5 && feat.vol_ratio <= 2.8) d3 += 8;
    else if (feat.vol_ratio >= 1.25 && feat.vol_ratio < 1.5) d3 += 5;
    else if (feat.vol_ratio > 2.8 && feat.vol_ratio <= 3.5) d3 += 3;

    if (feat.close_pos >= 0.65 && feat.close_pos <= 0.88) d3 += 6;
    else if (feat.close_pos > 0.88) d3 += 4;

    if (feat.change_pct >= 2.0 && feat.change_pct <= 6.5) d3 += 4;
    else if ((feat.change_pct >= 1.0 && feat.change_pct < 2.0) || (feat.change_pct > 6.5 && feat.change_pct <= 8.0)) d3 += 2;

    if (feat.obv_breakout_20d) d3 += 2;

    // === 構面 4：突破品質與上方真空度 (20) ===
    let d4 = 0;
    if (feat.breakout_key_level) d4 += 7;
    else if (feat.near_neckline_2pct) d4 += 4;

    const spacePct = keyLevels.overhead_space_pct;
    if (spacePct === null || spacePct >= 4.0) d4 += 7;
    else if (spacePct >= 2.5) d4 += 4;

    if (feat.body_ratio >= 0.6 && feat.upper_shadow_ratio < 0.2) d4 += 6;
    else if (feat.body_ratio >= 0.45 && feat.body_ratio < 0.6) d4 += 3;

    // === 構面 5：籌碼純度與資金流 (20) ===
    let d5 = 0;
    if (feat.trust_buy_ratio_pct >= 3.0 || feat.trust_consecutive_buy_days >= 2) d5 += 7;
    else if (feat.trust_consecutive_buy_days === 1 || feat.trust_buy_ratio_pct > 0) d5 += 3;

    if (feat.foreign_trust_both_buy) d5 += 5;
    else if (feat.main_force_conc_5d_pct > 3.0) d5 += 3;

    if (feat.broker_diff_3d_sum < 0) d5 += 4;

    if (feat.cmf10 > 0 && feat.cmf10_rising_2d) d5 += 4;
    else if (feat.cmf10 > 0) d5 += 2;

    // === 順風加分項 (上限 +10) ===
    let bonus = 0;
    if (feat.sector_peers_up_3pct >= 3) bonus += 4;
    if (feat.is_60d_high && feat.ret_5d_pct <= 12.0) bonus += 3;
    if (feat.margin_slight_decrease || feat.margin_short_both_up) bonus += 3;
    bonus = Math.min(10.0, bonus);

    // === 純當沖風險扣分池 (上限 -30) ===
    const penaltyDetail = {};
    const tags = [];
    let nextdayPenalty = 0;

    if (feat.nextday_broker_ratio_pct !== null && feat.nextday_broker_ratio_pct !== undefined) {
      if (feat.nextday_broker_ratio_pct >= 15.0) {
        nextdayPenalty = 12.0;
        tags.push('⚠️ 隔日沖警戒（重度禁追開高）');
      } else if (feat.nextday_broker_ratio_pct >= 10.0) {
        nextdayPenalty = 6.0;
        tags.push('⚠️ 隔日沖警戒');
      }
    } else if (
      feat.close_pos > 0.9 &&
      feat.foreign_or_dealer_buy_ratio_pct >= 12.0 &&
      !feat.foreign_consecutive_buy_5d
    ) {
      nextdayPenalty = 8.0;
      tags.push('⚠️ 隔日沖警戒（代理）');
    }

    if (nextdayPenalty > 0) penaltyDetail.nextday_broker = -nextdayPenalty;
    if (feat.daytrade_ratio_3d_pct > 65.0) {
      penaltyDetail.daytrade_overheat = -6.0;
      tags.push('當沖過熱縮倉');
    }
    if (feat.upper_shadow_ratio >= 0.3 && feat.upper_shadow_ratio <= 0.44) {
      penaltyDetail.sub_upper_shadow = -5.0;
    }
    if (feat.ret_5d_pct > 15.0 || (feat.bias_20ma_pct >= 11.0 && feat.bias_20ma_pct <= 15.0)) {
      penaltyDetail.short_bias_yellow = -5.0;
    }
    if (feat.vol_ratio > 3.5 && !feat.is_limit_up) {
      penaltyDetail.high_turnover_vol = -4.0;
    }
    if (feat.turnover_rate_pct > 15.0) {
      penaltyDetail.crowded_turnover = -4.0;
    }

    const totalPenalty = Math.min(
      30.0,
      Object.values(penaltyDetail).reduce((s, v) => s + Math.abs(v), 0)
    );
    const rawScore = d1 + d2 + d3 + d4 + d5 + bonus - totalPenalty;
    const finalScore = Number(Math.max(0.0, Math.min(100.0, rawScore)).toFixed(1));

    const hasNextdayWarn = nextdayPenalty > 0;
    let grade = 'C 級（淘汰）';
    let gradeChar = 'C';
    if (finalScore >= 82 && nextdayPenalty < 12.0) {
      grade = hasNextdayWarn ? 'S 級＋⚠️ 隔日沖警戒' : 'S 級（主攻）';
      gradeChar = 'S';
    } else if (finalScore >= 68 && totalPenalty <= 12.0) {
      grade = hasNextdayWarn ? 'A 級＋⚠️ 隔日沖警戒' : 'A 級（標準）';
      gradeChar = 'A';
    } else if (finalScore >= 55) {
      grade = 'B 級（備選）';
      gradeChar = 'B';
    }

    return {
      direction: 'long',
      schema: SCHEMA_LONG,
      ticker: feat.ticker,
      name: feat.name || feat.ticker,
      final_score: finalScore,
      grade,
      gradeChar,
      eligible: gradeChar !== 'C',
      tags,
      breakdown: {
        '1_volatility_liquidity': d1,
        '2_trend_bb_expansion': d2,
        '3_volume_price_tension': d3,
        '4_breakout_hvn_space': d4,
        '5_chip_purity_cmf': d5,
        bonus,
        penalty: -totalPenalty,
        penalty_detail: penaltyDetail,
      },
      premarket_key_levels: {
        last_close: keyLevels.last_close,
        '1_prev_high': keyLevels.prev_high,
        '2_overhead_hvn_price': keyLevels.overhead_hvn_price ?? '籌碼真空(無20日HVN)',
        overhead_space_pct: keyLevels.overhead_space_pct,
        '3_stop_loss_pts_06atr': keyLevels.stop_loss_pts_06atr,
        ref_stop_price_from_close: keyLevels.ref_stop_price_from_close,
        suggested_max_lots_3k_risk: keyLevels.suggested_max_lots,
      },
    };
  }

  function scoreDaytradeShortV2(feat, keyLevels, marketRegime = null) {
    // === 0. 放空資格 Hard Gate ===
    const hardBlockReasons = [];
    if (feat.is_intraday_shortable === false) hardBlockReasons.push('不可現股當沖先賣後買');
    if (feat.is_disposition === true) hardBlockReasons.push('處置股分盤交易');
    if (feat.prev_limit_down === true) hardBlockReasons.push('前日跌停（平盤下禁空）');
    if (feat.forced_cover_within_5d === true) hardBlockReasons.push('5日內遇融券最後回補日');
    if (feat.lower_shadow_ratio >= 0.45) hardBlockReasons.push('嚴重長下影線承接（>=45%）');

    if (hardBlockReasons.length) {
      return {
        direction: 'short',
        schema: SCHEMA_SHORT,
        ticker: feat.ticker,
        name: feat.name || feat.ticker,
        final_score: 0.0,
        grade: 'BLOCKED（硬性排除）',
        gradeChar: 'BLOCKED',
        eligible: false,
        block_reasons: hardBlockReasons,
        premarket_short_key_levels: keyLevels,
      };
    }

    // === 構面 1：波動與流動性 (20) ===
    let d1 = 0;
    if (feat.turnover_yi >= 5.0) d1 += 6;
    else if (feat.turnover_yi >= 3.0) d1 += 4;
    else if (feat.turnover_yi >= 1.5) d1 += 2;

    const atr5Pct = feat.atr5_pct > 0 ? feat.atr5_pct : keyLevels.atr_pct;
    if (atr5Pct >= 4.0 && atr5Pct <= 7.5) d1 += 8;
    else if (atr5Pct >= 3.0 && atr5Pct < 4.0) d1 += 5;
    else if (atr5Pct > 7.5) d1 += 4;

    if (feat.daytrade_ratio_5d_pct >= 35.0 && feat.daytrade_ratio_5d_pct <= 60.0) d1 += 4;
    else if (feat.daytrade_ratio_5d_pct >= 25.0 && feat.daytrade_ratio_5d_pct < 35.0) d1 += 2;

    if (feat.vol_ma5_lots >= 3000) d1 += 2;
    else if (feat.vol_ma5_lots >= 2000) d1 += 1;

    // === 構面 2：空頭趨勢與布林向下擴張 (20) ===
    let d2 = 0;
    if (feat.bb_squeeze_breakdown) d2 += 7;
    else if (feat.riding_bb_lower) d2 += 5;

    if (feat.bearish_ma_5_10_20) d2 += 5;
    else if (feat.below_ma5_falling) d2 += 3;

    if (feat.bias_5ma_pct >= -3.5 && feat.bias_5ma_pct <= 0.0) d2 += 5;
    else if (feat.bias_5ma_pct >= -5.5 && feat.bias_5ma_pct < -3.5) d2 += 2;

    if (feat.rsi5 >= 24.0 && feat.rsi5 <= 42.0) d2 += 3;
    else if (feat.rsi5 > 42.0 && feat.rsi5 <= 50.0) d2 += 1.5;

    // === 構面 3：量價結構與弱勢收盤張力 (20) ===
    let d3 = 0;
    if (feat.vol_ratio >= 1.5 && feat.vol_ratio <= 3.0) d3 += 8;
    else if (feat.vol_ratio >= 1.25 && feat.vol_ratio < 1.5) d3 += 5;
    else if (feat.vol_ratio > 3.0) d3 += 3;

    if (feat.close_pos >= 0.1 && feat.close_pos <= 0.35) d3 += 6;
    else if (feat.close_pos < 0.1) d3 += 4;

    if (feat.change_pct >= -6.5 && feat.change_pct <= -2.0) d3 += 4;
    else if ((feat.change_pct >= -8.0 && feat.change_pct < -6.5) || (feat.change_pct > -2.0 && feat.change_pct <= -1.0)) d3 += 2;

    if (feat.obv_breakdown_20d) d3 += 2;

    // === 構面 4：破線品質與下方支撐真空度 (20) ===
    let d4 = 0;
    if (feat.breakdown_key_level) d4 += 7;
    else if (feat.near_support_break_2pct) d4 += 4;

    const spacePct = keyLevels.downside_space_pct;
    if (spacePct === null || spacePct >= 4.0) d4 += 7;
    else if (spacePct >= 2.5) d4 += 4;

    if (
      (feat.black_body_ratio >= 0.6 && feat.lower_shadow_ratio < 0.2) ||
      (feat.upper_shadow_ratio >= 0.4 && feat.change_pct < 0 && feat.lower_shadow_ratio < 0.2)
    ) {
      d4 += 6;
    } else if (feat.black_body_ratio >= 0.45 && feat.black_body_ratio < 0.6) {
      d4 += 3;
    }

    // === 構面 5：籌碼鬆動與法人出貨 (20) ===
    let d5 = 0;
    if (feat.trust_sell_ratio_pct >= 3.0 || feat.trust_consecutive_sell_days >= 2) d5 += 7;
    else if (feat.trust_consecutive_sell_days === 1 || feat.trust_sell_ratio_pct > 0) d5 += 3;

    if (feat.foreign_trust_both_sell) d5 += 5;
    else if (feat.main_force_conc_5d_pct < -3.0) d5 += 3;

    if (feat.broker_diff_3d_sum > 0) d5 += 4;

    if (feat.cmf10 < 0 && feat.cmf10_falling_2d) d5 += 4;
    else if (feat.cmf10 < 0) d5 += 2;

    // === 空方順風加分項 (上限 +10) ===
    let bonus = 0;
    if (feat.sector_peers_down_3pct >= 3) bonus += 4;
    if (feat.margin_up_price_down_3d) bonus += 3;
    if (feat.failed_breakout_or_nextday_dump) bonus += 3;
    bonus = Math.min(10.0, bonus);

    // === 純放空風險扣分池 (上限 -30) ===
    const penaltyDetail = {};
    const tags = [];
    let squeezePenalty = 0;

    if (feat.short_margin_ratio_pct >= 25.0) {
      squeezePenalty = 12.0;
      tags.push('⚠️ 軋空警戒（高券資比禁追低）');
    } else if (feat.short_margin_ratio_pct >= 15.0) {
      squeezePenalty = 6.0;
      tags.push('⚠️ 軋空警戒');
    }

    if (squeezePenalty > 0) penaltyDetail.short_squeeze_risk = -squeezePenalty;
    if (feat.lower_shadow_ratio >= 0.3 && feat.lower_shadow_ratio < 0.45) {
      penaltyDetail.sub_lower_shadow = -6.0;
    }
    if (feat.ret_5d_pct < -15.0 || feat.bias_20ma_pct <= -11.0) {
      penaltyDetail.oversold_bounce_risk = -6.0;
      tags.push('超跌負乖離（防急彈）');
    }
    if (feat.trust_counter_buy_ratio_pct >= 2.0) {
      penaltyDetail.trust_buying_dip = -6.0;
      tags.push('投信低接護盤');
    }
    if (feat.vol_ratio > 3.5 && !feat.is_limit_down) {
      penaltyDetail.climax_volume_floor = -4.0;
    }
    if (feat.daytrade_ratio_3d_pct > 65.0) {
      penaltyDetail.daytrade_overheat = -4.0;
    }

    const totalPenalty = Math.min(
      30.0,
      Object.values(penaltyDetail).reduce((s, v) => s + Math.abs(v), 0)
    );
    const rawScore = d1 + d2 + d3 + d4 + d5 + bonus - totalPenalty;
    const finalScore = Number(Math.max(0.0, Math.min(100.0, rawScore)).toFixed(1));

    const hasSqueezeWarn = squeezePenalty > 0;
    let grade = 'C 級（淘汰）';
    let gradeChar = 'C';
    if (finalScore >= 82 && squeezePenalty < 12.0) {
      grade = hasSqueezeWarn ? 'S 級空方＋⚠️ 軋空警戒' : 'S 級空方（主攻）';
      gradeChar = 'S';
    } else if (finalScore >= 68 && totalPenalty <= 12.0) {
      grade = hasSqueezeWarn ? 'A 級空方＋⚠️ 軋空警戒' : 'A 級空方（標準）';
      gradeChar = 'A';
    } else if (finalScore >= 55) {
      grade = 'B 級空方（備選）';
      gradeChar = 'B';
    }

    return {
      direction: 'short',
      schema: SCHEMA_SHORT,
      ticker: feat.ticker,
      name: feat.name || feat.ticker,
      market_regime: marketRegime ? marketRegime.regime : '未傳入大盤狀態',
      final_score: finalScore,
      grade,
      gradeChar,
      eligible: gradeChar !== 'C',
      tags,
      breakdown: {
        '1_volatility_liquidity': d1,
        '2_bear_trend_bb_down': d2,
        '3_volume_price_weakness': d3,
        '4_breakdown_hvn_space': d4,
        '5_chip_distribution_cmf': d5,
        bonus,
        penalty: -totalPenalty,
        penalty_detail: penaltyDetail,
      },
      premarket_short_key_levels: {
        last_close: keyLevels.last_close,
        '1_prev_low': keyLevels.prev_low,
        '2_support_hvn_price': keyLevels.support_hvn_price ?? '籌碼真空(無近期支撐)',
        support_hvn_source: keyLevels.support_hvn_source,
        downside_space_pct: keyLevels.downside_space_pct,
        '3_stop_loss_pts_06atr': keyLevels.stop_loss_pts_06atr,
        ref_stop_price_from_close: keyLevels.ref_stop_price_from_close,
        suggested_max_lots: keyLevels.suggested_max_lots,
      },
    };
  }

  /**
   * 從完成日K陣列 + 當日市場報價 + 三大法人籌碼提取特徵，並執行當沖多或當沖空評分。
   */
  function extractAndEvaluate({
    direction = 'long',
    quote,
    dailySeries,
    chipEntry = null,
    sectorPeersUp3 = 0,
    sectorPeersDown3 = 0,
    isDisposition = false,
    marketRegime = null,
  }) {
    const bars = (Array.isArray(dailySeries) ? dailySeries : [])
      .map((b) => {
        const o = Number(b?.open);
        const h = Number(b?.high);
        const l = Number(b?.low);
        const c = Number(b?.close);
        const rawV = Number(b?.volume);
        if (!b?.date || ![o, h, l, c].every((n) => Number.isFinite(n) && n > 0)) return null;
        // Official research history stores volume in shares; convert to lots (張)
        const lots = Number.isFinite(rawV) && rawV >= 0 ? rawV / 1000 : 0;
        return { date: String(b.date), open: o, high: h, low: l, close: c, volume: rawV, lots };
      })
      .filter(Boolean)
      .sort((a, b) => a.date.localeCompare(b.date));

    if (bars.length < 22) return null;

    const n = bars.length;
    const last = bars[n - 1];
    const prev = bars[n - 2];
    const closes = bars.map((b) => b.close);
    const mean = (arr) => arr.reduce((s, v) => s + v, 0) / arr.length;

    const ma5 = mean(closes.slice(n - 5, n));
    const prevMa5 = mean(closes.slice(n - 6, n - 1));
    const ma10 = mean(closes.slice(n - 10, n));
    const ma20 = mean(closes.slice(n - 20, n));
    const prevMa20 = mean(closes.slice(n - 21, n - 1));

    // Bollinger(20, 2)
    const bbWindow = closes.slice(n - 20, n);
    const bbStd = Math.sqrt(mean(bbWindow.map((c) => (c - ma20) ** 2)));
    const bbUpper = ma20 + 2 * bbStd;
    const bbLower = ma20 - 2 * bbStd;
    const bbBw = ma20 > 0 ? (4 * bbStd) / ma20 : 0;

    const prevBbWin = closes.slice(n - 21, n - 1);
    const prevBbStd = Math.sqrt(mean(prevBbWin.map((c) => (c - prevMa20) ** 2)));
    const prevBbBw = prevMa20 > 0 ? (4 * prevBbStd) / prevMa20 : 0;
    const bbExpanding = bbBw > prevBbBw * 1.03 && prevBbBw < 0.14;

    const bias5 = ma5 > 0 ? ((last.close - ma5) / ma5) * 100 : 0;
    const bias20 = ma20 > 0 ? ((last.close - ma20) / ma20) * 100 : 0;
    const rsi5 = computeWilderRsi(closes.slice(-30), 5);

    const prev5Lots = bars.slice(n - 6, n - 1).map((b) => b.lots);
    const volMa5Lots = mean(prev5Lots);
    const currLots = last.lots;
    const volRatio = volMa5Lots > 0 ? currLots / volMa5Lots : 0;

    const tradeValueTwd = Number.isFinite(Number(quote?.tradeValue)) && Number(quote.tradeValue) > 0
      ? Number(quote.tradeValue)
      : last.close * currLots * 1000;
    const turnoverYi = tradeValueTwd / 1e8;

    const range = Math.max(0, last.high - last.low);
    const closePos = range > 0 ? (last.close - last.low) / range : 0.5;
    const changePct = prev.close > 0 ? ((last.close - prev.close) / prev.close) * 100 : 0;
    const prev2 = bars[n - 3];
    const prevChangePct = prev2 && prev2.close > 0 ? ((prev.close - prev2.close) / prev2.close) * 100 : 0;
    const base5 = bars[Math.max(0, n - 6)].close;
    const ret5dPct = base5 > 0 ? ((last.close - base5) / base5) * 100 : 0;

    const upperShadow = Math.max(0, last.high - Math.max(last.open, last.close));
    const lowerShadow = Math.max(0, Math.min(last.open, last.close) - last.low);
    const upperShadowRatio = range > 0 ? upperShadow / range : 0;
    const lowerShadowRatio = range > 0 ? lowerShadow / range : 0;
    const bodyRatio = range > 0 && last.close > last.open ? (last.close - last.open) / range : 0;
    const blackBodyRatio = range > 0 && last.close < last.open ? (last.open - last.close) / range : 0;

    // OBV 20-day breakout / breakdown
    let obv = 0;
    const obvSeries = [0];
    for (let i = 1; i < n; i++) {
      if (bars[i].close > bars[i - 1].close) obv += bars[i].lots;
      else if (bars[i].close < bars[i - 1].close) obv -= bars[i].lots;
      obvSeries.push(obv);
    }
    const prior20Obv = obvSeries.slice(Math.max(0, n - 21), n - 1);
    const obvBreakout20d = prior20Obv.length > 0 && obvSeries[n - 1] > Math.max(...prior20Obv);
    const obvBreakdown20d = prior20Obv.length > 0 && obvSeries[n - 1] < Math.min(...prior20Obv);

    // Prior 20d high / low & 60d high
    const prior20 = bars.slice(Math.max(0, n - 21), n - 1);
    const prior20High = Math.max(...prior20.map((b) => b.high));
    const prior20Low = Math.min(...prior20.map((b) => b.low));
    const prior60 = bars.slice(Math.max(0, n - 61), n - 1);
    const is60dHigh = prior60.length >= 20 && last.close > Math.max(...prior60.map((b) => b.high));

    // CMF(10)
    const cmf10 = computeCmf(bars, 10, n - 1);
    const cmf10Prev1 = computeCmf(bars, 10, n - 2);
    const cmf10Prev2 = computeCmf(bars, 10, n - 3);
    const cmf10Rising2d = cmf10 > cmf10Prev1 && cmf10Prev1 >= cmf10Prev2;
    const cmf10Falling2d = cmf10 < cmf10Prev1 && cmf10Prev1 <= cmf10Prev2;

    // Institutional chips from data/chips/stocks-latest.json
    const f1 = Number(chipEntry?.f1 || 0);
    const t1 = Number(chipEntry?.t1 || 0);
    const d1Chip = Number(chipEntry?.d1 || 0);
    const stF = Number(chipEntry?.st?.[0] || 0);
    const stT = Number(chipEntry?.st?.[1] || 0);
    const trustBuyRatioPct = currLots > 0 && t1 > 0 ? (t1 / currLots) * 100 : 0;
    const trustSellRatioPct = currLots > 0 && t1 < 0 ? (-t1 / currLots) * 100 : 0;
    const foreignOrDealerBuyRatioPct = currLots > 0 ? ((Math.max(0, f1) + Math.max(0, d1Chip)) / currLots) * 100 : 0;

    const prevRange = Math.max(0, prev.high - prev.low);
    const prevUpperRatio = prevRange > 0 ? Math.max(0, prev.high - Math.max(prev.open, prev.close)) / prevRange : 0;
    const failedBreakoutOrDump =
      (upperShadowRatio >= 0.35 && changePct < 0) ||
      (prevUpperRatio >= 0.35 && prev.high >= prior20High * 0.99 && changePct < -1.0);

    const commonMeta = {
      code: String(quote?.code || ''),
      name: String(quote?.name || chipEntry?.n || quote?.code || ''),
      market: String(quote?.market || (chipEntry?.m === 'TPEX' ? 'TPEx' : 'TWSE')),
      industry: String(chipEntry?.ind || quote?.industryName || ''),
      date: last.date,
      close: last.close,
      changePct: Number(changePct.toFixed(2)),
      currLots: Math.round(currLots),
      volMa5Lots: Math.round(volMa5Lots),
      volRatio: Number(volRatio.toFixed(2)),
      turnoverYi: Number(turnoverYi.toFixed(2)),
      rsi5,
      bias5: Number(bias5.toFixed(2)),
      bias20: Number(bias20.toFixed(2)),
      closePos: Number(closePos.toFixed(2)),
    };

    if (direction === 'short') {
      const sizeMult = marketRegime ? marketRegime.position_size_multiplier : 1.0;
      const keyLevels = calcShortPremarketKeyLevels(bars, {
        lookbackHvn: 20,
        fallbackLookbackHvn: 60,
        atrPeriod: 5,
        maxRiskTwd: 3000,
        sizeMultiplier: sizeMult > 0 ? sizeMult : 0.5,
      });
      if (!keyLevels) return null;

      const shortFeat = {
        ticker: commonMeta.code,
        name: commonMeta.name,
        is_intraday_shortable: true,
        is_disposition: isDisposition,
        prev_limit_down: prevChangePct <= -9.5,
        forced_cover_within_5d: false,
        turnover_yi: turnoverYi,
        atr5_pct: keyLevels.atr_pct,
        daytrade_ratio_5d_pct: 0,
        vol_ma5_lots: volMa5Lots,
        bb_squeeze_breakdown: bbExpanding && last.close < ma20 && changePct < 0,
        riding_bb_lower: last.close <= bbLower * 1.015,
        bearish_ma_5_10_20: ma5 < ma10 && ma10 < ma20,
        below_ma5_falling: last.close < ma5 && ma5 < prevMa5,
        bias_5ma_pct: bias5,
        rsi5,
        vol_ratio: volRatio,
        close_pos: closePos,
        change_pct: changePct,
        obv_breakdown_20d: obvBreakdown20d,
        breakdown_key_level: last.close < prior20Low,
        near_support_break_2pct: last.close >= prior20Low && last.close <= prior20Low * 1.02 && changePct < 0,
        black_body_ratio: blackBodyRatio,
        upper_shadow_ratio: upperShadowRatio,
        lower_shadow_ratio: lowerShadowRatio,
        trust_sell_ratio_pct: trustSellRatioPct,
        trust_consecutive_sell_days: stT < 0 ? -stT : 0,
        foreign_trust_both_sell: f1 < 0 && t1 < 0,
        main_force_conc_5d_pct: 0,
        broker_diff_3d_sum: 0,
        cmf10,
        cmf10_falling_2d: cmf10Falling2d,
        sector_peers_down_3pct: sectorPeersDown3,
        margin_up_price_down_3d: false,
        failed_breakout_or_nextday_dump: failedBreakoutOrDump,
        short_margin_ratio_pct: 0,
        ret_5d_pct: ret5dPct,
        bias_20ma_pct: bias20,
        trust_counter_buy_ratio_pct: changePct < 0 && t1 > 0 && currLots > 0 ? (t1 / currLots) * 100 : 0,
        is_limit_down: changePct <= -9.5,
        daytrade_ratio_3d_pct: 0,
      };
      const scored = scoreDaytradeShortV2(shortFeat, keyLevels, marketRegime);
      return { ...scored, meta: commonMeta };
    }

    // Long (當沖多 V4：高動能當沖母池 + 扣成本淨盈虧比與 N 字回測參數)
    const keyLevels = calcPremarketKeyLevels(bars, {
      lookbackHvn: 20,
      atrPeriod: 5,
      maxRiskTwd: 5000,
    });
    if (!keyLevels) return null;

    let instNet3dLots = f1 + t1 + d1Chip;
    if (Array.isArray(chipEntry?.s) && chipEntry.s.length > 0) {
      const last3 = chipEntry.s.slice(-3);
      instNet3dLots = last3.reduce((acc, row) => acc + Number(row?.[4] || 0), 0);
    }

    const rowV4 = {
      ticker: commonMeta.code,
      name: commonMeta.name,
      close: last.close,
      prev_ret_pct: changePct,
      atr: keyLevels.atr,
      ma5,
      ma20,
      vol_5d_lots: volMa5Lots,
      total_vol: currLots,
      last_5m_vol: Number(params.last5mVol || 0),
      is_disposition: isDisposition,
      is_attention: Boolean(params.isAttention),
      can_daytrade: params.canDaytrade !== false,
      prev_high: keyLevels.prev_high,
      hvn_above: keyLevels.overhead_hvn_price,
      inst_net_3d_lots: instNet3dLots,
      candle_body_ratio: bodyRatio,
      upper_shadow_ratio: upperShadowRatio,
    };

    const scoredV4 = scoreDaytradeLongV4(rowV4, params.v4Config || DEFAULT_V4_CONFIG, Boolean(params.isRebalanceDay));
    if (!scoredV4.eligible) {
      return {
        direction: 'long',
        schema: SCHEMA_LONG_V4,
        ticker: commonMeta.code,
        name: commonMeta.name,
        final_score: 0.0,
        grade: `排除（${scoredV4.reason}）`,
        gradeChar: 'REJECT',
        eligible: false,
        reason: scoredV4.reason,
        tags: [],
        meta: commonMeta,
      };
    }

    const bdV4 = scoredV4.breakdown;
    const gradeLabel =
      scoredV4.grade === 'S'
        ? 'S 級（V4 主攻）'
        : scoredV4.grade === 'A'
          ? 'A 級（V4 標準）'
          : 'B 級（V4 備選）';
    const tags = [`淨RR ${scoredV4.net_rr.toFixed(2)}R`];
    if (scoredV4.net_rr >= 1.8) tags.push('✅ 達 1.8R 門檻');
    if (instNet3dLots > 0) tags.push('法人3日淨買');
    if (keyLevels.overhead_hvn_price === null) tags.push('上方真空無壓');

    return {
      direction: 'long',
      schema: SCHEMA_LONG_V4,
      ticker: commonMeta.code,
      name: commonMeta.name,
      final_score: scoredV4.score,
      grade: gradeLabel,
      gradeChar: scoredV4.grade,
      eligible: true,
      tags,
      v4: scoredV4,
      breakdown: {
        '1_volatility_liquidity': bdV4['波動流動'],
        '2_trend_bb_expansion': bdV4['趨勢強弱'],
        '3_volume_price_tension': bdV4['量比動能'],
        '4_breakout_hvn_space': bdV4['淨盈虧比'],
        '5_chip_purity_cmf': bdV4['法人籌碼'],
        bonus: 0,
        penalty: 0,
        penalty_detail: {},
      },
      premarket_key_levels: {
        last_close: keyLevels.last_close,
        '1_prev_high': keyLevels.prev_high,
        '2_overhead_hvn_price': keyLevels.overhead_hvn_price ?? '籌碼真空(無20日HVN)',
        overhead_space_pct: keyLevels.overhead_space_pct,
        '3_stop_loss_pts_06atr': scoredV4.stop_pts,
        ref_stop_price_from_close: scoredV4.ref_stop_price,
        suggested_max_lots_3k_risk: scoredV4.max_lots,
        suggested_max_lots_5k_risk: scoredV4.max_lots,
        target_1_half: scoredV4.target_1_half,
        breakeven_stop: scoredV4.breakeven_stop,
        net_rr: scoredV4.net_rr,
        stop_pct: scoredV4.stop_pct,
        risk_budget_ntd: Math.round(
          (params.v4Config?.account_equity ?? DEFAULT_V4_CONFIG.account_equity) *
            (params.v4Config?.risk_per_trade_pct ?? DEFAULT_V4_CONFIG.risk_per_trade_pct)
        ),
      },
      meta: commonMeta,
    };
  }

  const SCHEMA_LONG_V4 = 'DAYTRADE_LONG_V4';
  const DEFAULT_V4_CONFIG = Object.freeze({
    account_equity: 1000000.0,
    risk_per_trade_pct: 0.005,
    max_daily_loss_pct: 0.01,
    max_consecutive_losses: 2,
    friction_cost_pct: 0.004,
    min_stop_pct: 0.01,
    max_stop_pct: 0.022,
    min_net_rr: 1.8,
  });

  function mergeV4Cfg(cfg) {
    return { ...DEFAULT_V4_CONFIG, ...(cfg || {}) };
  }

  function createDailyRiskStateV4() {
    const state = {
      realized_pnl: 0.0,
      consecutive_losses: 0,
      is_locked: false,
      recordTrade(pnl, cfg) {
        const c = mergeV4Cfg(cfg);
        this.realized_pnl += Number(pnl || 0);
        if (pnl < 0) this.consecutive_losses += 1;
        else this.consecutive_losses = 0;
        if (
          this.consecutive_losses >= c.max_consecutive_losses ||
          this.realized_pnl <= -(c.account_equity * c.max_daily_loss_pct)
        ) {
          this.is_locked = true;
        }
      },
    };
    return state;
  }

  function buildUnifiedWatchlistV4(row, isRebalanceDay = false) {
    if (row.is_disposition || row.is_attention) {
      return { passed: false, reason: 'REJECT_DISPOSITION_ATTENTION' };
    }
    if (row.can_daytrade === false) {
      return { passed: false, reason: 'REJECT_NO_DAYTRADE' };
    }
    const close = Number(row.close);
    if (!(close >= 35.0 && close <= 300.0)) {
      return { passed: false, reason: 'REJECT_PRICE_BAND' };
    }
    const vol5d = Number(row.vol_5d_lots);
    if (!(vol5d >= 5000)) {
      return { passed: false, reason: 'REJECT_LOW_LIQUIDITY' };
    }
    const atr = Number(row.atr);
    const atrPct = close > 0 ? (atr / close) * 100 : 0;
    if (!(atrPct >= 3.5 && atrPct <= 8.0)) {
      return { passed: false, reason: 'REJECT_ATR_BAND' };
    }
    const totalVol = Math.max(Number(row.total_vol || 0), 1);
    const last5mVol = Number(row.last_5m_vol || 0);
    const tailRatio = last5mVol / totalVol;
    if (tailRatio > (isRebalanceDay ? 0.15 : 0.25)) {
      return { passed: false, reason: 'REJECT_TAIL_DISTORTION' };
    }
    const regularVol = Math.max(Number(row.total_vol || 0) - last5mVol, 1);
    if (regularVol / Math.max(vol5d, 1) < 1.2) {
      return { passed: false, reason: 'REJECT_NO_HEAT' };
    }
    return { passed: true, reason: 'IN_UNIFIED_POOL' };
  }

  function scoreDaytradeLongV4(row, cfg, isRebalanceDay = false) {
    const c = mergeV4Cfg(cfg);
    const pre = buildUnifiedWatchlistV4(row, isRebalanceDay);
    if (!pre.passed) {
      return { eligible: false, reason: pre.reason, score: 0.0 };
    }

    const close = Number(row.close);
    const atr = Number(row.atr);
    const atrPct = (atr / close) * 100;
    const vol5d = Number(row.vol_5d_lots);
    const regularVol = Math.max(Number(row.total_vol || 0) - Number(row.last_5m_vol || 0), 1);
    const volRatio = regularVol / Math.max(vol5d, 1);

    // 盤前停損幅度受 V4 合理區間 [min_stop_pct, max_stop_pct] 約束
    const rawStopPct = (atr * 0.6) / close;
    const stopPct = Math.max(c.min_stop_pct, Math.min(c.max_stop_pct, rawStopPct));
    const stopPts = Number((close * stopPct).toFixed(2));
    const refStopPrice = Number((close - stopPts).toFixed(2));
    const maxLots = Math.floor((c.account_equity * c.risk_per_trade_pct) / (stopPts * 1000));
    if (maxLots < 1) {
      return { eligible: false, reason: 'REJECT_ZERO_LOT_LIMIT', score: 0.0 };
    }

    // 扣 0.4% 成本淨盈虧比
    const hvnAbove = row.hvn_above !== undefined && row.hvn_above !== null ? Number(row.hvn_above) : null;
    const targetRef = hvnAbove && hvnAbove > close ? hvnAbove : close * 1.035;
    const netRewardPct = (targetRef - close) / close - c.friction_cost_pct;
    const netRiskPct = stopPct + c.friction_cost_pct;
    const netRr = netRiskPct > 0 ? netRewardPct / netRiskPct : 0;

    // 盤前五構面 100 分排序（用於母池依名次排列）
    const d1 = (vol5d >= 8000 ? 10 : 7) + (atrPct >= 4.0 && atrPct <= 6.5 ? 10 : 7);
    const d2 =
      (close > Number(row.ma5) && Number(row.ma5) > Number(row.ma20) ? 12 : close > Number(row.ma5) ? 8 : 4) +
      (Number(row.prev_ret_pct) >= 1.5 && Number(row.prev_ret_pct) <= 6.5 ? 8 : 4);
    const d3 =
      (volRatio >= 1.5 && volRatio <= 3.5 ? 12 : 8) +
      (Number(row.candle_body_ratio || 0) >= 0.55 && Number(row.upper_shadow_ratio || 0) < 0.25 ? 8 : 4);
    const d4 = netRr >= c.min_net_rr ? 20 : netRr >= 1.3 ? 12 : 5;
    const d5 = Number(row.inst_net_3d_lots || 0) > 0 ? 18 : 10;

    let totalScore = d1 + d2 + d3 + d4 + d5;
    if (isRebalanceDay) totalScore = Math.max(0, totalScore - 10);
    const grade = totalScore >= 82 && netRr >= c.min_net_rr ? 'S' : totalScore >= 70 ? 'A' : 'B';

    return {
      eligible: true,
      grade,
      score: Number(totalScore.toFixed(1)),
      max_lots: maxLots,
      stop_pts: stopPts,
      stop_pct: Number((stopPct * 100).toFixed(2)),
      ref_stop_price: refStopPrice,
      target_1_half: Number((close + stopPts * 1.5).toFixed(2)),
      breakeven_stop: Number((close * (1 + c.friction_cost_pct)).toFixed(2)),
      net_rr: Number(netRr.toFixed(2)),
      breakdown: {
        波動流動: d1,
        趨勢強弱: d2,
        量比動能: d3,
        淨盈虧比: d4,
        法人籌碼: d5,
      },
    };
  }

  function evaluateIntradayNPullbackV4({ hhmm, txf_price, txf_vwap, stock, state, cfg }) {
    const c = mergeV4Cfg(cfg);
    if (state?.is_locked) {
      return { action: 'LOCKED', reason: '觸發單日虧損或連虧熔斷，強制停機' };
    }
    if (!(hhmm >= 920 && hhmm <= 1045)) {
      return { action: 'WAIT', reason: `非黃金開倉時段 (${hhmm})` };
    }
    const txfBiasPct = ((txf_price - txf_vwap) / txf_vwap) * 100;
    let marketBias = null;
    if (txfBiasPct >= 0.15) marketBias = 'LONG_ONLY';
    else if (txfBiasPct <= -0.15) marketBias = 'SHORT_ONLY';
    else return { action: 'WAIT', reason: '台指期於 VWAP 糾結無方向，空手觀望' };

    const price = Number(stock.price);
    const vwap = Number(stock.vwap);
    const stockRet = ((price - Number(stock.prev_close)) / Number(stock.prev_close)) * 100;
    const txfRet = Number(stock.txf_ret_pct || 0.0);
    const rsDiff = stockRet - txfRet;

    if (marketBias === 'LONG_ONLY') {
      if (rsDiff < 1.5 || Number(stock.sector_ret_pct || 0) <= 0.3) {
        return { action: 'WAIT', reason: '相對強度不足或非主流族群' };
      }
      const nearVwapSupport = stock.pullback_low >= vwap * 0.997 && stock.pullback_low <= vwap * 1.008;
      const turningBullish = price > stock.prev_5m_open && price > vwap && price > stock.open;
      const volConfirm = stock.curr_5m_vol >= stock.avg_5m_vol * 1.1;

      if (nearVwapSupport && turningBullish && volConfirm) {
        const stopPrice = Number((Math.min(stock.pullback_low, vwap) * 0.997).toFixed(2));
        const stopPct = (price - stopPrice) / price;
        if (!(stopPct >= c.min_stop_pct && stopPct <= c.max_stop_pct)) {
          return { action: 'SKIP', reason: `停損幅度 ${(stopPct * 100).toFixed(2)}% 超出合理區間` };
        }
        const targetRef = stock.hvn_above ? Number(stock.hvn_above) : Math.max(Number(stock.day_high), price * 1.035);
        const netRewardPct = (targetRef - price) / price - c.friction_cost_pct;
        const netRiskPct = stopPct + c.friction_cost_pct;
        const netRr = netRewardPct / netRiskPct;
        if (netRr < c.min_net_rr) {
          return { action: 'SKIP', reason: `扣成本淨盈虧比僅 ${netRr.toFixed(2)}R < ${c.min_net_rr}R` };
        }
        const maxLots = Math.floor((c.account_equity * c.risk_per_trade_pct) / ((price - stopPrice) * 1000));
        if (maxLots < 1) {
          return { action: 'SKIP', reason: '風控計算上限不足 1 張' };
        }
        return {
          action: 'ENTRY_LONG',
          entry: price,
          stop: stopPrice,
          target_1_half: Number((price + (price - stopPrice) * 1.5).toFixed(2)),
          breakeven_stop: Number((price * (1 + c.friction_cost_pct)).toFixed(2)),
          lots: maxLots,
          net_rr: Number(netRr.toFixed(2)),
        };
      }
    }

    if (marketBias === 'SHORT_ONLY' && stock.can_short_daytrade !== false) {
      if (rsDiff > -1.5 || stockRet < -5.0) {
        return { action: 'WAIT', reason: '弱勢不足或已急殺近地板' };
      }
      const nearVwapResist = stock.pullback_high <= vwap * 1.003 && stock.pullback_high >= vwap * 0.992;
      const turningBearish = price < stock.prev_5m_open && price < vwap && price < stock.open;
      const volConfirm = stock.curr_5m_vol >= stock.avg_5m_vol * 1.1;

      if (nearVwapResist && turningBearish && volConfirm) {
        const stopPrice = Number((Math.max(stock.pullback_high, vwap) * 1.003).toFixed(2));
        const stopPct = (stopPrice - price) / price;
        if (!(stopPct >= c.min_stop_pct && stopPct <= c.max_stop_pct)) {
          return { action: 'SKIP', reason: `停損幅度 ${(stopPct * 100).toFixed(2)}% 超出合理區間` };
        }
        const targetRef = stock.hvn_below ? Number(stock.hvn_below) : Math.min(Number(stock.day_low), price * 0.965);
        const netRewardPct = (price - targetRef) / price - c.friction_cost_pct;
        const netRiskPct = stopPct + c.friction_cost_pct;
        const netRr = netRewardPct / netRiskPct;
        if (netRr < c.min_net_rr) {
          return { action: 'SKIP', reason: `扣成本淨盈虧比僅 ${netRr.toFixed(2)}R < ${c.min_net_rr}R` };
        }
        const maxLots = Math.floor((c.account_equity * c.risk_per_trade_pct) / ((stopPrice - price) * 1000));
        if (maxLots < 1) {
          return { action: 'SKIP', reason: '風控計算上限不足 1 張' };
        }
        return {
          action: 'ENTRY_SHORT',
          entry: price,
          stop: stopPrice,
          target_1_half: Number((price - (stopPrice - price) * 1.5).toFixed(2)),
          breakeven_stop: Number((price * (1 - c.friction_cost_pct)).toFixed(2)),
          lots: maxLots,
          net_rr: Number(netRr.toFixed(2)),
        };
      }
    }

    return { action: 'WAIT', reason: '等待 N 字回測 VWAP 轉折確認' };
  }

  function managePositionV4({ hhmm, side, curr_price, ma10_5m, pos }) {
    if (hhmm >= 1230) {
      return { action: 'EXIT_ALL', reason: '12:30 時間停損強制平倉' };
    }
    if (side === 'LONG') {
      if (curr_price <= pos.stop) {
        return { action: 'EXIT_ALL', reason: '觸及停損價出場' };
      }
      if (!pos.partial_taken && curr_price >= pos.target_1_half) {
        return {
          action: 'TAKE_HALF_AND_BREAKEVEN',
          new_stop: pos.breakeven_stop,
          reason: '達 +1.5R 減碼 50%，停損上移至扣成本保本點',
        };
      }
      if (pos.partial_taken && curr_price < ma10_5m) {
        return { action: 'EXIT_ALL', reason: '跌破 5 分 K 10MA，剩餘部位移動停利' };
      }
    } else if (side === 'SHORT') {
      if (curr_price >= pos.stop) {
        return { action: 'EXIT_ALL', reason: '觸及停損價出場' };
      }
      if (!pos.partial_taken && curr_price <= pos.target_1_half) {
        return {
          action: 'TAKE_HALF_AND_BREAKEVEN',
          new_stop: pos.breakeven_stop,
          reason: '達 +1.5R 回補 50%，停損下移至扣成本保本點',
        };
      }
      if (pos.partial_taken && curr_price > ma10_5m) {
        return { action: 'EXIT_ALL', reason: '站上 5 分 K 10MA，剩餘部位移動停利' };
      }
    }
    return { action: 'HOLD', reason: '結構維持，續抱觀察' };
  }

  const SCHEMA_LONG_V3 = 'DAYTRADE_LONG_V3';
  const DEFAULT_RISK_CONFIG_V3 = Object.freeze({
    account_equity: 1000000.0,
    risk_per_trade_pct: 0.005,
    atr_stop_mult: 0.6,
    min_lots: 1,
    is_rebalance_day: false,
  });

  function mergeRiskCfg(cfg) {
    return { ...DEFAULT_RISK_CONFIG_V3, ...(cfg || {}) };
  }

  function calcPositionLimitV3(close, atr, cfg) {
    const c = mergeRiskCfg(cfg);
    const stopPts = Number((Number(atr) * c.atr_stop_mult).toFixed(2));
    if (!Number.isFinite(stopPts) || stopPts <= 0) return { max_lots: 0, stop_pts: 0.0 };
    const maxRiskNtd = c.account_equity * c.risk_per_trade_pct;
    const maxLots = Math.floor(maxRiskNtd / (stopPts * 1000));
    return { max_lots: maxLots, stop_pts: stopPts };
  }

  function hardPrefilterV3(row, cfg) {
    const c = mergeRiskCfg(cfg);
    if (row.is_disposition || row.is_attention) {
      return { passed: false, reason: 'REJECT_DISPOSITION_OR_ATTENTION' };
    }
    if (row.can_daytrade === false) {
      return { passed: false, reason: 'REJECT_NO_DAYTRADE' };
    }
    if (!(Number(row.vol_5d_lots) >= 3000)) {
      return { passed: false, reason: 'REJECT_LOW_LIQUIDITY' };
    }
    const close = Number(row.close);
    const atr = Number(row.atr);
    const atrPct = close > 0 ? (atr / close) * 100 : 0;
    if (!(atrPct >= 3.5)) {
      return { passed: false, reason: 'REJECT_LOW_ATR_PCT' };
    }
    const { max_lots: maxLots } = calcPositionLimitV3(close, atr, c);
    if (maxLots < c.min_lots) {
      return { passed: false, reason: 'REJECT_ZERO_LOT_LIMIT' };
    }
    const ret = Number(row.prev_ret_pct);
    if (!(ret >= 2.0 && ret <= 6.5)) {
      return { passed: false, reason: 'REJECT_RET_OUT_OF_RANGE' };
    }
    const ma5 = Number(row.ma5);
    const bias5ma = ma5 > 0 ? ((close - ma5) / ma5) * 100 : 999;
    if (bias5ma >= 5.0) {
      return { passed: false, reason: 'REJECT_OVEREXTENDED_5MA' };
    }
    const totalVol = Math.max(Number(row.total_vol || 0), 1);
    const last5mVol = Number(row.last_5m_vol || 0);
    const tailRatio = last5mVol / totalVol;
    const maxTail = c.is_rebalance_day ? 0.15 : 0.25;
    if (tailRatio > maxTail) {
      return { passed: false, reason: 'REJECT_TAIL_VOLUME_DISTORTION' };
    }
    return { passed: true, reason: 'PASS' };
  }

  function scoreDaytradeV3(row, cfg) {
    const c = mergeRiskCfg(cfg);
    const pre = hardPrefilterV3(row, c);
    if (!pre.passed) {
      return { eligible: false, reason: pre.reason, score: 0.0 };
    }
    const close = Number(row.close);
    const atr = Number(row.atr);
    const { max_lots: maxLots, stop_pts: stopPts } = calcPositionLimitV3(close, atr, c);
    const atrPct = (atr / close) * 100;
    const ret = Number(row.prev_ret_pct);
    const vol5d = Number(row.vol_5d_lots);

    // 1. 波動流動 (20)
    const sLiq = vol5d >= 3000 && vol5d <= 30000 ? 10 : 6;
    const sVol = atrPct >= 3.5 && atrPct <= 6.5 ? 10 : 6;
    const dimVolatilityLiq = sLiq + sVol;

    // 2. 趨勢擴張 (20)
    const sTrend = close > Number(row.ma5) && Number(row.ma5) > Number(row.ma20) ? 10 : 5;
    const sRet = ret >= 2.5 && ret <= 5.5 ? 10 : 5;
    const dimTrend = sTrend + sRet;

    // 3. 量價張力 (20)
    const regularVol = Math.max(Number(row.total_vol || 0) - Number(row.last_5m_vol || 0), 1);
    const volRatio = regularVol / Math.max(vol5d, 1);
    const sVr = volRatio >= 1.5 && volRatio <= 3.0 ? 12 : volRatio >= 1.2 && volRatio <= 4.0 ? 8 : 4;
    const bodyRatio = row.candle_body_ratio !== undefined ? Number(row.candle_body_ratio) : 0.6;
    const upperShadowPct = row.upper_shadow_pct !== undefined ? Number(row.upper_shadow_pct) : 1.0;
    const sCandle = bodyRatio >= 0.6 && upperShadowPct < 2.0 ? 8 : 4;
    const dimVolumePrice = sVr + sCandle;

    // 4. 突破真空 (20)
    const hvnAbove = row.hvn_above_price;
    let dimVacuum = 20;
    if (hvnAbove !== null && hvnAbove !== undefined && Number.isFinite(Number(hvnAbove))) {
      const headroomAtr = (Number(hvnAbove) - close) / atr;
      dimVacuum = headroomAtr >= 1.2 ? 20 : headroomAtr >= 0.8 ? 12 : 4;
    }

    // 5. 籌碼純度 (20)
    const instNet3d = Number(row.inst_net_3d_lots ?? 0);
    const daytradeRatio = row.daytrade_ratio_pct !== undefined ? Number(row.daytrade_ratio_pct) : 35.0;
    const overnightBrokerPct = Number(row.overnight_broker_vol_pct ?? 0);
    let dimChip = (instNet3d > 0 ? 10 : 4) + (daytradeRatio < 45.0 ? 10 : 4);
    if (overnightBrokerPct > 10.0) {
      dimChip = Math.max(0, dimChip - 12);
    }

    let totalScore = dimVolatilityLiq + dimTrend + dimVolumePrice + dimVacuum + dimChip;
    if (c.is_rebalance_day) {
      totalScore = Math.max(0, totalScore - 10);
    }
    const grade = totalScore >= 82 ? 'S' : totalScore >= 70 ? 'A' : 'B';

    return {
      eligible: true,
      grade,
      score: Number(totalScore.toFixed(1)),
      max_lots: maxLots,
      atr_stop_pts: stopPts,
      ref_stop_price: Number((close - stopPts).toFixed(2)),
      breakdown: {
        波動流動: dimVolatilityLiq,
        趨勢擴張: dimTrend,
        量價張力: dimVolumePrice,
        突破真空: dimVacuum,
        籌碼純度: dimChip,
      },
    };
  }

  function intradayTriggerV3({
    prev_close,
    open_price,
    curr_price,
    vwap,
    first_5m_high,
    first_5m_low,
    atr,
    sector_strong_count,
    cfg,
  }) {
    const c = mergeRiskCfg(cfg);
    const openGapPct = ((open_price - prev_close) / prev_close) * 100;
    if (openGapPct < 0.0) {
      return { action: 'ABORT', reason: `開低 ${openGapPct.toFixed(2)}%，前日買盤轉套牢反壓` };
    }
    if (openGapPct > 3.5) {
      return { action: 'ABORT', reason: `跳空過高 +${openGapPct.toFixed(2)}%，隔日沖倒貨風險高` };
    }
    if (sector_strong_count < 2) {
      return { action: 'WAIT', reason: '非當日主流族群，暫不追價' };
    }
    if (curr_price > first_5m_high && curr_price > vwap && curr_price > open_price) {
      const atrFloor = curr_price - atr * c.atr_stop_mult;
      const dynamicStop = Number(Math.max(first_5m_low, vwap * 0.997, atrFloor).toFixed(2));
      return {
        action: 'ENTRY_LONG',
        entry_ref: curr_price,
        dynamic_stop: dynamicStop,
        risk_pts: Number((curr_price - dynamicStop).toFixed(2)),
      };
    }
    return { action: 'WAIT', reason: '尚未突破前 5 分 K 高點或未站穩 VWAP' };
  }

  const SCHEMA_LONG_V5 = 'shitou-daytrade-long-v5';
  const SCHEMA_SHORT_V5 = 'shitou-daytrade-short-v5';

  function medianNum(arr) {
    if (!arr || !arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  function normalizeBarsV5(rawBars) {
    if (!Array.isArray(rawBars)) return [];
    const byDate = new Map();
    for (const b of rawBars) {
      const date = String(b?.date || '').slice(0, 10);
      const close = Number(b?.close);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(close) || close <= 0) continue;
      if (b?.synthetic === true || b?.filled === true || b?.noClose === true) continue;
      const open = Number(b?.open);
      const high = Number(b?.high);
      const low = Number(b?.low);
      const volume = Number(b?.volume);
      const vol = Number.isFinite(volume) && volume >= 0 ? volume : 0;
      byDate.set(date, {
        date,
        open: Number.isFinite(open) && open > 0 ? open : close,
        high: Number.isFinite(high) && high > 0 ? high : close,
        low: Number.isFinite(low) && low > 0 ? low : close,
        close,
        volume: vol,
        lots: vol / 1000,
      });
    }
    return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  }

  /**
   * 盤後共同母池硬性門檻（V5：多空通用排雷）+ 隔日「當沖做多」L1／L2 雙模型
   */
  function evaluateDaytradeLongV5({
    quote,
    dailySeries,
    chipEntry = null,
    capitalEntry = null,
    turnoverRank = 9999,
    sectorStrongCount = 1,
    isDisposition = false,
    isFullCash = false,
    canDaytrade = true,
    dayTradeRatioPct = null,
    nextdayBrokerLock = false,
    eventVolDistortion = false,
    marginChgPct = 0,
  }) {
    const code = String(quote?.code || quote?.stock || '').trim();
    const name = String(quote?.name || chipEntry?.n || code).trim();
    const market = String(quote?.market || chipEntry?.m || 'TWSE').toUpperCase() === 'TPEX' ? 'TPEx' : 'TWSE';
    const industry = String(quote?.industryName || quote?.industry || chipEntry?.ind || '').trim();

    const fail = (reason) => ({
      eligible: false,
      gradeChar: 'DROP',
      grade: '淘汰',
      final_score: 0,
      model: null,
      modelLabel: '',
      rejectReason: reason,
      tags: [],
      breakdown: {},
    });

    // 一、盤後共同母池硬性門檻
    if (!/^[1-9]\d{3}$/.test(code) || code.startsWith('91')) return fail('非一般普通股（排除ETF/權證/DR）');
    const upperName = name.toUpperCase();
    if (upperName.includes('ETF') || upperName.includes('ETN') || upperName.includes('DR')) {
      return fail('排除ETF/ETN/DR');
    }
    if (!canDaytrade || isDisposition || isFullCash || quote?.fullDelivery === true || quote?.disposition === true) {
      return fail('無當沖資格或屬處置／全額交割股');
    }
    if (eventVolDistortion) return fail('MSCI/ETF 尾盤被動換股爆量排除');

    const bars = normalizeBarsV5(dailySeries);
    if (bars.length < 25) return fail('日K歷史資料不足25日');
    const n = bars.length;
    const last = bars[n - 1];
    const prev = bars[n - 2];

    const close = Number(quote?.close || last.close);
    if (!Number.isFinite(close) || close < 20) return fail('收盤價低於20元');

    const lots = last.lots;
    const minLots = close >= 100 ? 1000 : 3000;
    if (lots < minLots) return fail(`當日成交量低於 ${minLots} 張`);

    const tv = Number(quote?.tradeValue || quote?.officialTradeValue || last.close * last.volume || 0);
    const turnoverYi = tv / 1e8;
    if (tv < 5e8 && turnoverRank > 100) {
      return fail('當日成交值低於5億元且未進全市場前100名');
    }

    // 週轉率 >= 3%（依官方實收資本額計算流通股數：paidInCapitalNtd / 10）
    const capNtd = Number(capitalEntry?.paidInCapitalNtd || 0);
    let turnoverRatePct = null;
    if (capNtd > 0) {
      const issuedShares = capNtd / 10;
      turnoverRatePct = issuedShares > 0 ? (last.volume / issuedShares) * 100 : null;
      if (turnoverRatePct !== null && turnoverRatePct < 3.0) {
        return fail(`週轉率 ${turnoverRatePct.toFixed(2)}% 低於 3%`);
      }
    }

    // 波動率與振幅空間：近 5 日平均日內振幅 >= 4.0% 或 ATR(14)/Close >= 3.5%
    const amp5List = [];
    for (let i = Math.max(1, n - 5); i < n; i++) {
      const pc = bars[i - 1].close;
      if (pc > 0) amp5List.push(((bars[i].high - bars[i].low) / pc) * 100);
    }
    const avgAmp5Pct = amp5List.length ? amp5List.reduce((s, x) => s + x, 0) / amp5List.length : 0;

    const trSeries = [];
    for (let i = 0; i < n; i++) {
      if (i === 0) trSeries.push(bars[i].high - bars[i].low);
      else {
        const pc = bars[i - 1].close;
        trSeries.push(Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - pc), Math.abs(bars[i].low - pc)));
      }
    }
    const atr14Slice = trSeries.slice(Math.max(0, n - 14));
    const atr14 = atr14Slice.reduce((s, x) => s + x, 0) / Math.max(1, atr14Slice.length);
    const atr14Pct = close > 0 ? (atr14 / close) * 100 : 0;

    if (avgAmp5Pct < 4.0 && atr14Pct < 3.5) {
      return fail(`日內振幅 ${avgAmp5Pct.toFixed(2)}% 與 ATR14 ${atr14Pct.toFixed(2)}% 皆未達標`);
    }

    // 法人籌碼與當沖比過濾
    const f1 = Number(chipEntry?.f1 || 0);
    const t1 = Number(chipEntry?.t1 || 0);
    const d1 = Number(chipEntry?.d1 || 0);
    const instNetBuy = Number(chipEntry?.tot1 ?? f1 + t1 + d1);
    const trustBuyStreak = Array.isArray(chipEntry?.st) ? Math.max(0, Number(chipEntry.st[1] || 0)) : t1 > 0 ? 1 : 0;

    if (dayTradeRatioPct !== null && Number.isFinite(Number(dayTradeRatioPct))) {
      const dtr = Number(dayTradeRatioPct);
      if (dtr < 25) return fail(`當沖比 ${dtr.toFixed(1)}% 低於 25%`);
      if (dtr > 60 && !(instNetBuy > 0 || nextdayBrokerLock)) {
        return fail(`當沖比 ${dtr.toFixed(1)}% 逾 60% 且無法人單邊方向`);
      }
    }

    // 基礎技術指標
    const closes = bars.map((b) => b.close);
    const highs = bars.map((b) => b.high);
    const ma5 = closes.slice(n - 5).reduce((s, x) => s + x, 0) / 5;
    const ma10 = closes.slice(n - 10).reduce((s, x) => s + x, 0) / 10;
    const ma20 = closes.slice(n - 20).reduce((s, x) => s + x, 0) / 20;

    const prevHigh10 = Math.max(...highs.slice(Math.max(0, n - 11), n - 1));
    const high20 = Math.max(...highs.slice(Math.max(0, n - 20), n));
    const distToHigh20 = high20 > 0 ? (high20 - close) / high20 : 1;
    const bias20Atr = atr14 > 0 ? (close - ma20) / atr14 : 99;

    const range = Math.max(0, last.high - last.low);
    const closePos = range > 0 ? (last.close - last.low) / range : 0.5;
    const changePct = prev.close > 0 ? ((last.close - prev.close) / prev.close) * 100 : 0;

    const prev5Lots = bars.slice(Math.max(0, n - 6), n - 1).map((b) => b.lots).filter((v) => v > 0);
    const volMed5 = prev5Lots.length ? medianNum(prev5Lots) : lots;
    const volMed5Ratio = volMed5 > 0 ? lots / volMed5 : 1;
    const volMa5Lots = bars.slice(n - 5).reduce((s, b) => s + b.lots, 0) / 5;

    // OBV 計算
    const obvSeries = [0];
    for (let i = 1; i < n; i++) {
      const delta = bars[i].close > bars[i - 1].close ? bars[i].lots : bars[i].close < bars[i - 1].close ? -bars[i].lots : 0;
      obvSeries.push(obvSeries[i - 1] + delta);
    }
    const obvNow = obvSeries[n - 1];
    const obvMa5 = obvSeries.slice(n - 5).reduce((s, x) => s + x, 0) / 5;
    const obvMax20 = Math.max(...obvSeries.slice(Math.max(0, n - 20), n));
    const obvPrevLow10 = Math.min(...obvSeries.slice(Math.max(0, n - 11), n - 1));
    const obvAboveMa5OrHigh20 = obvNow >= obvMa5 || obvNow >= obvMax20;

    // 二、隔日「當沖做多」L1／L2 雙模型判定
    // 模型 L1：強勢突破續航組
    const isL1 =
      close > ma5 &&
      close > ma20 &&
      (close > prevHigh10 || distToHigh20 <= 0.02) &&
      bias20Atr <= 2.2 &&
      changePct >= 2.5 &&
      changePct <= 7.5 &&
      closePos >= 0.70 &&
      volMed5Ratio >= 1.5 &&
      obvAboveMa5OrHigh20 &&
      instNetBuy > 0 &&
      sectorStrongCount >= 2;

    // 模型 L2：強勢縮量回測組
    let recentSurgeBar = null;
    for (let idx = Math.max(1, n - 6); idx <= n - 2; idx++) {
      const b = bars[idx];
      const pb = bars[idx - 1];
      const bPct = pb.close > 0 ? ((b.close - pb.close) / pb.close) * 100 : 0;
      const bPrevSlice = bars.slice(Math.max(0, idx - 5), idx).map((x) => x.lots).filter((v) => v > 0);
      const bMed = bPrevSlice.length ? medianNum(bPrevSlice) : b.lots;
      if (b.close > b.open && bPct >= 5.0 && b.lots >= bMed * 1.2) {
        recentSurgeBar = b;
      }
    }
    const surgeMid = recentSurgeBar ? (recentSurgeBar.open + recentSurgeBar.close) / 2 : Infinity;
    const maxInstDump = -Math.max(300, Math.round(lots * 0.15));

    const isL2 =
      !isL1 &&
      Boolean(recentSurgeBar) &&
      close > ma20 &&
      (close >= ma5 || close >= surgeMid) &&
      changePct >= -2.0 &&
      changePct <= 2.0 &&
      closePos >= 0.55 &&
      volMed5Ratio <= 0.75 &&
      obvNow >= obvPrevLow10 &&
      instNetBuy >= maxInstDump &&
      marginChgPct < 3.0;

    if (!isL1 && !isL2) {
      return fail('未符合當沖做多 L1（強勢突破續航）或 L2（強勢縮量回測）');
    }

    const model = isL1 ? 'L1' : 'L2';
    const modelLabel = isL1 ? 'L1・強勢突破續航' : 'L2・強勢縮量回測';

    // 盤前關鍵價位與風控參數
    const keyLevels = calcPremarketKeyLevels(bars, {
      lookbackHvn: 20,
      atrPeriod: 5,
      maxRiskTwd: 5000,
    });
    if (!keyLevels) return fail('無法計算關鍵價位');

    const stopPct = Math.min(2.2, Math.max(1.0, (0.6 * atr14 / close) * 100));
    const stopPts = Number(((close * stopPct) / 100).toFixed(2));
    const refStop = roundTwTick(Math.max(0.01, close - stopPts));
    const target15 = roundTwTick(close + stopPts * 1.5);
    const maxLots = stopPts > 0 ? Math.max(1, Math.floor(5000 / (stopPts * 1000))) : 1;

    const premarketLevels = {
      ...keyLevels,
      '3_stop_loss_pts_06atr': stopPts,
      ref_stop_price_from_close: refStop,
      target_1_half: target15,
      breakeven_stop: roundTwTick(close * 1.003),
      suggested_max_lots_5k_risk: maxLots,
      suggested_max_lots_3k_risk: Math.max(1, Math.floor(3000 / Math.max(1, stopPts * 1000))),
    };

    // 100 分五構面評分（20 / 20 / 20 / 20 / 20）
    const sVolLiq =
      (avgAmp5Pct >= 5.0 || atr14Pct >= 4.5 ? 10 : 7) +
      (turnoverYi >= 15 || turnoverRank <= 30 ? 10 : turnoverYi >= 8 || turnoverRank <= 60 ? 8 : 6);

    const sTrend = isL1
      ? (ma5 > ma10 && ma10 > ma20 ? 10 : 7) + (close > prevHigh10 ? 10 : 7)
      : (close >= ma5 && close >= surgeMid ? 12 : 8) + (ma5 > ma10 && ma10 > ma20 ? 8 : 5);

    const sVolPrice = isL1
      ? (volMed5Ratio >= 1.8 && volMed5Ratio <= 3.5 ? 8 : 6) + (closePos >= 0.8 ? 6 : 4) + (obvNow >= obvMax20 ? 6 : 4)
      : (volMed5Ratio <= 0.65 ? 8 : 6) + (closePos >= 0.7 ? 6 : 4) + (obvNow >= obvMa5 ? 6 : 4);

    const overheadSpace = keyLevels.overhead_space_pct;
    const sSpace =
      (overheadSpace === null || overheadSpace >= 4.5 ? 12 : overheadSpace >= 2.5 ? 8 : 5) +
      (bias20Atr <= 1.5 ? 8 : 5);

    const cmf10 = computeCmf(bars, 10, n - 1);
    const coBuy = f1 > 0 && t1 > 0;
    const trustFresh = trustBuyStreak >= 1 && trustBuyStreak <= 3 && t1 > 0;
    const sChip =
      (coBuy || trustFresh ? 12 : instNetBuy > 0 ? 8 : 5) +
      (sectorStrongCount >= 3 ? 5 : sectorStrongCount >= 2 ? 3 : 1) +
      (cmf10 > 0.05 ? 3 : cmf10 >= 0 ? 2 : 0);

    const finalScore = Math.min(100, Number((sVolLiq + sTrend + sVolPrice + sSpace + sChip).toFixed(1)));
    const gradeChar = finalScore >= 80 ? 'S' : finalScore >= 70 ? 'A' : finalScore >= 60 ? 'B' : 'DROP';
    if (gradeChar === 'DROP') return fail(`評分 ${finalScore} 未滿 60 分`);

    const tags = [modelLabel];
    if (turnoverRatePct !== null) tags.push(`週轉 ${turnoverRatePct.toFixed(1)}%`);
    if (coBuy) tags.push('外投同買');
    else if (trustFresh) tags.push(`投信連買${trustBuyStreak}日`);
    if (sectorStrongCount >= 2) tags.push(`族群共振${sectorStrongCount}檔`);

    return {
      eligible: true,
      schema: SCHEMA_LONG_V5,
      model,
      modelLabel,
      gradeChar,
      grade: `${gradeChar} 級｜${modelLabel}`,
      final_score: finalScore,
      tags,
      breakdown: {
        '1_volatility_liquidity': sVolLiq,
        '2_trend_bb_expansion': sTrend,
        '3_volume_price_tension': sVolPrice,
        '4_breakout_hvn_space': sSpace,
        '5_chip_purity_cmf': sChip,
        bonus: 0,
        penalty: 0,
      },
      premarket_key_levels: premarketLevels,
      metricsV5: {
        avgAmp5Pct: Number(avgAmp5Pct.toFixed(2)),
        atr14Pct: Number(atr14Pct.toFixed(2)),
        turnoverRatePct: turnoverRatePct !== null ? Number(turnoverRatePct.toFixed(2)) : null,
        turnoverRank,
        volMed5Ratio: Number(volMed5Ratio.toFixed(2)),
        bias20Atr: Number(bias20Atr.toFixed(2)),
        closePos: Number(closePos.toFixed(2)),
        sectorStrongCount,
        instNetBuy,
        keyLevelDistPct: Number(
          (
            (isL1
              ? Math.abs(prevHigh10 - close) / Math.max(close, 0.01)
              : Math.abs(close - ma5) / Math.max(close, 0.01)) * 100
          ).toFixed(2)
        ),
        hvnRrRatio:
          overheadSpace === null
            ? 9.99
            : stopPct > 0
            ? Number((overheadSpace / stopPct).toFixed(2))
            : 0,
      },
      meta: {
        code,
        name,
        market,
        industry,
        date: last.date,
        close,
        changePct: Number(changePct.toFixed(2)),
        currLots: Math.round(lots),
        volMa5Lots: Math.round(volMa5Lots),
        volRatio: Number(volMed5Ratio.toFixed(2)),
        turnoverYi: Number(turnoverYi.toFixed(2)),
      },
    };
  }

  /**
   * 盤後共同母池硬性門檻（空方額外排除停券／前日跌停鎖死）+ 隔日「當沖做空」S1／S2 雙模型
   */
  function evaluateDaytradeShortV5({
    quote,
    dailySeries,
    chipEntry = null,
    capitalEntry = null,
    turnoverRank = 9999,
    sectorWeakCount = 1,
    isDisposition = false,
    isFullCash = false,
    isShortSuspended = false,
    canDaytrade = true,
    dayTradeRatioPct = null,
    nextdayBrokerRatioPct = null,
    nextdayBrokerLock = false,
    eventVolDistortion = false,
    marginChgPct = null,
    marketRegime = null,
  }) {
    const code = String(quote?.code || quote?.stock || '').trim();
    const name = String(quote?.name || chipEntry?.n || code).trim();
    const market = String(quote?.market || chipEntry?.m || 'TWSE').toUpperCase() === 'TPEX' ? 'TPEx' : 'TWSE';
    const industry = String(quote?.industryName || quote?.industry || chipEntry?.ind || '').trim();

    const fail = (reason) => ({
      eligible: false,
      gradeChar: 'DROP',
      grade: '淘汰',
      final_score: 0,
      model: null,
      modelLabel: '',
      rejectReason: reason,
      tags: [],
      breakdown: {},
    });

    // 一、盤後共同母池硬性門檻 + 空方排雷
    if (!/^[1-9]\d{3}$/.test(code) || code.startsWith('91')) return fail('非一般普通股（排除ETF/權證/DR）');
    const upperName = name.toUpperCase();
    if (upperName.includes('ETF') || upperName.includes('ETN') || upperName.includes('DR')) {
      return fail('排除ETF/ETN/DR');
    }
    if (!canDaytrade || isDisposition || isFullCash || quote?.fullDelivery === true || quote?.disposition === true) {
      return fail('無當沖資格或屬處置／全額交割股');
    }
    if (isShortSuspended) return fail('停券日排除');
    if (eventVolDistortion) return fail('MSCI/ETF 尾盤被動換股爆量排除');

    const bars = normalizeBarsV5(dailySeries);
    if (bars.length < 25) return fail('日K歷史資料不足25日');
    const n = bars.length;
    const last = bars[n - 1];
    const prev = bars[n - 2];
    const prev2 = bars[n - 3];

    const close = Number(quote?.close || last.close);
    if (!Number.isFinite(close) || close < 20) return fail('收盤價低於20元');

    const range = Math.max(0, last.high - last.low);
    const closePos = range > 0 ? (last.close - last.low) / range : 0.5;
    const changePct = prev.close > 0 ? ((last.close - prev.close) / prev.close) * 100 : 0;
    const prevChangePct = prev2 && prev2.close > 0 ? ((prev.close - prev2.close) / prev2.close) * 100 : 0;

    // 做空額外排除：今日跌停鎖死（隔日平盤下禁空）或前日跌停鎖死
    if (changePct <= -9.5 || prevChangePct <= -9.5) {
      return fail('跌停鎖死（隔日平盤下禁空）排除');
    }

    const lots = last.lots;
    const minLots = close >= 100 ? 1000 : 3000;
    if (lots < minLots) return fail(`當日成交量低於 ${minLots} 張`);

    const tv = Number(quote?.tradeValue || quote?.officialTradeValue || last.close * last.volume || 0);
    const turnoverYi = tv / 1e8;
    if (tv < 5e8 && turnoverRank > 100) {
      return fail('當日成交值低於5億元且未進全市場前100名');
    }

    // 週轉率 >= 3%
    const capNtd = Number(capitalEntry?.paidInCapitalNtd || 0);
    let turnoverRatePct = null;
    if (capNtd > 0) {
      const issuedShares = capNtd / 10;
      turnoverRatePct = issuedShares > 0 ? (last.volume / issuedShares) * 100 : null;
      if (turnoverRatePct !== null && turnoverRatePct < 3.0) {
        return fail(`週轉率 ${turnoverRatePct.toFixed(2)}% 低於 3%`);
      }
    }

    // 波動率與振幅空間：近 5 日平均日內振幅 >= 4.0% 或 ATR(14)/Close >= 3.5%
    const amp5List = [];
    for (let i = Math.max(1, n - 5); i < n; i++) {
      const pc = bars[i - 1].close;
      if (pc > 0) amp5List.push(((bars[i].high - bars[i].low) / pc) * 100);
    }
    const avgAmp5Pct = amp5List.length ? amp5List.reduce((s, x) => s + x, 0) / amp5List.length : 0;

    const trSeries = [];
    for (let i = 0; i < n; i++) {
      if (i === 0) trSeries.push(bars[i].high - bars[i].low);
      else {
        const pc = bars[i - 1].close;
        trSeries.push(Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - pc), Math.abs(bars[i].low - pc)));
      }
    }
    const atr14Slice = trSeries.slice(Math.max(0, n - 14));
    const atr14 = atr14Slice.reduce((s, x) => s + x, 0) / Math.max(1, atr14Slice.length);
    const atr14Pct = close > 0 ? (atr14 / close) * 100 : 0;

    if (avgAmp5Pct < 4.0 && atr14Pct < 3.5) {
      return fail(`日內振幅 ${avgAmp5Pct.toFixed(2)}% 與 ATR14 ${atr14Pct.toFixed(2)}% 皆未達標`);
    }

    // 法人籌碼與連賣天數
    const f1 = Number(chipEntry?.f1 || 0);
    const t1 = Number(chipEntry?.t1 || 0);
    const d1 = Number(chipEntry?.d1 || 0);
    const instNetBuy = Number(chipEntry?.tot1 ?? f1 + t1 + d1);
    const instSellStreak = Array.isArray(chipEntry?.st)
      ? Math.max(0, -Number(chipEntry.st[3] || 0))
      : instNetBuy < 0
      ? 1
      : 0;

    if (dayTradeRatioPct !== null && Number.isFinite(Number(dayTradeRatioPct))) {
      const dtr = Number(dayTradeRatioPct);
      if (dtr < 25) return fail(`當沖比 ${dtr.toFixed(1)}% 低於 25%`);
      if (dtr > 60 && !(instNetBuy < 0 || nextdayBrokerLock || (nextdayBrokerRatioPct !== null && nextdayBrokerRatioPct >= 10))) {
        return fail(`當沖比 ${dtr.toFixed(1)}% 逾 60% 且無明確空方／隔日沖方向`);
      }
    }

    // 技術指標
    const closes = bars.map((b) => b.close);
    const highs = bars.map((b) => b.high);
    const lows = bars.map((b) => b.low);
    const ma5 = closes.slice(n - 5).reduce((s, x) => s + x, 0) / 5;
    const ma10 = closes.slice(n - 10).reduce((s, x) => s + x, 0) / 10;
    const ma20 = closes.slice(n - 20).reduce((s, x) => s + x, 0) / 20;
    const prevMa10 = closes.slice(n - 11, n - 1).reduce((s, x) => s + x, 0) / 10;
    const prevMa20 = closes.slice(n - 21, n - 1).reduce((s, x) => s + x, 0) / 20;
    const prevLow10 = Math.min(...lows.slice(Math.max(0, n - 11), n - 1));
    const prevHigh20 = Math.max(...highs.slice(Math.max(0, n - 21), n - 1));

    const base5Close = bars[Math.max(0, n - 6)].close;
    const ret5dPct = base5Close > 0 ? ((close - base5Close) / base5Close) * 100 : 0;
    const bias20Atr = atr14 > 0 ? (close - ma20) / atr14 : 0;
    const bias20Pct = ma20 > 0 ? ((close - ma20) / ma20) * 100 : 0;

    const prev5Lots = bars.slice(Math.max(0, n - 6), n - 1).map((b) => b.lots).filter((v) => v > 0);
    const volMed5 = prev5Lots.length ? medianNum(prev5Lots) : lots;
    const volMed5Ratio = volMed5 > 0 ? lots / volMed5 : 1;
    const volMa5Lots = bars.slice(n - 5).reduce((s, b) => s + b.lots, 0) / 5;

    const upperShadow = Math.max(0, last.high - Math.max(last.open, last.close));
    const bodySize = Math.abs(last.close - last.open);
    const isLightningRod = closePos <= 0.45 && upperShadow > bodySize;
    const isOverheatSurge = changePct >= 7.5;

    // OBV 計算
    const obvSeries = [0];
    for (let i = 1; i < n; i++) {
      const delta = bars[i].close > bars[i - 1].close ? bars[i].lots : bars[i].close < bars[i - 1].close ? -bars[i].lots : 0;
      obvSeries.push(obvSeries[i - 1] + delta);
    }
    const obvNow = obvSeries[n - 1];
    const obvMa5 = obvSeries.slice(n - 5).reduce((s, x) => s + x, 0) / 5;
    const obvMax20Prev = Math.max(...obvSeries.slice(Math.max(0, n - 21), n - 1));
    const obvMin20Prev = Math.min(...obvSeries.slice(Math.max(0, n - 21), n - 1));
    const obvDivergenceHigh = last.high >= prevHigh20 && obvNow < obvMax20Prev;
    const obvWeak = obvNow < obvMa5 || obvNow <= obvMin20Prev;

    // 三、隔日「當沖做空」S1／S2 雙模型
    // 模型 S1：隔日沖鎖碼／爆量避雷針組
    const s1OverheatPos = bias20Atr >= 2.2 || ret5dPct >= 20.0;
    const s1Kbar = isOverheatSurge || isLightningRod;
    const s1Vol = volMed5Ratio >= 2.5;
    const s1ChipExplicitBroker = nextdayBrokerLock || (nextdayBrokerRatioPct !== null && Number(nextdayBrokerRatioPct) >= 10);
    const s1ChipInstDump =
      f1 < 0 && t1 < 0 && (marginChgPct === null || Number(marginChgPct) > 5.0);
    // 若靜態盤後檔無券商分點與融資資料：鎖漲停/急噴爆量 >= 2.5x 具隔日沖鎖碼高度風險，或避雷針伴隨法人賣超即放行並加註複核分點
    const s1ChipStaticFallback =
      nextdayBrokerRatioPct === null &&
      ((isOverheatSurge && s1Vol) || (isLightningRod && (instNetBuy < 0 || (f1 < 0 && t1 < 0))));
    const isS1 = s1OverheatPos && s1Kbar && s1Vol && (s1ChipExplicitBroker || s1ChipInstDump || s1ChipStaticFallback);

    // 模型 S2：帶量破線轉空組
    const brokeMa20FirstBar = prev.close >= prevMa20 && close < ma20;
    const brokeMa10 = prev.close >= prevMa10 && close < ma10;
    const brokePrevLow10 = close < prevLow10;
    const s2Pos = close < ma5 && close < ma20 && (brokeMa20FirstBar || brokeMa10 || brokePrevLow10);
    const s2Kbar = changePct <= -3.0 && changePct >= -7.5 && closePos <= 0.30;
    const s2VolObv = volMed5Ratio >= 1.4 && obvWeak;
    const s2ChipSector = instNetBuy < 0 && sectorWeakCount >= 2;
    const isS2 = !isS1 && s2Pos && s2Kbar && s2VolObv && s2ChipSector;

    if (!isS1 && !isS2) {
      return fail('未符合當沖做空 S1（隔日沖／避雷針）或 S2（帶量破線轉空）');
    }

    const model = isS1 ? 'S1' : 'S2';
    const modelLabel = isS1
      ? isLightningRod
        ? 'S1・爆量避雷針'
        : 'S1・隔日沖急噴過熱'
      : 'S2・帶量破線轉空';

    // 空方關鍵價位與下方 HVN 支撐空間
    const sizeMult = marketRegime && marketRegime.position_size_multiplier > 0 ? marketRegime.position_size_multiplier : 1.0;
    const keyLevels = calcShortPremarketKeyLevels(bars, {
      lookbackHvn: 20,
      fallbackLookbackHvn: 60,
      atrPeriod: 5,
      maxRiskTwd: 3000,
      sizeMultiplier: sizeMult,
    });
    if (!keyLevels) return fail('無法計算空方關鍵價位');

    const stopPct = Math.min(2.2, Math.max(1.0, ((0.6 * atr14) / close) * 100));
    const stopPts = Number(((close * stopPct) / 100).toFixed(2));
    const refStop = roundTwTick(close + stopPts);
    const maxLots = stopPts > 0 ? Math.max(1, Math.floor((3000 * sizeMult) / (stopPts * 1000))) : 1;

    const premarketShortLevels = {
      ...keyLevels,
      '3_stop_loss_pts_06atr': stopPts,
      ref_stop_price_from_close: refStop,
      suggested_max_lots_3k_risk: maxLots,
    };

    // 100 分五構面評分（20 / 20 / 20 / 20 / 20）
    const sVolLiq =
      (avgAmp5Pct >= 5.0 || atr14Pct >= 4.5 ? 10 : 7) +
      (turnoverYi >= 15 || turnoverRank <= 30 ? 10 : turnoverYi >= 8 || turnoverRank <= 60 ? 8 : 6);

    const sBearTrend = isS1
      ? (bias20Atr >= 3.0 || ret5dPct >= 25 ? 12 : 9) + (isLightningRod ? 8 : 6)
      : (brokeMa20FirstBar ? 12 : 8) + (brokePrevLow10 ? 8 : 5);

    const sWeakVolPrice = isS1
      ? (volMed5Ratio >= 3.5 ? 10 : 7) + (obvDivergenceHigh ? 10 : 6)
      : (volMed5Ratio >= 2.0 ? 8 : 6) + (closePos <= 0.15 ? 6 : 4) + (obvNow <= obvMin20Prev ? 6 : 4);

    const downsideSpace = keyLevels.downside_space_pct;
    const sSpace =
      (downsideSpace === null || downsideSpace >= 4.5 ? 12 : downsideSpace >= 2.5 ? 8 : 5) +
      (isS1 ? (bias20Atr >= 2.5 ? 8 : 5) : brokeMa20FirstBar ? 8 : 5);

    const cmf10 = computeCmf(bars, 10, n - 1);
    const sChip = isS1
      ? (s1ChipExplicitBroker || s1ChipInstDump ? 14 : 9) + (f1 < 0 && t1 < 0 ? 6 : instNetBuy < 0 ? 4 : 2)
      : (instSellStreak >= 2 ? 12 : 8) + (sectorWeakCount >= 3 ? 5 : 3) + (cmf10 < -0.05 ? 3 : 1);

    const finalScore = Math.min(100, Number((sVolLiq + sBearTrend + sWeakVolPrice + sSpace + sChip).toFixed(1)));
    const gradeChar = finalScore >= 80 ? 'S' : finalScore >= 70 ? 'A' : finalScore >= 60 ? 'B' : 'DROP';
    if (gradeChar === 'DROP') return fail(`評分 ${finalScore} 未滿 60 分`);

    const tags = [modelLabel];
    if (turnoverRatePct !== null) tags.push(`週轉 ${turnoverRatePct.toFixed(1)}%`);
    if (isS1 && s1ChipStaticFallback && !s1ChipInstDump) tags.push('盤前複核隔日沖分點');
    if (isS1 && obvDivergenceHigh) tags.push('OBV頂背離');
    if (isS2 && brokeMa20FirstBar) tags.push('剛破月線長黑');
    if (instSellStreak >= 2) tags.push(`法人連賣${instSellStreak}日`);
    if (sectorWeakCount >= 2) tags.push(`族群轉弱${sectorWeakCount}檔`);

    // 空方關鍵位優先順序指標（越小越優先）：S1 依乖離+隔日沖、S2 剛破月線第一根長黑優先
    const shortPriorityMetric = isS1
      ? -(bias20Atr * 3 + (s1ChipExplicitBroker ? 6 : 0) + (isLightningRod ? 4 : 0))
      : -( (brokeMa20FirstBar ? 12 : 4) + Math.abs(changePct) + (brokePrevLow10 ? 3 : 0) );

    return {
      eligible: true,
      schema: SCHEMA_SHORT_V5,
      model,
      modelLabel,
      gradeChar,
      grade: `${gradeChar} 級｜${modelLabel}`,
      final_score: finalScore,
      tags,
      breakdown: {
        '1_volatility_liquidity': sVolLiq,
        '2_bear_trend_bb_breakdown': sBearTrend,
        '3_weak_volume_price': sWeakVolPrice,
        '4_breakdown_hvn_downside': sSpace,
        '5_chip_dump_cmf': sChip,
        bonus: 0,
        penalty: 0,
      },
      premarket_short_key_levels: premarketShortLevels,
      metricsV5: {
        avgAmp5Pct: Number(avgAmp5Pct.toFixed(2)),
        atr14Pct: Number(atr14Pct.toFixed(2)),
        turnoverRatePct: turnoverRatePct !== null ? Number(turnoverRatePct.toFixed(2)) : null,
        turnoverRank,
        volMed5Ratio: Number(volMed5Ratio.toFixed(2)),
        bias20Atr: Number(bias20Atr.toFixed(2)),
        ret5dPct: Number(ret5dPct.toFixed(2)),
        closePos: Number(closePos.toFixed(2)),
        brokeMa20FirstBar,
        sectorWeakCount,
        instNetBuy,
        shortPriorityMetric: Number(shortPriorityMetric.toFixed(2)),
      },
      meta: {
        code,
        name,
        market,
        industry,
        date: last.date,
        close,
        changePct: Number(changePct.toFixed(2)),
        bias20: Number(bias20Pct.toFixed(2)),
        currLots: Math.round(lots),
        volMa5Lots: Math.round(volMa5Lots),
        volRatio: Number(volMed5Ratio.toFixed(2)),
        turnoverYi: Number(turnoverYi.toFixed(2)),
      },
    };
  }

  /**
   * 四、名單收斂排序（將盤後名單收斂至多空各 2–3 檔核心盯盤標的）
   *   1. 盈虧比空間檢核：進場價與第一道 HVN 支撐／壓力空間須 >= 2.0 倍預估停損幅度（真空無壓視為通過）
   *   2. 族群共振優先：同族群在入榜名單內 >= 2 檔者優先於孤鳥股（多方看領漲龍頭、空方看跟跌最弱股）
   *   3. 距離關鍵價位最近者優先：多方挑距前高／5MA 最緊貼；空方挑乖離最大或剛破月線長黑者
   */
  function convergeDaytradeCoreV5(qualifiedItems, direction = 'long', maxCore = 3) {
    const isShort = direction === 'short';
    const raw = Array.isArray(qualifiedItems) ? qualifiedItems.filter(Boolean) : [];
    const rrRejected = [];
    const rrPassed = [];

    for (const item of raw) {
      const ev = item.evalResult || item;
      const levels = isShort ? ev.premarket_short_key_levels : ev.premarket_key_levels;
      const close = Number(item.close ?? ev.meta?.close ?? 0);
      const stopPts = Number(levels?.['3_stop_loss_pts_06atr'] ?? 0);
      const stopPct = close > 0 && stopPts > 0 ? (stopPts / close) * 100 : 1.5;
      const spacePct = isShort ? levels?.downside_space_pct : levels?.overhead_space_pct;
      const isVacuum = spacePct === null || spacePct === undefined;
      const hvnRr = isVacuum ? 9.99 : stopPct > 0 ? Number((Number(spacePct) / stopPct).toFixed(2)) : 0;

      if (!isVacuum && hvnRr < 2.0) {
        rrRejected.push({ item, hvnRr, reason: `HVN空間(${Number(spacePct).toFixed(2)}%)未達停損(${stopPct.toFixed(2)}%) 2倍（RR ${hvnRr}x）` });
        continue;
      }
      rrPassed.push({ item, hvnRr, isVacuum, stopPct, spacePct });
    }

    // 統計「通過 HVN 空間檢核之入榜名單」中各族群出現家數
    const indCounts = new Map();
    for (const row of rrPassed) {
      const ind = String(row.item.industry || row.item.evalResult?.meta?.industry || '').trim();
      if (ind) indCounts.set(ind, (indCounts.get(ind) || 0) + 1);
    }

    const enriched = rrPassed.map((row) => {
      const item = row.item;
      const ev = item.evalResult || item;
      const ind = String(item.industry || ev.meta?.industry || '').trim();
      const inListSectorCount = ind ? indCounts.get(ind) || 1 : 1;
      const hasClusterResonance = inListSectorCount >= 2;

      let proximityMetric = 99;
      if (!isShort) {
        if (Number.isFinite(ev.metricsV5?.keyLevelDistPct)) {
          proximityMetric = ev.metricsV5.keyLevelDistPct;
        } else {
          const prevHigh = Number(ev.premarket_key_levels?.['1_prev_high'] || item.close || 0);
          const close = Number(item.close || 1);
          proximityMetric = Math.abs(prevHigh - close) / Math.max(close, 0.01) * 100;
        }
      } else {
        // 空方：乖離最大＋隔日沖籌碼集中(S1)或剛破月線第一根長黑(S2) -> 轉成越小越優先的分數
        if (Number.isFinite(ev.metricsV5?.shortPriorityMetric)) {
          proximityMetric = ev.metricsV5.shortPriorityMetric;
        } else {
          const bias20 = Math.abs(Number(ev.meta?.bias20 || 0));
          const pctDrop = Math.max(0, -Number(item.pct ?? ev.meta?.changePct ?? 0));
          const brokeMa20 = Number(ev.meta?.bias20 || 0) < 0 && Number(ev.meta?.bias20 || 0) >= -4 ? 5 : 0;
          proximityMetric = -(bias20 + pctDrop + brokeMa20);
        }
      }

      const pct = Number(item.pct ?? ev.meta?.changePct ?? 0);
      const score = Number(ev.final_score ?? 0);
      return {
        ...row,
        ind,
        inListSectorCount,
        hasClusterResonance,
        proximityMetric,
        pct,
        score,
      };
    });

    enriched.sort((a, b) => {
      // 1. 族群共振優先（同族群 >= 2 檔入榜 > 孤鳥股）
      if (a.hasClusterResonance !== b.hasClusterResonance) {
        return a.hasClusterResonance ? -1 : 1;
      }
      if (a.hasClusterResonance && b.hasClusterResonance && b.inListSectorCount !== a.inListSectorCount) {
        return b.inListSectorCount - a.inListSectorCount;
      }
      // 2. 同族群內：多方看領漲龍頭（漲幅高）、空方看跟跌最弱股（跌幅深）
      if (a.hasClusterResonance && a.ind && a.ind === b.ind) {
        const dirLead = isShort ? a.pct - b.pct : b.pct - a.pct;
        if (Math.abs(dirLead) > 0.25) return dirLead;
      }
      // 3. 距離關鍵價位最近者優先（數值越小越優先）
      if (Math.abs(a.proximityMetric - b.proximityMetric) > 0.15) {
        return a.proximityMetric - b.proximityMetric;
      }
      // 4. 次順位依量化總分與 HVN RR 空間
      if (Math.abs(b.score - a.score) > 0.01) return b.score - a.score;
      return b.hvnRr - a.hvnRr;
    });

    const attachMeta = (rows) =>
      rows.map((r) => {
        const item = r.item;
        const ev = item.evalResult || item;
        const convTags = [];
        if (r.hasClusterResonance) {
          convTags.push(`族群共振(${r.inListSectorCount}檔入榜)`);
        }
        convTags.push(r.isVacuum ? 'HVN真空無壓(≥2x)' : `HVN空間 ${r.hvnRr}x`);
        if (!isShort) {
          convTags.push(`距關鍵價 ${Number(r.proximityMetric).toFixed(1)}%`);
        }
        const mergedTags = [...new Set([...(Array.isArray(ev.tags) ? ev.tags : []), ...convTags])];
        if (item.evalResult) {
          return {
            ...item,
            convergence: {
              hasClusterResonance: r.hasClusterResonance,
              inListSectorCount: r.inListSectorCount,
              hvnRr: r.hvnRr,
              isVacuum: r.isVacuum,
              proximityMetric: Number(r.proximityMetric.toFixed(2)),
            },
            evalResult: { ...ev, tags: mergedTags },
          };
        }
        return {
          ...item,
          tags: mergedTags,
          convergence: {
            hasClusterResonance: r.hasClusterResonance,
            inListSectorCount: r.inListSectorCount,
            hvnRr: r.hvnRr,
            isVacuum: r.isVacuum,
            proximityMetric: Number(r.proximityMetric.toFixed(2)),
          },
        };
      });

    const allConverged = attachMeta(enriched);
    return {
      core: allConverged.slice(0, maxCore),
      allPassedRr: allConverged,
      rrRejected,
    };
  }

  return Object.freeze({
    SCHEMA_LONG,
    SCHEMA_LONG_V3,
    SCHEMA_LONG_V4,
    SCHEMA_LONG_V5,
    SCHEMA_SHORT,
    SCHEMA_SHORT_V5,
    DEFAULT_RISK_CONFIG_V3,
    DEFAULT_V4_CONFIG,
    roundTwTick,
    calcPositionLimitV3,
    hardPrefilterV3,
    scoreDaytradeV3,
    intradayTriggerV3,
    createDailyRiskStateV4,
    buildUnifiedWatchlistV4,
    scoreDaytradeLongV4,
    evaluateDaytradeLongV5,
    evaluateDaytradeShortV5,
    convergeDaytradeCoreV5,
    evaluateIntradayNPullbackV4,
    managePositionV4,
    calcPremarketKeyLevels,
    checkMarketShortRegime,
    calcShortPremarketKeyLevels,
    scoreDaytradeV2,
    scoreDaytradeShortV2,
    extractAndEvaluate,
  });
});
