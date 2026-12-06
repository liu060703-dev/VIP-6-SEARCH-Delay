/* ============================================================================
 * 孫悟空STOCK V9.4｜每日20:00統一盤後資料源 & 強制最新刷新中樞 (postclose-shared-hub-v1.js)
 * ----------------------------------------------------------------------------
 * 職責：
 *   1. 全站單一盤後資料匯流層 (getDataset / loadHub)，統一供應大盤、籌碼、個股、ETF 與六大策略
 *   2. 每日晚上 20:00 台北時間排程統一擷取證交所／櫃買中心資料作為各模組共同來源
 *   3. 「📡 擷取盤後」強制使用最新資料並刷新靜態介面：
 *      - 即時連線證交所／櫃買中心取得最新大盤 (TAIEX)、全市場個股與三大法人籌碼
 *      - 自動覆蓋最新資料至 latest.json / TAIEX.json / sector-flow.json / stocks-latest.json / postclose-hub.json
 *      - 攔截靜態資料 fetch 並同步刷新大盤分析、情緒波動、法人籌碼、ETF持股、個股與六大策略介面
 * ============================================================================ */
(function (root) {
  'use strict';
  const doc = root.document;

  const MARKET_API_BASE = 'https://vip-6-market-api.liu060703.workers.dev';
  const OVERLAY_STORAGE_KEY = 'shitou_postclose_live_overlay_v94';
  const OVERLAY_PATHS = new Set([
    'data/market/latest.json',
    'data/index/TAIEX.json',
    'data/chips/sector-flow.json',
    'data/chips/stocks-latest.json',
    'data/market/postclose-hub.json',
  ]);
  const STRATEGY_CACHE_KEYS = [
    'momentum_v21',
    'daytrade_long_v2',
    'daytrade_short_v2',
    'strong_v21',
    'macdplus_v2',
    'aiscreener',
  ];

  const origFetch = typeof root.fetch === 'function' ? root.fetch.bind(root) : null;
  const datasetPromises = new Map();
  let hubPromise = null;
  let hubData = null;
  let liveOverlay = null;
  let toastTimer = null;
  let manualFetching = false;

  function loadPersistedOverlay() {
    try {
      const raw = root.sessionStorage?.getItem(OVERLAY_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed?.ok && parsed.tradeDateIso && Array.isArray(parsed.rows) && parsed.rows.length >= 500) {
        return parsed;
      }
    } catch {
      /* ignore storage errors */
    }
    return null;
  }

  function persistOverlay(payload) {
    try {
      if (!payload) {
        root.sessionStorage?.removeItem(OVERLAY_STORAGE_KEY);
        return;
      }
      root.sessionStorage?.setItem(OVERLAY_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      /* sessionStorage quota exceeded — keep in-memory overlay */
    }
  }

  function clearLiveOverlay() {
    liveOverlay = null;
    persistOverlay(null);
    clearAllCaches();
  }

  function isLocalHost() {
    try {
      return /^(localhost|127\.0\.0\.1)$/i.test(String(root.location?.hostname || ''));
    } catch {
      return false;
    }
  }

  function esc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtSignedYi(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const abs = Math.abs(n);
    const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
    return `${n > 0 ? '+' : ''}${n.toFixed(digits)}億`;
  }

  function fmtSignedLots(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const r = Math.round(n);
    return `${r > 0 ? '+' : ''}${r.toLocaleString('en-US')}張`;
  }

  function round2(v) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
  }

  function mergeLiveRowsIntoLatest(baseLatest, overlay) {
    if (!baseLatest || !Array.isArray(baseLatest.rows) || !overlay?.rows?.length) return baseLatest;
    const incomingDate = String(overlay.tradeDateIso || '');
    const baseDate = String(baseLatest.tradeDateIso || '');
    if (baseDate && incomingDate && incomingDate < baseDate) return baseLatest;

    const baseMap = new Map();
    for (const r of baseLatest.rows) {
      if (r?.code) baseMap.set(String(r.code), r);
    }
    const quoteDateCompact = String(overlay.tradeDate || incomingDate.replace(/-/g, '') || baseLatest.tradeDate || '');
    const mergedRows = overlay.rows.map((lr) => {
      const prev = baseMap.get(String(lr.code));
      const closePos =
        Number.isFinite(Number(lr.closePos))
          ? Number(lr.closePos)
          : lr.high > lr.low
          ? Math.round(((lr.close - lr.low) / (lr.high - lr.low)) * 10000) / 10000
          : 0.5;
      if (!prev) return { ...lr, quoteDate: lr.quoteDate || quoteDateCompact, closePos };
      return {
        ...prev,
        ...lr,
        quoteDate: lr.quoteDate || quoteDateCompact,
        closePos,
        industry: prev.industry || lr.industry || '',
        industryName: prev.industryName || prev.industry || lr.industryName || '',
        industryCode: prev.industryCode || lr.industryCode || '',
      };
    });
    return {
      ...baseLatest,
      tradeDate: overlay.tradeDate || baseLatest.tradeDate,
      tradeDateIso: incomingDate || baseLatest.tradeDateIso,
      asOf: incomingDate || baseLatest.asOf,
      liveManualFetchAt: overlay.fetchedAt,
      forcedLatest: true,
      rows: mergedRows,
    };
  }

  function mergeLiveTaiexIntoDoc(baseTaiex, overlay) {
    const tx = overlay?.taiex;
    if (!baseTaiex || !tx || !tx.date || !(Number(tx.close) > 0)) return baseTaiex;
    const baseDate = String(baseTaiex.closeDate || '');
    if (baseDate && tx.date < baseDate) return baseTaiex;

    const series = Array.isArray(baseTaiex.dailySeries) ? baseTaiex.dailySeries.map((b) => ({ ...b })) : [];
    const prevLast = series.length ? series[series.length - 1] : null;
    const newBar = {
      date: tx.date,
      open: Number(tx.open) || Number(tx.close),
      high: Number(tx.high) || Number(tx.close),
      low: Number(tx.low) || Number(tx.close),
      close: Number(tx.close),
      volume: Number(tx.volume) > 0 ? Math.round(Number(tx.volume)) : Number(prevLast?.volume) || 1,
      completed: true,
    };
    const existIdx = series.findIndex((b) => b?.date === tx.date);
    if (existIdx >= 0) series[existIdx] = { ...series[existIdx], ...newBar };
    else series.push(newBar);
    series.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

    const cal = baseTaiex.tradingCalendar ? { ...baseTaiex.tradingCalendar } : null;
    if (cal && Array.isArray(cal.dates) && !cal.dates.includes(tx.date)) {
      cal.dates = [...cal.dates, tx.date].sort();
    }

    return {
      ...baseTaiex,
      closeDate: tx.date,
      asOf: tx.date,
      close: Number(tx.close),
      change: tx.change ?? baseTaiex.change,
      pct: tx.pct ?? baseTaiex.pct,
      completed: true,
      liveManualFetchAt: overlay.fetchedAt,
      forcedLatest: true,
      tradingCalendar: cal || baseTaiex.tradingCalendar,
      dailySeries: series,
      dailySeriesMeta: {
        ...(baseTaiex.dailySeriesMeta || {}),
        lastDate: tx.date,
        count: series.length,
        onlyCompletedBars: true,
      },
    };
  }

  function mergeLiveChipsIntoStocksDoc(baseStocks, overlay) {
    if (!baseStocks || !overlay?.chipsByCode || !Object.keys(overlay.chipsByCode).length) return baseStocks;
    const incomingDate = String(overlay.tradeDateIso || '');
    const baseDate = String(baseStocks.tradeDate || '');
    if (baseDate && incomingDate && incomingDate < baseDate) return baseStocks;

    const priceMap = new Map();
    for (const r of Array.isArray(overlay.rows) ? overlay.rows : []) {
      if (r?.code && Number(r.close) > 0) priceMap.set(String(r.code), Number(r.close));
    }

    const nextStocks = { ...(baseStocks.stocks || {}) };
    const isNewerDay = Boolean(incomingDate && baseDate && incomingDate > baseDate);
    for (const [code, arr] of Object.entries(overlay.chipsByCode)) {
      if (!Array.isArray(arr) || arr.length < 4) continue;
      const cur = nextStocks[code];
      if (!cur) continue;
      const [f1, t1, d1, tot1] = arr.map((x) => Math.round(Number(x) || 0));
      const px = priceMap.get(code) || Number(cur.close) || 0;
      const toYi = (lots) => (px > 0 ? round2((lots * 1000 * px) / 1e8) : 0);
      const prevSeries = Array.isArray(cur.s) ? cur.s.slice() : [];
      const rowTuple = [incomingDate, f1, t1, d1, tot1];
      if (prevSeries.length && prevSeries[prevSeries.length - 1]?.[0] === incomingDate) {
        prevSeries[prevSeries.length - 1] = rowTuple;
      } else if (incomingDate) {
        prevSeries.push(rowTuple);
      }
      const trimmedSeries = prevSeries.slice(-20);
      nextStocks[code] = {
        ...cur,
        close: px || cur.close,
        f1,
        t1,
        d1,
        tot1,
        f1Yi: toYi(f1),
        t1Yi: toYi(t1),
        d1Yi: toYi(d1),
        tot1Yi: toYi(tot1),
        s: trimmedSeries,
        ...(isNewerDay ? { updatedByLiveFetch: incomingDate } : {}),
      };
    }

    return {
      ...baseStocks,
      tradeDate: incomingDate || baseStocks.tradeDate,
      liveManualFetchAt: overlay.fetchedAt,
      forcedLatest: true,
      stocks: nextStocks,
    };
  }

  function mergeLiveChipsIntoSectorDoc(baseSector, overlay) {
    if (!baseSector || !overlay?.ok) return baseSector;
    const incomingDate = String(overlay.tradeDateIso || '');
    const baseDate = String(baseSector.tradeDate || '');
    if (baseDate && incomingDate && incomingDate < baseDate) return baseSector;

    const mc = overlay.marketChips;
    const nextSummary = baseSector.marketSummary ? { ...baseSector.marketSummary } : {};
    if (mc && Number.isFinite(Number(mc.totalYi))) {
      nextSummary.latest = {
        ...(nextSummary.latest || {}),
        date: mc.date || incomingDate,
        foreignYi: mc.foreignYi,
        trustYi: mc.trustYi,
        dealerYi: mc.dealerYi,
        totalYi: mc.totalYi,
      };
      if (Array.isArray(nextSummary.daily)) {
        const daily = nextSummary.daily.slice();
        const entry = {
          date: mc.date || incomingDate,
          foreignYi: mc.foreignYi,
          trustYi: mc.trustYi,
          dealerYi: mc.dealerYi,
          totalYi: mc.totalYi,
        };
        const idx = daily.findIndex((x) => x?.date === entry.date);
        if (idx >= 0) daily[idx] = { ...daily[idx], ...entry };
        else daily.push(entry);
        nextSummary.daily = daily.slice(-20);
      }
    }

    return {
      ...baseSector,
      tradeDate: incomingDate || baseSector.tradeDate,
      liveManualFetchAt: overlay.fetchedAt,
      forcedLatest: true,
      marketSummary: nextSummary,
    };
  }

  function mergeLiveIntoHub(baseHub, overlay) {
    if (!baseHub || !overlay?.ok) return baseHub;
    const incomingDate = String(overlay.tradeDateIso || '');
    const baseDate = String(baseHub.tradeDateIso || '');
    if (baseDate && incomingDate && incomingDate < baseDate) return baseHub;

    const isNewerDay = Boolean(incomingDate && baseDate && incomingDate > baseDate);
    const nextByStock = {};
    if (baseHub.byStock) {
      for (const [k, v] of Object.entries(baseHub.byStock)) {
        nextByStock[k] = { ...v, chips: v.chips ? { ...v.chips } : v.chips };
      }
    }
    if (overlay.chipsByCode) {
      const priceMap = new Map();
      for (const r of Array.isArray(overlay.rows) ? overlay.rows : []) {
        if (r?.code && Number(r.close) > 0) priceMap.set(String(r.code), Number(r.close));
      }
      for (const [code, arr] of Object.entries(overlay.chipsByCode)) {
        if (!Array.isArray(arr) || arr.length < 4) continue;
        const rec = nextByStock[code];
        if (!rec) continue;
        const px = priceMap.get(code) || 0;
        rec.chips = {
          ...(rec.chips || {}),
          f1: arr[0],
          t1: arr[1],
          d1: arr[2],
          tot1: arr[3],
          ...(px > 0 ? { tot1Yi: round2((arr[3] * 1000 * px) / 1e8) } : {}),
        };
      }
    }

    return {
      ...baseHub,
      tradeDate: overlay.tradeDate || baseHub.tradeDate,
      tradeDateIso: incomingDate || baseHub.tradeDateIso,
      liveManualFetchAt: overlay.fetchedAt,
      forcedLatest: true,
      marketChips: overlay.marketChips || baseHub.marketChips,
      counts: {
        ...(baseHub.counts || {}),
        ...(overlay.counts?.total ? { universe: overlay.counts.total } : {}),
      },
      sources: {
        ...(baseHub.sources || {}),
        market: incomingDate || baseHub.sources?.market,
        ...(overlay.marketChips ? { chips: incomingDate } : {}),
        ...(overlay.taiex?.date ? { taiex: overlay.taiex.date } : {}),
      },
      // 若即時擷取到較新交易日，清除前一日預先算妥的舊策略清單，強制各策略模組改用最新盤後資料即時重算
      reports: isNewerDay ? {} : baseHub.reports,
      byStock: nextByStock,
    };
  }

  function applyOverlayToDataset(cleanPath, data, overlay = liveOverlay) {
    if (!overlay?.ok || !data) return data;
    if (cleanPath === 'data/market/latest.json') return mergeLiveRowsIntoLatest(data, overlay);
    if (cleanPath === 'data/index/TAIEX.json') return mergeLiveTaiexIntoDoc(data, overlay);
    if (cleanPath === 'data/chips/stocks-latest.json') return mergeLiveChipsIntoStocksDoc(data, overlay);
    if (cleanPath === 'data/chips/sector-flow.json') return mergeLiveChipsIntoSectorDoc(data, overlay);
    if (cleanPath === 'data/market/postclose-hub.json') return mergeLiveIntoHub(data, overlay);
    return data;
  }

  function getDataset(relPath, { force = false } = {}) {
    const clean = String(relPath || '').replace(/^\.\//, '');
    if (!force && datasetPromises.has(clean)) {
      return datasetPromises.get(clean);
    }
    const bust = force ? Date.now() : Math.floor(Date.now() / 60000);
    const fetcher = origFetch || root.fetch?.bind(root);
    const p = fetcher(`./${clean}?t=${bust}`, { cache: 'no-store' })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status} (${clean})`);
        return res.json();
      })
      .then((data) => applyOverlayToDataset(clean, data, liveOverlay))
      .catch((err) => {
        datasetPromises.delete(clean);
        throw err;
      });
    datasetPromises.set(clean, p);
    return p;
  }

  function matchOverlayPath(input) {
    try {
      const rawUrl = typeof input === 'string' ? input : input?.url || '';
      if (!rawUrl) return null;
      const base = root.location?.href || 'http://localhost/';
      const u = new URL(rawUrl, base);
      if (root.location?.origin && u.origin !== root.location.origin) return null;
      const pathname = u.pathname.replace(/^\/+/, '');
      for (const target of OVERLAY_PATHS) {
        if (pathname === target || pathname.endsWith(`/${target}`)) return target;
      }
    } catch {
      /* ignore non-URL */
    }
    return null;
  }

  function installFetchOverlayInterceptor() {
    if (!origFetch || root.fetch?.__pchubOverlayWrapped) return;
    const wrapped = function (input, init) {
      if (liveOverlay?.ok) {
        const matched = matchOverlayPath(input);
        if (matched) {
          return getDataset(matched).then(
            (merged) =>
              new Response(JSON.stringify(merged), {
                status: 200,
                headers: {
                  'Content-Type': 'application/json; charset=utf-8',
                  'X-Shitou-Forced-Latest': String(liveOverlay.tradeDateIso || '1'),
                },
              })
          );
        }
      }
      return origFetch(input, init);
    };
    wrapped.__pchubOverlayWrapped = true;
    root.fetch = wrapped;
  }

  function clearAllCaches() {
    datasetPromises.clear();
    hubPromise = null;
    hubData = null;
    const cache = root.ShitouScanCacheV1;
    if (cache && typeof cache.clear === 'function') {
      for (const k of STRATEGY_CACHE_KEYS) {
        try {
          cache.clear(k);
        } catch {
          /* ignore */
        }
      }
    }
  }

  function applyLivePostCloseOverlay(payload) {
    if (!payload || !payload.ok) return { applied: false, reason: 'invalid' };
    // Never roll back newer site hub data with an older upstream OpenAPI cache date
    const existingDate = String(hubData?.tradeDateIso || '');
    const incomingDate = String(payload.tradeDateIso || '');
    if (existingDate && incomingDate && incomingDate < existingDate) {
      return { applied: false, reason: 'older_than_hub', existingDate, incomingDate };
    }
    liveOverlay = { ...payload, forced: true };
    persistOverlay(liveOverlay);
    clearAllCaches();
    return {
      applied: true,
      existingDate,
      incomingDate,
      upgradedDate: Boolean(existingDate && incomingDate && incomingDate > existingDate),
    };
  }

  async function fetchJsonEndpoint(url, options = {}, timeoutMs = 20000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const fetcher = origFetch || root.fetch?.bind(root);
    try {
      const res = await fetcher(url, { cache: 'no-store', ...options, signal: ctrl.signal });
      const text = await res.text();
      let data = null;
      try {
        data = JSON.parse(text);
      } catch {
        data = { ok: false, error: text.slice(0, 200) };
      }
      return { ok: res.ok, status: res.status, data };
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchLiveTwsePostClose({ force = true } = {}) {
    const q = force ? '&force=1' : '';
    const candidates = isLocalHost()
      ? [`./__api/postclose-live-fetch?t=${Date.now()}${q}`, `${MARKET_API_BASE}/?market=POSTCLOSE_LIVE_FETCH${q}&t=${Date.now()}`]
      : [`${MARKET_API_BASE}/?market=POSTCLOSE_LIVE_FETCH${q}&t=${Date.now()}`];
    let lastErr = '無法連線至證交所盤後擷取服務';
    for (const u of candidates) {
      try {
        const res = await fetchJsonEndpoint(u, { method: 'POST' }, 25000);
        if (res.data && res.data.type === 'POSTCLOSE_LIVE_FETCH') {
          if (res.data.ok) {
            const overlayStatus = applyLivePostCloseOverlay(res.data);
            return { ...res.data, overlayStatus };
          }
          lastErr = (res.data.sourceErrors || []).join('；') || res.data.error || `HTTP ${res.status}`;
        } else if (res.data?.error) {
          lastErr = res.data.error;
        }
      } catch (e) {
        lastErr = e?.name === 'AbortError' ? '證交所連線逾時，請稍後再試' : String(e?.message || e);
      }
    }
    throw new Error(lastErr);
  }

  async function reloadAllSharedSnapshots() {
    clearAllCaches();
    const freshHub = await loadHub({ force: true });
    if (doc) {
      doc.querySelectorAll('.pchub-cross-strip').forEach((el) => el.remove());
      doc.querySelectorAll('#stockSharedResonanceV93').forEach((el) => el.remove());
      doc.querySelectorAll('[data-pchub-board-done]').forEach((el) => {
        delete el.dataset.pchubBoardDone;
        el.querySelectorAll('.pchub-mini-wrap').forEach((w) => w.remove());
      });
      scheduleEnhance();
    }
    return freshHub;
  }

  function rescanActivePanel({ force = false } = {}) {
    const st = root.ShitouWorkspaceV831?.getState?.();
    if (!st || st.tab !== 'filters') return false;
    const f = st.filter;
    if (f === 'momentum' && typeof root.runMomentumScanV3769 === 'function') {
      root.runMomentumScanV3769({ force });
      return true;
    }
    if (f === 'strong' && typeof root.runStrongStockScanV47 === 'function') {
      root.runStrongStockScanV47({ force });
      return true;
    }
    if (f === 'daytrade') {
      const isShort =
        root.ShitouDayTradeV2Ui?.getState?.()?.activeDir === 'short' ||
        doc?.querySelector('#dayTradeList [data-dir="short"]') !== null;
      if (isShort && typeof root.runDayTradeShortScanV2 === 'function') {
        root.runDayTradeShortScanV2({ force });
        return true;
      }
      if (typeof root.runDayTradeLongScanV2 === 'function') {
        root.runDayTradeLongScanV2({ force });
        return true;
      }
    }
    if (f === 'macdplus' && typeof root.runMacdPlusScanV1 === 'function') {
      root.runMacdPlusScanV1({ force });
      return true;
    }
    if (f === 'aiscreener' && typeof root.runAiScreenerScanV2 === 'function') {
      if (force && root.ShitouAiScreenerUiV2?.getState) {
        root.ShitouAiScreenerUiV2.getState().forceRescan = true;
      }
      root.runAiScreenerScanV2();
      return true;
    }
    return false;
  }

  /**
   * 強制以最新盤後資料全面刷新所有靜態介面（大盤、情緒、籌碼、ETF、個股、六大策略）
   */
  async function refreshAllStaticViews({ force = true } = {}) {
    const tasks = [];
    const refreshed = [];

    // 1. 重載共享中樞與清除舊版跨版塊徽章
    await reloadAllSharedSnapshots();
    refreshed.push('hub');

    // 2. 預熱最新覆蓋後的大盤／個股／籌碼資料集
    await Promise.allSettled([
      getDataset('data/market/latest.json', { force }),
      getDataset('data/index/TAIEX.json', { force }),
      getDataset('data/chips/sector-flow.json', { force }),
      getDataset('data/chips/stocks-latest.json', { force }),
    ]);

    // 2b. 立即刷新頂部「數據指標」五張大盤位階 KPI 卡（大盤位階／加權指數／交易量能／漲跌家數廣度／盤後操作定位）
    if (typeof root.ShitouUxEnhanceV1?.reloadRegimeBanner === 'function') {
      tasks.push(
        Promise.resolve()
          .then(() => root.ShitouUxEnhanceV1.reloadRegimeBanner({ force }))
          .then(() => refreshed.push('ux_kpi_bar'))
          .catch(() => {})
      );
    }

    // 3. 刷新「情緒波動」模組（不論當前是否在該分頁，背景先更新成最新大盤與廣度）
    if (typeof root.ShitouSentimentRiskUiV1?.loadLiveData === 'function') {
      tasks.push(
        Promise.resolve()
          .then(() => root.ShitouSentimentRiskUiV1.loadLiveData())
          .then(() => refreshed.push('sentiment'))
          .catch(() => {})
      );
    }

    // 4. 清除「法人籌碼」與「ETF 持股」快取，若正在該分頁則立即重繪
    if (typeof root.ShitouChipsUiV1?.reloadBoard === 'function') {
      tasks.push(
        Promise.resolve()
          .then(() => root.ShitouChipsUiV1.reloadBoard())
          .then(() => refreshed.push('chips'))
          .catch(() => {})
      );
    }
    if (typeof root.ShitouEtfHoldingsUiV1?.reloadBoard === 'function') {
      tasks.push(
        Promise.resolve()
          .then(() => root.ShitouEtfHoldingsUiV1.reloadBoard())
          .then(() => refreshed.push('etf'))
          .catch(() => {})
      );
    }

    // 4b. 同步刷新「🏆 5日績效」分頁（自動匯入最新盤後行情推進 5 日追蹤並對齊當日波段選股）
    if (typeof root.ShitouSwing5dPerfUI?.syncWithLiveData === 'function') {
      tasks.push(
        Promise.resolve()
          .then(() => root.ShitouSwing5dPerfUI.syncWithLiveData({ force }))
          .then(() => refreshed.push('swing5d_perf'))
          .catch(() => {})
      );
    }

    // 5. 刷新「大盤分析」模組（若已顯示或正在大盤分頁，強制以最新 TAIEX 重繪）
    const st = root.ShitouWorkspaceV831?.getState?.();
    const marketResult = doc?.getElementById('marketResult');
    if (
      typeof root.ShitouMarketReportRefresh?.refresh === 'function' &&
      (st?.tab === 'market' || (marketResult && marketResult.style.display !== 'none'))
    ) {
      tasks.push(
        Promise.resolve()
          .then(() => root.ShitouMarketReportRefresh.refresh())
          .then(() => refreshed.push('market'))
          .catch(() => {})
      );
    }

    // 6. 刷新「個股分析」分頁（盤後分析或證交所即時買賣）
    if (st?.tab === 'stock') {
      const subtab = doc?.body?.dataset?.stockSubtab || 'postclose';
      if (subtab === 'realtime' && typeof root.runStockRealtimeSignalV1 === 'function') {
        const curCode = root.ShitouRealtimeUiV1?.getState?.()?.code;
        if (curCode) {
          tasks.push(
            Promise.resolve()
              .then(() => root.runStockRealtimeSignalV1({ silentCode: curCode }))
              .then(() => refreshed.push('stock_realtime'))
              .catch(() => {})
          );
        }
      } else {
        const stockRes = doc?.getElementById('result');
        const stockInputVal = String(doc?.getElementById('stockInput')?.value || '').trim();
        if (stockRes && stockRes.style.display !== 'none' && stockInputVal && typeof root.analyzeStock === 'function') {
          tasks.push(
            Promise.resolve()
              .then(() => root.analyzeStock())
              .then(() => refreshed.push('stock_postclose'))
              .catch(() => {})
          );
        }
      }
    }

    // 7. 刷新當前開啟的六大策略面板（其餘未開啟的面板已清快取，切換時會自動以最新資料重算）
    if (rescanActivePanel({ force })) {
      refreshed.push(`strategy:${st?.filter || ''}`);
    }

    await Promise.allSettled(tasks);
    scheduleEnhance();
    return refreshed;
  }

  async function loadHub({ force = false } = {}) {
    if (!force && hubData) return hubData;
    if (!force && hubPromise) return hubPromise;
    hubPromise = getDataset('data/market/postclose-hub.json', { force })
      .then((data) => {
        if (data && data.schema === 'shitou-postclose-hub-v1') {
          hubData = data;
          return data;
        }
        return null;
      })
      .catch(() => null);
    return hubPromise;
  }

  async function getStrategyReport(key) {
    const hub = await loadHub();
    if (!hub || !hub.reports) return null;
    const mapKey =
      key === 'daytrade' || key === 'daytrade_long'
        ? 'daytradeLong'
        : key === 'daytrade_short'
        ? 'daytradeShort'
        : key === 'macdplus'
        ? 'macdPlus'
        : key === 'aiscreener'
        ? 'aiScreener'
        : key;
    const rep = hub.reports[mapKey];
    if (!rep) return null;
    return {
      report: rep,
      tradeDateIso: hub.tradeDateIso,
      generatedAt: hub.generatedAt,
      sources: hub.sources,
    };
  }

  function getStockSummary(code) {
    const c = String(code || '').trim();
    if (!c || !hubData || !hubData.byStock) return null;
    return hubData.byStock[c] || null;
  }

  function jumpToStrategy(strategyKey) {
    if (!doc) return;
    if (strategyKey === 'chips') {
      root.ShitouWorkspaceV831?.select?.('filters', 'chips');
      return;
    }
    if (strategyKey === 'etf') {
      root.ShitouWorkspaceV831?.select?.('filters', 'etf');
      return;
    }
    const filterMap = {
      momentum: { filter: 'momentum', fn: () => root.runMomentumScanV3769?.() },
      daytrade: { filter: 'daytrade', fn: () => root.runDayTradeLongScanV2?.() },
      daytradeLong: { filter: 'daytrade', fn: () => root.runDayTradeLongScanV2?.() },
      daytradeShort: { filter: 'daytrade', fn: () => root.runDayTradeShortScanV2?.() },
      strong: { filter: 'strong', fn: () => root.runStrongStockScanV47?.() },
      macdplus: { filter: 'macdplus', fn: () => root.runMacdPlusScanV1?.() },
      macdPlus: { filter: 'macdplus', fn: () => root.runMacdPlusScanV1?.() },
      aiscreener: { filter: 'aiscreener', fn: () => root.runAiScreenerScanV2?.() },
      aiScreener: { filter: 'aiscreener', fn: () => root.runAiScreenerScanV2?.() },
    };
    const spec = filterMap[strategyKey];
    if (!spec) return;
    root.ShitouWorkspaceV831?.select?.('filters', spec.filter);
    setTimeout(() => {
      try {
        spec.fn();
      } catch {
        /* ignore */
      }
    }, 30);
  }

  function formatEtfBadge(etf) {
    if (!etf) return '';
    const actMap = { new: '新納入', add: '加碼', reduce: '減碼', exit: '剔除' };
    const cls = etf.action === 'new' || etf.action === 'add' ? 'is-bull' : 'is-bear';
    const actTxt = actMap[etf.action] || '異動';
    return `<span class="pchub-chip ${cls}" data-pchub-jump="etf" title="點擊前往 ETF 持股總覽">🧺 ETF${actTxt} ${fmtSignedLots(etf.netDeltaLots)} (${fmtSignedYi(etf.netDeltaYi)})</span>`;
  }

  function formatChipsBadge(chips) {
    if (!chips) return '';
    const cls = chips.tot1 > 0 ? 'is-bull' : chips.tot1 < 0 ? 'is-bear' : '';
    const fStr = `外${chips.f1 >= 0 ? '+' : ''}${chips.f1}`;
    const tStr = `投${chips.t1 >= 0 ? '+' : ''}${chips.t1}`;
    return `<span class="pchub-chip ${cls}" data-pchub-jump="chips" title="點擊前往法人籌碼板塊">💰 法人 ${fmtSignedLots(chips.tot1)} (${fmtSignedYi(chips.tot1Yi)}｜${fStr}/${tStr})</span>`;
  }

  function buildCrossStripHtml(code, excludeKey = '') {
    const info = getStockSummary(code);
    if (!info) return '';
    const others = (info.strategies || []).filter((s) => s.key !== excludeKey);
    const parts = [];
    for (const s of others) {
      parts.push(
        `<button type="button" class="pchub-chip is-strat" data-pchub-jump="${esc(s.key)}" title="點擊切換至 ${esc(s.label)} 版塊">${esc(s.label)} ${esc(s.grade)}/${esc(s.score)}</button>`
      );
    }
    if (info.chips) parts.push(formatChipsBadge(info.chips));
    if (info.etf) parts.push(formatEtfBadge(info.etf));
    if (!parts.length) return '';
    return `<div class="pchub-cross-strip" data-pchub-code="${esc(code)}"><span class="pchub-cross-label">📡 盤後共享</span>${parts.join('')}</div>`;
  }

  function bindJumpClicks(container) {
    if (!container) return;
    container.querySelectorAll('[data-pchub-jump]').forEach((el) => {
      if (el.dataset.pchubBound) return;
      el.dataset.pchubBound = '1';
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const key = el.getAttribute('data-pchub-jump');
        if (key) jumpToStrategy(key);
      });
    });
  }

  function enhanceStrategyCards() {
    if (!doc || !hubData) return;
    const lists = [
      { id: 'momentumList', key: 'momentum' },
      { id: 'dayTradeList', key: 'daytrade' },
      { id: 'strongStockList', key: 'strong' },
      { id: 'macdPlusList', key: 'macdplus' },
      { id: 'aiScreenerList', key: 'aiscreener' },
    ];
    for (const { id, key } of lists) {
      const el = doc.getElementById(id);
      if (!el) continue;
      el.querySelectorAll('article.macdplus-card').forEach((card) => {
        if (card.querySelector('.pchub-cross-strip')) return;
        let code = card.getAttribute('data-code') || '';
        if (!code) {
          const btn = card.querySelector('[data-jump-code],[data-open-code],[data-macd-stock],[data-ai-stock]');
          code =
            btn?.getAttribute('data-jump-code') ||
            btn?.getAttribute('data-open-code') ||
            btn?.getAttribute('data-macd-stock') ||
            btn?.getAttribute('data-ai-stock') ||
            '';
        }
        if (!code) return;
        const excludeKey =
          key === 'daytrade' && card.getAttribute('data-dir') === 'short' ? 'daytradeShort' : key;
        const html = buildCrossStripHtml(code, excludeKey);
        if (!html) return;
        card.insertAdjacentHTML('beforeend', html);
        bindJumpClicks(card);
      });
    }
  }

  function enhanceBoardTables() {
    if (!doc || !hubData) return;
    // Enhance 法人籌碼 & ETF 持股 stock links / rows with today's 6-strategy resonance badges
    const boardRoots = [
      doc.getElementById('chipsSectorDetail'),
      doc.getElementById('chipsSectorSidebar'),
      doc.getElementById('etfHoldingsApp'),
    ].filter(Boolean);

    for (const rootEl of boardRoots) {
      rootEl.querySelectorAll('button, tr, li, .chips-stock-row, .etf-row').forEach((node) => {
        if (node.dataset.pchubBoardDone) return;
        const codeAttr =
          node.getAttribute('data-stock') ||
          node.getAttribute('data-code') ||
          node.getAttribute('data-jump-code') ||
          '';
        if (!/^[1-9]\d{3}$/.test(codeAttr)) return;
        node.dataset.pchubBoardDone = '1';
        const info = getStockSummary(codeAttr);
        if (!info || !info.strategies || !info.strategies.length) return;
        const badges = info.strategies
          .slice(0, 3)
          .map(
            (s) =>
              `<span class="pchub-mini-badge" data-pchub-jump="${esc(s.key)}" title="盤後入選 ${esc(s.label)}（${esc(s.grade)}級 ${esc(s.score)}分）">${esc(s.label)}</span>`
          )
          .join('');
        if (!badges) return;
        const wrap = doc.createElement('span');
        wrap.className = 'pchub-mini-wrap';
        wrap.innerHTML = badges;
        if (node.tagName === 'TR') {
          const td = node.querySelector('td');
          if (td) td.appendChild(wrap);
        } else {
          const anchor = node.querySelector('.chips-sr-left, .etf-sr-sub') || node;
          anchor.appendChild(wrap);
        }
        bindJumpClicks(wrap);
      });
    }
  }

  function enhanceStockDetailPanel() {
    if (!doc || !hubData) return;
    const res = doc.getElementById('result');
    if (!res || res.style.display === 'none') return;
    const input = doc.getElementById('stockInput');
    const codeMatch = String(input?.value || '').match(/([1-9]\d{3})/);
    const code = codeMatch ? codeMatch[1] : '';
    if (!code) return;
    const existing = res.querySelector('#stockSharedResonanceV93');
    if (existing && existing.dataset.code === code) return;
    if (existing) existing.remove();
    const html = buildCrossStripHtml(code, '');
    if (!html) return;
    const box = doc.createElement('div');
    box.id = 'stockSharedResonanceV93';
    box.dataset.code = code;
    box.className = 'pchub-stock-banner';
    box.innerHTML = `<div class="pchub-stock-banner-title">📡 今日盤後跨版塊共享訊號（${esc(hubData.tradeDateIso)}）</div>${html}`;
    const firstPanel = res.querySelector('.panel') || res;
    firstPanel.prepend(box);
    bindJumpClicks(box);
  }

  function scheduleEnhance() {
    if (!hubData) return;
    enhanceStrategyCards();
    enhanceBoardTables();
    enhanceStockDetailPanel();
  }

  function showToast(message, tone = 'ok', durationMs = 5500) {
    if (!doc || !doc.body) return;
    let toast = doc.getElementById('postCloseToastV93');
    if (!toast) {
      toast = doc.createElement('div');
      toast.id = 'postCloseToastV93';
      toast.className = 'pchub-toast';
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');
      doc.body.appendChild(toast);
    }
    toast.className = `pchub-toast is-${tone} is-show`;
    toast.textContent = message;
    if (toastTimer) clearTimeout(toastTimer);
    if (durationMs > 0) {
      toastTimer = setTimeout(() => {
        toast.classList.remove('is-show');
      }, durationMs);
    }
  }

  async function runOneClickManualFetch() {
    if (manualFetching) return null;
    manualFetching = true;
    const btn = doc?.getElementById('postCloseFetchBtnV93');
    if (btn) {
      btn.disabled = true;
      btn.classList.add('is-busy');
      btn.textContent = '⏳ 擷取中…';
    }
    showToast('⏳ 正在強制連線證交所／櫃買中心擷取最新大盤、籌碼與個股盤後資料…', 'loading', 0);

    try {
      await loadHub().catch(() => null);
      const data = await fetchLiveTwsePostClose({ force: true });
      const mmdd = String(data.tradeDateIso || '').slice(5).replace('-', '/');
      const taiexPart = data.taiex
        ? `｜TAIEX ${Number(data.taiex.close).toLocaleString('en-US')} (${data.taiex.pct >= 0 ? '+' : ''}${data.taiex.pct}%)`
        : '';
      const chipsPart = data.marketChips ? `｜法人 ${fmtSignedYi(data.marketChips.totalYi)}` : '';
      const isOlder = data.overlayStatus?.reason === 'older_than_hub';

      if (isOlder) {
        showToast(
          `⚠️ 證交所目前僅公告至 ${data.tradeDateIso}，站台資料（${data.overlayStatus.existingDate}）已是最新，已保留站台資料。`,
          'warn',
          6500
        );
      } else {
        showToast('🔄 已取得最新盤後資料，正在強制刷新大盤、籌碼、策略與靜態介面…', 'loading', 0);
        await refreshAllStaticViews({ force: true });
        showToast(
          `✅ 已強制同步最新盤後 ${data.tradeDateIso} 並刷新介面｜${data.counts.total}檔${taiexPart}${chipsPart}`,
          'ok',
          6500
        );
      }

      if (btn) {
        btn.textContent = mmdd ? `✅ 已同步 ${mmdd}` : '✅ 已同步';
        btn.title = `最新盤後資料：${data.tradeDateIso || '最新'}（點擊強制重新擷取並刷新全站介面）`;
        setTimeout(() => {
          if (btn && !manualFetching) btn.textContent = mmdd ? `📡 盤後 ${mmdd}` : '📡 擷取盤後';
        }, 4500);
      }
      return data;
    } catch (err) {
      showToast(`❌ 擷取證交所盤後資料失敗：${err?.message || err}`, 'err', 6500);
      if (btn) btn.textContent = '📡 擷取盤後';
      return null;
    } finally {
      manualFetching = false;
      if (btn) {
        btn.disabled = false;
        btn.classList.remove('is-busy');
      }
    }
  }

  function ensureHeaderFetchButton() {
    if (!doc) return;
    const tools = doc.querySelector('.header-right-tools');
    if (!tools || doc.getElementById('postCloseFetchBtnV93')) return;
    const btn = doc.createElement('button');
    btn.id = 'postCloseFetchBtnV93';
    btn.type = 'button';
    btn.className = 'pchub-header-btn';
    const mmdd = liveOverlay?.tradeDateIso ? String(liveOverlay.tradeDateIso).slice(5).replace('-', '/') : '';
    btn.title = '一鍵強制擷取證交所／櫃買中心最新大盤、籌碼與個股盤後資料，並全面刷新靜態介面';
    btn.textContent = mmdd ? `📡 盤後 ${mmdd}` : '📡 擷取盤後';
    btn.addEventListener('click', runOneClickManualFetch);
    tools.prepend(btn);
  }

  // Install transparent fetch overlay immediately so any module reading static JSON gets forced-latest data
  liveOverlay = loadPersistedOverlay();
  installFetchOverlayInterceptor();

  function boot() {
    if (!doc) return;
    ensureHeaderFetchButton();
    loadHub().then((data) => {
      if (!data) return;
      // If static site has caught up to a newer date than persisted sessionStorage overlay, drop old overlay
      if (liveOverlay?.tradeDateIso && data.tradeDateIso && data.tradeDateIso > liveOverlay.tradeDateIso) {
        clearLiveOverlay();
      }
      scheduleEnhance();
      let timer = null;
      const obs = new MutationObserver(() => {
        if (timer) return;
        timer = setTimeout(() => {
          timer = null;
          ensureHeaderFetchButton();
          scheduleEnhance();
        }, 120);
      });
      obs.observe(doc.body, { childList: true, subtree: true });
    });
  }

  if (doc) {
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', boot, { once: true });
    else boot();
  }

  const api = Object.freeze({
    loadHub,
    getDataset,
    getStrategyReport,
    getStockSummary,
    buildCrossStripHtml,
    jumpToStrategy,
    getHubSync: () => hubData,
    getLiveOverlay: () => liveOverlay,
    fetchLiveTwsePostClose,
    reloadAllSharedSnapshots,
    refreshAllStaticViews,
    runOneClickManualFetch,
    applyOverlayToDataset,
    clearLiveOverlay,
  });
  root.ShitouPostCloseHubV1 = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(globalThis);
