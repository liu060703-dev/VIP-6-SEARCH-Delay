/* ============================================================================
 * 台股「強勢飆股（平衡版 v2.1）」量化計算引擎 (strong-momentum-v21-engine.js)
 * ----------------------------------------------------------------------------
 * strategyId: strong_momentum_v2_1 (v2.1.0)
 * 核心架構：
 *   1. 大盤三燈號濾網 (GREEN / YELLOW / RED) 與動態單筆風險／單股上限／乖離軟硬上限
 *   2. Hard Gate 硬性排雷（>=60根K、5日均成交>=1億、Close>=MA20、處置/全額排除、
 *      天量見頂 climaxBlowOff 排除；漲停鎖死改分流 S_WAIT、注意股扣 -8 不硬殺）
 *   3. 三軌分流：
 *      - S_BUY：初動點火加速（黃燈需 >= 80 分）
 *      - S_FLAG：高檔縮量旗形接力（紅燈需 RS 創高且投信買超）
 *      - S_WAIT：鎖漲停／急噴過熱分流（待隔日回測切入）
 *   4. 100 分平衡評分卡：RS與族群(25) + 動能與OBV(25) + 籌碼乾淨度(25) + 空間與位階(25) + 扣分(上限 -18)
 *   5. 風控三線：停損呼吸帶 (0.8 ~ 1.5 ATR)、1.5R 減碼 1/3、1.8 ATR 移動停利、3 日時間停損、+3.5% 防追高上限
 * ============================================================================ */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.StrongMomentumV21Engine = api;
    root.ShitouStrongMomentumV21 = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SCHEMA = 'shitou-strong-momentum-v2.1';

  const CONFIG = Object.freeze({
    strategyId: 'strong_momentum_v2_1',
    strategyName: '強勢飆股（平衡版 v2.1）',
    version: '2.1.0',
    regimes: {
      GREEN: {
        regime: 'GREEN',
        label: '綠燈（多頭順風）',
        riskPerTrade: 0.015,
        maxSingleWeight: 0.2,
        maxTotalExposure: 0.8,
        biasSoftCapAtr: 2.2,
        biasHardCapAtr: 3.5,
        allowedTracks: ['S_BUY', 'S_FLAG', 'S_WAIT'],
        sBuyMinScore: 60.0,
      },
      YELLOW: {
        regime: 'YELLOW',
        label: '黃燈（反彈修復）',
        riskPerTrade: 0.01,
        maxSingleWeight: 0.15,
        maxTotalExposure: 0.45,
        biasSoftCapAtr: 1.6,
        biasHardCapAtr: 3.5,
        allowedTracks: ['S_BUY', 'S_FLAG', 'S_WAIT'],
        sBuyMinScore: 80.0,
      },
      RED: {
        regime: 'RED',
        label: '紅燈（空頭去槓桿）',
        riskPerTrade: 0.005,
        maxSingleWeight: 0.1,
        maxTotalExposure: 0.2,
        biasSoftCapAtr: 1.2,
        biasHardCapAtr: 2.0,
        allowedTracks: ['S_FLAG'],
        sFlagRequireRsHighAndTrust: true,
      },
    },
    hardGate: {
      minBars: 60,
      minTurnoverMa5: 100000000,
      requireCloseAboveMa20: true,
      excludeDisposition: true,
      excludeFullCash: true,
      allowLimitUpLockedAsWait: true,
      allowAttentionWithPenalty: true,
      maxDayTradeRatioWithoutInst: 0.55,
      maxMarginChgWithInstSell: 0.05,
      climaxBlowOff: {
        minBiasAtr: 2.5,
        minVolMed5Ratio: 4.5,
        maxClosePos: 0.5,
      },
    },
    tracks: {
      S_BUY: {
        name: '初動點火加速',
        minExcessRet20: 0.0,
        minPctChg: 0.03,
        maxPctChg: 0.075,
        minVolMed5Ratio: 1.4,
        maxVolMed5Ratio: 3.8,
        minClosePos: 0.65,
        maxRet5d: 0.25,
        requireObvConfirm: true,
      },
      S_FLAG: {
        name: '高檔縮量旗形接力',
        recentSurge5dPct: 0.05,
        orMinExcessRet20: 0.1,
        minCloseToMa5Ratio: 0.995,
        maxVolMed5Ratio: 0.75,
        orMaxVolMa20Ratio: 0.85,
        minPctChg: -0.025,
        maxPctChg: 0.025,
      },
      S_WAIT: {
        name: '鎖漲停／急噴過熱分流',
        minExcessRet20: 0.0,
        minPctChg: 0.03,
        minVolMed5Ratio: 1.4,
        minClosePos: 0.6,
        overheatTriggers: {
          isLimitUpLocked: true,
          pctChgGt: 0.075,
          ret5dGt: 0.25,
          volMed5RatioGt: 3.8,
        },
      },
    },
    scorecard: {
      maxScore: 100,
      weights: {
        rsAndSector: 25,
        momentumAndObv: 25,
        chipAndCleanliness: 25,
        headroomAndPosition: 25,
      },
      penalties: {
        isAttention: -8,
        eventVolDistortion: -10,
        highNextdayBroker: -10,
        blowOffShadow: -6,
        maxTotalPenalty: -18,
      },
      grades: { S: 80, A: 70, B: 60 },
    },
    riskManagement: {
      stopLossMinAtr: 0.8,
      stopLossMaxAtr: 1.5,
      structLowBufferAtr: 0.2,
      partialTakeProfitR: 1.5,
      partialTakeProfitRatio: 0.333,
      trailingStopAtr: 1.8,
      timeStopTradingDays: 3,
      intradayMaxGapUpPct: 0.035,
      intradayVwapStartTime: '09:15',
    },
  });

  function round2(v) {
    return Math.round((Number(v) + Number.EPSILON) * 100) / 100;
  }

  function mean(arr) {
    if (!arr || !arr.length) return 0;
    return arr.reduce((s, x) => s + x, 0) / arr.length;
  }

  function median(arr) {
    if (!arr || !arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  function normalizeBars(rawBars) {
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
      const amount = Number(b?.amount ?? b?.tradeValue ?? b?.turnover);
      byDate.set(date, {
        date,
        open: Number.isFinite(open) && open > 0 ? open : close,
        high: Number.isFinite(high) && high > 0 ? high : close,
        low: Number.isFinite(low) && low > 0 ? low : close,
        close,
        volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
        amount:
          Number.isFinite(amount) && amount > 0
            ? amount
            : close * (Number.isFinite(volume) && volume > 0 ? volume : 0),
      });
    }
    return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  }

  function isExcludedTicker(quote) {
    const code = String(quote?.code || quote?.stock || '').trim();
    const name = String(quote?.name || '').trim().toUpperCase();
    if (!/^\d{4}$/.test(code)) return { excluded: true, reason: '非一般4碼普通股' };
    if (code.startsWith('00') || name.includes('ETF') || name.includes('ETN') || name.includes('DR')) {
      return { excluded: true, reason: 'ETF/ETN/DR 排除' };
    }
    return { excluded: false, reason: null };
  }

  function detectRegimeFromTaiex(taiexBars, opts = {}) {
    const bars = normalizeBars(taiexBars);
    if (bars.length < 60) {
      return Object.assign({}, CONFIG.regimes.YELLOW, {
        taiexClose: bars.length ? bars[bars.length - 1].close : null,
        taiexMa20: null,
        taiexMa60: null,
        taiexRet20: 0,
        taiexDate: bars.length ? bars[bars.length - 1].date : '',
        taiexCloseByDate: new Map(bars.map((b) => [b.date, b.close])),
      });
    }
    const closes = bars.map((b) => b.close);
    const n = closes.length;
    const taiexClose = closes[n - 1];
    const taiexMa20 = mean(closes.slice(n - 20, n));
    const taiexMa20Prev5 = mean(closes.slice(n - 25, n - 5));
    const taiexMa60 = mean(closes.slice(n - 60, n));
    const base20 = closes[Math.max(0, n - 21)];
    const taiexRet20 = base20 > 0 ? (taiexClose - base20) / base20 : 0;

    const foreignFuturesNetShort = Number.isFinite(opts.foreignFuturesNetShort)
      ? opts.foreignFuturesNetShort
      : 25000;
    const marginMaintenanceRatio = Number.isFinite(opts.marginMaintenanceRatio)
      ? opts.marginMaintenanceRatio
      : 165.0;

    const ma20Rising = taiexMa20 > taiexMa20Prev5;
    let preset = CONFIG.regimes.YELLOW;
    if ((taiexClose < taiexMa20 && taiexClose < taiexMa60) || marginMaintenanceRatio < 145.0) {
      preset = CONFIG.regimes.RED;
    } else if (
      taiexClose >= taiexMa20 &&
      ma20Rising &&
      foreignFuturesNetShort < 40000 &&
      marginMaintenanceRatio >= 160.0
    ) {
      preset = CONFIG.regimes.GREEN;
    }

    return Object.assign({}, preset, {
      taiexClose: round2(taiexClose),
      taiexMa20: round2(taiexMa20),
      taiexMa60: round2(taiexMa60),
      taiexRet20,
      taiexDate: bars[n - 1].date,
      taiexCloseByDate: new Map(bars.map((b) => [b.date, b.close])),
    });
  }

  function calcStrongStopLoss(entryPrice, structLow, atr14) {
    const rm = CONFIG.riskManagement;
    if (!atr14 || atr14 <= 0 || !entryPrice || entryPrice <= 0) {
      return { stopLoss: 0, stopDistAtr: 0, stopDistPct: 0 };
    }
    const minStopCap = entryPrice - rm.stopLossMinAtr * atr14;
    const maxStopFloor = entryPrice - rm.stopLossMaxAtr * atr14;
    const bufferedStruct = structLow - rm.structLowBufferAtr * atr14;
    const rawStop = Math.min(minStopCap, Math.max(bufferedStruct, maxStopFloor));
    const stopLoss = round2(Math.max(0.01, rawStop));
    const dist = Math.max(0.01, entryPrice - stopLoss);
    return {
      stopLoss,
      stopDistAtr: round2(dist / atr14),
      stopDistPct: round2((dist / entryPrice) * 100),
    };
  }

  function calcPositionSize(capital, riskPct, entryPrice, stopLoss, maxSingleWeight) {
    const riskPerShare = entryPrice - stopLoss;
    if (riskPerShare <= 0 || entryPrice <= 0 || capital <= 0) {
      return { shares: 0, lots: 0, estimatedCost: 0, maxLossAmount: 0, limitedByCap: false };
    }
    const budgetRisk = capital * riskPct;
    const riskShares = Math.floor(budgetRisk / riskPerShare);
    const capShares = Math.floor((capital * maxSingleWeight) / entryPrice);
    const limitedByCap = capShares < riskShares;
    const rawShares = Math.min(riskShares, capShares);
    const shares = rawShares >= 1000 ? Math.floor(rawShares / 1000) * 1000 : Math.max(0, rawShares);
    return {
      shares,
      lots: round2(shares / 1000),
      estimatedCost: Math.round(shares * entryPrice),
      maxLossAmount: Math.round(shares * riskPerShare),
      limitedByCap,
    };
  }

  function estimateOverheadHvn(bars, lookback = 60, bins = 24) {
    const recent = bars.slice(-Math.min(lookback, bars.length));
    if (recent.length < 15) return null;
    const lastClose = recent[recent.length - 1].close;
    const maxHigh = Math.max(...recent.map((b) => b.high));
    if (lastClose >= maxHigh * 0.995) return null;
    const minLow = Math.min(...recent.map((b) => b.low));
    const step = Math.max((maxHigh - minLow) / bins, 0.01);
    const volBins = new Array(bins).fill(0);
    for (const b of recent) {
      const tp = (b.high + b.low + b.close) / 3;
      const idx = Math.min(bins - 1, Math.max(0, Math.floor((tp - minLow) / step)));
      volBins[idx] += b.volume;
    }
    let bestPrice = null;
    let bestVol = -1;
    for (let i = 0; i < bins; i++) {
      const midPrice = minLow + (i + 0.5) * step;
      if (midPrice > lastClose * 1.015 && volBins[i] > bestVol) {
        bestVol = volBins[i];
        bestPrice = midPrice;
      }
    }
    return bestPrice !== null && bestVol > 0 ? round2(bestPrice) : null;
  }

  function checkPreFilterV21(quote) {
    const excl = isExcludedTicker(quote);
    if (excl.excluded) return { pass: false, reason: excl.reason };
    if (quote?.fullDelivery === true || quote?.isFullCash === true || quote?.disposition === true) {
      return { pass: false, reason: '處置股或全額交割排除' };
    }
    const close = Number(quote?.close);
    if (!Number.isFinite(close) || close <= 0) return { pass: false, reason: '收盤價無效' };
    const tv = Number(quote?.tradeValue ?? quote?.amount ?? close * Number(quote?.volume || 0));
    // 預篩放寬至 3,000 萬，確保縮量旗形 (S_FLAG) 或漲停鎖死股不被初篩誤殺；深掃仍嚴格驗 5 日均成交值 >= 1 億
    if (!Number.isFinite(tv) || tv < 30_000_000) {
      return { pass: false, reason: '流動性不足（預篩低於 3,000 萬）' };
    }
    return { pass: true, reason: null };
  }

  function evaluateStrongMomentumV21({
    quote,
    dailySeries,
    regimeInfo,
    chipEntry = null,
    sectorStrongCount = 1,
    capital = 1000000,
    isAttention = false,
    dayTradeRatio = 0.3,
    marginChg = 0.0,
    eventVolDistortion = false,
    highNextdayBroker = false,
  }) {
    const cfg = CONFIG;
    const hg = cfg.hardGate;
    const regimeKey = String(regimeInfo?.regime || 'YELLOW').toUpperCase();
    const regime = cfg.regimes[regimeKey] || cfg.regimes.YELLOW;

    const code = String(quote?.code || quote?.stock || '').trim();
    const name = String(quote?.name || chipEntry?.n || code).trim();
    const market = String(quote?.market || chipEntry?.m || 'TWSE').toUpperCase() === 'TPEX' ? 'TPEx' : 'TWSE';
    const industry = String(quote?.industryName || quote?.industry || chipEntry?.ind || '').trim();

    const excl = isExcludedTicker(quote);
    if (excl.excluded) {
      return { eligible: false, rejectReason: excl.reason, code, name, market, industry };
    }
    if (
      (hg.excludeDisposition && Boolean(quote?.disposition)) ||
      (hg.excludeFullCash && Boolean(quote?.fullDelivery || quote?.isFullCash))
    ) {
      return { eligible: false, rejectReason: '處置股或全額交割排除', code, name, market, industry };
    }

    const bars = normalizeBars(dailySeries);
    if (bars.length < hg.minBars) {
      return { eligible: false, rejectReason: `K線資料不足${hg.minBars}日`, code, name, market, industry };
    }

    const n = bars.length;
    const last = bars[n - 1];
    const prev = bars[n - 2];
    const closes = bars.map((b) => b.close);
    const highs = bars.map((b) => b.high);
    const lows = bars.map((b) => b.low);
    const vols = bars.map((b) => b.volume);

    const pctChg = prev.close > 0 ? (last.close - prev.close) / prev.close : 0;
    const ret5d = closes[n - 6] > 0 ? (last.close - closes[n - 6]) / closes[n - 6] : 0;
    const barRange = last.high - last.low;
    const closePos = barRange > 0 ? Math.max(0, Math.min(1, (last.close - last.low) / barRange)) : 0.5;
    const isLimitUpLocked = pctChg >= 0.095 && closePos >= 0.99;

    const ma5 = mean(closes.slice(n - 5, n));
    const ma10 = mean(closes.slice(n - 10, n));
    const ma20 = mean(closes.slice(n - 20, n));
    const ma60 = mean(closes.slice(n - 60, n));

    // ATR(14)
    const tr = [];
    for (let i = 0; i < n; i++) {
      if (i === 0) tr.push(bars[i].high - bars[i].low);
      else {
        const pc = bars[i - 1].close;
        tr.push(Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - pc), Math.abs(bars[i].low - pc)));
      }
    }
    const atr14 = mean(tr.slice(n - 14, n));
    if (!atr14 || atr14 <= 0) {
      return { eligible: false, rejectReason: 'ATR(14)無效', code, name, market, industry };
    }

    // 5日均成交值 (NTD)
    const turnoverMa5 = mean(bars.slice(n - 5, n).map((b) => b.amount));
    if (turnoverMa5 < hg.minTurnoverMa5) {
      return { eligible: false, rejectReason: '5日均成交值低於1億元', code, name, market, industry };
    }

    if (hg.requireCloseAboveMa20 && !(last.close >= ma20)) {
      return { eligible: false, rejectReason: '收盤未站上20MA', code, name, market, industry };
    }

    // 法人籌碼與投信連買天數
    const foreignNetBuy = Number(chipEntry?.f1 || 0);
    const trustNetBuy = Number(chipEntry?.t1 || 0);
    const instNetBuy = Number(chipEntry?.tot1 ?? foreignNetBuy + trustNetBuy + Number(chipEntry?.d1 || 0));
    const trustBuyStreak = Array.isArray(chipEntry?.st)
      ? Math.max(0, Number(chipEntry.st[1] || 0))
      : trustNetBuy > 0
      ? 1
      : 0;

    if (dayTradeRatio > hg.maxDayTradeRatioWithoutInst && instNetBuy <= 0) {
      return { eligible: false, rejectReason: '高當沖(>55%)且無法人承接', code, name, market, industry };
    }
    if (marginChg > hg.maxMarginChgWithInstSell && instNetBuy < 0) {
      return { eligible: false, rejectReason: '融資暴增(>5%)且法人倒貨', code, name, market, industry };
    }

    // 量比 & 乖離
    const prev5Vols = vols.slice(n - 6, n - 1).filter((v) => v > 0);
    const prev20Vols = vols.slice(n - 21, n - 1).filter((v) => v > 0);
    const volMed5 = prev5Vols.length ? median(prev5Vols) : last.volume;
    const volMa20 = prev20Vols.length ? mean(prev20Vols) : last.volume;
    const volMed5Ratio = volMed5 > 0 ? last.volume / volMed5 : 1;
    const volMa20Ratio = volMa20 > 0 ? last.volume / volMa20 : 1;
    const biasAtr = (last.close - ma20) / atr14;

    // Climax Blow-Off 硬排除
    const cb = hg.climaxBlowOff;
    if (biasAtr >= cb.minBiasAtr && volMed5Ratio >= cb.minVolMed5Ratio && closePos <= cb.maxClosePos) {
      return { eligible: false, rejectReason: '高乖離天量見頂(Climax Blow-Off)排除', code, name, market, industry };
    }

    if (biasAtr > regime.biasHardCapAtr) {
      return {
        eligible: false,
        rejectReason: `正乖離逾燈號硬上限(${round2(biasAtr)} > ${regime.biasHardCapAtr} ATR)`,
        code,
        name,
        market,
        industry,
      };
    }

    // RS 20日超額報酬 & RS近20日高
    const stockRet20 = closes[n - 21] > 0 ? (last.close - closes[n - 21]) / closes[n - 21] : 0;
    const taiexRet20 = Number(regimeInfo?.taiexRet20 || 0);
    const excessRet20 = stockRet20 - taiexRet20;
    const high20 = Math.max(...highs.slice(n - 20, n));
    const low5 = Math.min(...lows.slice(n - 5, n));
    const low10 = Math.min(...lows.slice(n - 10, n));

    let rsNearHigh20 = false;
    const taiexMap = regimeInfo?.taiexCloseByDate;
    if (taiexMap && taiexMap.size > 0) {
      const rsList = [];
      for (let i = n - 20; i < n; i++) {
        const tc = taiexMap.get(bars[i].date);
        if (tc && tc > 0) rsList.push(bars[i].close / tc);
      }
      if (rsList.length >= 10) {
        const maxRs = Math.max(...rsList);
        rsNearHigh20 = rsList[rsList.length - 1] >= maxRs * 0.985;
      }
    } else {
      rsNearHigh20 = last.close >= high20 * 0.98;
    }

    // OBV 狀態
    const obv = [0];
    for (let i = 1; i < n; i++) {
      const delta = closes[i] > closes[i - 1] ? vols[i] : closes[i] < closes[i - 1] ? -vols[i] : 0;
      obv.push(obv[i - 1] + delta);
    }
    const obvNow = obv[n - 1];
    const obvMax20 = Math.max(...obv.slice(n - 20, n));
    const obvMa5 = mean(obv.slice(n - 5, n));
    const obvStatus =
      obvNow >= obvMax20 ? 'NEW_HIGH20' : obvNow >= obvMa5 ? 'ABOVE_MA5' : 'DIVERGENCE';
    const obvConfirm = obvStatus === 'NEW_HIGH20' || obvStatus === 'ABOVE_MA5';

    // 2. 三軌判定 (S_WAIT / S_BUY / S_FLAG)
    const tBuy = cfg.tracks.S_BUY;
    const tFlag = cfg.tracks.S_FLAG;
    const tWait = cfg.tracks.S_WAIT;
    const ot = tWait.overheatTriggers;

    const overheatTriggered =
      (ot.isLimitUpLocked && isLimitUpLocked) ||
      pctChg > ot.pctChgGt ||
      ret5d > ot.ret5dGt ||
      volMed5Ratio > ot.volMed5RatioGt;

    const isSWait =
      regime.allowedTracks.includes('S_WAIT') &&
      excessRet20 >= tWait.minExcessRet20 &&
      overheatTriggered &&
      ((hg.allowLimitUpLockedAsWait && isLimitUpLocked) ||
        (pctChg >= tWait.minPctChg && volMed5Ratio >= tWait.minVolMed5Ratio && closePos >= tWait.minClosePos));

    const isSBuy =
      !isSWait &&
      regime.allowedTracks.includes('S_BUY') &&
      excessRet20 >= tBuy.minExcessRet20 &&
      pctChg >= tBuy.minPctChg &&
      pctChg <= tBuy.maxPctChg &&
      volMed5Ratio >= tBuy.minVolMed5Ratio &&
      volMed5Ratio <= tBuy.maxVolMed5Ratio &&
      closePos >= tBuy.minClosePos &&
      ret5d <= tBuy.maxRet5d &&
      (!tBuy.requireObvConfirm || obvConfirm);

    const isSFlagBase =
      regime.allowedTracks.includes('S_FLAG') &&
      (ret5d >= tFlag.recentSurge5dPct || excessRet20 >= tFlag.orMinExcessRet20) &&
      last.close >= ma5 * tFlag.minCloseToMa5Ratio &&
      (volMed5Ratio <= tFlag.maxVolMed5Ratio || volMa20Ratio <= tFlag.orMaxVolMa20Ratio) &&
      pctChg >= tFlag.minPctChg &&
      pctChg <= tFlag.maxPctChg;

    const isSFlag =
      isSFlagBase && (!regime.sFlagRequireRsHighAndTrust || (rsNearHigh20 && trustNetBuy > 0));

    let track = null;
    let trackName = '';
    if (isSBuy) {
      track = 'S_BUY';
      trackName = tBuy.name;
    } else if (isSFlag) {
      track = 'S_FLAG';
      trackName = tFlag.name;
    } else if (isSWait) {
      track = 'S_WAIT';
      trackName = tWait.name;
    } else {
      return {
        eligible: false,
        rejectReason:
          regime.regime === 'RED' && isSFlagBase
            ? '紅燈 S_FLAG 須 RS 創高且投信買超'
            : '未符合 S_BUY（初動點火）／S_FLAG（縮量旗形）／S_WAIT（過熱分流）',
        code,
        name,
        market,
        industry,
      };
    }

    // 3. 交易三線與停損呼吸帶 (0.8 ~ 1.5 ATR)
    const notes = [];
    const needWaitPullback = track === 'S_WAIT' || biasAtr > regime.biasSoftCapAtr;
    const actionTag = needWaitPullback ? 'WAIT_PULLBACK' : 'BUY';
    if (track === 'S_WAIT') {
      if (isLimitUpLocked) notes.push('當日鎖死漲停，分流 S_WAIT 待隔日開盤後回測 VWAP');
      else notes.push('急噴或短線過熱，分流 S_WAIT 等回測紅K中值再切入');
    } else if (biasAtr > regime.biasSoftCapAtr) {
      notes.push(`乖離逾軟上限(${round2(biasAtr)} > ${regime.biasSoftCapAtr} ATR)，等回測再切入`);
    }

    const redMid = (last.open + last.close) / 2;
    let triggerPrice = last.close;
    let structLow = low5;
    if (track === 'S_FLAG') {
      triggerPrice = round2(last.high * 1.002);
      structLow = Math.min(low5, ma10);
    } else if (track === 'S_WAIT') {
      triggerPrice = round2(isLimitUpLocked ? last.close : redMid);
      structLow = last.low;
    } else {
      triggerPrice = round2(needWaitPullback ? redMid : last.close);
      structLow = last.low;
    }

    const stopInfo = calcStrongStopLoss(triggerPrice, structLow, atr14);
    const riskDist = Math.max(0.01, triggerPrice - stopInfo.stopLoss);
    const resistance = estimateOverheadHvn(bars, 60, 24);
    const isBlueSky = resistance === null;
    const rrRatio = isBlueSky
      ? round2((3.0 * atr14) / riskDist)
      : round2(Math.max(0, resistance - triggerPrice) / riskDist);

    const rm = cfg.riskManagement;
    const partialTakeProfitPrice = round2(triggerPrice + rm.partialTakeProfitR * riskDist);
    const trailingStopGap = round2(rm.trailingStopAtr * atr14);
    const maxAllowedGapUpPrice = round2(last.close * (1 + rm.intradayMaxGapUpPct));
    const sizing = calcPositionSize(
      capital,
      regime.riskPerTrade,
      triggerPrice,
      stopInfo.stopLoss,
      regime.maxSingleWeight
    );

    // 4. 100 分平衡評分卡 (25 / 25 / 25 / 25) + 扣分 (上限 -18)
    // (1) rsAndSector (25)
    const sRs =
      excessRet20 >= 0.12 && rsNearHigh20
        ? 15
        : excessRet20 >= 0.05 && rsNearHigh20
        ? 12
        : excessRet20 > 0
        ? 8
        : 4;
    const sSector = sectorStrongCount >= 4 ? 10 : sectorStrongCount >= 2 ? 6 : 3;
    const dimRsSector = sRs + sSector;

    // (2) momentumAndObv (25)
    let sMom = 6;
    if (track === 'S_BUY') {
      sMom = volMed5Ratio >= 1.6 && volMed5Ratio <= 3.0 ? 10 : 7;
    } else if (track === 'S_FLAG') {
      sMom = volMed5Ratio <= 0.65 ? 10 : 7;
    } else {
      sMom = isLimitUpLocked ? 9 : 7;
    }
    const sKbar = closePos >= 0.8 ? 5 : closePos >= 0.65 ? 4 : 2;
    const sObv = obvStatus === 'NEW_HIGH20' ? 10 : obvStatus === 'ABOVE_MA5' ? 6 : 1;
    if (obvStatus === 'DIVERGENCE') notes.push('OBV 尚未同步創高');
    const dimMomObv = sMom + sKbar + sObv;

    // (3) chipAndCleanliness (25)
    const trustFresh = trustBuyStreak >= 1 && trustBuyStreak <= 3 && trustNetBuy > 0;
    const coBuy = foreignNetBuy > 0 && trustNetBuy > 0;
    const sInst =
      coBuy || trustFresh ? 15 : instNetBuy > 0 || foreignNetBuy > 0 || trustNetBuy > 0 ? 10 : 3;
    const sClean =
      dayTradeRatio < 0.35 && marginChg <= 0.01
        ? 10
        : dayTradeRatio <= 0.48 && marginChg < 0.03
        ? 6
        : 2;
    const dimChip = sInst + sClean;

    // (4) headroomAndPosition (25)
    const sBias = biasAtr >= 0 && biasAtr <= 1.4 ? 10 : biasAtr <= regime.biasSoftCapAtr ? 6 : 2;
    const sMaOrder = ma5 > ma10 && ma10 > ma20 && ma20 > ma60 ? 5 : ma5 > ma10 && ma10 > ma20 ? 3 : 1;
    let sHeadroom = 2;
    if (isBlueSky) {
      sHeadroom = 10;
      notes.push('創60日高無套牢壓（Blue-Sky）');
    } else if (rrRatio >= 2.0) {
      sHeadroom = 10;
    } else if (rrRatio >= 1.5) {
      sHeadroom = 6;
    } else {
      notes.push(`上方壓力較近（RR ${rrRatio}x）`);
    }
    const dimHeadroom = sBias + sMaOrder + sHeadroom;

    // (5) 異常扣分 (上限 -18)
    const pCfg = cfg.scorecard.penalties;
    let penalty = 0;
    const attentionFlag = Boolean(isAttention || quote?.attention);
    if (attentionFlag && hg.allowAttentionWithPenalty) {
      penalty += Math.abs(pCfg.isAttention);
      notes.push(`注意股警示扣分 (${pCfg.isAttention})`);
    }
    if (eventVolDistortion) {
      penalty += Math.abs(pCfg.eventVolDistortion);
      notes.push(`事件換股量能失真 (${pCfg.eventVolDistortion})`);
    }
    if (highNextdayBroker) {
      penalty += Math.abs(pCfg.highNextdayBroker);
      notes.push(`隔日沖分點集中警戒 (${pCfg.highNextdayBroker})`);
    }
    if (volMed5Ratio > 3.0 && closePos < 0.65) {
      penalty += Math.abs(pCfg.blowOffShadow);
      notes.push(`爆量留上影扣分 (${pCfg.blowOffShadow})`);
    }
    penalty = Math.min(Math.abs(pCfg.maxTotalPenalty), penalty);

    const score = Math.max(0, round2(dimRsSector + dimMomObv + dimChip + dimHeadroom - penalty));
    const gCfg = cfg.scorecard.grades;
    const grade = score >= gCfg.S ? 'S' : score >= gCfg.A ? 'A' : score >= gCfg.B ? 'B' : 'DROP';

    if (grade === 'DROP') {
      return { eligible: false, rejectReason: '總分未滿60分(DROP)', code, name, market, industry, score };
    }
    if (track === 'S_BUY' && regime.sBuyMinScore && score < regime.sBuyMinScore) {
      return {
        eligible: false,
        rejectReason: `${regime.label} S_BUY 須達 ${regime.sBuyMinScore} 分（目前 ${score} 分）`,
        code,
        name,
        market,
        industry,
        score,
      };
    }

    const lots = Math.round(last.volume / 1000);
    const ma20BiasPct = ma20 > 0 ? round2(((last.close - ma20) / ma20) * 100) : 0;

    const summaryParts = [
      `${track}｜${trackName}`,
      `觸發 ${triggerPrice} / 停損 ${stopInfo.stopLoss}（${stopInfo.stopDistAtr} ATR / -${stopInfo.stopDistPct}%）`,
      `1.5R減碼1/3：${partialTakeProfitPrice}｜移停 ${trailingStopGap}｜${rm.timeStopTradingDays}日時間停損`,
      `20日RS ${excessRet20 >= 0 ? '+' : ''}${round2(excessRet20 * 100)}%｜5日均成交 ${round2(turnoverMa5 / 1e8)} 億`,
      ...notes,
    ];

    return {
      eligible: true,
      passed: true,
      rejectReason: null,
      code,
      name,
      market,
      industry,
      tradeDate: last.date,
      close: round2(last.close),
      pct: round2(pctChg * 100),
      ret5dPct: round2(ret5d * 100),
      lots,
      turnoverMa5Yi: round2(turnoverMa5 / 1e8),
      turnoverMa5,
      volMed5Ratio: round2(volMed5Ratio),
      volMa20Ratio: round2(volMa20Ratio),
      ma5: round2(ma5),
      ma10: round2(ma10),
      ma20: round2(ma20),
      ma60: round2(ma60),
      ma20BiasPct,
      atr14: round2(atr14),
      excessRet20Pct: round2(excessRet20 * 100),
      rsNearHigh20,
      obvStatus,
      isLimitUpLocked,
      foreignNetBuy,
      trustNetBuy,
      instNetBuy,
      trustBuyStreak,
      sectorStrongCount,
      resistance,
      track,
      trackName,
      actionTag,
      grade,
      score,
      totalScore: score,
      metrics: {
        closePos: round2(closePos),
        biasAtr: round2(biasAtr),
        triggerPrice,
        stopLoss: stopInfo.stopLoss,
        stopDistAtr: stopInfo.stopDistAtr,
        stopDistPct: stopInfo.stopDistPct,
        partialTakeProfitPrice,
        trailingStopGap,
        timeStopTradingDays: rm.timeStopTradingDays,
        maxAllowedGapUpPrice,
        intradayVwapStartTime: rm.intradayVwapStartTime,
        rrRatio,
        isBlueSky,
      },
      sizing,
      breakdown: {
        rsAndSector: dimRsSector,
        momentumAndObv: dimMomObv,
        chipAndCleanliness: dimChip,
        headroomAndPosition: dimHeadroom,
        penalty: -penalty,
      },
      notes,
      summary: summaryParts.join('｜'),
    };
  }

  function rankStrongMomentumV21(candidates, topLimit = 8) {
    const valid = (Array.isArray(candidates) ? candidates : []).filter((c) => c && c.eligible);
    const trackOrder = { S_BUY: 0, S_FLAG: 1, S_WAIT: 2 };
    valid.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if ((trackOrder[a.track] ?? 9) !== (trackOrder[b.track] ?? 9)) {
        return (trackOrder[a.track] ?? 9) - (trackOrder[b.track] ?? 9);
      }
      if ((b.metrics?.rrRatio ?? 0) !== (a.metrics?.rrRatio ?? 0)) {
        return (b.metrics?.rrRatio ?? 0) - (a.metrics?.rrRatio ?? 0);
      }
      return String(a.code).localeCompare(String(b.code));
    });
    return { all: valid, top: valid.slice(0, topLimit) };
  }

  function renderStrongMomentumInfographicCanvas(report) {
    if (typeof document === 'undefined') return null;
    const items = Array.isArray(report?.top) ? report.top : [];
    const W = 1280;
    const M = 56;
    const headerH = 382;
    const cardH = 224;
    const footerH = 152;
    const bodyH = items.length ? items.length * (cardH + 22) : 200;
    const H = headerH + bodyH + footerH;

    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const roundRect = (x, y, w, h, r) => {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    };

    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#0F1329');
    bg.addColorStop(1, '#171C3A');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    const bar = ctx.createLinearGradient(M, 0, W - M, 0);
    bar.addColorStop(0, '#C9A23F');
    bar.addColorStop(0.5, '#F6E2A1');
    bar.addColorStop(1, '#C9A23F');
    ctx.fillStyle = bar;
    ctx.fillRect(M, 36, W - M * 2, 6);

    ctx.fillStyle = '#F6E2A1';
    ctx.font = '700 24px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText('齊天大聖 QUANT Terminal V9.6｜強勢飆股（平衡版 v2.1）量化戰報', M, 84);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '800 50px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText(`🔥 強勢飆股 v2.1｜Top ${items.length} 精選`, M, 152);

    const regimeText = report?.regime?.label ? `｜大盤 ${report.regime.label}` : '';
    ctx.fillStyle = '#DCE0EA';
    ctx.font = '600 25px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText(
      `行情基準 ${report?.tradeDate || '—'}${regimeText}｜入選 ${report?.totalQualified ?? items.length} 檔（全市場核對 ${report?.totalUniverse ?? '—'} 檔）`,
      M,
      202
    );

    roundRect(M, 230, W - M * 2, 118, 18);
    ctx.fillStyle = 'rgba(24, 29, 59, 0.96)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(201, 162, 63, 0.42)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 23px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText('三軌分流：S_BUY 初動點火｜S_FLAG 縮量旗形接力｜S_WAIT 漲停／急噴過熱分流（5日均成交 ≥ 1億）', M + 26, 276);
    ctx.fillStyle = '#DCE0EA';
    ctx.font = '500 21px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText('100分平衡評分：RS族群 25｜動能OBV 25｜籌碼乾淨度 25｜空間位階 25｜扣分上限 -18｜停損 0.8~1.5 ATR', M + 26, 320);

    let y = headerH;
    if (!items.length) {
      roundRect(M, y, W - M * 2, 160, 20);
      ctx.fillStyle = 'rgba(24, 29, 59, 0.94)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(201, 162, 63, 0.36)';
      ctx.stroke();
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 32px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
      ctx.fillText('本交易日無符合強勢飆股 v2.1 平衡版條件之標的', M + 32, y + 92);
    } else {
      items.forEach((item, idx) => {
        roundRect(M, y, W - M * 2, cardH, 20);
        ctx.fillStyle = 'rgba(24, 29, 59, 0.96)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(201, 162, 63, 0.34)';
        ctx.lineWidth = 2;
        ctx.stroke();

        const accent = item.grade === 'S' ? '#F6E2A1' : item.grade === 'A' ? '#C9A23F' : '#4FE0A8';
        roundRect(M, y, 12, cardH, 6);
        ctx.fillStyle = accent;
        ctx.fill();

        const isBuyAction = item.actionTag === 'BUY';
        const actionLabel = isBuyAction ? '直接進場 BUY' : '等回測低接';
        const headTxt = `#${idx + 1}  ${item.code} ${item.name}`;
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '800 38px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
        ctx.fillText(headTxt, M + 36, y + 58);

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

        ctx.fillStyle = '#DCE0EA';
        ctx.font = '600 23px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
        ctx.fillText(
          `${item.market === 'TPEx' ? '上櫃' : '上市'}${item.industry ? `・${item.industry}` : ''}｜${item.track}（${item.trackName}）｜${actionLabel}`,
          M + 36,
          y + 98
        );

        roundRect(W - M - 210, y + 22, 184, 78, 14);
        ctx.fillStyle = item.grade === 'B' ? 'rgba(79, 224, 168, 0.14)' : 'rgba(201, 162, 63, 0.18)';
        ctx.fill();
        ctx.strokeStyle = accent;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.fillStyle = accent;
        ctx.font = '800 38px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`${item.grade}｜${item.score}`, W - M - 118, y + 74);
        ctx.textAlign = 'left';

        const pctStr = `${item.pct >= 0 ? '+' : ''}${item.pct}%`;
        ctx.fillStyle = item.pct >= 0 ? '#FF7588' : '#4FE0A8';
        ctx.font = '700 26px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
        ctx.fillText(`收盤 ${item.close} 元（${pctStr}）`, M + 36, y + 148);

        ctx.fillStyle = '#FFFFFF';
        ctx.font = '600 24px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
        ctx.fillText(
          `觸發 ${item.metrics.triggerPrice}｜停損 ${item.metrics.stopLoss}（-${item.metrics.stopDistPct}%）｜1.5R ${item.metrics.partialTakeProfitPrice}｜建議 ${item.sizing.lots} 張`,
          M + 380,
          y + 148
        );

        ctx.fillStyle = '#E8ECF5';
        ctx.font = '600 21px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
        const b = item.breakdown;
        ctx.fillText(
          `RS族群 ${b.rsAndSector}/25・動能OBV ${b.momentumAndObv}/25・籌碼 ${b.chipAndCleanliness}/25・空間位階 ${b.headroomAndPosition}/25・扣分 ${b.penalty}｜20日RS ${item.excessRet20Pct >= 0 ? '+' : ''}${item.excessRet20Pct}%`,
          M + 36,
          y + 194,
          W - M * 2 - 64
        );

        y += cardH + 22;
      });
    }

    ctx.fillStyle = '#F6E2A1';
    ctx.font = '700 23px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText('⚠️ 09:15 後確認 VWAP、跳空逾 +3.5% 不追高；達 1.5R 減碼 1/3、餘倉 1.8 ATR 移停、3 日時間停損。', M, H - 102);

    ctx.fillStyle = '#DCE0EA';
    ctx.font = '500 21px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText('資料口徑：交易所未還原官方收盤價與三大法人盤後資料；僅供研究參考，不構成投資建議。', M, H - 56);

    return canvas;
  }

  return Object.freeze({
    SCHEMA,
    CONFIG,
    detectRegimeFromTaiex,
    calcStrongStopLoss,
    calcPositionSize,
    checkPreFilterV21,
    evaluateStrongMomentumV21,
    rankStrongMomentumV21,
    renderStrongMomentumInfographicCanvas,
  });
});
