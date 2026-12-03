/* ============================================================================
 * 孫悟空STOCK V9.3｜個股分頁「證交所即時買賣 — 雙模式 (當沖 DAYTRADE / 波段 SWING)」互動模組
 * ----------------------------------------------------------------------------
 * - 嚴格與「📊 盤後分析」互斥切換 (#stockModeTabsV93)
 * - 內部拆分為兩大專業獨立模式：
 *     1. ⚡ 當沖即時模式 (DAYTRADE)：ORB 09:00–09:15、U型量、0.6x ATR、30分時間停損、1R停利、13:15強制平倉
 *     2. 📈 波段即時模式 (SWING)：N字頸線突破、支撐回測低接、1.5x ATR、13:10尾盤MA5/20MA、1.5ATR爆量減碼
 * - 共用 ShitouRealtimeSignalV1 (IntradayAggregator + DaytradeStrategy + SwingStrategy + DualModeEngine)
 * ============================================================================ */
(function (root) {
  'use strict';
  const doc = root.document;
  if (!doc) return;

  const MARKET_API_BASE = 'https://vip-6-market-api.liu060703.workers.dev';
  const STOCK_API_BASE = 'https://vip-6-stock-api.liu060703.workers.dev';

  const ACTION_META = {
    BUY_DAYTRADE: { label: '當沖買進・突破ORB', badge: 'BUY_DAYTRADE', tone: 'buy', icon: '⚡' },
    SHORT_ORB_BREAK: { label: '當沖放空・破ORB低點', badge: 'SHORT_ORB_BREAK', tone: 'sell', icon: '🔻' },
    SHORT_VWAP_REJECT: { label: '當沖放空・反彈不過VWAP', badge: 'SHORT_VWAP_REJECT', tone: 'sell', icon: '🔻' },
    BUY_BREAKOUT: { label: '波段買進・突破N字頸線', badge: 'BUY_BREAKOUT', tone: 'buy', icon: '🚀' },
    BUY_PULLBACK: { label: '波段買進・回測支撐轉強', badge: 'BUY_PULLBACK', tone: 'buy', icon: '🎯' },
    TAKE_PROFIT: { label: '達1R目標・獲利了結', badge: 'TAKE_PROFIT', tone: 'warn', icon: '💰' },
    TRIM: { label: '波段達標爆量・分批減碼', badge: 'TRIM', tone: 'warn', icon: '✂️' },
    HOLD: { label: '續抱防守', badge: 'HOLD', tone: 'hold', icon: '🛡️' },
    STOP_LOSS_SOFT: { label: '軟停損警戒出場', badge: 'STOP_LOSS_SOFT', tone: 'sell', icon: '⚠️' },
    STOP_LOSS_HARD: { label: '硬停損強制出場', badge: 'STOP_LOSS_HARD', tone: 'sell', icon: '🛑' },
    FORCE_CLOSE: { label: '當沖尾盤強制平倉', badge: 'FORCE_CLOSE', tone: 'sell', icon: '🚨' },
    FORCE_COVER_SQUEEZE: { label: '急拉近漲停・防標借強制回補', badge: 'FORCE_COVER_SQUEEZE', tone: 'sell', icon: '🆘' },
    WATCH: { label: '價差過寬・觀望防滑價', badge: 'WATCH', tone: 'warn', icon: '👀' },
    WAIT: { label: '等待觸發條件', badge: 'WAIT', tone: 'wait', icon: '⏳' },
    DATA_STALE: { label: '連續無效報價', badge: 'DATA_STALE', tone: 'err', icon: '❌' },
  };

  const REGIME_LABELS = {
    GREEN: '🟢 綠燈（多頭順風・作多）',
    YELLOW: '🟡 黃燈（震盪輪動・多空雙向）',
    RED: '🔴 紅燈（空頭防禦・僅放空）',
  };

  const REGIME_ALLOWED_SHORT = {
    GREEN: '多',
    YELLOW: '多/空',
    RED: '空',
  };

  const state = {
    subtab: 'postclose', // 'postclose' | 'realtime'
    activeStrategy: 'DAYTRADE', // 'DAYTRADE' | 'SWING'
    code: '',
    loading: false,
    autoPoll: false,
    pollTimer: null,
    hasPosition: { DAYTRADE: false, SWING: false },
    positionSide: { DAYTRADE: 'LONG', SWING: 'LONG' }, // 'LONG' | 'SHORT'
    daytradeDirection: 'AUTO', // 'AUTO' | 'LONG' | 'SHORT'
    decisionIntent: { DAYTRADE: 'AUTO', SWING: 'AUTO' }, // 'AUTO' | 'BUY' | 'HOLD' | 'SELL'
    shortGuards: {
      can_daytrade_short: true,
      is_disposition: false,
      below_flat_restricted: false,
    },
    entryPrice: { DAYTRADE: '', SWING: '' },
    heldMinutes: 15,
    timeMode: 'live', // 'live' | 'quote' | 'custom'
    customTime: '10:30',
    lastPayload: null,
    lastPremarket: null,
    aggregator: null,
    lastAlertText: '',
  };

  const $ = (id) => doc.getElementById(id);
  const esc = (v) =>
    String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  function isLocalHost() {
    try {
      return /^(localhost|127\.0\.0\.1)$/i.test(String(root.location?.hostname || ''));
    } catch {
      return false;
    }
  }

  function fmtPrice(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return '—';
    return n >= 1000 ? n.toFixed(1) : n.toFixed(2);
  }

  function fmtLots(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return `${Math.round(n).toLocaleString('en-US')} 張`;
  }

  function getTaipeiHHMM() {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Taipei',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(new Date());
  }

  function getCurrentMarketRegime() {
    const raw = String(root.ShitouPostCloseHubV1?.getHubSync?.()?.regime?.regime || 'YELLOW').toUpperCase();
    if (raw === 'GREEN' || raw === 'YELLOW' || raw === 'RED') return raw;
    return 'YELLOW';
  }

  async function fetchJson(url, timeoutMs = 12000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { cache: 'no-store', signal: ctrl.signal });
      const text = await res.text();
      let data = null;
      try {
        data = JSON.parse(text);
      } catch {
        data = { ok: false, error: text.slice(0, 180) };
      }
      return { ok: res.ok, status: res.status, data };
    } finally {
      clearTimeout(timer);
    }
  }

  async function resolveStockCode(rawInput) {
    const raw = String(rawInput || '').trim();
    if (!raw) return '';
    const direct = raw.match(/([0-9A-Za-z]{4,6})/);
    if (direct && /^\d{4,6}[A-Za-z]?$/.test(direct[1])) return direct[1].toUpperCase();

    try {
      const latest = root.ShitouPostCloseHubV1?.getDataset
        ? await root.ShitouPostCloseHubV1.getDataset('data/market/latest.json')
        : (await fetchJson('./data/market/latest.json', 8000)).data;
      const rows = Array.isArray(latest?.rows) ? latest.rows : [];
      const exact = rows.find((r) => String(r?.name || '').trim() === raw);
      if (exact?.code) return String(exact.code);
      const fuzzy = rows.find((r) => String(r?.name || '').includes(raw));
      if (fuzzy?.code) return String(fuzzy.code);
    } catch {
      /* ignore */
    }
    return '';
  }

  async function loadPremarketForCode(code, market, excludeDate) {
    const Engine = root.ShitouRealtimeSignalV1;
    if (!Engine) return null;
    const mktTag = market === 'TPEx' ? 'otc' : 'tse';

    try {
      const manifest = root.ShitouPostCloseHubV1?.getDataset
        ? await root.ShitouPostCloseHubV1.getDataset('data/research/manifest.json')
        : (await fetchJson('./data/research/manifest.json', 8000)).data;
      const entry = manifest?.stocks?.[code];
      const rel = typeof entry === 'string' ? entry : entry?.path;
      if (rel) {
        const res = await fetchJson(`./data/research/${rel}`, 8000);
        const series = res.data?.dailySeries || res.data?.bars || [];
        if (series.length >= 10) {
          return Engine.computePremarketCache(series, { symbol: code, market: mktTag, excludeDate, volumeInShares: true });
        }
      }
    } catch {
      /* fallback */
    }

    try {
      const res = await fetchJson(`${STOCK_API_BASE}/?stock=${encodeURIComponent(code)}&mode=DAILY_ONLY`, 12000);
      const series = res.data?.dailySeries || res.data?.canonicalBars || [];
      if (series.length >= 10) {
        return Engine.computePremarketCache(series, { symbol: code, market: mktTag, excludeDate, volumeInShares: true });
      }
    } catch {
      /* ignore */
    }
    return null;
  }

  async function fetchTwseRealtime(code) {
    const q = `code=${encodeURIComponent(code)}&t=${Date.now()}`;
    const candidates = isLocalHost()
      ? [`./__api/twse-realtime?${q}`, `${MARKET_API_BASE}/?market=TWSE_REALTIME&${q}`]
      : [`${MARKET_API_BASE}/?market=TWSE_REALTIME&${q}`];

    let lastErr = '證交所即時報價服務暫時無法連線';
    for (const u of candidates) {
      try {
        const res = await fetchJson(u, 12000);
        if (res.data?.type === 'TWSE_REALTIME') {
          if (res.data.ok) return res.data;
          lastErr = res.data.error || `HTTP ${res.status}`;
        } else if (res.data?.error) {
          lastErr = res.data.error;
        }
      } catch (err) {
        lastErr = err?.name === 'AbortError' ? '證交所即時報價連線逾時' : String(err?.message || err);
      }
    }
    throw new Error(lastErr);
  }

  function ensureCardHost() {
    let host = $('stockRealtimeCardV93');
    if (host) return host;
    const searchRow = doc.querySelector('.search-row');
    const panel = searchRow?.closest('section.panel');
    if (!panel) return null;
    host = doc.createElement('section');
    host.id = 'stockRealtimeCardV93';
    host.className = 'rt-signal-card';
    host.hidden = true;
    host.setAttribute('aria-label', '證交所雙模式即時買賣建議');
    const anchor = searchRow.nextElementSibling;
    if (anchor) panel.insertBefore(host, anchor);
    else panel.appendChild(host);
    return host;
  }

  function stopAutoPoll() {
    state.autoPoll = false;
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function getEvalTimeString(mis) {
    if (state.timeMode === 'quote') {
      const t = String(mis?.time || '').trim();
      if (/^\d{1,2}:\d{2}/.test(t)) return t.slice(0, 5);
    }
    if (state.timeMode === 'custom' && /^\d{1,2}:\d{2}$/.test(state.customTime)) {
      return state.customTime;
    }
    return getTaipeiHHMM();
  }

  function renderOrderBookRows(bids, asks) {
    const rows = [];
    for (let i = 0; i < 5; i++) {
      const b = bids?.[i];
      const a = asks?.[i];
      rows.push(`
        <tr>
          <td class="rt-ob-vol">${b ? esc(b.vol) : '—'}</td>
          <td class="rt-ob-bid">${b ? fmtPrice(b.price) : '—'}</td>
          <td class="rt-ob-lvl">檔${i + 1}</td>
          <td class="rt-ob-ask">${a ? fmtPrice(a.price) : '—'}</td>
          <td class="rt-ob-vol">${a ? esc(a.vol) : '—'}</td>
        </tr>
      `);
    }
    return rows.join('');
  }

  function renderEvaluatedCard() {
    const host = ensureCardHost();
    const Engine = root.ShitouRealtimeSignalV1;
    if (!host || !Engine || !state.lastPayload) return;

    const payload = state.lastPayload;
    const mis = payload.mis || {};
    const basePre = state.lastPremarket || {
      symbol: mis.code,
      market: mis.market === 'TPEx' ? 'otc' : 'tse',
      asOfDate: '—',
      n_high: mis.high || mis.price || 0,
      key_low: mis.low || mis.prevClose || 0,
      hvn_support: mis.low || mis.prevClose || 0,
      hvn_resist: mis.high || mis.price || 0,
      atr14: Math.max(0.5, Math.round(((mis.high || mis.price || 100) - (mis.low || mis.price || 100)) * 100) / 100),
      vol_5d: mis.volumeLots || 1000,
      ma5: mis.prevClose || mis.price || 0,
      bb_mid: mis.prevClose || mis.price || 0,
      bb_upper: mis.high || mis.price || 0,
      can_daytrade_short: true,
      is_disposition: false,
      below_flat_restricted: false,
    };
    const pre = {
      ...basePre,
      can_daytrade_short: Boolean(state.shortGuards.can_daytrade_short),
      is_disposition: Boolean(state.shortGuards.is_disposition),
      below_flat_restricted: Boolean(state.shortGuards.below_flat_restricted),
    };

    const evalTimeStr = getEvalTimeString(mis);
    const built = Engine.buildSnapshotFromMisAnd5m({
      mis,
      bars5m: payload.bars5m || [],
      premarket: pre,
      nowTime: evalTimeStr,
      aggregator: state.timeMode === 'live' ? state.aggregator : null,
    });
    if (state.timeMode === 'live') state.aggregator = built.aggregator;
    const snap = built.snap;

    const marketRegime = getCurrentMarketRegime();
    const dtStrat = new Engine.DaytradeStrategy(Engine.DEFAULT_DUAL_CONFIG.modes.DAYTRADE, marketRegime);
    const swStrat = new Engine.SwingStrategy(Engine.DEFAULT_DUAL_CONFIG.modes.SWING, marketRegime);

    const buildPos = (modeKey) => {
      if (!state.hasPosition[modeKey]) return null;
      const ep = Number(state.entryPrice[modeKey]);
      return {
        symbol: mis.code,
        mode: modeKey,
        side: modeKey === 'DAYTRADE' ? state.positionSide.DAYTRADE || 'LONG' : 'LONG',
        entry_price: Number.isFinite(ep) && ep > 0 ? ep : Number(mis.prevClose || mis.price || 0),
        held_minutes: modeKey === 'DAYTRADE' ? Number(state.heldMinutes) || 0 : 0,
      };
    };

    const dtDirOverride = state.daytradeDirection === 'AUTO' ? null : state.daytradeDirection;
    const sigDT = dtStrat.evaluate(snap, pre, buildPos('DAYTRADE'), { directionOverride: dtDirOverride });
    const sigSW = swStrat.evaluate(snap, pre, buildPos('SWING'));
    const isDT = state.activeStrategy === 'DAYTRADE';
    const activeSig = isDT ? sigDT : sigSW;
    const otherSig = isDT ? sigSW : sigDT;
    const activeStrat = isDT ? dtStrat : swStrat;
    const alertObj = activeStrat.formatAlert(activeSig, snap, pre);
    state.lastAlertText = alertObj.telegram_text;

    const activeSide = String(activeSig?.extra?.side || (isDT && state.hasPosition.DAYTRADE ? state.positionSide.DAYTRADE : 'LONG')).toUpperCase();
    const isShortCtx = isDT && activeSide === 'SHORT';
    const dec3 = Engine.mapActionToDecision3
      ? Engine.mapActionToDecision3(activeSig.action, activeSig.extra)
      : { key: 'HOLD', label: '持有', detail: '觀望／防守' };
    const otherDec3 = Engine.mapActionToDecision3
      ? Engine.mapActionToDecision3(otherSig.action, otherSig.extra)
      : { key: 'HOLD', label: '持有', detail: '' };

    const meta = ACTION_META[activeSig.action] || ACTION_META.WAIT;
    const otherMeta = ACTION_META[otherSig.action] || ACTION_META.WAIT;
    const pctNum = Number(mis.pct);
    const pctCls = pctNum > 0 ? 'ux-up' : pctNum < 0 ? 'ux-down' : '';
    const pctTxt = Number.isFinite(pctNum) ? `${pctNum >= 0 ? '+' : ''}${pctNum.toFixed(2)}%` : '—';
    const chgTxt = Number.isFinite(Number(mis.change)) ? `${mis.change >= 0 ? '+' : ''}${mis.change}` : '—';
    const spreadPctTxt = `${(Number(snap.spread_pct || 0) * 100).toFixed(2)}%`;
    const volRatio = pre.vol_5d > 0 ? (snap.est_vol / pre.vol_5d).toFixed(2) : '—';
    const outerPct = `${(Number(snap.outer_ratio || 0) * 100).toFixed(1)}%`;
    const innerRatio = Number.isFinite(Number(snap.inner_ratio)) ? Number(snap.inner_ratio) : 1 - Number(snap.outer_ratio || 0.5);
    const innerPct = `${(innerRatio * 100).toFixed(1)}%`;
    const distLu = Engine.DaytradeStrategy.distToLimitUp(snap.price || mis.price, snap.limit_up);
    const distLuTxt = Number.isFinite(distLu) && snap.limit_up > 0 ? `${(distLu * 100).toFixed(1)}%` : '—';
    const updatedLocal = new Date(payload.fetchedAt || Date.now()).toLocaleTimeString('zh-TW', { hour12: false });

    const modeKey = state.activeStrategy;
    const holding = Boolean(state.hasPosition[modeKey]);
    const currentPosSide = state.positionSide[modeKey] || 'LONG';
    const selectedDecision = state.decisionIntent[modeKey] === 'AUTO' ? dec3.key : state.decisionIntent[modeKey];
    const entryVal = state.entryPrice[modeKey] || mis.prevClose || mis.price || '';
    const spreadLimitTxt = isDT ? '≤ 0.35%' : '≤ 0.50%';

    const stopLabel = isDT
      ? isShortCtx
        ? '空單硬停損回補 (0.6x ATR/ORB高)'
        : '當沖硬停損 (0.6x ATR/ORB低)'
      : '波段結構停損 (KEY_LOW/1.5x ATR)';
    const targetLabel = isDT
      ? isShortCtx
        ? '下方 HVN / 1R 回補目標'
        : '1R 目標價'
      : '上方 HVN 壓力目標';

    const box4Html = isDT
      ? `
        <div class="momentum-metric">
          <div class="k">ORB 開盤區間 (09:00–09:15)</div>
          <div class="v">${fmtPrice(snap.orb_high)} / ${fmtPrice(snap.orb_low)}</div>
          <div class="macdplus-sub">0.6x ATR=${fmtPrice(pre.atr14 * 0.6)}｜HVN支撐 ${fmtPrice(pre.hvn_support)}｜必平倉 ${esc(dtStrat.cfg.force_close_time)}</div>
        </div>
      `
      : `
        <div class="momentum-metric">
          <div class="k">日線 N字頸線 / 結構防守 (${esc(pre.asOfDate)})</div>
          <div class="v">${fmtPrice(pre.n_high)} / ${fmtPrice(pre.key_low)}</div>
          <div class="macdplus-sub">MA5 ${fmtPrice(pre.ma5)}｜20MA ${fmtPrice(pre.bb_mid)}｜HVN ${fmtPrice(pre.hvn_support)}~${fmtPrice(pre.hvn_resist)}</div>
        </div>
      `;

    const ruleSummary = isDT
      ? `雙向當沖 DaytradeStrategy｜大盤綠燈作多、黃燈多空雙向、紅燈專走放空（09:15–11:30）。作多：破ORB高＋站VWAP＋U型量≥1.8x＋外盤≥62%；放空：S1破ORB低(內盤≥62%)／S2反彈不過VWAP(內盤≥58%＋出量)＋防標借鎖漲停熔斷(距漲停≤2.5%或漲≥7.5%立即市價回補)＋13:15強制結清。`
      : `SwingStrategy｜突破時窗 09:20–11:30（破N字頸線＋U型量≥1.5x＋外盤≥60%）／回測時窗 10:00–13:15（觸支撐±0.5%＋5分K補量站VWAP）；持倉優先 破KEY_LOW / 1.5x ATR硬停損(CRITICAL) ＞ 13:10尾盤MA5/中軌 ＞ 連2根破VWAP ＞ 1.5ATR+2.5x量+3%回吐減碼。`;

    const decisionOptions = [
      {
        key: 'BUY',
        title: '買進',
        icon: '🔴',
        sub: isDT ? '當沖作多進場' : '波段買進檢核',
      },
      {
        key: 'HOLD',
        title: '持有',
        icon: '🟡',
        sub: holding ? (isShortCtx ? '空單續抱防守' : '多單續抱防守') : '持倉風控／觀望',
      },
      {
        key: 'SELL',
        title: '賣出',
        icon: '🟢',
        sub: isDT ? '當沖放空／停損停利' : '波段減碼／賣出風控',
      },
    ];

    host.hidden = false;
    host.className = `rt-signal-card ${isDT ? 'is-mode-daytrade' : 'is-mode-swing'}`;
    host.innerHTML = `
      <div class="rt-head">
        <div class="rt-head-left">
          <span class="rt-live-dot ${state.autoPoll ? 'is-live' : ''}"></span>
          <strong class="rt-title">${esc(mis.code)} ${esc(mis.name)}</strong>
          <span class="rt-tag">${mis.market === 'TPEx' ? '上櫃' : '上市'}</span>
          <span class="rt-tag rt-regime-tag">${esc(REGIME_LABELS[marketRegime] || marketRegime)}</span>
          <span class="rt-meta">報價 ${esc(mis.date || '—')} ${esc(mis.time || '—')}｜抓取 ${esc(updatedLocal)}（${esc(payload.elapsedMs ?? '—')}ms）</span>
        </div>
        <div class="rt-head-actions">
          <button type="button" class="mini-btn rt-mini-btn" id="rtRefreshNowBtnV93">🔄 立即更新</button>
          <button type="button" class="mini-btn rt-mini-btn ${state.autoPoll ? 'is-active' : ''}" id="rtAutoPollBtnV93">${state.autoPoll ? '⏸ 停止10秒輪詢' : '⏱️ 每10秒監控'}</button>
          <button type="button" class="mini-btn rt-mini-btn" id="rtCopyAlertBtnV93">📋 複製警示</button>
        </div>
      </div>

      <div class="rt-dual-bar">
        <div class="rt-dual-tabs" role="tablist" aria-label="即時策略模式切換">
          <button type="button" class="rt-dual-tab ${isDT ? 'is-active' : ''}" role="tab" aria-selected="${isDT ? 'true' : 'false'}" data-rt-strategy="DAYTRADE">⚡ 當沖即時模式<span class="rt-dual-en"> (DAYTRADE)</span></button>
          <button type="button" class="rt-dual-tab ${!isDT ? 'is-active' : ''}" role="tab" aria-selected="${!isDT ? 'true' : 'false'}" data-rt-strategy="SWING">📈 波段即時模式<span class="rt-dual-en"> (SWING)</span></button>
        </div>
        <button type="button" class="rt-other-mode-pill is-${otherMeta.tone}" data-rt-strategy="${isDT ? 'SWING' : 'DAYTRADE'}" title="點擊切換檢視另一模式完整指標">
          ${isDT ? '📈 波段同步判讀' : '⚡ 當沖同步判讀'}：<strong>${otherMeta.icon} ${esc(otherDec3.label)}・${esc(otherSig.action)}</strong>
        </button>
      </div>

      <div class="rt-decision-bar" id="rtDecisionBarV94" role="group" aria-label="即時買賣三態決策選項">
        <div class="rt-decision-head">
          <span class="rt-decision-title">🧭 即時買賣決策</span>
          <span class="rt-decision-status is-${dec3.key.toLowerCase()}">系統判讀：<strong>${esc(dec3.label)}</strong>（${esc(dec3.detail)}）</span>
        </div>
        <div class="rt-decision-grid">
          ${decisionOptions
            .map((opt) => {
              const isRec = dec3.key === opt.key;
              const isSel = selectedDecision === opt.key;
              return `
                <button type="button" class="rt-decision-btn is-${opt.key.toLowerCase()} ${isSel ? 'is-selected' : ''} ${isRec ? 'is-recommended' : ''}" data-rt-decision="${opt.key}" aria-pressed="${isSel ? 'true' : 'false'}">
                  <span class="rt-dec-top">
                    <span class="rt-dec-main">${opt.icon} ${opt.title}</span>
                    ${isRec ? '<em class="rt-dec-rec-tag">系統建議</em>' : ''}
                  </span>
                  <span class="rt-dec-sub">${esc(opt.sub)}</span>
                </button>
              `;
            })
            .join('')}
        </div>
      </div>

      <div class="rt-signal-banner is-${meta.tone}">
        <div class="rt-signal-main">
          <span class="rt-signal-badge is-${meta.tone}">
            ${meta.icon} ${esc(meta.label)}
            <small>${esc(meta.badge)}</small>
            ${isDT ? `<em class="rt-side-pill is-${isShortCtx ? 'short' : 'long'}">${isShortCtx ? '🔻 空方 SHORT' : '🔺 多方 LONG'}</em>` : ''}
            ${activeSig.priority === 'CRITICAL' ? '<em class="rt-critical-pill">CRITICAL</em>' : ''}
          </span>
          <div class="rt-signal-reason">${esc(activeSig.reason)}</div>
        </div>
        <div class="rt-signal-levels">
          <div class="rt-signal-stop">
            <span>${esc(stopLabel)}</span>
            <strong>${activeSig.stop_price ? fmtPrice(activeSig.stop_price) : '—'}</strong>
          </div>
          <div class="rt-signal-stop">
            <span>${esc(targetLabel)}</span>
            <strong>${activeSig.target_price ? fmtPrice(activeSig.target_price) : '—'}</strong>
          </div>
          ${
            isDT
              ? `<div class="rt-signal-stop">
                  <span>距漲停緩衝 (漲停 ${fmtPrice(snap.limit_up)})</span>
                  <strong class="${distLu <= 0.035 ? 'rt-danger-val' : ''}">${esc(distLuTxt)}</strong>
                </div>`
              : ''
          }
        </div>
      </div>

      <div class="rt-controls-bar">
        <div class="rt-ctrl-group">
          <span class="rt-ctrl-label">${isDT ? '當沖倉位' : '波段倉位'}</span>
          <div class="rt-seg" role="group">
            ${
              isDT
                ? `
                  <button type="button" class="${!holding ? 'is-active' : ''}" data-rt-pos="FLAT">空手</button>
                  <button type="button" class="${holding && currentPosSide === 'LONG' ? 'is-active' : ''}" data-rt-pos="LONG">多單持有</button>
                  <button type="button" class="${holding && currentPosSide === 'SHORT' ? 'is-active' : ''}" data-rt-pos="SHORT">空單持有</button>
                `
                : `
                  <button type="button" class="${!holding ? 'is-active' : ''}" data-rt-pos="FLAT">空手（買進監控）</button>
                  <button type="button" class="${holding ? 'is-active' : ''}" data-rt-pos="LONG">已持倉（持有／賣出）</button>
                `
            }
          </div>
        </div>
        ${
          isDT && !holding
            ? `
              <div class="rt-ctrl-group">
                <span class="rt-ctrl-label">當沖方向</span>
                <div class="rt-seg" role="group">
                  <button type="button" class="${state.daytradeDirection === 'AUTO' ? 'is-active' : ''}" data-rt-dir="AUTO">自動(${esc(REGIME_ALLOWED_SHORT[marketRegime] || '多/空')})</button>
                  <button type="button" class="${state.daytradeDirection === 'LONG' ? 'is-active' : ''}" data-rt-dir="LONG">作多</button>
                  <button type="button" class="${state.daytradeDirection === 'SHORT' ? 'is-active' : ''}" data-rt-dir="SHORT">放空</button>
                </div>
              </div>
            `
            : ''
        }
        ${
          holding
            ? `<label class="rt-ctrl-input"><span>進場價</span><input type="number" step="0.05" id="rtEntryPriceInputV93" value="${esc(entryVal)}"></label>`
            : ''
        }
        ${
          holding && isDT
            ? `<label class="rt-ctrl-input"><span>已持倉(分)</span><input type="number" min="0" max="270" step="5" id="rtHeldMinsInputV93" value="${esc(state.heldMinutes)}"></label>`
            : ''
        }
        <div class="rt-ctrl-group">
          <span class="rt-ctrl-label">判讀時段 (${esc(evalTimeStr)})</span>
          <div class="rt-seg">
            <button type="button" class="${state.timeMode === 'live' ? 'is-active' : ''}" data-rt-time="live">即時</button>
            <button type="button" class="${state.timeMode === 'quote' ? 'is-active' : ''}" data-rt-time="quote">報價時間</button>
            <button type="button" class="${state.timeMode === 'custom' ? 'is-active' : ''}" data-rt-time="custom">自訂</button>
          </div>
          ${
            state.timeMode === 'custom'
              ? `<input type="time" id="rtCustomTimeInputV93" class="rt-time-input" value="${esc(state.customTime)}">`
              : ''
          }
        </div>
        ${
          isDT
            ? `
              <div class="rt-ctrl-group rt-guard-group">
                <span class="rt-ctrl-label">防標借避雷</span>
                <label class="rt-guard-chk"><input type="checkbox" data-rt-guard="can_daytrade_short" ${state.shortGuards.can_daytrade_short ? 'checked' : ''}>可先賣後買</label>
                <label class="rt-guard-chk"><input type="checkbox" data-rt-guard="is_disposition" ${state.shortGuards.is_disposition ? 'checked' : ''}>處置股</label>
                <label class="rt-guard-chk"><input type="checkbox" data-rt-guard="below_flat_restricted" ${state.shortGuards.below_flat_restricted ? 'checked' : ''}>平盤下禁空</label>
              </div>
            `
            : ''
        }
      </div>

      <div class="rt-metrics-grid">
        <div class="momentum-metric">
          <div class="k">證交所即時成交價</div>
          <div class="v">${fmtPrice(mis.price)} <small class="${pctCls}">${chgTxt} (${pctTxt})</small></div>
          <div class="macdplus-sub">開 ${fmtPrice(mis.open)}｜高 ${fmtPrice(mis.high)}｜低 ${fmtPrice(mis.low)}｜漲停 ${fmtPrice(snap.limit_up)}／跌停 ${fmtPrice(snap.limit_down)}</div>
        </div>
        <div class="momentum-metric">
          <div class="k">估計 VWAP / U型預估量</div>
          <div class="v">${fmtPrice(snap.est_vwap)} <small>${volRatio}x</small></div>
          <div class="macdplus-sub">U型預估 ${fmtLots(snap.est_vol)}｜累計 ${fmtLots(snap.cum_vol)}｜5日均 ${fmtLots(pre.vol_5d)}</div>
        </div>
        <div class="momentum-metric">
          <div class="k">${isDT ? '外盤比 / 內盤比 / 價差' : '外盤力道 / 五檔價差'}</div>
          <div class="v">${isDT ? `${outerPct} / ${innerPct}` : outerPct} <small>${spreadPctTxt}</small></div>
          <div class="macdplus-sub">買一 ${fmtPrice(snap.bid1)} / 賣一 ${fmtPrice(snap.ask1)}（本模式門檻 ${spreadLimitTxt}）</div>
        </div>
        ${box4Html}
      </div>

      <div class="rt-bottom-grid">
        <div class="rt-bar5m-box">
          <div class="rt-sub-title">📊 當日 5分K即時聚合狀態（共 ${esc(built.barCount)} 根）</div>
          <div class="rt-pill-row">
            <span>5分K高 / 收：<strong>${fmtPrice(snap.bar5m_high || snap.bar5m_close)} / ${fmtPrice(snap.bar5m_close)}</strong>（${snap.bar5m_is_red ? '紅K' : '黑K'}）</span>
            <span>當根量 / 前3均量：<strong>${fmtLots(snap.bar5m_vol)} / ${fmtLots(snap.bar5m_avg_vol3)}</strong></span>
            <span>連破 / 連站VWAP：<strong>${esc(snap.consec_below_vwap)} / ${esc(snap.consec_above_vwap || 0)} 根</strong></span>
            <span>反彈觸VWAP遇壓：<strong>${snap.touched_vwap_from_below ? '是（遇壓）' : '否'}</strong></span>
            <span>回測支撐(±0.5%)：<strong>${snap.touched_support ? '是（已觸及）' : '否'}</strong></span>
          </div>
          <div class="rt-rule-hint">${esc(ruleSummary)}</div>
        </div>
        <div class="rt-orderbook-box">
          <div class="rt-sub-title">📋 證交所即時五檔委買／委賣</div>
          <table class="rt-ob-table">
            <thead>
              <tr><th>買量</th><th>委買價</th><th>檔次</th><th>委賣價</th><th>賣量</th></tr>
            </thead>
            <tbody>${renderOrderBookRows(mis.bids, mis.asks)}</tbody>
          </table>
        </div>
      </div>
    `;

    host.querySelector('#rtRefreshNowBtnV93')?.addEventListener('click', () => runStockRealtimeSignalV1({ silentCode: state.code }));
    host.querySelector('#rtAutoPollBtnV93')?.addEventListener('click', () => {
      if (state.autoPoll) {
        stopAutoPoll();
        renderEvaluatedCard();
      } else {
        state.autoPoll = true;
        renderEvaluatedCard();
        state.pollTimer = setInterval(() => {
          if (!state.code || host.hidden || state.subtab !== 'realtime') {
            stopAutoPoll();
            return;
          }
          runStockRealtimeSignalV1({ silentCode: state.code, quiet: true });
        }, 10000);
      }
    });
    host.querySelector('#rtCopyAlertBtnV93')?.addEventListener('click', (e) => {
      const btn = e.currentTarget;
      if (navigator?.clipboard?.writeText && state.lastAlertText) {
        navigator.clipboard.writeText(state.lastAlertText).then(() => {
          btn.textContent = '✅ 已複製';
          setTimeout(() => {
            btn.textContent = '📋 複製警示';
          }, 2000);
        });
      }
    });

    host.querySelectorAll('[data-rt-strategy]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-rt-strategy');
        if (next === 'DAYTRADE' || next === 'SWING') {
          state.activeStrategy = next;
          renderEvaluatedCard();
        }
      });
    });

    host.querySelectorAll('[data-rt-decision]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const choice = btn.getAttribute('data-rt-decision');
        if (!choice) return;
        state.decisionIntent[modeKey] = choice;
        if (choice === 'BUY') {
          state.hasPosition[modeKey] = false;
          if (isDT) state.daytradeDirection = 'LONG';
        } else if (choice === 'HOLD') {
          state.hasPosition[modeKey] = true;
          if (!state.entryPrice[modeKey]) {
            state.entryPrice[modeKey] = String(mis.prevClose || mis.price || '');
          }
        } else if (choice === 'SELL') {
          if (isDT) {
            if (!state.hasPosition.DAYTRADE) {
              state.daytradeDirection = 'SHORT';
            } else if (!state.entryPrice.DAYTRADE) {
              state.entryPrice.DAYTRADE = String(mis.prevClose || mis.price || '');
            }
          } else {
            state.hasPosition.SWING = true;
            if (!state.entryPrice.SWING) {
              state.entryPrice.SWING = String(mis.prevClose || mis.price || '');
            }
          }
        }
        renderEvaluatedCard();
      });
    });

    host.querySelectorAll('[data-rt-pos]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.getAttribute('data-rt-pos');
        if (val === 'FLAT') {
          state.hasPosition[modeKey] = false;
          state.decisionIntent[modeKey] = 'AUTO';
        } else if (val === 'LONG' || val === 'SHORT') {
          state.hasPosition[modeKey] = true;
          state.positionSide[modeKey] = val;
          state.decisionIntent[modeKey] = 'HOLD';
          if (!state.entryPrice[modeKey]) {
            state.entryPrice[modeKey] = String(mis.prevClose || mis.price || '');
          }
        }
        renderEvaluatedCard();
      });
    });

    host.querySelectorAll('[data-rt-dir]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const dir = btn.getAttribute('data-rt-dir') || 'AUTO';
        state.daytradeDirection = dir;
        if (dir === 'LONG') state.decisionIntent.DAYTRADE = 'BUY';
        else if (dir === 'SHORT') state.decisionIntent.DAYTRADE = 'SELL';
        else state.decisionIntent.DAYTRADE = 'AUTO';
        renderEvaluatedCard();
      });
    });

    host.querySelectorAll('[data-rt-guard]').forEach((chk) => {
      chk.addEventListener('change', (e) => {
        const key = chk.getAttribute('data-rt-guard');
        if (key && key in state.shortGuards) {
          state.shortGuards[key] = Boolean(e.target.checked);
          renderEvaluatedCard();
        }
      });
    });

    host.querySelector('#rtEntryPriceInputV93')?.addEventListener('change', (e) => {
      state.entryPrice[modeKey] = e.target.value;
      renderEvaluatedCard();
    });
    host.querySelector('#rtHeldMinsInputV93')?.addEventListener('change', (e) => {
      state.heldMinutes = Math.max(0, Number(e.target.value) || 0);
      renderEvaluatedCard();
    });
    host.querySelectorAll('[data-rt-time]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.timeMode = btn.getAttribute('data-rt-time') || 'live';
        renderEvaluatedCard();
      });
    });
    host.querySelector('#rtCustomTimeInputV93')?.addEventListener('change', (e) => {
      state.customTime = e.target.value || '10:30';
      renderEvaluatedCard();
    });
  }

  function renderRealtimeIdlePrompt() {
    const host = ensureCardHost();
    if (!host) return;
    host.hidden = false;
    host.className = 'rt-signal-card';
    host.innerHTML = `
      <div class="rt-idle-box">
        <strong>⚡ 證交所雙模式即時買賣建議（雙向當沖 DAYTRADE ｜ 波段 SWING）</strong>
        <p>請在上方輸入股票代號或中文名稱（例如 <code>2330</code> 或 <code>台積電</code>），點擊「⚡ 證交所即時買賣」即可即時連線證交所取得五檔委買賣、漲跌停價、U 型預估量、ORB 開盤區間與 5分K，於上方明顯處提供 <strong>買進／持有／賣出</strong> 三態決策，並支援 <strong>多空雙向即時當沖（大盤燈號切換放空＋防標借熔斷＋13:15強制平倉）</strong> 與 <strong>波段即時模式（N字頸線／1.5x ATR／13:10尾盤確認）</strong>。</p>
      </div>
    `;
  }

  function setStockSubtab(mode, { autoRun = false } = {}) {
    const next = mode === 'realtime' ? 'realtime' : 'postclose';
    state.subtab = next;
    if (doc?.body) {
      doc.body.dataset.stockSubtab = next;
    }
    const tabs = $('stockModeTabsV93');
    if (tabs) {
      tabs.querySelectorAll('[data-stock-subtab]').forEach((btn) => {
        const active = btn.getAttribute('data-stock-subtab') === next;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
      });
    }
    const heading = $('stockPanelHeadingV93');
    if (heading) {
      heading.textContent =
        next === 'realtime'
          ? '⚡ 證交所即時買賣｜輸入股票代號或中文名稱'
          : '📊 個股盤後分析｜輸入股票代號或中文名稱';
    }
    if (next === 'postclose') {
      stopAutoPoll();
    } else {
      const host = ensureCardHost();
      if (host) host.hidden = false;
      const typed = String($('stockInput')?.value || '').trim();
      if (autoRun && typed) {
        runStockRealtimeSignalV1();
      } else if (!state.lastPayload) {
        renderRealtimeIdlePrompt();
      } else {
        renderEvaluatedCard();
      }
    }
  }

  function initSubtabs() {
    if (!doc?.body) return;
    if (!doc.body.dataset.stockSubtab) {
      doc.body.dataset.stockSubtab = 'postclose';
    }
    const tabs = $('stockModeTabsV93');
    if (tabs && !tabs.dataset.rtBound) {
      tabs.dataset.rtBound = '1';
      tabs.querySelectorAll('[data-stock-subtab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const target = btn.getAttribute('data-stock-subtab');
          setStockSubtab(target, { autoRun: target === 'realtime' });
        });
      });
    }

    const input = $('stockInput');
    if (input && !input.dataset.rtEnterBound) {
      input.dataset.rtEnterBound = '1';
      input.addEventListener(
        'keydown',
        (e) => {
          if (e.key === 'Enter' && state.subtab === 'realtime') {
            e.preventDefault();
            e.stopImmediatePropagation();
            runStockRealtimeSignalV1();
          }
        },
        true
      );
    }

    if (typeof root.analyzeStock === 'function' && !root.analyzeStock.__rtSubtabWrapped) {
      const origAnalyze = root.analyzeStock;
      const wrapped = function (...args) {
        setStockSubtab('postclose');
        return origAnalyze.apply(this, args);
      };
      wrapped.__rtSubtabWrapped = true;
      root.analyzeStock = wrapped;
    }

    new root.MutationObserver(() => {
      const ws = doc.body.getAttribute('data-workspace-v831');
      if (ws && ws !== 'stock' && state.autoPoll) {
        stopAutoPoll();
      }
    }).observe(doc.body, { attributes: true, attributeFilter: ['data-workspace-v831'] });

    setStockSubtab(state.subtab);
  }

  async function runStockRealtimeSignalV1(opts = {}) {
    if (state.loading) return;
    if (state.subtab !== 'realtime') {
      setStockSubtab('realtime');
    }
    const host = ensureCardHost();
    if (!host) return;

    const rawInput = opts.silentCode || $('stockInput')?.value || state.code;
    const code = await resolveStockCode(rawInput);
    if (!code) {
      host.hidden = false;
      host.innerHTML = `<div class="rt-error-box">⚠️ 請先在上方輸入股票代號或中文名稱（例如 <strong>2330</strong> 或 <strong>台積電</strong>），再點擊「⚡ 證交所即時買賣」。</div>`;
      return;
    }

    if (state.code !== code) {
      state.entryPrice = { DAYTRADE: '', SWING: '' };
      state.hasPosition = { DAYTRADE: false, SWING: false };
      state.positionSide = { DAYTRADE: 'LONG', SWING: 'LONG' };
      state.daytradeDirection = 'AUTO';
      state.decisionIntent = { DAYTRADE: 'AUTO', SWING: 'AUTO' };
      state.shortGuards = { can_daytrade_short: true, is_disposition: false, below_flat_restricted: false };
      state.lastPremarket = null;
      state.aggregator = null;
    }
    state.code = code;
    state.loading = true;

    const btn = $('stockRealtimeBtnV93');
    if (btn && !opts.quiet) {
      btn.disabled = true;
      btn.textContent = '⏳ 即時連線中…';
    }
    if (!opts.quiet) {
      host.hidden = false;
      host.innerHTML = `<div class="rt-loading-box">⏳ 正在串聯證交所 MIS 即時五檔 API 與 5分K，執行 <strong>${esc(code)}</strong> 當沖／波段雙模式診斷…</div>`;
    }

    try {
      const rtData = await fetchTwseRealtime(code);
      const excludeDate = rtData?.mis?.date || '';
      if (!state.lastPremarket || state.lastPayload?.code !== code) {
        state.lastPremarket = await loadPremarketForCode(code, rtData?.mis?.market || 'TWSE', excludeDate);
        if (state.lastPremarket) {
          state.shortGuards.below_flat_restricted = Boolean(state.lastPremarket.below_flat_restricted);
        }
      }
      state.lastPayload = rtData;
      renderEvaluatedCard();
    } catch (err) {
      host.hidden = false;
      host.innerHTML = `<div class="rt-error-box">❌ 無法取得 <strong>${esc(code)}</strong> 證交所即時報價：${esc(err?.message || err)}<button type="button" class="mini-btn" style="margin-left:10px" id="rtRetryBtnV93">重試</button></div>`;
      host.querySelector('#rtRetryBtnV93')?.addEventListener('click', () => runStockRealtimeSignalV1({ silentCode: code }));
    } finally {
      state.loading = false;
      if (btn && !opts.quiet) {
        btn.disabled = false;
        btn.textContent = '⚡ 證交所即時買賣';
      }
    }
  }

  if (doc) {
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', initSubtabs, { once: true });
    else initSubtabs();
  }

  root.ShitouRealtimeUiV1 = Object.freeze({
    run: runStockRealtimeSignalV1,
    setSubtab: setStockSubtab,
    stopAutoPoll,
    getState: () => state,
  });
  root.runStockRealtimeSignalV1 = runStockRealtimeSignalV1;
  root.setStockSubtabV93 = setStockSubtab;
})(globalThis);
