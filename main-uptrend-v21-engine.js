/* ============================================================================
 * 台股平衡版「主升段 v2.1」網頁計算引擎 (main-uptrend-v21-engine.js)
 * ----------------------------------------------------------------------------
 * 內含：
 *   1. 使用者指定之平衡版「主升段 v2.1」核心引擎 (MainUptrendEngine)：
 *      - 大盤燈號判定 getMarketRegime
 *      - 停損呼吸帶計算 calcBreathingStopLoss (1.0 ~ 1.8 ATR)
 *      - ATR 以損定倉計算 calcPositionSize (對齊台股整張/零股)
 *      - 平衡版主升段三軌分流 + 100分評分卡 evaluateMainUptrend
 *      - CSV 文字解析工具 parseCsvText
 *   2. 網站盤後資料配接層 (ShitouMainUptrendV21)：
 *      - 由 TAIEX.json 自動判定大盤燈號 detectRegimeFromTaiex
 *      - 由個股日 K、大盤日 K、法人籌碼與族群統計萃取特徵並執行 evaluateMainUptrend
 *      - 排序取 Top 8 (rankMainUptrendV21) 與 Canvas 圖片報告產生器
 * ============================================================================ */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.MainUptrendEngine = api.MainUptrendEngine;
    root.ShitouMainUptrendV21 = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SCHEMA = 'shitou-main-uptrend-v2.1';

  /* --------------------------------------------------------------------------
   * Part 1: 使用者提供之平衡版「主升段 v2.1」核心引擎 (逐字保留公式與門檻)
   * -------------------------------------------------------------------------- */
  const REGIME_PRESETS = {
    GREEN: {
      regime: 'GREEN',
      label: '綠燈（多頭常態）',
      riskPerTrade: 0.015,
      maxTotalExposure: 0.80,
      biasSoftCap: 2.2,
      biasHardCap: 3.0,
      allowedTracks: ['N_PULLBACK', 'BREAKOUT_10D', 'STEADY_CLIMB'],
    },
    YELLOW: {
      regime: 'YELLOW',
      label: '黃燈（反彈修復）',
      riskPerTrade: 0.010,
      maxTotalExposure: 0.45,
      biasSoftCap: 1.6,
      biasHardCap: 2.4,
      allowedTracks: ['N_PULLBACK', 'BREAKOUT_10D', 'STEADY_CLIMB'],
    },
    RED: {
      regime: 'RED',
      label: '紅燈（空頭去槓桿）',
      riskPerTrade: 0.005,
      maxTotalExposure: 0.20,
      biasSoftCap: 1.2,
      biasHardCap: 1.5,
      allowedTracks: ['N_PULLBACK'],
    },
  };

  function round2(val) {
    return Math.round((Number(val) + Number.EPSILON) * 100) / 100;
  }

  function getMarketRegime(params) {
    const {
      taiexClose,
      taiexMa20,
      taiexMa20Prev5,
      taiexMa60,
      foreignFuturesNetShort,
      marginMaintenanceRatio,
    } = params;

    const ma20Rising = taiexMa20 > taiexMa20Prev5;
    if ((taiexClose < taiexMa20 && taiexClose < taiexMa60) || marginMaintenanceRatio < 145.0) {
      return Object.assign({}, REGIME_PRESETS.RED);
    }
    if (
      taiexClose >= taiexMa20 &&
      ma20Rising &&
      foreignFuturesNetShort < 40000 &&
      marginMaintenanceRatio >= 160.0
    ) {
      return Object.assign({}, REGIME_PRESETS.GREEN);
    }
    return Object.assign({}, REGIME_PRESETS.YELLOW);
  }

  /**
   * 停損呼吸帶公式：
   * stopLoss = min(entry - 1.0 * ATR14, max(structLow - 0.25 * ATR14, entry - 1.8 * ATR14))
   */
  function calcBreathingStopLoss(entryPrice, structLow, atr14) {
    if (!atr14 || atr14 <= 0 || !entryPrice || entryPrice <= 0) {
      return { stopLoss: 0, stopDistAtr: 0, stopDistPct: 0 };
    }
    const minStopCap = entryPrice - 1.0 * atr14; // 最短呼吸帶（不可比 1.0 ATR 更緊）
    const maxStopFloor = entryPrice - 1.8 * atr14; // 最大風險底線（不可比 1.8 ATR 更寬）
    const bufferedStruct = structLow - 0.25 * atr14;
    const rawStop = Math.min(minStopCap, Math.max(bufferedStruct, maxStopFloor));
    const stopLoss = round2(Math.max(0.01, rawStop));
    const dist = Math.max(0.01, entryPrice - stopLoss);
    return {
      stopLoss: stopLoss,
      stopDistAtr: round2(dist / atr14),
      stopDistPct: round2((dist / entryPrice) * 100),
    };
  }

  /**
   * ATR 以損定倉計算（達 1,000 股對齊整張，未滿 1 張回傳零股數）
   */
  function calcPositionSize(capital, riskPct, entryPrice, stopLoss, maxSinglePct) {
    const capPct = typeof maxSinglePct === 'number' ? maxSinglePct : 0.25;
    const riskPerShare = entryPrice - stopLoss;
    if (riskPerShare <= 0 || entryPrice <= 0 || capital <= 0) {
      return { shares: 0, lots: 0, estimatedCost: 0, maxLossAmount: 0, limitedByCap: false };
    }
    const budgetRisk = capital * riskPct;
    const riskShares = Math.floor(budgetRisk / riskPerShare);
    const capShares = Math.floor((capital * capPct) / entryPrice);
    const limitedByCap = capShares < riskShares;
    const rawShares = Math.min(riskShares, capShares);
    const shares = rawShares >= 1000 ? Math.floor(rawShares / 1000) * 1000 : Math.max(0, rawShares);
    return {
      shares: shares,
      lots: round2(shares / 1000),
      estimatedCost: Math.round(shares * entryPrice),
      maxLossAmount: Math.round(shares * riskPerShare),
      limitedByCap: limitedByCap,
    };
  }

  function scoreToGrade(score) {
    if (score >= 80) return 'S';
    if (score >= 70) return 'A';
    if (score >= 60) return 'B';
    return 'DROP';
  }

  /**
   * 評估單一標的之平衡版「主升段 v2.1」檢核、分流、100分評分與交易三線
   */
  function evaluateMainUptrend(input) {
    const regimeKey = (input.regime || 'YELLOW').toUpperCase();
    const regime = REGIME_PRESETS[regimeKey] || REGIME_PRESETS.YELLOW;
    const capital = Number(input.capital) || 1000000;

    const open = Number(input.open);
    const high = Number(input.high);
    const low = Number(input.low);
    const close = Number(input.close);
    const pctChg = Number(input.pctChgPct || 0) / 100;
    const ma5 = Number(input.ma5);
    const ma10 = Number(input.ma10);
    const ma20 = Number(input.ma20);
    const ma60 = Number(input.ma60);
    const ma20Slope5 = Number(input.ma20Slope5Pct || 0) / 100;
    const atr14 = Number(input.atr14);
    const turnoverMa5Million = Number(input.turnoverMa5Million || 0);
    const volMed5Ratio = Number(input.volMed5Ratio || 1);
    const volMa20Ratio = Number(input.volMa20Ratio || 1);
    const prevHigh10 = Number(input.prevHigh10 || high);
    const high20 = Number(input.high20 || high);
    const low10 = Number(input.low10 || low);
    const excessRet20 = Number(input.excessRet20Pct || 0) / 100;
    const rsNearHigh20 = Boolean(input.rsNearHigh20);
    const obvStatus = input.obvStatus || 'ABOVE_MA5'; // "NEW_HIGH20" | "ABOVE_MA5" | "DIVERGENCE"
    const foreignNetBuy = Number(input.foreignNetBuy || 0);
    const trustNetBuy = Number(input.trustNetBuy || 0);
    const instNetBuy =
      input.instNetBuy !== undefined ? Number(input.instNetBuy) : foreignNetBuy + trustNetBuy;
    const trustBuyStreak = Number(input.trustBuyStreak || 0);
    const dayTradeRatio = Number(input.dayTradeRatioPct || 0) / 100;
    const marginChg = Number(input.marginChgPct || 0) / 100;
    const sectorStrongCount = Number(input.sectorStrongCount || 1);
    const resistance =
      input.resistance !== null && input.resistance !== '' && input.resistance !== undefined
        ? Number(input.resistance)
        : null;

    const isDisposition = Boolean(input.isDisposition);
    const isFullCash = Boolean(input.isFullCash);
    const isLimitUpLocked = Boolean(input.isLimitUpLocked);
    const eventVolDistortion = Boolean(input.eventVolDistortion);
    const highNextdayBroker = Boolean(input.highNextdayBroker);

    const barRange = high - low;
    const closePos = barRange > 0 ? Math.max(0, Math.min(1, (close - low) / barRange)) : 0.5;
    const biasAtr = atr14 > 0 ? (close - ma20) / atr14 : 99;
    const biasMa60Atr = atr14 > 0 ? (close - ma60) / atr14 : 0;
    const distToHigh20 = high20 > 0 ? Math.max(0, (high20 - close) / high20) : 0;

    // 1. 第一關：硬性排雷與大盤燈號趨勢濾網
    const rejectReasons = [];
    if (!atr14 || atr14 <= 0 || !close || close <= 0) rejectReasons.push('收盤價或 ATR(14) 無效');
    if (turnoverMa5Million < 100) rejectReasons.push('5日均成交值低於 1 億元');
    if (isDisposition || isFullCash) rejectReasons.push('處置股或全額交割排除');
    if (isLimitUpLocked) rejectReasons.push('當日鎖死漲停（主升段不追鎖死，改由強勢飆股 S-Wait 追蹤）');
    if (dayTradeRatio > 0.55 && instNetBuy <= 0) rejectReasons.push('高當沖 (>55%) 且無法人承接');
    if (marginChg > 0.05 && instNetBuy < 0) rejectReasons.push('融資異常暴增 (>5%) 且法人倒貨');

    if (regime.regime === 'GREEN') {
      if (!(close >= ma20 && ma20 >= ma60)) rejectReasons.push('綠燈趨勢未達標：須 Close >= MA20 且 MA20 >= MA60');
    } else if (regime.regime === 'YELLOW') {
      if (!(close >= ma20 && ma5 >= ma10 * 0.995)) rejectReasons.push('黃燈趨勢未達標：須 Close >= MA20 且 MA5 接近/大於 MA10');
    } else {
      if (!(close >= ma20)) rejectReasons.push('紅燈防禦未達標：須 Close >= MA20');
    }

    if (biasAtr > regime.biasHardCap) {
      rejectReasons.push('正乖離超過燈號硬上限 (' + round2(biasAtr) + ' > ' + regime.biasHardCap + ' ATR)');
    }

    // 2. 第二關：三軌主升段型態判定
    const isTrackA =
      low <= ma10 * 1.02 &&
      close >= ma20 * 0.99 &&
      volMa20Ratio <= 0.85 &&
      closePos >= 0.45;

    const isTrackB =
      regime.allowedTracks.indexOf('BREAKOUT_10D') !== -1 &&
      close > prevHigh10 &&
      volMed5Ratio >= 1.30 &&
      closePos >= 0.60 &&
      pctChg >= 0.02 &&
      pctChg <= 0.08;

    const isTrackC =
      regime.allowedTracks.indexOf('STEADY_CLIMB') !== -1 &&
      close >= ma5 &&
      ma5 >= ma10 &&
      ma10 >= ma20 &&
      (close >= prevHigh10 * 0.995 || distToHigh20 <= 0.02) &&
      volMed5Ratio >= 1.0 &&
      volMed5Ratio <= 1.8 &&
      pctChg >= 0.005 &&
      pctChg <= 0.045 &&
      excessRet20 > 0;

    let track = null;
    let trackLabel = '未命中任一主升段軌道';
    if (isTrackA) {
      track = 'N_PULLBACK';
      trackLabel = '軌道 A：N 字縮量回測';
    } else if (isTrackB) {
      track = 'BREAKOUT_10D';
      trackLabel = '軌道 B：換手帶量突破';
    } else if (isTrackC) {
      track = 'STEADY_CLIMB';
      trackLabel = '軌道 C：沿均線溫和盤堅';
    }

    if (!track) {
      rejectReasons.push('未符合軌道 A（N字縮量）、軌道 B（帶量過10日高）或軌道 C（沿均線溫和盤堅）');
    }

    // 3. 交易三線與停損呼吸帶
    const needWaitPullback = biasAtr > regime.biasSoftCap || pctChg > 0.065;
    let actionTag = 'BUY';
    let actionText = 'BUY（守穩 VWAP 依觸發價切入）';
    if (needWaitPullback) {
      actionTag = 'WAIT_PULLBACK';
      actionText = 'WAIT_PULLBACK（乖離/漲幅偏大，等回測紅K中值或 VWAP）';
    }

    let triggerPrice = close;
    let structLow = low10;
    if (track === 'N_PULLBACK') {
      triggerPrice = round2(high * 1.002);
      structLow = low10;
    } else if (track === 'BREAKOUT_10D') {
      const redMid = (open + close) / 2;
      triggerPrice = round2(needWaitPullback ? redMid : close);
      structLow = low;
    } else if (track === 'STEADY_CLIMB') {
      triggerPrice = round2(needWaitPullback ? ma5 : close);
      structLow = Math.min(low10, ma20);
    } else {
      triggerPrice = round2(close);
      structLow = low10;
    }

    const stopInfo = calcBreathingStopLoss(triggerPrice, structLow, atr14);
    const riskDist = Math.max(0.01, triggerPrice - stopInfo.stopLoss);

    let rrRatio = 0;
    let isBlueSky = false;
    if (resistance === null || resistance <= triggerPrice) {
      isBlueSky = resistance === null;
      rrRatio = isBlueSky ? round2((3.0 * atr14) / riskDist) : 0;
    } else {
      rrRatio = round2((resistance - triggerPrice) / riskDist);
    }

    const sizing = calcPositionSize(capital, regime.riskPerTrade, triggerPrice, stopInfo.stopLoss, 0.25);

    // 4. 第三關：100 分平衡量化評分卡 (25 / 25 / 25 / 25)
    const notes = [];

    // (1) 趨勢與均線健康度 (25)
    const sMaOrder = ma5 > ma10 && ma10 > ma20 && ma20 > ma60 ? 10 : ma5 > ma10 && ma10 > ma20 ? 7 : 4;
    const sSlope = ma20Slope5 > 0.002 ? 10 : ma20Slope5 >= -0.001 ? 6 : 2;
    if (ma20Slope5 < -0.001) notes.push('月線扣抵尚未翻揚（留意均線反壓）');
    const sRs = excessRet20 > 0 && rsNearHigh20 ? 5 : excessRet20 > 0 ? 3 : 0;
    const dimTrend = sMaOrder + sSlope + sRs;

    // (2) 量價結構與 OBV (25)
    let sPurity = 6;
    if (track === 'N_PULLBACK') {
      sPurity = volMa20Ratio <= 0.65 && closePos >= 0.60 ? 10 : 6;
    } else if (track === 'BREAKOUT_10D') {
      sPurity = volMed5Ratio >= 1.4 && volMed5Ratio <= 2.6 ? 10 : 6;
    } else if (track === 'STEADY_CLIMB') {
      sPurity = volMed5Ratio >= 1.1 && volMed5Ratio <= 1.6 ? 10 : 6;
    }
    const sKbar = closePos >= 0.75 ? 5 : closePos >= 0.55 ? 3 : 1;
    const sObv = obvStatus === 'NEW_HIGH20' ? 10 : obvStatus === 'ABOVE_MA5' ? 6 : 1;
    if (obvStatus === 'DIVERGENCE') notes.push('OBV 量價背離警戒');
    const dimVolPrice = sPurity + sKbar + sObv;

    // (3) 籌碼純度與族群共振 (25)
    const trustFresh = trustBuyStreak >= 1 && trustBuyStreak <= 3 && trustNetBuy > 0;
    const coBuy = foreignNetBuy > 0 && trustNetBuy > 0;
    const sInst =
      coBuy || trustFresh ? 12 : instNetBuy > 0 || foreignNetBuy > 0 || trustNetBuy > 0 ? 8 : 2;
    const sClean =
      dayTradeRatio < 0.38 && marginChg <= 0.01
        ? 8
        : dayTradeRatio <= 0.50 && marginChg < 0.03
        ? 5
        : 2;
    const sSector = sectorStrongCount >= 3 ? 5 : sectorStrongCount === 2 ? 3 : 1;
    const dimChip = sInst + sClean + sSector;

    // (4) 位階安全與盈虧比 (25)
    const sBias20 = biasAtr >= 0 && biasAtr <= 1.1 ? 10 : biasAtr <= regime.biasSoftCap ? 6 : 2;
    const sMa60 = biasMa60Atr <= 4.5 ? 5 : biasMa60Atr <= 6.0 ? 2 : 0;
    if (biasMa60Atr > 6.0) notes.push('季線正乖離逾 6 ATR（末升段高檔魚尾警戒）');
    let sRR = 1;
    if (isBlueSky) {
      sRR = 9;
      notes.push('創60日高無套牢壓（Blue-Sky，以 3 ATR 估算理論空間）');
    } else if (rrRatio >= 2.0) {
      sRR = 10;
    } else if (rrRatio >= 1.4) {
      sRR = 5;
    } else {
      notes.push('上方壓力過近（RR=' + rrRatio + ' < 1.4）');
    }
    const dimPosRR = sBias20 + sMa60 + sRR;

    // (5) 事件與過熱扣分（上限 -15）
    let penalty = 0;
    if (eventVolDistortion) {
      penalty += 10;
      notes.push('MSCI/ETF 換股爆量日扣分 (-10)');
    }
    if (highNextdayBroker) {
      penalty += 8;
      notes.push('隔日沖分點集中警戒 (-8)');
    }
    if (volMed5Ratio > 3.5 && closePos < 0.55) {
      penalty += 6;
      notes.push('爆量 (>3.5x) 留長上影出貨風險 (-6)');
    }
    penalty = Math.min(15, penalty);

    const rawScore = Math.max(0, round2(dimTrend + dimVolPrice + dimChip + dimPosRR - penalty));
    const passed = rejectReasons.length === 0 && rawScore >= 60;
    const grade = passed ? scoreToGrade(rawScore) : 'DROP';

    return {
      passed: passed,
      grade: grade,
      score: rawScore,
      regime: regime,
      track: track,
      trackLabel: trackLabel,
      actionTag: passed ? actionTag : 'REJECT',
      actionText: passed ? actionText : '未通過硬門檻或評分未滿 60 分',
      rejectReasons: rejectReasons,
      metrics: {
        closePos: round2(closePos),
        biasAtr: round2(biasAtr),
        biasMa60Atr: round2(biasMa60Atr),
        distToHigh20Pct: round2(distToHigh20 * 100),
        triggerPrice: triggerPrice,
        stopLoss: stopInfo.stopLoss,
        stopDistAtr: stopInfo.stopDistAtr,
        stopDistPct: stopInfo.stopDistPct,
        breakevenTarget: round2(triggerPrice + 1.0 * atr14),
        trailingStopGap: round2(2.0 * atr14),
        maxAllowedGapUpPrice: round2(close * 1.035),
        rrRatio: rrRatio,
        isBlueSky: isBlueSky,
      },
      sizing: sizing,
      breakdown: {
        trendHealth: dimTrend,
        volumePriceObv: dimVolPrice,
        chipAndSector: dimChip,
        positionAndRR: dimPosRR,
        penalty: -penalty,
      },
      notes: notes,
    };
  }

  function parseCsvText(csvText) {
    const text = String(csvText || '').replace(/^\uFEFF/, '').trim();
    if (!text) return { headers: [], rows: [] };
    const records = [];
    let row = [];
    let field = '';
    let inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"' && text[i + 1] === '"') {
          field += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          field += ch;
        }
      } else {
        if (ch === '"') {
          inQuotes = true;
        } else if (ch === ',') {
          row.push(field.trim());
          field = '';
        } else if (ch === '\r' && text[i + 1] === '\n') {
          row.push(field.trim());
          records.push(row);
          row = [];
          field = '';
          i++;
        } else if (ch === '\n' || ch === '\r') {
          row.push(field.trim());
          records.push(row);
          row = [];
          field = '';
        } else {
          field += ch;
        }
      }
    }
    if (field.length > 0 || row.length > 0) {
      row.push(field.trim());
      records.push(row);
    }
    if (records.length === 0) return { headers: [], rows: [] };
    const headers = records[0];
    const rows = records
      .slice(1)
      .filter((r) => r.some((cell) => cell !== ''))
      .map((r) => {
        const obj = {};
        headers.forEach((h, idx) => {
          obj[h] = r[idx] !== undefined ? r[idx] : '';
        });
        return obj;
      });
    return { headers, rows };
  }

  const MainUptrendEngine = Object.freeze({
    REGIME_PRESETS,
    getMarketRegime,
    calcBreathingStopLoss,
    calcPositionSize,
    evaluateMainUptrend,
    parseCsvText,
  });

  /* --------------------------------------------------------------------------
   * Part 2: 網站盤後資料配接層（自動由 TAIEX.json + 個股日K + 籌碼算出所有欄位）
   * -------------------------------------------------------------------------- */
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
        amount: Number.isFinite(amount) && amount > 0 ? amount : close * (Number.isFinite(volume) && volume > 0 ? volume : 0),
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
      return Object.assign({}, REGIME_PRESETS.YELLOW, {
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

    // 網站靜態盤後檔未含外資期貨淨空單與大盤融資維持率，預設採中性非警戒值，讓加權指數均線結構主導紅／黃／綠燈
    const regimeObj = getMarketRegime({
      taiexClose,
      taiexMa20,
      taiexMa20Prev5,
      taiexMa60,
      foreignFuturesNetShort: Number.isFinite(opts.foreignFuturesNetShort) ? opts.foreignFuturesNetShort : 25000,
      marginMaintenanceRatio: Number.isFinite(opts.marginMaintenanceRatio) ? opts.marginMaintenanceRatio : 165.0,
    });

    return Object.assign({}, regimeObj, {
      taiexClose: round2(taiexClose),
      taiexMa20: round2(taiexMa20),
      taiexMa60: round2(taiexMa60),
      taiexRet20,
      taiexDate: bars[n - 1].date,
      taiexCloseByDate: new Map(bars.map((b) => [b.date, b.close])),
    });
  }

  function estimateOverheadHvn(bars, lookback = 60, bins = 24) {
    const recent = bars.slice(-Math.min(lookback, bars.length));
    if (recent.length < 15) return null;
    const lastClose = recent[recent.length - 1].close;
    const maxHigh = Math.max(...recent.map((b) => b.high));
    if (lastClose >= maxHigh * 0.995) return null; // Blue-Sky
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
    // 初篩放寬至單日成交值 >= 3,500 萬（避免昨日大成交、今日縮量回測的軌道 A 被誤殺；深掃仍嚴格驗 5 日均成交值 >= 1 億）
    if (!Number.isFinite(tv) || tv < 35_000_000) {
      return { pass: false, reason: '流動性不足（預篩低於 3,500 萬）' };
    }
    return { pass: true, reason: null };
  }

  function evaluateStockV21({
    quote,
    dailySeries,
    regimeInfo,
    chipEntry = null,
    sectorStrongCount = 1,
    capital = 1000000,
    dayTradeRatioPct = 30,
    marginChgPct = 0,
    eventVolDistortion = false,
    highNextdayBroker = false,
  }) {
    const code = String(quote?.code || quote?.stock || '').trim();
    const name = String(quote?.name || chipEntry?.n || code).trim();
    const market = String(quote?.market || chipEntry?.m || 'TWSE').toUpperCase() === 'TPEX' ? 'TPEx' : 'TWSE';
    const industry = String(quote?.industryName || quote?.industry || chipEntry?.ind || '').trim();

    const excl = isExcludedTicker(quote);
    if (excl.excluded) {
      return { eligible: false, rejectReason: excl.reason, code, name, market, industry };
    }

    const bars = normalizeBars(dailySeries);
    if (bars.length < 60) {
      return { eligible: false, rejectReason: 'K線資料不足60日', code, name, market, industry };
    }

    const n = bars.length;
    const last = bars[n - 1];
    const prev = bars[n - 2];
    const closes = bars.map((b) => b.close);
    const highs = bars.map((b) => b.high);
    const lows = bars.map((b) => b.low);
    const vols = bars.map((b) => b.volume);

    const pctChgPct = prev.close > 0 ? ((last.close - prev.close) / prev.close) * 100 : 0;
    const barRange = last.high - last.low;
    const closePos = barRange > 0 ? (last.close - last.low) / barRange : 0.5;
    const isLimitUpLocked = pctChgPct >= 9.5 && closePos >= 0.99;

    const ma5 = mean(closes.slice(n - 5, n));
    const ma10 = mean(closes.slice(n - 10, n));
    const ma20 = mean(closes.slice(n - 20, n));
    const ma60 = mean(closes.slice(n - 60, n));
    const ma20Prev5 = mean(closes.slice(n - 25, n - 5));
    const ma20Slope5Pct = ma20Prev5 > 0 ? ((ma20 - ma20Prev5) / ma20Prev5) * 100 : 0;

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

    // 5日均成交值（百萬元）
    const turnoverMa5Million = mean(bars.slice(n - 5, n).map((b) => b.amount)) / 1e6;

    // 量比：5日中位數 & 20日均量
    const prev5Vols = vols.slice(n - 6, n - 1).filter((v) => v > 0);
    const prev20Vols = vols.slice(n - 21, n - 1).filter((v) => v > 0);
    const volMed5 = prev5Vols.length ? median(prev5Vols) : last.volume;
    const volMa20 = prev20Vols.length ? mean(prev20Vols) : last.volume;
    const volMed5Ratio = volMed5 > 0 ? last.volume / volMed5 : 1;
    const volMa20Ratio = volMa20 > 0 ? last.volume / volMa20 : 1;

    const prevHigh10 = Math.max(...highs.slice(n - 11, n - 1));
    const high20 = Math.max(...highs.slice(n - 20, n));
    const low10 = Math.min(...lows.slice(n - 10, n));

    // 20日超額報酬 & RS 線近20日高
    const stockRet20 = closes[n - 21] > 0 ? (last.close - closes[n - 21]) / closes[n - 21] : 0;
    const taiexRet20 = Number(regimeInfo?.taiexRet20 || 0);
    const excessRet20Pct = (stockRet20 - taiexRet20) * 100;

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

    // 法人籌碼與投信連買天數
    const foreignNetBuy = Number(chipEntry?.f1 || 0);
    const trustNetBuy = Number(chipEntry?.t1 || 0);
    const instNetBuy = Number(chipEntry?.tot1 ?? foreignNetBuy + trustNetBuy + Number(chipEntry?.d1 || 0));
    const trustBuyStreak = Array.isArray(chipEntry?.st)
      ? Math.max(0, Number(chipEntry.st[1] || 0))
      : trustNetBuy > 0
      ? 1
      : 0;

    const resistance = estimateOverheadHvn(bars, 60, 24);

    const evalRes = evaluateMainUptrend({
      regime: regimeInfo?.regime || 'YELLOW',
      capital,
      open: last.open,
      high: last.high,
      low: last.low,
      close: last.close,
      pctChgPct,
      ma5,
      ma10,
      ma20,
      ma60,
      ma20Slope5Pct,
      atr14,
      turnoverMa5Million,
      volMed5Ratio,
      volMa20Ratio,
      prevHigh10,
      high20,
      low10,
      excessRet20Pct,
      rsNearHigh20,
      obvStatus,
      foreignNetBuy,
      trustNetBuy,
      instNetBuy,
      trustBuyStreak,
      dayTradeRatioPct,
      marginChgPct,
      sectorStrongCount,
      resistance,
      isDisposition: Boolean(quote?.disposition),
      isFullCash: Boolean(quote?.fullDelivery || quote?.isFullCash),
      isLimitUpLocked,
      eventVolDistortion,
      highNextdayBroker,
    });

    if (!evalRes.passed) {
      return {
        eligible: false,
        rejectReason: evalRes.rejectReasons[0] || '總分未滿60分(DROP)',
        rejectReasons: evalRes.rejectReasons,
        code,
        name,
        market,
        industry,
        score: evalRes.score,
      };
    }

    const lots = Math.round(last.volume / 1000);
    const ma20BiasPct = ma20 > 0 ? round2(((last.close - ma20) / ma20) * 100) : 0;

    const summaryParts = [
      evalRes.trackLabel,
      `觸發 ${evalRes.metrics.triggerPrice} / 停損 ${evalRes.metrics.stopLoss}（${evalRes.metrics.stopDistAtr} ATR / -${evalRes.metrics.stopDistPct}%）`,
      evalRes.metrics.isBlueSky
        ? `Blue-Sky（3 ATR 理論 RR ${evalRes.metrics.rrRatio}x）`
        : `上方壓力 ${resistance}（RR ${evalRes.metrics.rrRatio}x）`,
      `5日均成交 ${round2(turnoverMa5Million / 100)} 億｜量比 ${round2(volMed5Ratio)}x`,
      ...evalRes.notes,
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
      pct: round2(pctChgPct),
      lots,
      turnoverMa5Yi: round2(turnoverMa5Million / 100),
      turnoverMa5Million: round2(turnoverMa5Million),
      volMed5Ratio: round2(volMed5Ratio),
      volMa20Ratio: round2(volMa20Ratio),
      ma5: round2(ma5),
      ma10: round2(ma10),
      ma20: round2(ma20),
      ma60: round2(ma60),
      ma20BiasPct,
      atr14: round2(atr14),
      excessRet20Pct: round2(excessRet20Pct),
      obvStatus,
      foreignNetBuy,
      trustNetBuy,
      instNetBuy,
      trustBuyStreak,
      sectorStrongCount,
      resistance,
      grade: evalRes.grade,
      score: evalRes.score,
      totalScore: evalRes.score,
      track: evalRes.track,
      trackLabel: evalRes.trackLabel,
      actionTag: evalRes.actionTag,
      actionText: evalRes.actionText,
      metrics: evalRes.metrics,
      sizing: evalRes.sizing,
      breakdown: evalRes.breakdown,
      notes: evalRes.notes,
      summary: summaryParts.join('｜'),
    };
  }

  function rankMainUptrendV21(candidates, topLimit = 8) {
    const valid = (Array.isArray(candidates) ? candidates : []).filter((c) => c && c.eligible);
    valid.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if ((b.metrics?.rrRatio ?? 0) !== (a.metrics?.rrRatio ?? 0)) {
        return (b.metrics?.rrRatio ?? 0) - (a.metrics?.rrRatio ?? 0);
      }
      if ((b.turnoverMa5Million ?? 0) !== (a.turnoverMa5Million ?? 0)) {
        return (b.turnoverMa5Million ?? 0) - (a.turnoverMa5Million ?? 0);
      }
      return String(a.code).localeCompare(String(b.code));
    });
    return { all: valid, top: valid.slice(0, topLimit) };
  }

  function renderMainUptrendInfographicCanvas(report) {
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

    // Kachi-iro background
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#0F1329');
    bg.addColorStop(1, '#171C3A');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Top Gold Bar
    const bar = ctx.createLinearGradient(M, 0, W - M, 0);
    bar.addColorStop(0, '#C9A23F');
    bar.addColorStop(0.5, '#F6E2A1');
    bar.addColorStop(1, '#C9A23F');
    ctx.fillStyle = bar;
    ctx.fillRect(M, 36, W - M * 2, 6);

    ctx.fillStyle = '#F6E2A1';
    ctx.font = '700 24px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText('齊天大聖 QUANT Terminal V9.6｜平衡版主升段量化戰報', M, 84);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '800 50px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText(`🚀 主升段 v2.1｜Top ${items.length} 精選`, M, 152);

    const regimeText = report?.regime?.label ? `｜大盤 ${report.regime.label}` : '';
    ctx.fillStyle = '#DCE0EA';
    ctx.font = '600 25px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText(
      `行情基準 ${report?.tradeDate || '—'}${regimeText}｜入選 ${report?.totalQualified ?? items.length} 檔（全市場核對 ${report?.totalUniverse ?? '—'} 檔）`,
      M,
      202
    );

    // Criteria strip
    roundRect(M, 230, W - M * 2, 118, 18);
    ctx.fillStyle = 'rgba(24, 29, 59, 0.96)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(201, 162, 63, 0.42)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 23px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText('三軌分流：軌道A N字縮量回測｜軌道B 換手帶量過10日高｜軌道C 沿均線溫和盤堅（5日均成交 ≥ 1億）', M + 26, 276);
    ctx.fillStyle = '#DCE0EA';
    ctx.font = '500 21px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText('100分平衡評分：趨勢健康 25｜量價OBV 25｜籌碼族群 25｜位階RR 25｜過熱扣分上限 -15｜呼吸帶停損 1.0~1.8 ATR', M + 26, 320);

    let y = headerH;
    if (!items.length) {
      roundRect(M, y, W - M * 2, 160, 20);
      ctx.fillStyle = 'rgba(24, 29, 59, 0.94)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(201, 162, 63, 0.36)';
      ctx.stroke();
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 32px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
      ctx.fillText('本交易日無符合主升段 v2.1 平衡版條件之標的', M + 32, y + 92);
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

        // Color-coded action pill right next to stock name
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
          `${item.market === 'TPEx' ? '上櫃' : '上市'}${item.industry ? `・${item.industry}` : ''}｜${item.trackLabel}｜${actionLabel}`,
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
          `觸發 ${item.metrics.triggerPrice}｜停損 ${item.metrics.stopLoss}（-${item.metrics.stopDistPct}%）｜RR ${item.metrics.rrRatio}x｜建議 ${item.sizing.lots} 張`,
          M + 380,
          y + 148
        );

        ctx.fillStyle = '#E8ECF5';
        ctx.font = '600 21px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
        const b = item.breakdown;
        ctx.fillText(
          `趨勢 ${b.trendHealth}/25・量價 ${b.volumePriceObv}/25・籌碼 ${b.chipAndSector}/25・位階RR ${b.positionAndRR}/25・扣分 ${b.penalty}｜5日均成交 ${item.turnoverMa5Yi} 億｜MA20 乖離 ${item.metrics.biasAtr} ATR`,
          M + 36,
          y + 194,
          W - M * 2 - 64
        );

        y += cardH + 22;
      });
    }

    ctx.fillStyle = '#F6E2A1';
    ctx.font = '700 23px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText('⚠️ 盤後量化研究參考｜以百萬資金基準試算 ATR 以損定倉，開盤跳空逾 +3.5% 請勿追高。', M, H - 102);

    ctx.fillStyle = '#DCE0EA';
    ctx.font = '500 21px "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    ctx.fillText('資料口徑：交易所未還原官方收盤價與三大法人盤後資料；僅供研究參考，不構成投資建議。', M, H - 56);

    return canvas;
  }

  return Object.freeze({
    SCHEMA,
    MainUptrendEngine,
    REGIME_PRESETS,
    getMarketRegime,
    calcBreathingStopLoss,
    calcPositionSize,
    evaluateMainUptrend,
    parseCsvText,
    detectRegimeFromTaiex,
    checkPreFilterV21,
    evaluateStockV21,
    rankMainUptrendV21,
    renderMainUptrendInfographicCanvas,
  });
});
