/* 強化 MACD+ 策略核心引擎 (UMD: Browser + Node)
 * 規格：
 * - MACD (12, 26, 9) 在最新完成市場交易日剛黃金交叉（嚴格比較最近兩個市場交易日）
 * - 成交量 2,000 至 10,000 張（含上下限，1 張 = 1,000 股）
 * - 官方實收資本額 > 0 元且 < 50 億元（未取得或無效時 fail-closed 排除）
 * - 交易所未還原收盤價；標準取最近 100 根有效日 K（不補無收盤日）；新掛牌股至少 50 根且自掛牌日完整核對
 * - 排除生技醫療、金融保險、建材營造、全額交割及非一般普通股商品
 * - MA20 取最近 20 根有效日 K；前 5 個交易日均量資料不足時量能項目計 0 分
 * - 排名權重：MACD 動能 35%｜月線趨勢 25%｜成交量增強 25%｜突破與追高風險 15%
 * - Top 8 供隔日到 5 個交易日研究參考（回測資料不足｜尚無可驗證的歷史報酬樣本）
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ShitouMacdPlusFilterV1 = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SCHEMA = 'shitou-macd-plus-v1';
  const MAX_CAPITAL_NTD = 5_000_000_000; // 50 億元（嚴格小於）
  const MIN_LOTS = 2000;
  const MAX_LOTS = 10000;
  const STANDARD_MIN_BARS = 100;
  const NEW_LISTING_MIN_BARS = 50;
  const MA20_PERIOD = 20;
  const PREV_VOL_DAYS = 5;
  const WEIGHTS = Object.freeze({
    macd: 0.35,
    ma20: 0.25,
    volume: 0.25,
    breakoutRisk: 0.15,
  });
  const EXCLUDED_INDUSTRY_CODES = new Set(['14', '17', '22']);
  const EXCLUDED_INDUSTRY_RX = /生技醫療|金融保險|建材營造/;

  function num(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function round(v, digits = 2) {
    if (!Number.isFinite(v)) return null;
    const f = 10 ** digits;
    return Math.round(v * f) / f;
  }

  function clamp(v, lo = 0, hi = 100) {
    if (!Number.isFinite(v)) return lo;
    return Math.max(lo, Math.min(hi, v));
  }

  function normalizeIsoDate(raw) {
    const s = String(raw || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const digits = s.replace(/[^\d]/g, '');
    if (/^\d{8}$/.test(digits)) return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
    if (/^\d{7}$/.test(digits)) {
      const y = Number(digits.slice(0, 3)) + 1911;
      return `${String(y).padStart(4, '0')}-${digits.slice(3, 5)}-${digits.slice(5, 7)}`;
    }
    return null;
  }

  function isExcludedUniverse(stockMeta) {
    const code = String(stockMeta?.code || stockMeta?.stock || '').trim();
    const name = String(stockMeta?.name || '');
    if (!code) return { excluded: true, reason: 'ETF_EXCLUDED' };
    if (stockMeta?.fullDelivery === true) return { excluded: true, reason: 'FULL_DELIVERY' };
    if (stockMeta?.isEtf === true || /^00/.test(code) || /\bETF\b/i.test(name)) {
      return { excluded: true, reason: 'ETF_EXCLUDED' };
    }
    return { excluded: false, reason: null };
  }

  function checkCapitalAndVolumePreFilter(quote, capitalEntry) {
    const uni = isExcludedUniverse(quote);
    if (uni.excluded) return { pass: false, reason: uni.reason };

    const capNtd = num(capitalEntry?.paidInCapitalNtd ?? quote?.paidInCapitalNtd);
    if (capNtd === null || capNtd <= 0) return { pass: false, reason: 'CAPITAL_UNAVAILABLE' };
    if (capNtd >= MAX_CAPITAL_NTD) return { pass: false, reason: 'CAPITAL_OVER_LIMIT' };

    const rawVol = num(quote?.volume);
    if (rawVol === null || rawVol <= 0) return { pass: false, reason: 'VOLUME_UNAVAILABLE' };
    const lots = rawVol / 1000;
    if (lots < MIN_LOTS || lots > MAX_LOTS) return { pass: false, reason: 'VOLUME_OUT_OF_RANGE' };

    return {
      pass: true,
      reason: null,
      paidInCapitalNtd: capNtd,
      paidInCapitalYi: round(capNtd / 1e8, 2),
      lots: round(lots, 1),
    };
  }

  // Standard EMA with SMA seed for the first `period` points
  function computeEmaSeries(values, period) {
    const out = new Array(values.length).fill(null);
    if (!Array.isArray(values) || values.length < period) return out;
    let sum = 0;
    for (let i = 0; i < period; i++) {
      if (!Number.isFinite(values[i])) return out;
      sum += values[i];
    }
    const k = 2 / (period + 1);
    let ema = sum / period;
    out[period - 1] = ema;
    for (let i = period; i < values.length; i++) {
      if (!Number.isFinite(values[i])) return out;
      ema = values[i] * k + ema * (1 - k);
      out[i] = ema;
    }
    return out;
  }

  // MACD (12, 26, 9)
  function computeMacd12269(closes) {
    if (!Array.isArray(closes) || closes.length < 34) return null;
    const ema12 = computeEmaSeries(closes, 12);
    const ema26 = computeEmaSeries(closes, 26);
    const dif = new Array(closes.length).fill(null);
    const validDif = [];
    const validDifIdx = [];
    for (let i = 0; i < closes.length; i++) {
      if (ema12[i] !== null && ema26[i] !== null) {
        const d = ema12[i] - ema26[i];
        dif[i] = d;
        validDif.push(d);
        validDifIdx.push(i);
      }
    }
    if (validDif.length < 9) return null;
    const deaCompact = computeEmaSeries(validDif, 9);
    const dea = new Array(closes.length).fill(null);
    const osc = new Array(closes.length).fill(null);
    for (let j = 0; j < validDif.length; j++) {
      const idx = validDifIdx[j];
      if (deaCompact[j] !== null) {
        dea[idx] = deaCompact[j];
        osc[idx] = dif[idx] - deaCompact[j];
      }
    }
    const lastIdx = closes.length - 1;
    const prevIdx = closes.length - 2;
    if (
      dif[lastIdx] === null ||
      dea[lastIdx] === null ||
      dif[prevIdx] === null ||
      dea[prevIdx] === null
    ) {
      return null;
    }
    return {
      dif,
      dea,
      osc,
      latest: {
        dif: dif[lastIdx],
        dea: dea[lastIdx],
        osc: osc[lastIdx],
      },
      prev: {
        dif: dif[prevIdx],
        dea: dea[prevIdx],
        osc: osc[prevIdx],
      },
    };
  }

  function extractValidBars(rawBars) {
    if (!Array.isArray(rawBars)) return [];
    const byDate = new Map();
    for (const b of rawBars) {
      const date = normalizeIsoDate(b?.date);
      const close = num(b?.close);
      if (!date || close === null || close <= 0) continue;
      // Verified no-close / synthetic placeholder rows must not be forward-filled
      if (b?.synthetic === true || b?.filled === true || b?.noClose === true) continue;
      const open = num(b?.open);
      const high = num(b?.high);
      const low = num(b?.low);
      const volume = num(b?.volume);
      byDate.set(date, {
        date,
        open: open !== null && open > 0 ? open : close,
        high: high !== null && high > 0 ? high : close,
        low: low !== null && low > 0 ? low : close,
        close,
        volume: volume !== null && volume >= 0 ? volume : 0,
      });
    }
    return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  }

  function checkNewListingCoverage(validBars, listingDateIso, calendarDates, latestMarketDate) {
    if (!listingDateIso || !Array.isArray(calendarDates) || !calendarDates.length || !latestMarketDate) {
      return false;
    }
    const expected = calendarDates.filter((d) => d >= listingDateIso && d <= latestMarketDate);
    if (expected.length < NEW_LISTING_MIN_BARS) return false;
    // Allow complete verification from listing date (every market session since listing has a verified bar)
    const barDates = new Set(validBars.map((b) => b.date));
    let present = 0;
    for (const d of expected) {
      if (barDates.has(d)) present++;
    }
    return present === expected.length && validBars.length >= NEW_LISTING_MIN_BARS;
  }

  function scoreMacdMomentum(macd, close) {
    const currOsc = macd.latest.osc;
    const prevOsc = macd.prev.osc;
    const currDif = macd.latest.dif;
    const prevDif = macd.prev.dif;
    const currDea = macd.latest.dea;
    const prevDea = macd.prev.dea;

    // 1. Histogram acceleration normalized by price (%)
    const oscDeltaPct = ((currOsc - prevOsc) / close) * 100;
    const accelScore = clamp((oscDeltaPct / 0.85) * 45, 5, 45);

    // 2. Fresh cross strength above signal line normalized by price (%)
    const crossStrengthPct = (currOsc / close) * 100;
    const crossScore = clamp((crossStrengthPct / 0.45) * 20, 4, 20);

    // 3. Zero-axis position: crossing near/above zero is cleanest short-term momentum
    const difPct = (currDif / close) * 100;
    let axisScore = 16;
    if (difPct >= 0 && difPct <= 3.5) axisScore = 25;
    else if (difPct > 3.5) axisScore = clamp(25 - (difPct - 3.5) * 3, 12, 25);
    else if (difPct >= -2.0) axisScore = 22;
    else if (difPct >= -5.0) axisScore = 17;
    else axisScore = 12;

    // 4. DIF & DEA slope bonus
    const difUp = currDif > prevDif ? 6 : 0;
    const deaUp = currDea >= prevDea ? 4 : 1;

    return round(clamp(accelScore + crossScore + axisScore + difUp + deaUp, 0, 100), 1);
  }

  function scoreMa20Trend(validBars, ma20Now, ma20Prev5) {
    const close = validBars.at(-1).close;
    const biasPct = ((close - ma20Now) / ma20Now) * 100;

    // 1. Price vs MA20 (0..55)
    let posScore = 20;
    if (biasPct >= 0 && biasPct <= 6) {
      posScore = 55;
    } else if (biasPct > 6 && biasPct <= 12) {
      posScore = clamp(55 - (biasPct - 6) * 2.5, 38, 55);
    } else if (biasPct > 12) {
      posScore = clamp(38 - (biasPct - 12) * 2, 18, 38);
    } else if (biasPct >= -3) {
      posScore = clamp(42 + biasPct * 5, 25, 42);
    } else {
      posScore = clamp(25 + (biasPct + 3) * 3, 5, 25);
    }

    // 2. MA20 slope over 5 valid sessions (0..45)
    let slopeScore = 20;
    if (Number.isFinite(ma20Prev5) && ma20Prev5 > 0) {
      const slopePct = ((ma20Now - ma20Prev5) / ma20Prev5) * 100;
      if (slopePct >= 1.5) slopeScore = 45;
      else if (slopePct >= 0.3) slopeScore = 36 + ((slopePct - 0.3) / 1.2) * 9;
      else if (slopePct >= -0.3) slopeScore = 25 + ((slopePct + 0.3) / 0.6) * 11;
      else if (slopePct >= -2.0) slopeScore = clamp(25 + (slopePct + 0.3) * 8, 8, 25);
      else slopeScore = 6;
    }

    return {
      score: round(clamp(posScore + slopeScore, 0, 100), 1),
      biasPct: round(biasPct, 2),
      ma20SlopePct:
        Number.isFinite(ma20Prev5) && ma20Prev5 > 0 ? round(((ma20Now - ma20Prev5) / ma20Prev5) * 100, 2) : null,
    };
  }

  function scoreVolumeExpansion(latestVol, prev5Bars) {
    // Spec: 均量資料不足時量能項目計 0 分
    if (!Array.isArray(prev5Bars) || prev5Bars.length < PREV_VOL_DAYS) {
      return { score: 0, prev5AvgLots: null, volRatio5: null, insufficientPrev5Vol: true };
    }
    const vols = prev5Bars.map((b) => num(b?.volume));
    if (vols.some((v) => v === null || v <= 0)) {
      return { score: 0, prev5AvgLots: null, volRatio5: null, insufficientPrev5Vol: true };
    }
    const avgVol = vols.reduce((a, b) => a + b, 0) / PREV_VOL_DAYS;
    if (!(avgVol > 0)) {
      return { score: 0, prev5AvgLots: null, volRatio5: null, insufficientPrev5Vol: true };
    }
    const ratio = latestVol / avgVol;
    let score = 0;
    if (ratio >= 1.5 && ratio <= 2.6) {
      score = 88 + ((Math.min(ratio, 2.2) - 1.5) / 0.7) * 12;
    } else if (ratio > 2.6 && ratio <= 4.0) {
      score = clamp(92 - (ratio - 2.6) * 10, 72, 92);
    } else if (ratio > 4.0) {
      score = clamp(72 - (ratio - 4.0) * 6, 48, 72);
    } else if (ratio >= 1.1) {
      score = 62 + ((ratio - 1.1) / 0.4) * 26;
    } else if (ratio >= 0.8) {
      score = 38 + ((ratio - 0.8) / 0.3) * 24;
    } else {
      score = clamp(ratio * 45, 10, 38);
    }
    return {
      score: round(clamp(score, 0, 100), 1),
      prev5AvgLots: round(avgVol / 1000, 1),
      volRatio5: round(ratio, 2),
      insufficientPrev5Vol: false,
    };
  }

  function scoreBreakoutAndChaseRisk(validBars, ma20BiasPct) {
    const last = validBars.at(-1);
    const prev = validBars.at(-2);
    const pct = prev && prev.close > 0 ? ((last.close - prev.close) / prev.close) * 100 : 0;

    // 1. Intraday close strength & upper-shadow check (0..40)
    const range = last.high - last.low;
    const closePos = range > 0 ? (last.close - last.low) / range : 0.65;
    const upperShadow = range > 0 ? (last.high - Math.max(last.open, last.close)) / range : 0;
    let candleScore = clamp(closePos * 40, 8, 40);
    if (upperShadow > 0.45) candleScore -= 12;

    // 2. 20-day high proximity / clean breakout (0..30)
    const recent20 = validBars.slice(-20);
    const prev19High = Math.max(...recent20.slice(0, -1).map((b) => b.high));
    const isBreakout20 = last.close > prev19High;
    const distHighPct = prev19High > 0 ? ((last.close - prev19High) / prev19High) * 100 : 0;
    let breakoutScore = 16;
    if (isBreakout20 && distHighPct <= 6) breakoutScore = 30;
    else if (isBreakout20) breakoutScore = 22;
    else if (distHighPct >= -5) breakoutScore = 25;
    else if (distHighPct >= -12) breakoutScore = 18;
    else breakoutScore = 11;

    // 3. Anti-chasing safety (0..30)
    let safetyScore = 30;
    if (pct >= 8.8) safetyScore -= 14;
    else if (pct >= 6.5) safetyScore -= 6;
    else if (pct < 0) safetyScore -= 8;

    if (ma20BiasPct > 14) safetyScore -= 14;
    else if (ma20BiasPct > 9) safetyScore -= 7;

    let riskLabel = '低';
    if (ma20BiasPct > 12 || pct >= 8.5 || upperShadow > 0.45) riskLabel = '高';
    else if (ma20BiasPct > 7 || pct >= 5.5 || upperShadow > 0.3) riskLabel = '中';

    return {
      score: round(clamp(candleScore + breakoutScore + clamp(safetyScore, 0, 30), 0, 100), 1),
      dailyPct: round(pct, 2),
      closePos: round(closePos, 2),
      isBreakout20,
      riskLabel,
    };
  }

  /**
   * Evaluate a single stock for 強化 MACD+
   * @param {object} input
   *   - quote: { code, name, market, close, volume, pct, industry, industryCode, industryName, fullDelivery, isSpecialProduct }
   *   - capital: { paidInCapitalNtd, listingDate }
   *   - dailySeries: array of verified exchange unadjusted daily bars [{ date, open, high, low, close, volume }]
   *   - marketCalendarDates: sorted ISO dates array of official completed market trading days
   */
  function evaluateMacdPlus(input) {
    const quote = input?.quote || {};
    const capital = input?.capital || null;
    const code = String(quote.code || quote.stock || input?.code || '').trim();
    const name = String(quote.name || input?.name || code).trim();
    const market = String(quote.market || input?.market || 'TWSE').toUpperCase() === 'TPEX' ? 'TPEx' : 'TWSE';
    const industry = String(quote.industryName || quote.industry || '').trim();

    const pre = checkCapitalAndVolumePreFilter(quote, capital);
    if (!pre.pass) {
      return { eligible: false, rejectReason: pre.reason, code, name, market, industry };
    }

    const calendarDates = Array.isArray(input?.marketCalendarDates)
      ? input.marketCalendarDates.map(normalizeIsoDate).filter(Boolean).sort()
      : [];
    if (calendarDates.length < 2) {
      return { eligible: false, rejectReason: 'CALENDAR_UNAVAILABLE', code, name, market, industry };
    }
    const latestMarketDate = calendarDates[calendarDates.length - 1];
    const prevMarketDate = calendarDates[calendarDates.length - 2];

    const allValidBars = extractValidBars(input?.dailySeries);
    if (allValidBars.length < 2) {
      return { eligible: false, rejectReason: 'INSUFFICIENT_BARS', code, name, market, industry };
    }

    const lastBar = allValidBars[allValidBars.length - 1];
    const prevBar = allValidBars[allValidBars.length - 2];
    // Must compare the two most recent official market trading days without forward-filling missing days
    if (lastBar.date !== latestMarketDate || prevBar.date !== prevMarketDate) {
      return { eligible: false, rejectReason: 'MISSING_RECENT_MARKET_SESSION', code, name, market, industry };
    }

    // Re-check latest bar volume in shares against 2,000..10,000 lots inclusive
    const latestLots = lastBar.volume / 1000;
    if (latestLots < MIN_LOTS || latestLots > MAX_LOTS) {
      return { eligible: false, rejectReason: 'VOLUME_OUT_OF_RANGE', code, name, market, industry };
    }

    // Standard: last 100 valid bars; Newly listed: >= 50 valid bars and completely verified from listing date
    let macdWindowBars = null;
    let isNewListingEligible = false;
    if (allValidBars.length >= STANDARD_MIN_BARS) {
      macdWindowBars = allValidBars.slice(-STANDARD_MIN_BARS);
    } else {
      const listingIso = normalizeIsoDate(capital?.listingDate || quote?.listingDate);
      if (checkNewListingCoverage(allValidBars, listingIso, calendarDates, latestMarketDate)) {
        macdWindowBars = allValidBars;
        isNewListingEligible = true;
      } else {
        return { eligible: false, rejectReason: 'INSUFFICIENT_BARS', code, name, market, industry };
      }
    }

    const macd = computeMacd12269(macdWindowBars.map((b) => b.close));
    if (!macd) {
      return { eligible: false, rejectReason: 'MACD_UNAVAILABLE', code, name, market, industry };
    }

    // Fresh golden cross on latest completed trading day: prev OSC <= 0 && latest OSC > 0
    const isGoldenCross = macd.prev.osc <= 0 && macd.latest.osc > 0;
    if (!isGoldenCross) {
      return { eligible: false, rejectReason: 'NO_FRESH_GOLDEN_CROSS', code, name, market, industry };
    }

    // MA20 from latest 20 valid bars
    const ma20Slice = allValidBars.slice(-MA20_PERIOD);
    const ma20 = ma20Slice.reduce((s, b) => s + b.close, 0) / ma20Slice.length;
    const ma20Prev5Slice = allValidBars.length >= MA20_PERIOD + 5 ? allValidBars.slice(-(MA20_PERIOD + 5), -5) : null;
    const ma20Prev5 = ma20Prev5Slice ? ma20Prev5Slice.reduce((s, b) => s + b.close, 0) / ma20Prev5Slice.length : null;

    // Prior 5 trading days average volume (excluding latest bar)
    const prev5Bars = allValidBars.slice(-6, -1);

    const macdScore = scoreMacdMomentum(macd, lastBar.close);
    const ma20Info = scoreMa20Trend(allValidBars, ma20, ma20Prev5);
    const volInfo = scoreVolumeExpansion(lastBar.volume, prev5Bars);
    const riskInfo = scoreBreakoutAndChaseRisk(allValidBars, ma20Info.biasPct);

    const totalScore = round(
      macdScore * WEIGHTS.macd +
        ma20Info.score * WEIGHTS.ma20 +
        volInfo.score * WEIGHTS.volume +
        riskInfo.score * WEIGHTS.breakoutRisk,
      1
    );

    const grade = totalScore >= 80 ? 'S' : totalScore >= 68 ? 'A' : 'B';

    const reasons = [];
    reasons.push(
      `MACD(12,26,9) 剛黃金交叉（DIF ${round(macd.latest.dif, 2)} 穿過 DEA ${round(macd.latest.dea, 2)}）`
    );
    reasons.push(
      lastBar.close >= ma20
        ? `站上 20 日線（乖離 ${ma20Info.biasPct >= 0 ? '+' : ''}${ma20Info.biasPct}%）`
        : `仍在 20 日線下方（乖離 ${ma20Info.biasPct}%，屬跌深轉折）`
    );
    if (volInfo.insufficientPrev5Vol) {
      reasons.push('前 5 日均量資料不足（量能計 0 分）');
    } else {
      reasons.push(`成交量 ${round(latestLots, 0)} 張（前 5 日均量 ${volInfo.volRatio5}x）`);
    }
    reasons.push(`官方股本 ${pre.paidInCapitalYi} 億元（< 50 億）`);

    return {
      eligible: true,
      rejectReason: null,
      code,
      name,
      market,
      industry,
      tradeDate: latestMarketDate,
      prevTradeDate: prevMarketDate,
      close: round(lastBar.close, 2),
      pct: riskInfo.dailyPct,
      lots: round(latestLots, 0),
      volumeShares: lastBar.volume,
      paidInCapitalNtd: pre.paidInCapitalNtd,
      paidInCapitalYi: pre.paidInCapitalYi,
      barsUsed: macdWindowBars.length,
      isNewListingEligible,
      macd: {
        dif: round(macd.latest.dif, 3),
        dea: round(macd.latest.dea, 3),
        osc: round(macd.latest.osc, 3),
        prevDif: round(macd.prev.dif, 3),
        prevDea: round(macd.prev.dea, 3),
        prevOsc: round(macd.prev.osc, 3),
      },
      ma20: round(ma20, 2),
      ma20BiasPct: ma20Info.biasPct,
      ma20SlopePct: ma20Info.ma20SlopePct,
      prev5AvgLots: volInfo.prev5AvgLots,
      volRatio5: volInfo.volRatio5,
      insufficientPrev5Vol: volInfo.insufficientPrev5Vol,
      isBreakout20: riskInfo.isBreakout20,
      riskLabel: riskInfo.riskLabel,
      scores: {
        macd: macdScore,
        ma20: ma20Info.score,
        volume: volInfo.score,
        breakoutRisk: riskInfo.score,
      },
      weights: WEIGHTS,
      totalScore,
      grade,
      summary: reasons.join('｜'),
    };
  }

  function rankMacdPlusCandidates(candidates, topLimit = 8) {
    const valid = (Array.isArray(candidates) ? candidates : []).filter((c) => c && c.eligible);
    valid.sort((a, b) => {
      if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
      if ((b.scores?.macd ?? 0) !== (a.scores?.macd ?? 0)) return (b.scores?.macd ?? 0) - (a.scores?.macd ?? 0);
      if ((b.volRatio5 ?? 0) !== (a.volRatio5 ?? 0)) return (b.volRatio5 ?? 0) - (a.volRatio5 ?? 0);
      if ((a.paidInCapitalNtd ?? Infinity) !== (b.paidInCapitalNtd ?? Infinity)) {
        return (a.paidInCapitalNtd ?? Infinity) - (b.paidInCapitalNtd ?? Infinity);
      }
      return String(a.code).localeCompare(String(b.code));
    });
    return {
      all: valid,
      top: valid.slice(0, topLimit),
    };
  }

  // Render clean 1284px-wide KACHI x GOLD (勝色金箔風格) Top 8 PNG report
  function renderMacdPlusInfographicCanvas(report) {
    if (typeof document === 'undefined') return null;
    const items = Array.isArray(report?.top) ? report.top.slice(0, 8) : [];
    const W = 1284;
    const cardH = 228;
    const headerH = 390;
    const footerH = 190;
    const listH = items.length ? items.length * (cardH + 22) : 220;
    const H = Math.max(1180, headerH + listH + footerH);

    const canvas = document.createElement('canvas');
    canvas.dataset.kachiNative = '1';
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    // Kachi Indigo primary background (#12162E -> #0D1024)
    const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
    bgGrad.addColorStop(0, '#161B38');
    bgGrad.addColorStop(0.5, '#12162E');
    bgGrad.addColorStop(1, '#0D1024');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // Subtle champagne gold top glow
    const glow = ctx.createRadialGradient(W * 0.5, 0, 40, W * 0.5, 0, 740);
    glow.addColorStop(0, 'rgba(201, 162, 63, 0.20)');
    glow.addColorStop(1, 'rgba(201, 162, 63, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, 520);

    // Subtle outer gold hairline frame
    ctx.strokeStyle = 'rgba(201, 162, 63, 0.36)';
    ctx.lineWidth = 3;
    ctx.strokeRect(10, 10, W - 20, H - 20);

    const roundRect = (x, y, w, h, r) => {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    };

    const M = 56;
    // Header
    ctx.fillStyle = '#E8CC7D';
    ctx.font = '700 28px "Noto Serif TC", "Noto Sans TC", "Microsoft JhengHei", serif';
    ctx.fillText('齊天大聖 QUANT Terminal V9.6｜強化 MACD+ 獨立策略', M, 76);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '800 54px "Noto Serif TC", "Noto Sans TC", "Microsoft JhengHei", serif';
    ctx.fillText('強化 MACD+｜Top 8 候選排行', M, 150);

    ctx.fillStyle = '#DCE0EA';
    ctx.font = '600 26px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText(
      `行情基準 ${report?.tradeDate || '—'}｜符合 ${report?.totalQualified ?? items.length} 檔（全市場核對 ${report?.totalUniverse ?? '—'} 檔）`,
      M,
      202
    );

    // Criteria pills strip
    roundRect(M, 230, W - M * 2, 118, 18);
    ctx.fillStyle = 'rgba(24, 29, 59, 0.96)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(201, 162, 63, 0.42)';
    ctx.lineWidth = 2;
    ctx.stroke();

    const isV2 = report?.schema === SCHEMA_V2;
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 24px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText(
      isV2
        ? '入選口徑：MACD+ v2｜近3日金叉或零軸二次翻紅｜量 1,000～25,000 張｜股本 ≤ 80 億元'
        : '入選口徑：MACD(12,26,9) 剛黃金交叉｜成交量 2,000～10,000 張｜官方股本 < 50 億元',
      M + 26,
      276
    );
    ctx.fillStyle = '#DCE0EA';
    ctx.font = '500 22px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText(
      isV2
        ? '評分 100 分：MACD與均線 30｜量能與OBV 25｜籌碼純度 25｜位階與RR 20｜異常扣分上限 -15'
        : '權重：MACD 動能 35%｜月線趨勢 25%｜成交量增強 25%｜突破與追高風險 15%（隔日～5日參考）',
      M + 26,
      320
    );

    let y = headerH;
    if (!items.length) {
      roundRect(M, y, W - M * 2, 160, 20);
      ctx.fillStyle = 'rgba(24, 29, 59, 0.94)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(201, 162, 63, 0.36)';
      ctx.stroke();
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 32px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
      ctx.fillText(
        isV2
          ? '本交易日無符合 MACD+ v2（量 1,000～25,000 張、股本 ≤ 80 億、60 分以上）之標的'
          : '本交易日無同時符合 MACD 剛金叉、量 2,000～10,000 張與股本 < 50 億之標的',
        M + 32,
        y + 92
      );
    } else {
      items.forEach((item, idx) => {
        roundRect(M, y, W - M * 2, cardH, 20);
        ctx.fillStyle = 'rgba(24, 29, 59, 0.96)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(201, 162, 63, 0.34)';
        ctx.lineWidth = 2;
        ctx.stroke();

        // Grade accent bar on left (Wa-Gold / Champagne / Jade)
        const accent = item.grade === 'S' ? '#F6E2A1' : item.grade === 'A' ? '#C9A23F' : '#4FE0A8';
        roundRect(M, y, 12, cardH, 6);
        ctx.fillStyle = accent;
        ctx.fill();

        // Rank & Stock Name (pure crisp white) + Color-coded action pill
        const isBuyAction = (item.action_tag || item.actionTag) === 'BUY';
        const actionLabel = isBuyAction ? '直接進場 BUY' : '等回測低接';
        const headTxt = `#${idx + 1}  ${item.code} ${item.name}`;
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '800 38px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
        ctx.fillText(headTxt, M + 36, y + 58);

        if (item.action_tag || item.actionTag || item.score_breakdown) {
          const pillX = Math.min(W - M - 430, M + 36 + ctx.measureText(headTxt).width + 20);
          ctx.font = '800 22px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
          const pillW = ctx.measureText(actionLabel).width + 32;
          roundRect(pillX, y + 24, pillW, 42, 10);
          ctx.fillStyle = isBuyAction ? 'rgba(235, 87, 107, 0.24)' : 'rgba(245, 158, 11, 0.22)';
          ctx.fill();
          ctx.strokeStyle = isBuyAction ? 'rgba(255, 117, 136, 0.72)' : 'rgba(251, 191, 36, 0.72)';
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.fillStyle = isBuyAction ? '#FFD5DC' : '#FDE68A';
          ctx.fillText(actionLabel, pillX + 16, y + 53);
        }

        // Industry + Market tag
        const capLabel = item.paidInCapitalYi != null ? `${item.paidInCapitalYi} 億` : '未取得';
        ctx.fillStyle = '#DCE0EA';
        ctx.font = '600 24px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
        ctx.fillText(
          `${item.market === 'TPEx' ? '上櫃' : '上市'}${item.industry ? `・${item.industry}` : ''}｜股本 ${capLabel}`,
          M + 36,
          y + 98
        );

        // Score badge on right (restrained gold accent)
        roundRect(W - M - 210, y + 22, 184, 78, 14);
        ctx.fillStyle = item.grade === 'B' ? 'rgba(79, 224, 168, 0.14)' : 'rgba(201, 162, 63, 0.18)';
        ctx.fill();
        ctx.strokeStyle = accent;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.fillStyle = accent;
        ctx.font = '800 38px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`${item.grade}｜${item.totalScore}`, W - M - 118, y + 74);
        ctx.textAlign = 'left';

        // Key Metrics Row 1
        const pctStr = `${item.pct >= 0 ? '+' : ''}${item.pct}%`;
        ctx.fillStyle = item.pct >= 0 ? '#FF7588' : '#4FE0A8';
        ctx.font = '700 27px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
        ctx.fillText(`收盤 ${item.close} 元（${pctStr}）`, M + 36, y + 148);

        ctx.fillStyle = '#FFFFFF';
        ctx.font = '600 25px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
        const volText = item.insufficientPrev5Vol
          ? `量 ${item.lots} 張（前5日均量不足）`
          : `量 ${item.lots} 張（5日量比 ${item.volRatio5}x）`;
        ctx.fillText(`${volText}｜MA20 ${item.ma20}（${item.ma20BiasPct >= 0 ? '+' : ''}${item.ma20BiasPct}%）`, M + 380, y + 148);

        // Row 2: MACD + Subscores
        ctx.fillStyle = '#E8ECF5';
        ctx.font = '600 21px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
        const row2Text = item.score_breakdown
          ? `${item.sub_track === 'MACD_SECOND_EXPAND' ? '零軸二次翻紅' : '近3日金叉'}｜觸發 ${item.trigger_price} / 停損 ${item.stop_loss}（RR ${item.rr_ratio}x）｜MACD ${item.score_breakdown['MACD與均線(30)']}・量能 ${item.score_breakdown['量能與OBV(25)']}・籌碼 ${item.score_breakdown['籌碼純度(25)']}・RR ${item.score_breakdown['位階與RR(20)']}（${actionLabel}）`
          : `MACD 金叉：DIF ${item.macd.dif} / DEA ${item.macd.dea} / OSC +${item.macd.osc}  ｜  動能 ${item.scores.macd}・月線 ${item.scores.ma20}・量能 ${item.scores.volume}・風險 ${item.scores.breakoutRisk}（追高：${item.riskLabel}）`;
        ctx.fillText(row2Text, M + 36, y + 194, W - M * 2 - 64);

        y += cardH + 22;
      });
    }

    // Footer disclaimer
    ctx.fillStyle = '#F6E2A1';
    ctx.font = '700 23px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText('⚠️ 回測資料不足｜尚無可驗證的歷史報酬樣本。除權息或拆併股可能影響訊號。', M, H - 102);

    ctx.fillStyle = '#DCE0EA';
    ctx.font = '500 21px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText('資料口徑：交易所未還原官方收盤價與官方實收資本額；僅供隔日到 5 個交易日研究參考，不構成投資建議。', M, H - 56);

    return canvas;
  }

  /* ============================================================================
   * 修正版策略 2：MACD+ v2 (strategy_macd_plus.py)
   * - 量能放寬至 1,000 ~ 25,000 張（15,000 ~ 25,000 張僅扣分不直接淘汰）
   * - 股本上限放寬至 80 億元（排除金融/營建/生技；股本缺值改標警告不硬殺）
   * - 訊號窗口：近 3 日 MACD 金叉翻正 OR 零軸上二次翻紅
   * - 100 分評分：MACD與均線(30) + 量能與OBV(25) + 籌碼純度(25) + 位階與RR(20) + 異常扣分(-15)
   * ============================================================================ */
  const SCHEMA_V2 = 'shitou-macd-plus-v2';
  const EXCLUDED_SECTOR_KEYWORDS_V2 = ['金融', '保險', '銀行', '證券', '營建', '建材', '生技', '醫療'];

  function meanArr(arr) {
    if (!arr || !arr.length) return 0;
    return arr.reduce((s, x) => s + x, 0) / arr.length;
  }

  function medianArr(arr) {
    if (!arr || !arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  function isExcludedSectorV2(sectorText) {
    const t = String(sectorText || '');
    return EXCLUDED_SECTOR_KEYWORDS_V2.some((kw) => t.includes(kw));
  }

  function detectMacdPlusRegime(taiexBars) {
    const valid = (Array.isArray(taiexBars) ? taiexBars : []).filter((b) => b && Number(b.close) > 0);
    if (valid.length < 26) {
      return { regime: 'YELLOW', label: '🟡 黃燈（震盪整理）', risk_per_trade: 0.0075 };
    }
    const closes = valid.map((b) => Number(b.close));
    const n = closes.length;
    const ma20Now = meanArr(closes.slice(n - 20, n));
    const ma20Prev5 = meanArr(closes.slice(n - 25, n - 5));
    const slope5 = ma20Prev5 > 0 ? (ma20Now - ma20Prev5) / ma20Prev5 : 0;
    if (closes[n - 1] >= ma20Now && slope5 >= 0.001) {
      return { regime: 'GREEN', label: '🟢 綠燈（多頭順勢）', risk_per_trade: 0.01 };
    }
    if (closes[n - 1] < ma20Now && slope5 < -0.001) {
      return { regime: 'RED', label: '🔴 紅燈（防禦偏空）', risk_per_trade: 0.005 };
    }
    return { regime: 'YELLOW', label: '🟡 黃燈（震盪整理）', risk_per_trade: 0.0075 };
  }

  function estimateOverheadHvnV2(bars, lookback = 60, bins = 24) {
    const recent = bars.slice(-Math.min(lookback, bars.length));
    if (recent.length < 15) return null;
    const lastClose = recent[recent.length - 1].close;
    const maxHigh = Math.max(...recent.map((b) => b.high));
    if (lastClose >= maxHigh * 0.995) return null;
    const minLow = Math.min(...recent.map((b) => b.low));
    const span = maxHigh - minLow;
    if (!(span > 0)) return null;
    const binSize = span / bins;
    const volBins = new Array(bins).fill(0);
    for (const b of recent) {
      const tp = (b.high + b.low + b.close) / 3;
      const idx = Math.max(0, Math.min(bins - 1, Math.floor((tp - minLow) / binSize)));
      volBins[idx] += b.volume / 1000;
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

  function checkPreFilterV2(quote, capitalEntry) {
    const code = String(quote?.code || quote?.stock || '').trim();
    const name = String(quote?.name || '');
    if (!/^[1-9]\d{3}$/.test(code) || code.startsWith('91')) {
      return { pass: false, reason: '非一般普通股排除' };
    }
    if (quote?.fullDelivery === true || quote?.isDisposition === true) {
      return { pass: false, reason: '全額交割/處置股排除' };
    }
    if (quote?.isEtf === true || /^00/.test(code) || /\bETF\b/i.test(name)) {
      return { pass: false, reason: 'ETF 商品排除' };
    }
    const sectorText = `${quote?.industryName || ''} ${quote?.industry || ''}`;
    if (isExcludedSectorV2(sectorText)) {
      return { pass: false, reason: '排除金融/營建/生技族群' };
    }
    const capNtd = num(capitalEntry?.paidInCapitalNtd ?? quote?.paidInCapitalNtd);
    const capBillion = capNtd !== null && capNtd > 0 ? round(capNtd / 1e8, 2) : null;
    if (capBillion !== null && capBillion > 80.0) {
      return { pass: false, reason: '股本超過80億上限' };
    }
    const rawVol = num(quote?.volume);
    if (rawVol === null || rawVol <= 0) return { pass: false, reason: '成交量缺漏' };
    const lots = rawVol / 1000;
    if (lots < 1000.0 || lots > 25000.0) {
      return { pass: false, reason: '成交量不在1,000~25,000張區間' };
    }
    const close = num(quote?.close);
    if (close !== null && close < 10) {
      return { pass: false, reason: '低於10元雞蛋水餃股排除' };
    }
    return { pass: true, reason: null, paidInCapitalYi: capBillion, lots: round(lots, 0) };
  }

  function evaluateMacdPlusV2({
    quote,
    capital = null,
    dailySeries,
    chipEntry = null,
    regime = { regime: 'YELLOW', label: '🟡 黃燈', risk_per_trade: 0.0075 },
    capitalEquity = 1000000,
    eventVolDistortion = false,
    highNextdayBroker = false,
    dayTradeRatio = 0.32,
    marginChgPct = 0.0,
  }) {
    const code = String(quote?.code || quote?.stock || '').trim();
    const name = String(quote?.name || chipEntry?.n || code).trim();
    const market = String(quote?.market || 'TWSE').toUpperCase() === 'TPEX' ? 'TPEx' : 'TWSE';
    const industry = String(quote?.industryName || quote?.industry || chipEntry?.ind || '').trim();

    const pre = checkPreFilterV2(quote, capital);
    if (!pre.pass) {
      return { eligible: false, stage: 'HARD_GATE', rejectReason: pre.reason, code, name, market, industry };
    }

    const bars = extractValidBars(dailySeries);
    if (bars.length < 60) {
      return { eligible: false, stage: 'HARD_GATE', rejectReason: 'K線資料不足60日', code, name, market, industry };
    }

    const n = bars.length;
    const last = bars[n - 1];
    const prev = bars[n - 2];
    const pctChg = prev.close > 0 ? (last.close - prev.close) / prev.close : 0;
    const range = last.high - last.low;
    const closePos = range > 0 ? (last.close - last.low) / range : 0.5;
    if (pctChg >= 0.095 && closePos >= 0.99) {
      return { eligible: false, stage: 'HARD_GATE', rejectReason: '漲停鎖死排除', code, name, market, industry };
    }

    const closes = bars.map((b) => b.close);
    const ma10 = meanArr(closes.slice(n - 10, n));
    const ma20 = meanArr(closes.slice(n - 20, n));
    if (!(last.close >= ma10 || last.close >= ma20)) {
      return { eligible: false, stage: 'HARD_GATE', rejectReason: '未站上10MA或20MA', code, name, market, industry };
    }

    // ATR(14) & bias_atr
    const tr = [];
    for (let i = 0; i < n; i++) {
      if (i === 0) tr.push(bars[i].high - bars[i].low);
      else {
        const pc = bars[i - 1].close;
        tr.push(Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - pc), Math.abs(bars[i].low - pc)));
      }
    }
    const atr14 = meanArr(tr.slice(n - 14, n));
    const biasAtr = atr14 > 0 ? (last.close - ma20) / atr14 : 0;
    const biasCap = regime.regime !== 'RED' ? 1.8 : 1.2;
    if (biasAtr > biasCap + 0.5) {
      return { eligible: false, stage: 'HARD_GATE', rejectReason: '低位階轉折乖離過大', code, name, market, industry };
    }

    // 2. MACD(12, 26, 9) 近3日金叉翻正 OR 零軸上二次翻紅
    const macd = computeMacd12269(closes);
    if (!macd) {
      return { eligible: false, stage: 'PATTERN', rejectReason: 'MACD無法計算', code, name, market, industry };
    }
    const osc = macd.osc;
    const difNow = macd.latest.dif;
    const deaNow = macd.latest.dea;
    const oscNow = macd.latest.osc;
    const oscPrev1 = osc[n - 2];
    const oscPrev2 = osc[n - 3];
    const oscPrev3 = osc[n - 4];

    const isFreshCross3d =
      oscNow > 0 &&
      ((oscPrev1 !== null && oscPrev1 <= 0) ||
        (oscPrev1 !== null && oscPrev1 > 0 && oscPrev2 !== null && oscPrev2 <= 0) ||
        (oscPrev1 !== null && oscPrev1 > 0 && oscPrev2 !== null && oscPrev2 > 0 && oscPrev3 !== null && oscPrev3 <= 0));

    const isSecondExpand =
      difNow > 0 &&
      deaNow > 0 &&
      oscNow > 0 &&
      oscPrev1 !== null &&
      oscPrev2 !== null &&
      oscPrev1 > 0 &&
      oscNow > oscPrev1 &&
      oscPrev1 <= oscPrev2;

    if (!(isFreshCross3d || isSecondExpand)) {
      return {
        eligible: false,
        stage: 'PATTERN',
        rejectReason: '無近3日MACD翻正或零軸二次翻紅',
        code,
        name,
        market,
        industry,
      };
    }
    const subTrack = isSecondExpand ? 'MACD_SECOND_EXPAND' : 'MACD_FRESH_CROSS_3D';

    // 3. 100 分量化評分卡
    const volLots = last.volume / 1000;
    const prev5Lots = bars.slice(n - 6, n - 1).map((b) => b.volume / 1000);
    const volMed5 = medianArr(prev5Lots);
    const volMed5Ratio = volMed5 > 0 ? volLots / volMed5 : 1.0;

    // OBV & OBV MA5
    let obvAcc = 0;
    const obvSeries = [0];
    for (let i = 1; i < n; i++) {
      const lotsI = bars[i].volume / 1000;
      if (bars[i].close > bars[i - 1].close) obvAcc += lotsI;
      else if (bars[i].close < bars[i - 1].close) obvAcc -= lotsI;
      obvSeries.push(obvAcc);
    }
    const obvNow = obvSeries[n - 1];
    const obvMa5 = meanArr(obvSeries.slice(n - 5, n));

    const breakdown = {};
    const notes = [];
    if (pre.paidInCapitalYi === null) {
      notes.push('股本缺值(未強制剔除，請人工確認)');
    }

    // (1) MACD 轉折品質與均線確認 (30)
    const aboveZero = difNow > 0 && deaNow > 0;
    const sMacd = subTrack === 'MACD_SECOND_EXPAND' ? 20.0 : aboveZero ? 18.0 : 13.0;
    const sMa = last.close >= ma20 && last.close >= ma10 ? 10.0 : 6.0;
    breakdown['MACD與均線(30)'] = sMacd + sMa;

    // (2) 量能黃金帶與 OBV 驗證 (25)
    let sVolZone = 10.0;
    if (volLots >= 1500.0 && volLots <= 15000.0) {
      sVolZone = 10.0;
    } else if (volLots < 1500.0) {
      sVolZone = 7.0;
    } else {
      sVolZone = 5.0;
      notes.push('成交量逾1.5萬張(中大型放量小扣分)');
    }
    const sVolRatio = volMed5Ratio >= 1.2 && volMed5Ratio <= 3.0 ? 8.0 : 4.0;
    const sObv = obvNow >= obvMa5 ? 7.0 : 2.0;
    breakdown['量能與OBV(25)'] = sVolZone + sVolRatio + sObv;

    // (3) 籌碼與中小型股乾淨度 (25)
    const foreignNet = Number(chipEntry?.f1 || 0);
    const trustNet = Number(chipEntry?.t1 || 0);
    const instNet = Number(chipEntry?.tot1 ?? foreignNet + trustNet + Number(chipEntry?.d1 || 0));
    const sInst = trustNet > 0 && foreignNet > 0 ? 15.0 : trustNet > 0 || instNet > 0 ? 10.0 : 3.0;
    const sClean = dayTradeRatio < 0.35 && marginChgPct <= 0.01 ? 10.0 : dayTradeRatio <= 0.48 ? 6.0 : 2.0;
    breakdown['籌碼純度(25)'] = sInst + sClean;

    // (4) 低位階乖離與 RR 空間 (20)
    const waitPullback = pctChg > 0.055 || biasAtr > biasCap;
    const actionTag = waitPullback ? 'WAIT_PULLBACK' : 'BUY';
    if (waitPullback) notes.push('起漲拉幅偏大，次日等回測紅K中值再切入');

    const sBias = biasAtr >= -0.2 && biasAtr <= 0.9 ? 10.0 : biasAtr <= biasCap ? 6.0 : 2.0;
    const redMid = (last.open + last.close) / 2.0;
    const triggerPrice = round(waitPullback ? redMid : last.close, 2);
    const stopLoss = round(Math.max(last.low, triggerPrice - 1.5 * atr14), 2);
    const resistance = estimateOverheadHvnV2(bars);
    const riskDist = Math.max(triggerPrice - stopLoss, 0.01);
    let rrRatio, sRr;
    if (resistance === null) {
      rrRatio = round((3.0 * atr14) / riskDist, 2);
      sRr = 8.0;
      notes.push('創60日高無套牢壓(Blue-Sky)');
    } else {
      rrRatio = round(Math.max(resistance - triggerPrice, 0.0) / riskDist, 2);
      sRr = rrRatio >= 2.0 ? 10.0 : rrRatio >= 1.4 ? 5.0 : 1.0;
    }
    breakdown['位階與RR(20)'] = sBias + sRr;

    // (5) 異常扣分 (上限 -15)
    let penalty = 0.0;
    if (eventVolDistortion) {
      penalty += 8.0;
      notes.push('事件換股量能失真扣分');
    }
    if (highNextdayBroker) {
      penalty += 8.0;
      notes.push('隔日沖分點集中警戒');
    }
    if (volLots > 15000.0 && pctChg > 0.06) {
      penalty += 4.0;
      notes.push('爆量急漲追高扣分');
    }
    penalty = Math.min(penalty, 15.0);
    breakdown['異常扣分'] = -penalty;

    const totalScore = Math.max(0.0, round(Object.values(breakdown).reduce((s, v) => s + v, 0), 1));
    const grade = totalScore >= 80 ? 'S' : totalScore >= 70 ? 'A' : totalScore >= 60 ? 'B' : 'DROP';
    if (grade === 'DROP') {
      return { eligible: false, stage: 'GRADE', rejectReason: '總分未滿60分(DROP)', code, name, market, industry };
    }

    const riskPerShare = triggerPrice - stopLoss;
    const suggestedLots =
      riskPerShare > 0 ? Math.max(0, Math.floor((capitalEquity * (regime.risk_per_trade || 0.0075)) / (riskPerShare * 1000))) : 0;
    const ma20BiasPct = ma20 > 0 ? round(((last.close - ma20) / ma20) * 100, 2) : 0;

    const trackLabel = subTrack === 'MACD_SECOND_EXPAND' ? '零軸上二次翻紅' : '近3日金叉翻正';
    const summaryParts = [
      `MACD(12,26,9) ${trackLabel}（DIF ${round(difNow, 2)} / DEA ${round(deaNow, 2)}）`,
      `觸發 ${triggerPrice} / 停損 ${stopLoss}（RR ${rrRatio}x）`,
      `量 ${Math.round(volLots).toLocaleString('en-US')} 張（5日中位比 ${round(volMed5Ratio, 2)}x）`,
      pre.paidInCapitalYi !== null ? `股本 ${pre.paidInCapitalYi} 億` : '股本缺值(請確認)',
      ...notes,
    ];

    return {
      eligible: true,
      rejectReason: null,
      code,
      name,
      market,
      industry,
      tradeDate: last.date,
      close: round(last.close, 2),
      pct: round(pctChg * 100, 2),
      lots: Math.round(volLots),
      paidInCapitalYi: pre.paidInCapitalYi,
      sub_track: subTrack,
      action_tag: actionTag,
      macd: { dif: round(difNow, 3), dea: round(deaNow, 3), osc: round(oscNow, 3) },
      ma10: round(ma10, 2),
      ma20: round(ma20, 2),
      ma20BiasPct,
      bias_atr: round(biasAtr, 2),
      volRatio5: round(volMed5Ratio, 2),
      vol_med5_ratio: round(volMed5Ratio, 2),
      trigger_price: triggerPrice,
      stop_loss: stopLoss,
      resistance,
      rr_ratio: rrRatio,
      suggested_lots: suggestedLots,
      suggested_shares: suggestedLots * 1000,
      score_breakdown: breakdown,
      notes,
      totalScore,
      score: totalScore,
      grade,
      summary: summaryParts.join('｜'),
    };
  }

  function rankMacdPlusV2(candidates, topLimit = 8) {
    const valid = (Array.isArray(candidates) ? candidates : []).filter((c) => c && c.eligible);
    valid.sort((a, b) => {
      if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
      if ((b.rr_ratio ?? 0) !== (a.rr_ratio ?? 0)) return (b.rr_ratio ?? 0) - (a.rr_ratio ?? 0);
      return String(a.code).localeCompare(String(b.code));
    });
    return { all: valid, top: valid.slice(0, topLimit) };
  }

  return Object.freeze({
    SCHEMA,
    SCHEMA_V2,
    MAX_CAPITAL_NTD,
    MIN_LOTS,
    MAX_LOTS,
    STANDARD_MIN_BARS,
    NEW_LISTING_MIN_BARS,
    WEIGHTS,
    isExcludedUniverse,
    checkCapitalAndVolumePreFilter,
    computeEmaSeries,
    computeMacd12269,
    extractValidBars,
    evaluateMacdPlus,
    rankMacdPlusCandidates,
    detectMacdPlusRegime,
    checkPreFilterV2,
    evaluateMacdPlusV2,
    rankMacdPlusV2,
    renderMacdPlusInfographicCanvas,
  });
});
