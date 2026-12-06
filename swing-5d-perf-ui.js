/* ============================================================================
 * 齊天大聖 QUANT Terminal｜獨立分頁「🏆 5日績效」波段四策略歷史回測與命中率
 * ----------------------------------------------------------------------------
 * 獨立掛載於 #swingPerfApp（工作區 filters / swingperf），嚴格排除當沖多／空：
 *   - 頂部 5 張策略切換卡：🏆 四策略綜合 ｜ 🚀 主升段 ｜ 🔥 強勢飆股 ｜ 📊 MACD+ ｜ 🤖 AI篩選
 *   - 命中標準：5 日內最高漲幅至少 ≥ +5% 才算命中
 *   - 每日自動聯動：
 *       1. 每日 20:00 GitHub Actions (build-postclose-hub.cjs) 自動重建 swing-5d-perf.json 並部署
 *       2. 瀏覽器端自動與 postclose-hub.json、latest.json（「📡 擷取盤後」最新行情）與四策略
 *          即時掃描事件 (shitou:strategy-scan-updated / ShitouScanCacheV1) 同步重算
 * ============================================================================ */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ShitouSwing5dPerfUI = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const doc = root.document || null;
  const DATA_URL = './data/market/swing-5d-perf.json';
  const HIT_THRESHOLD_PCT = 5.0;

  const STRATEGIES = [
    { key: 'momentum', workspaceKey: 'momentum', cacheKey: 'momentum_v21', label: '🚀 主升段', shortLabel: '主升段' },
    { key: 'strong', workspaceKey: 'strong', cacheKey: 'strong_v21', label: '🔥 強勢飆股', shortLabel: '強勢飆股' },
    { key: 'macdPlus', workspaceKey: 'macdplus', cacheKey: 'macdplus_v2', label: '📊 MACD+', shortLabel: 'MACD+' },
    { key: 'aiScreener', workspaceKey: 'aiscreener', cacheKey: 'aiscreener', label: '🤖 AI篩選', shortLabel: 'AI篩選' },
  ];
  const CACHE_TO_STRAT = Object.fromEntries(STRATEGIES.map((s) => [s.cacheKey, s.key]));

  const uiState = {
    rawData: null,
    data: null,
    loading: false,
    error: null,
    activeStrategy: 'all', // 'all' | 'momentum' | 'strong' | 'macdPlus' | 'aiScreener'
    windowDays: 15, // 15 | 30
    selectedDate: 'EVALUATED', // 'EVALUATED' | 'ALL' | 'YYYY-MM-DD'
    expanded: false,
    scanUpdates: {}, // { momentum?: { dateIso, picks }, ... }
    liveSyncedNote: '',
  };

  function esc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function round2(v) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
  }

  function toIsoDate(raw) {
    const s = String(raw || '').trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    const digits = s.replace(/\D/g, '');
    if (digits.length >= 8) return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
    return '';
  }

  function fmtPct(v, showPlus = true) {
    if (v === null || v === undefined || v === '') return '—';
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const prefix = showPlus && n > 0 ? '+' : '';
    return `${prefix}${n.toFixed(2)}%`;
  }

  function fmtRate(v) {
    if (v === null || v === undefined || v === '') return '—';
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return `${n.toFixed(1)}%`;
  }

  function fmtPrice(v) {
    if (v === null || v === undefined || v === '') return '—';
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return '—';
    return n >= 100 ? n.toFixed(1) : n.toFixed(2);
  }

  function pctClass(v) {
    if (v === null || v === undefined || v === '') return 's5d-flat';
    const n = Number(v);
    if (!Number.isFinite(n) || n === 0) return 's5d-flat';
    return n > 0 ? 's5d-up' : 's5d-down';
  }

  function shortDate(iso) {
    const s = String(iso || '');
    return s.length >= 10 ? s.slice(5, 10).replace('-', '/') : s;
  }

  function isPeak5Hit(pick) {
    if (!pick) return false;
    if (pick.hitPeak5 === true) return true;
    if (pick.maxGain5dPct === null || pick.maxGain5dPct === undefined || pick.maxGain5dPct === '') return false;
    const n = Number(pick.maxGain5dPct);
    return Number.isFinite(n) && n >= HIT_THRESHOLD_PCT;
  }

  function summarizePicks(picks) {
    const list = Array.isArray(picks) ? picks : [];
    const settled = list.filter((p) => p && p.settled && p.close5dPct !== null && p.close5dPct !== undefined && Number.isFinite(Number(p.close5dPct)));
    const tracking = list.filter(
      (p) => p && !p.settled && Number(p.daysTracked) > 0 && p.close5dPct !== null && p.close5dPct !== undefined && Number.isFinite(Number(p.close5dPct))
    );
    const pending = list.filter((p) => p && Number(p.daysTracked) === 0);

    const calc = (arr) => {
      const n = arr.length;
      if (!n) {
        return {
          count: 0,
          closeWins: 0,
          peak5Hits: 0,
          closeWinRate: null,
          peak5HitRate: null,
          avgClose5dPct: null,
          avgMaxGain5dPct: null,
          avgMaxLoss5dPct: null,
          bestPick: null,
        };
      }
      let closeWins = 0;
      let peak5Hits = 0;
      let sumClose = 0;
      let sumPeak = 0;
      let sumLoss = 0;
      let best = null;
      for (const p of arr) {
        if (p.hitClose) closeWins += 1;
        if (isPeak5Hit(p)) peak5Hits += 1;
        sumClose += Number(p.close5dPct) || 0;
        sumPeak += Number(p.maxGain5dPct) || 0;
        sumLoss += Number(p.maxLoss5dPct) || 0;
        if (!best || (Number(p.maxGain5dPct) || -999) > (Number(best.maxGain5dPct) || -999)) best = p;
      }
      return {
        count: n,
        closeWins,
        peak5Hits,
        closeWinRate: round2((closeWins / n) * 100),
        peak5HitRate: round2((peak5Hits / n) * 100),
        avgClose5dPct: round2(sumClose / n),
        avgMaxGain5dPct: round2(sumPeak / n),
        avgMaxLoss5dPct: round2(sumLoss / n),
        bestPick: best,
      };
    };

    const sStats = calc(settled);
    const tStats = calc(tracking);
    const useFallbackTracking = settled.length === 0 && tracking.length > 0;
    const primary = useFallbackTracking ? tStats : sStats;

    return {
      settledCount: settled.length,
      trackingCount: tracking.length,
      pendingCount: pending.length,
      usingTrackingOnly: useFallbackTracking,
      ...primary,
      trackingSummary: tStats,
    };
  }

  function extractPicksFromScanPayload(scan, fallbackDateIso = '') {
    if (!scan || typeof scan !== 'object') return null;
    const dateIso =
      toIsoDate(scan.tradeDateIso || scan.tradeDate || scan.dataDate || scan.marketDate || scan.meta?.tradeDate || fallbackDateIso);
    const rawList = Array.isArray(scan.top)
      ? scan.top
      : Array.isArray(scan.candidates)
      ? scan.candidates.slice(0, 8)
      : Array.isArray(scan.items)
      ? scan.items.slice(0, 8)
      : [];
    const picks = rawList
      .map((item) => {
        const src = item?.quote || item?.report || item || {};
        const code = String(item?.code || item?.ticker || src?.code || '').trim();
        if (!/^\d{4,6}$/.test(code)) return null;
        const entryClose = round2(item?.close ?? item?.price ?? src?.close ?? src?.price);
        return {
          date: dateIso,
          code,
          name: String(item?.name || src?.name || code).trim(),
          market: String(item?.market || src?.market || 'TWSE').trim(),
          industry: String(item?.industry || item?.sector || src?.industry || src?.industryName || '').trim(),
          score: round2(item?.score ?? item?.totalScore ?? item?.final_score ?? null),
          grade: String(item?.grade || item?.tier || '').trim() || null,
          track: String(item?.track || item?.trackLabel || item?.patternLabel || '').trim() || null,
          entryClose,
          daysTracked: 0,
          settled: false,
          latestDate: null,
          latestClose: null,
          close5dPct: null,
          maxGain5dPct: null,
          maxLoss5dPct: null,
          bestDayOffset: null,
          hitClose: null,
          hitPeak5: null,
          hitPeakPos: null,
        };
      })
      .filter(Boolean);
    return { dateIso, picks };
  }

  /**
   * 每日自動聯動核心（純函式）：
   * 將靜態 swing-5d-perf.json 與最新的 latest.json（含「📡 擷取盤後」即時行情）、
   * postclose-hub.json 與四策略瀏覽器當日掃描結果自動合併重算：
   *   1. 若 latestDoc.tradeDateIso 新於 asOfDate：自動將所有未滿 5 日之選股推進 1 個交易日並重算漲跌幅與 >=5% 命中狀態
   *   2. 若 hubDoc 或 scanUpdates 產生新一日（或最新重掃）的四策略 Top 8：自動更新／新增該日選股 cohort
   */
  function reconcileLiveData(baseData, { latestDoc = null, hubDoc = null, scanUpdates = null } = {}) {
    if (!baseData || !baseData.strategies) return baseData;
    const cloned = JSON.parse(JSON.stringify(baseData));
    const horizon = Number(cloned.horizonDays) || 5;
    let asOfDate = toIsoDate(cloned.asOfDate);
    let syncedFromLive = false;

    const latestDateIso = toIsoDate(latestDoc?.tradeDateIso || latestDoc?.tradeDate || latestDoc?.asOf);
    const latestQuoteMap = new Map();
    if (latestDateIso && Array.isArray(latestDoc?.rows)) {
      for (const r of latestDoc.rows) {
        const c = String(r?.code || '').trim();
        if (c && Number(r?.close) > 0) latestQuoteMap.set(c, r);
      }
    }

    // Step A: Advance tracking/pending picks by 1 day when a newer trading day's OHLC arrives
    if (latestDateIso && (!asOfDate || latestDateIso > asOfDate) && latestQuoteMap.size > 0) {
      syncedFromLive = true;
      asOfDate = latestDateIso;
      cloned.asOfDate = latestDateIso;
      if (Array.isArray(cloned.evaluatedDates) && !cloned.evaluatedDates.includes(latestDateIso)) {
        cloned.evaluatedDates.unshift(latestDateIso);
      }

      for (const meta of STRATEGIES) {
        const strat = cloned.strategies[meta.key];
        if (!strat || !Array.isArray(strat.byDate)) continue;
        for (const cohort of strat.byDate) {
          if (!cohort || cohort.settled || !cohort.date || cohort.date >= latestDateIso) continue;
          let cohortMaxDays = Number(cohort.daysTracked) || 0;
          for (const p of cohort.picks || []) {
            if (!p || p.settled || !(Number(p.entryClose) > 0)) continue;
            if (p.latestDate && p.latestDate >= latestDateIso) continue;
            const q = latestQuoteMap.get(String(p.code));
            if (!q) continue;
            const close = Number(q.close);
            const high = Number(q.high) > 0 ? Number(q.high) : close;
            const low = Number(q.low) > 0 ? Number(q.low) : close;
            const entry = Number(p.entryClose);
            const nextDays = Math.min(horizon, (Number(p.daysTracked) || 0) + 1);
            const dayHighPct = round2(((high - entry) / entry) * 100);
            const dayLowPct = round2(((low - entry) / entry) * 100);
            const dayClosePct = round2(((close - entry) / entry) * 100);

            const prevMax = p.maxGain5dPct !== null && p.maxGain5dPct !== undefined ? Number(p.maxGain5dPct) : -Infinity;
            const prevMin = p.maxLoss5dPct !== null && p.maxLoss5dPct !== undefined ? Number(p.maxLoss5dPct) : Infinity;

            p.daysTracked = nextDays;
            p.settled = nextDays >= horizon;
            p.latestDate = latestDateIso;
            p.latestClose = round2(close);
            p.close5dPct = dayClosePct;
            if (dayHighPct >= prevMax) {
              p.maxGain5dPct = dayHighPct;
              p.bestDayOffset = nextDays;
            }
            p.maxLoss5dPct = dayLowPct <= prevMin ? dayLowPct : round2(prevMin);
            p.hitClose = p.close5dPct > 0;
            p.hitPeak5 = p.maxGain5dPct >= HIT_THRESHOLD_PCT;
            p.hitPeakPos = p.maxGain5dPct > 0;
            if (nextDays > cohortMaxDays) cohortMaxDays = nextDays;
          }
          cohort.daysTracked = cohortMaxDays;
          cohort.settled = cohortMaxDays >= horizon;
          const st = summarizePicks(cohort.picks || []);
          cohort.closeWinRate = st.closeWinRate;
          cohort.peak5HitRate = st.peak5HitRate;
          cohort.avgClose5dPct = st.avgClose5dPct;
          cohort.avgMaxGain5dPct = st.avgMaxGain5dPct;
          cohort.avgMaxLoss5dPct = st.avgMaxLoss5dPct;
        }
      }
    }

    // Step B: Upsert newest daily picks from postclose-hub.json and/or live browser strategy scans
    const hubDateIso = toIsoDate(hubDoc?.tradeDateIso || hubDoc?.tradeDate);
    for (const meta of STRATEGIES) {
      const strat = cloned.strategies[meta.key];
      if (!strat) continue;
      if (!Array.isArray(strat.byDate)) strat.byDate = [];

      const candidates = [];
      if (hubDateIso && hubDoc?.reports?.[meta.key]) {
        const ex = extractPicksFromScanPayload(hubDoc.reports[meta.key], hubDateIso);
        if (ex && ex.dateIso) candidates.push({ ...ex, source: 'live' });
      }
      const liveScan = scanUpdates?.[meta.key];
      if (liveScan && liveScan.dateIso && Array.isArray(liveScan.picks)) {
        candidates.push({ dateIso: liveScan.dateIso, picks: liveScan.picks, source: 'live_scan' });
      }

      for (const cand of candidates) {
        if (!cand.dateIso) continue;
        // Only upsert for today/newer date (or replace an un-tracked 0-day cohort on same date)
        if (asOfDate && cand.dateIso < asOfDate) continue;
        if (cand.dateIso > asOfDate) {
          asOfDate = cand.dateIso;
          cloned.asOfDate = cand.dateIso;
        }
        if (Array.isArray(cloned.evaluatedDates) && !cloned.evaluatedDates.includes(cand.dateIso)) {
          cloned.evaluatedDates.unshift(cand.dateIso);
        }
        const existingIdx = strat.byDate.findIndex((c) => c.date === cand.dateIso);
        if (existingIdx >= 0 && Number(strat.byDate[existingIdx].daysTracked) > 0) {
          // Never overwrite already forward-tracked days
          continue;
        }
        const cohortObj = {
          date: cand.dateIso,
          source: cand.source,
          daysTracked: 0,
          settled: false,
          pickCount: cand.picks.length,
          closeWinRate: null,
          peak5HitRate: null,
          avgClose5dPct: null,
          avgMaxGain5dPct: null,
          avgMaxLoss5dPct: null,
          picks: cand.picks.map((p) => ({ ...p, date: cand.dateIso })),
        };
        if (existingIdx >= 0) {
          const prevCodes = (strat.byDate[existingIdx].picks || []).map((x) => x.code).join(',');
          const nextCodes = cohortObj.picks.map((x) => x.code).join(',');
          if (prevCodes !== nextCodes) syncedFromLive = true;
          strat.byDate[existingIdx] = cohortObj;
        } else {
          strat.byDate.unshift(cohortObj);
          syncedFromLive = true;
        }
      }

      // Sort byDate newest first & refresh strategy summary
      strat.byDate.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
      strat.summary = summarizePicks(strat.byDate.flatMap((c) => c.picks || []));
    }

    if (Array.isArray(cloned.evaluatedDates)) {
      cloned.evaluatedDates = Array.from(new Set(cloned.evaluatedDates)).sort((a, b) => b.localeCompare(a));
    }
    const allPicks = STRATEGIES.flatMap((m) => (cloned.strategies[m.key]?.byDate || []).flatMap((c) => c.picks || []));
    cloned.overall = summarizePicks(allPicks);
    cloned.liveReconciled = syncedFromLive;
    return cloned;
  }

  function getWindowCohortsForStrategy(data, stratKey, windowDays) {
    const n = Number(windowDays) > 0 ? Number(windowDays) : 15;
    if (stratKey !== 'all') {
      const sObj = data?.strategies?.[stratKey];
      const meta = STRATEGIES.find((s) => s.key === stratKey);
      const all = Array.isArray(sObj?.byDate) ? sObj.byDate : [];
      return all.slice(0, n).map((c) => ({
        ...c,
        picks: (c.picks || []).map((p) => ({
          ...p,
          strategyKey: stratKey,
          strategyLabel: meta?.label || stratKey,
        })),
      }));
    }

    const dates = (Array.isArray(data?.evaluatedDates) ? data.evaluatedDates : []).slice(0, n);
    return dates.map((dateIso) => {
      const picks = [];
      let maxDays = 0;
      let anySettled = false;
      for (const meta of STRATEGIES) {
        const c = (data?.strategies?.[meta.key]?.byDate || []).find((x) => x.date === dateIso);
        if (!c) continue;
        if ((Number(c.daysTracked) || 0) > maxDays) maxDays = Number(c.daysTracked) || 0;
        if (c.settled) anySettled = true;
        for (const p of c.picks || []) {
          picks.push({
            ...p,
            strategyKey: meta.key,
            strategyLabel: meta.label,
          });
        }
      }
      const st = summarizePicks(picks);
      return {
        date: dateIso,
        daysTracked: maxDays,
        settled: anySettled || maxDays >= 5,
        pickCount: picks.length,
        peak5HitRate: st.peak5HitRate,
        closeWinRate: st.closeWinRate,
        picks,
      };
    });
  }

  function jumpToStock(code) {
    if (!doc) return;
    const c = String(code || '').trim();
    if (!c) return;
    const input = doc.getElementById('stockInput');
    if (input) input.value = c;
    if (root.ShitouWorkspaceV831?.select) {
      root.ShitouWorkspaceV831.select('stock');
    }
    const queryBtn = doc.getElementById('searchButton') || doc.getElementById('searchBtn');
    if (typeof root.searchStock === 'function') {
      root.searchStock(c);
    } else if (queryBtn) {
      queryBtn.click();
    }
  }

  function jumpToStrategyScanner(workspaceKey) {
    if (!workspaceKey) return;
    if (root.ShitouWorkspaceV831?.select) {
      root.ShitouWorkspaceV831.select('filters', workspaceKey);
    }
  }

  function renderStatusBadge(pick) {
    const d = Number(pick?.daysTracked) || 0;
    const isHit5 = isPeak5Hit(pick);
    if (d === 0) {
      return '<span class="s5d-pill s5d-pill-pending">🆕 今日選出</span>';
    }
    if (!pick.settled) {
      if (isHit5) {
        return `<span class="s5d-pill s5d-pill-track-hit">🎯 已命中≥5% (${d}/5日)</span>`;
      }
      return `<span class="s5d-pill s5d-pill-track">⏳ 追蹤中 (${d}/5日)</span>`;
    }
    if (isHit5 && pick.hitClose) {
      return '<span class="s5d-pill s5d-pill-gold">🎯 命中 (≥5%＋收紅)</span>';
    }
    if (isHit5) {
      return '<span class="s5d-pill s5d-pill-hit">🎯 命中 (5日內≥5%)</span>';
    }
    return '<span class="s5d-pill s5d-pill-miss">❌ 未命中 (&lt;5%)</span>';
  }

  function renderAppHtml(data) {
    const winDays = uiState.windowDays;
    const activeKey = uiState.activeStrategy;
    const activeMeta = STRATEGIES.find((s) => s.key === activeKey) || null;
    const activeLabel = activeMeta ? activeMeta.label : '🏆 四波段策略綜合';

    const switcherDefs = [
      { key: 'all', label: '🏆 四策略綜合', workspaceKey: null },
      ...STRATEGIES,
    ];
    const switcherHtml = switcherDefs
      .map((item) => {
        const itemCohorts = getWindowCohortsForStrategy(data, item.key, winDays);
        const itemStats = summarizePicks(itemCohorts.flatMap((c) => c.picks || []));
        const isCur = item.key === activeKey;
        const sampleLabel = itemStats.usingTrackingOnly
          ? `追蹤中 ${itemStats.trackingCount} 筆`
          : `結算 ${itemStats.settledCount} 筆`;
        return `
          <button type="button" class="s5d-cmp-chip${isCur ? ' active' : ''}" data-s5d-select-strat="${esc(item.key)}" aria-pressed="${isCur ? 'true' : 'false'}">
            <div class="s5d-cmp-head">
              <span class="s5d-cmp-name">${esc(item.label)}</span>
              <span class="s5d-cmp-sample">${esc(sampleLabel)}</span>
            </div>
            <div class="s5d-cmp-metrics">
              <span>≥5%命中 <strong class="${(itemStats.peak5HitRate ?? 0) >= 50 ? 's5d-up' : ''}">${fmtRate(itemStats.peak5HitRate)}</strong></span>
              <span>5日收紅 <strong class="${(itemStats.closeWinRate ?? 0) >= 50 ? 's5d-up' : ''}">${fmtRate(itemStats.closeWinRate)}</strong></span>
              <span>均創高 <strong class="${pctClass(itemStats.avgMaxGain5dPct)}">${fmtPct(itemStats.avgMaxGain5dPct)}</strong></span>
            </div>
          </button>
        `;
      })
      .join('');

    const cohorts = getWindowCohortsForStrategy(data, activeKey, winDays);
    const windowPicks = cohorts.flatMap((c) => c.picks || []);
    const stats = summarizePicks(windowPicks);

    const nonEmptyCohorts = cohorts.filter((c) => Array.isArray(c.picks) && c.picks.length > 0);
    const evaluatedCount = windowPicks.filter((p) => Number(p?.daysTracked) > 0).length;
    let selectedDate = uiState.selectedDate || 'EVALUATED';
    if (
      selectedDate !== 'EVALUATED' &&
      selectedDate !== 'ALL' &&
      !nonEmptyCohorts.some((c) => c.date === selectedDate)
    ) {
      selectedDate = 'EVALUATED';
      uiState.selectedDate = 'EVALUATED';
    }

    const datePillsHtml = [
      `<button type="button" class="s5d-date-pill${selectedDate === 'EVALUATED' ? ' active' : ''}" data-s5d-date="EVALUATED">已追蹤＆滿5日 (${evaluatedCount})</button>`,
      `<button type="button" class="s5d-date-pill${selectedDate === 'ALL' ? ' active' : ''}" data-s5d-date="ALL">全部含今日 (${windowPicks.length})</button>`,
      ...nonEmptyCohorts.map((c) => {
        const tag = c.daysTracked === 0 ? '今日' : c.settled ? '滿5日' : `${c.daysTracked}/5日`;
        const hitStr = c.settled && Number.isFinite(c.peak5HitRate) ? ` · ${Math.round(c.peak5HitRate)}%` : '';
        return `<button type="button" class="s5d-date-pill${selectedDate === c.date ? ' active' : ''}" data-s5d-date="${esc(c.date)}">${esc(shortDate(c.date))} (${c.picks.length}檔·${tag}${hitStr})</button>`;
      }),
    ].join('');

    const visibleCohorts =
      selectedDate === 'EVALUATED'
        ? nonEmptyCohorts.filter((c) => Number(c.daysTracked) > 0)
        : selectedDate === 'ALL'
        ? nonEmptyCohorts
        : nonEmptyCohorts.filter((c) => c.date === selectedDate);
    const allRows = visibleCohorts.flatMap((c) => c.picks || []);

    const isExpanded = Boolean(uiState.expanded) || (selectedDate !== 'ALL' && selectedDate !== 'EVALUATED');
    const maxInitial = 25;
    const displayedRows = isExpanded ? allRows : allRows.slice(0, maxInitial);
    const remainingCount = Math.max(0, allRows.length - displayedRows.length);
    const showStratCol = activeKey === 'all';

    const rowsHtml = displayedRows.length
      ? displayedRows
          .map((p) => {
            const daySub =
              p.daysTracked === 0
                ? '待追蹤 (0/5日)'
                : p.settled
                ? `滿 5 日（至 ${shortDate(p.latestDate)}）`
                : `追蹤中 ${p.daysTracked}/5日（至 ${shortDate(p.latestDate)}）`;
            const bestSub = p.bestDayOffset ? `第 ${p.bestDayOffset} 日創高` : '—';
            const closeSub = p.latestClose ? `收 ${fmtPrice(p.latestClose)}` : '尚未開出';
            const gradeBadge = p.grade ? `<span class="s5d-grade">${esc(p.grade)}級</span>` : '';
            const indText = p.industry ? `<span>${esc(p.industry)}</span>` : '';
            const stratCell = showStratCol
              ? `<td class="s5d-td-strat"><button type="button" class="s5d-strat-tag" data-s5d-select-strat="${esc(p.strategyKey)}">${esc(p.strategyLabel)}</button></td>`
              : '';
            return `
              <tr>
                <td class="s5d-td-date">
                  <div class="s5d-date-main">${esc(p.date)}</div>
                  <div class="s5d-sub">${esc(daySub)}</div>
                </td>
                ${stratCell}
                <td class="s5d-td-stock">
                  <button type="button" class="s5d-stock-btn" data-s5d-stock="${esc(p.code)}">
                    <span class="s5d-stock-title">${esc(p.code)} ${esc(p.name)} ${gradeBadge}</span>
                    <span class="s5d-stock-sub">${esc(p.market || 'TWSE')}${indText ? ' · ' + indText : ''}</span>
                  </button>
                </td>
                <td class="s5d-td-num">${fmtPrice(p.entryClose)}</td>
                <td class="s5d-td-num">
                  <div class="s5d-val ${pctClass(p.maxGain5dPct)}">${fmtPct(p.maxGain5dPct)}</div>
                  <div class="s5d-sub">${esc(bestSub)}</div>
                </td>
                <td class="s5d-td-num">
                  <div class="s5d-val ${pctClass(p.close5dPct)}">${fmtPct(p.close5dPct)}</div>
                  <div class="s5d-sub">${esc(closeSub)}</div>
                </td>
                <td class="s5d-td-num">
                  <div class="s5d-val ${pctClass(p.maxLoss5dPct)}">${fmtPct(p.maxLoss5dPct)}</div>
                </td>
                <td class="s5d-td-status">${renderStatusBadge(p)}</td>
              </tr>
            `;
          })
          .join('')
      : `<tr><td colspan="${showStratCol ? 8 : 7}" class="s5d-empty">此區間尚無選股紀錄（大盤防禦期空手觀望，可點右上角「近 30 交易日」或切換其他策略查看）</td></tr>`;

    const sampleScopeNote = stats.usingTrackingOnly
      ? `近 ${winDays} 日內已滿 5 日樣本 0 筆，暫以追蹤中 ${stats.trackingCount} 筆（1–4日）顯示`
      : `以近 ${winDays} 日內「已滿 5 日結算」${stats.settledCount} 筆統計（另有 ${stats.trackingCount} 筆 1–4 日追蹤中、${stats.pendingCount} 筆今日選出）`;

    const bestPickNote = stats.bestPick
      ? `代表股：${stats.bestPick.code} ${stats.bestPick.name} (${fmtPct(stats.bestPick.maxGain5dPct)})`
      : '尚無已結算代表股';

    const gotoBtnHtml = activeMeta
      ? `<button type="button" class="s5d-goto-btn" data-s5d-jump-ws="${esc(activeMeta.workspaceKey)}">前往 ${esc(activeMeta.label)} 今日選股 →</button>`
      : '';

    const syncBadge = data.liveReconciled
      ? '｜<strong class="s5d-sync-badge">🔄 已自動隨最新盤後策略同步</strong>'
      : '｜每日盤後隨策略自動更新';

    return `
      <section class="panel swing-5d-perf-card s5d-standalone-card" data-s5d-active="${esc(activeKey)}">
        <div class="s5d-head">
          <div class="s5d-head-left">
            <div class="s5d-title">🏆 每日選股 5 日內漲跌幅與命中率｜${esc(activeLabel)}</div>
            <div class="s5d-meta">
              資料截至 <strong>${esc(data.asOfDate)}</strong>${syncBadge}｜${esc(sampleScopeNote)}
            </div>
          </div>
          <div class="s5d-head-actions">
            ${gotoBtnHtml}
            <div class="s5d-win-tabs" role="group" aria-label="追蹤天數區間">
              <button type="button" class="s5d-win-btn${winDays === 15 ? ' active' : ''}" data-s5d-window="15">近 15 交易日</button>
              <button type="button" class="s5d-win-btn${winDays === 30 ? ' active' : ''}" data-s5d-window="30">近 30 交易日</button>
            </div>
          </div>
        </div>

        <div class="s5d-cmp-wrap">
          <div class="s5d-cmp-label">自由切換波段策略歷史回測（點選卡片立即切換該策略 5 日績效明細）</div>
          <div class="s5d-cmp-grid s5d-cmp-grid-5">${switcherHtml}</div>
        </div>

        <div class="s5d-kpi-grid">
          <div class="s5d-kpi-card s5d-kpi-accent">
            <div class="s5d-kpi-k">🎯 5日內漲≥5% 命中率</div>
            <div class="s5d-kpi-v ${(stats.peak5HitRate ?? 0) >= 50 ? 's5d-up' : ''}">${fmtRate(stats.peak5HitRate)}</div>
            <div class="s5d-kpi-s">${stats.peak5Hits} / ${stats.count} 筆 5 日內最高漲幅達 +5% 以上</div>
          </div>
          <div class="s5d-kpi-card">
            <div class="s5d-kpi-k">📈 5日收紅比例</div>
            <div class="s5d-kpi-v ${(stats.closeWinRate ?? 0) >= 50 ? 's5d-up' : ''}">${fmtRate(stats.closeWinRate)}</div>
            <div class="s5d-kpi-s">${stats.closeWins} / ${stats.count} 筆滿5日收盤高於選股日</div>
          </div>
          <div class="s5d-kpi-card">
            <div class="s5d-kpi-k">🔥 平均5日內最高漲幅</div>
            <div class="s5d-kpi-v ${pctClass(stats.avgMaxGain5dPct)}">${fmtPct(stats.avgMaxGain5dPct)}</div>
            <div class="s5d-kpi-s">${esc(bestPickNote)}</div>
          </div>
          <div class="s5d-kpi-card">
            <div class="s5d-kpi-k">📊 平均5日收盤漲跌幅</div>
            <div class="s5d-kpi-v ${pctClass(stats.avgClose5dPct)}">${fmtPct(stats.avgClose5dPct)}</div>
            <div class="s5d-kpi-s">平均 5 日最大回撤 ${fmtPct(stats.avgMaxLoss5dPct)}</div>
          </div>
        </div>

        <div class="s5d-filter-bar">
          <span class="s5d-filter-label">選股日明細：</span>
          <div class="s5d-date-pills">${datePillsHtml}</div>
        </div>

        <div class="s5d-table-wrap">
          <table class="s5d-table">
            <thead>
              <tr>
                <th>選股日</th>
                ${showStratCol ? '<th>波段策略</th>' : ''}
                <th>股票</th>
                <th>選股收盤</th>
                <th>5日內最高漲幅</th>
                <th>5日收盤漲跌幅</th>
                <th>5日最大回撤</th>
                <th>命中判定</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>

        ${
          remainingCount > 0
            ? `<div class="s5d-more-wrap"><button type="button" class="s5d-more-btn" data-s5d-expand="1">展開全部紀錄（還有 ${remainingCount} 筆）</button></div>`
            : allRows.length > maxInitial && (selectedDate === 'ALL' || selectedDate === 'EVALUATED')
            ? `<div class="s5d-more-wrap"><button type="button" class="s5d-more-btn" data-s5d-collapse="1">收合紀錄</button></div>`
            : ''
        }
        <div class="s5d-footnote">
          說明：以選股日收盤價為基準，追蹤後續 1～5 個交易日之實際盤後最高價（5日內最高漲幅）、第 5 日收盤價（5日收盤漲跌幅）與最低價（最大回撤）。命中標準：5 日內最高漲幅至少達 <strong>+5%</strong> 以上始計為命中；未滿 5 日之選股另列為追蹤中，不計入已結算命中率。每日盤後與即時重掃策略時皆會自動同步更新。
        </div>
      </section>
    `;
  }

  function bindHostEvents(host) {
    if (!host || host.dataset.s5dBound === '1') return;
    host.dataset.s5dBound = '1';
    host.addEventListener('click', (e) => {
      const stratBtn = e.target.closest('[data-s5d-select-strat]');
      if (stratBtn) {
        const nextKey = stratBtn.getAttribute('data-s5d-select-strat') || 'all';
        if (uiState.activeStrategy !== nextKey) {
          uiState.activeStrategy = nextKey;
          uiState.selectedDate = 'EVALUATED';
          uiState.expanded = false;
          render();
        }
        return;
      }
      const winBtn = e.target.closest('[data-s5d-window]');
      if (winBtn) {
        const w = Number(winBtn.getAttribute('data-s5d-window')) || 15;
        if (uiState.windowDays !== w) {
          uiState.windowDays = w;
          uiState.expanded = false;
          render();
        }
        return;
      }
      const dateBtn = e.target.closest('[data-s5d-date]');
      if (dateBtn) {
        uiState.selectedDate = dateBtn.getAttribute('data-s5d-date') || 'EVALUATED';
        render();
        return;
      }
      if (e.target.closest('[data-s5d-expand]')) {
        uiState.expanded = true;
        render();
        return;
      }
      if (e.target.closest('[data-s5d-collapse]')) {
        uiState.expanded = false;
        render();
        return;
      }
      const wsBtn = e.target.closest('[data-s5d-jump-ws]');
      if (wsBtn) {
        jumpToStrategyScanner(wsBtn.getAttribute('data-s5d-jump-ws'));
        return;
      }
      const stockBtn = e.target.closest('[data-s5d-stock]');
      if (stockBtn) {
        jumpToStock(stockBtn.getAttribute('data-s5d-stock'));
      }
    });
  }

  function render() {
    if (!doc) return;
    const host = doc.getElementById('swingPerfApp');
    if (!host) return;
    bindHostEvents(host);
    if (uiState.error) {
      host.innerHTML = `<section class="panel swing-5d-perf-card s5d-standalone-card"><div class="s5d-empty">⚠️ 無法載入波段 5 日績效追蹤資料（${esc(uiState.error)}）</div></section>`;
      return;
    }
    if (!uiState.data) {
      host.innerHTML = '<section class="panel swing-5d-perf-card s5d-standalone-card"><div class="s5d-empty">⏳ 載入波段四策略 5 日漲跌幅與命中率歷史回測中…</div></section>';
      return;
    }
    host.innerHTML = renderAppHtml(uiState.data);
  }

  async function readBrowserScanUpdates() {
    const out = { ...uiState.scanUpdates };
    const cache = root.ShitouScanCacheV1;
    if (!cache || typeof cache.load !== 'function') return out;
    await Promise.allSettled(
      STRATEGIES.map(async (meta) => {
        const hit = await cache.load(meta.cacheKey);
        if (!hit?.scan) return;
        const ex = extractPicksFromScanPayload(hit.scan, hit.dataDate || '');
        if (ex && ex.dateIso) {
          out[meta.key] = ex;
        }
      })
    );
    return out;
  }

  async function syncWithLiveData({ force = false } = {}) {
    if (uiState.loading) return;
    uiState.loading = true;
    uiState.error = null;
    if (!uiState.data) render();
    try {
      let base = uiState.rawData;
      if (!base || force) {
        const url = `${DATA_URL}?v=9.7.0${force ? `&t=${Date.now()}` : ''}`;
        const res = await fetch(url, { cache: 'no-cache' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (!json || !json.strategies) throw new Error('資料格式無效');
        base = json;
        uiState.rawData = json;
      }

      const hubApi = root.ShitouPostCloseHubV1;
      const [latestRes, hubRes, scanMap] = await Promise.all([
        hubApi?.getDataset ? hubApi.getDataset('data/market/latest.json', { force }).catch(() => null) : Promise.resolve(null),
        hubApi?.getDataset ? hubApi.getDataset('data/market/postclose-hub.json', { force }).catch(() => null) : Promise.resolve(null),
        readBrowserScanUpdates().catch(() => ({ ...uiState.scanUpdates })),
      ]);

      uiState.scanUpdates = scanMap || uiState.scanUpdates;
      uiState.data = reconcileLiveData(base, {
        latestDoc: latestRes,
        hubDoc: hubRes,
        scanUpdates: uiState.scanUpdates,
      });
    } catch (err) {
      uiState.error = String(err?.message || err || '未知錯誤');
    } finally {
      uiState.loading = false;
      render();
    }
  }

  function handleStrategyScanEvent(event) {
    const detail = event?.detail || {};
    const stratKey = CACHE_TO_STRAT[detail.strategy];
    if (!stratKey || !detail.scan) return;
    const ex = extractPicksFromScanPayload(detail.scan, detail.dataDate || '');
    if (!ex || !ex.dateIso) return;
    uiState.scanUpdates[stratKey] = ex;
    if (uiState.rawData) {
      syncWithLiveData({ force: false });
    }
  }

  function initBrowserListeners() {
    if (!doc) return;
    if (typeof root.addEventListener === 'function') {
      root.addEventListener('shitou:strategy-scan-updated', handleStrategyScanEvent);
    }
    if (doc.body && typeof root.MutationObserver === 'function') {
      new root.MutationObserver(() => {
        if (doc.body.dataset.workspaceV831 === 'filters' && doc.body.dataset.workspaceFilterV831 === 'swingperf') {
          syncWithLiveData({ force: false });
        }
      }).observe(doc.body, {
        attributes: true,
        attributeFilter: ['data-workspace-v831', 'data-workspace-filter-v831'],
      });
    }
    syncWithLiveData({ force: false });
  }

  if (doc) {
    if (doc.readyState === 'loading') {
      doc.addEventListener('DOMContentLoaded', initBrowserListeners, { once: true });
    } else {
      initBrowserListeners();
    }
  }

  return {
    loadAndRender: (force = false) => syncWithLiveData({ force }),
    syncWithLiveData,
    reconcileLiveData,
    extractPicksFromScanPayload,
    render,
    selectStrategy: (key) => {
      uiState.activeStrategy = key || 'all';
      uiState.selectedDate = 'EVALUATED';
      uiState.expanded = false;
      render();
    },
    getState: () => uiState,
    summarizePicks,
  };
});
