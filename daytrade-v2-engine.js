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

  return Object.freeze({
    SCHEMA_LONG,
    SCHEMA_LONG_V3,
    SCHEMA_LONG_V4,
    SCHEMA_SHORT,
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
