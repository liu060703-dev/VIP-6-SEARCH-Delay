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
    backtestOpen: true,
    backtestMode: 'auto', // 'auto' | 'manual'
    backtestEntryTime: '09:20',
    backtestSide: 'LONG', // 'LONG' | 'SHORT'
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

  function renderIntradayBacktestSection(replay, isDT, mis) {
    if (!replay || !replay.barCount) {
      return `
        <div class="rt-bt-box" id="rtBacktestBoxV94">
          <div class="rt-bt-head">
            <span class="rt-sub-title">⏪ 當日時間與訊號回測（5分K逐根重播）</span>
          </div>
          <div class="rt-bt-empty">尚未取得當日 5 分 K 序列，暫無法執行當日訊號回測。</div>
        </div>
      `;
    }
    const sum = replay.summary || {};
    const availTimes = Array.isArray(sum.availableTimes) && sum.availableTimes.length ? sum.availableTimes : ['09:20'];
    const curManualTime = availTimes.includes(state.backtestEntryTime) ? state.backtestEntryTime : availTimes[0];
    const pnlNum = Number(sum.totalPnlPct) || 0;
    const pnlCls = pnlNum > 0 ? 'ux-up' : pnlNum < 0 ? 'ux-down' : '';
    const pnlTxt = `${pnlNum > 0 ? '+' : ''}${pnlNum.toFixed(2)}%`;

    const actionLabels = {
      BUY_DAYTRADE: '當沖作多進場',
      SHORT_ORB_BREAK: '破ORB低放空',
      SHORT_VWAP_REJECT: '反彈不過VWAP空',
      BUY_BREAKOUT: '破N字頸線買進',
      BUY_PULLBACK: '回測支撐買進',
      MANUAL_BUY: '模擬時間作多',
      MANUAL_SHORT: '模擬時間放空',
      TAKE_PROFIT: '達1R停利出場',
      TRIM: '爆量分批減碼',
      STOP_LOSS_SOFT: '軟停損出場',
      STOP_LOSS_HARD: '硬停損出場',
      FORCE_CLOSE: '13:15強制平倉',
      FORCE_COVER_SQUEEZE: '防標借強制回補',
    };

    const rowsHtml = replay.events.length
      ? `
        <div class="rt-bt-table-wrap">
          <table class="rt-bt-table">
            <thead>
              <tr>
                <th>觸發時間</th>
                <th>動作</th>
                <th>方向</th>
                <th>訊號</th>
                <th>價位</th>
                <th>模擬損益</th>
                <th>觸發條件說明</th>
              </tr>
            </thead>
            <tbody>
              ${replay.events
                .map((ev) => {
                  const typeCls = ev.type === 'ENTRY' ? 'is-entry' : ev.type === 'TRIM' ? 'is-trim' : 'is-exit';
                  const typeTxt = ev.type === 'ENTRY' ? '進場' : ev.type === 'TRIM' ? '減碼' : '出場';
                  const sideTxt = ev.side === 'SHORT' ? '🔻 空' : '🔺 多';
                  const evPnl =
                    ev.pnl_pct !== undefined
                      ? `<span class="${ev.pnl_pct > 0 ? 'ux-up' : ev.pnl_pct < 0 ? 'ux-down' : ''}">${ev.pnl_pct > 0 ? '+' : ''}${ev.pnl_pct.toFixed(2)}%${ev.held_minutes ? ` <small>(${ev.held_minutes}分)</small>` : ''}</span>`
                      : '—';
                  return `
                    <tr>
                      <td class="rt-bt-time"><strong>${esc(ev.time)}</strong></td>
                      <td><span class="rt-bt-badge ${typeCls}">${typeTxt}</span></td>
                      <td>${sideTxt}</td>
                      <td><strong>${esc(actionLabels[ev.action] || ev.action)}</strong>${ev.priority === 'CRITICAL' ? ' <em class="rt-critical-pill">CRITICAL</em>' : ''}</td>
                      <td class="rt-bt-num">${fmtPrice(ev.price)}</td>
                      <td class="rt-bt-num">${evPnl}</td>
                      <td class="rt-bt-reason">${esc(ev.reason)}</td>
                    </tr>
                  `;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      `
      : `
        <div class="rt-bt-empty">
          <span>今日 ${esc(replay.firstTime)}–${esc(replay.lastTime)} 逐根 5 分 K 未觸發完整${isDT ? '當沖' : '波段'}進場門檻（嚴格過濾雜訊，無假訊號進場）。</span>
          <button type="button" class="mini-btn rt-mini-btn rt-bt-sim-btn" id="rtBtQuickSimBtnV94">🎯 以 ${esc(curManualTime)} 模擬進場回測出場時間</button>
        </div>
      `;

    const openHtml = replay.openPosition
      ? `<div class="rt-bt-open-note">📌 至收盤 <strong>${esc(replay.openPosition.last_time)}</strong>（${fmtPrice(replay.openPosition.last_price)}）仍持有 ${replay.openPosition.side === 'SHORT' ? '空單' : '多單'}（自 ${esc(replay.openPosition.entry_time)} @ ${fmtPrice(replay.openPosition.entry_price)} 進場，持倉 ${esc(replay.openPosition.held_minutes)} 分，未平倉損益 <strong class="${replay.openPosition.pnl_pct > 0 ? 'ux-up' : replay.openPosition.pnl_pct < 0 ? 'ux-down' : ''}">${replay.openPosition.pnl_pct > 0 ? '+' : ''}${replay.openPosition.pnl_pct.toFixed(2)}%</strong>）。</div>`
      : '';

    return `
      <div class="rt-bt-box" id="rtBacktestBoxV94">
        <div class="rt-bt-head">
          <div class="rt-bt-title-wrap">
            <span class="rt-sub-title">⏪ 當日時間與訊號回測（${esc(mis?.date || '當日')}｜${esc(replay.firstTime)}–${esc(replay.lastTime)}｜${esc(replay.barCount)} 根 5分K）</span>
            <div class="rt-bt-summary">
              <span>進場 <strong>${esc(sum.entryCount)}</strong> 次</span>
              <span>出場 <strong>${esc(sum.exitCount)}</strong> 次</span>
              <span>模擬累計 <strong class="${pnlCls}">${esc(pnlTxt)}</strong></span>
            </div>
          </div>
          <div class="rt-bt-controls">
            <div class="rt-seg" role="group" aria-label="回測模式">
              <button type="button" class="${state.backtestMode === 'auto' ? 'is-active' : ''}" data-rt-bt-mode="auto">自動偵測訊號</button>
              <button type="button" class="${state.backtestMode === 'manual' ? 'is-active' : ''}" data-rt-bt-mode="manual">指定時間進場模擬</button>
            </div>
            ${
              state.backtestMode === 'manual'
                ? `
                  <label class="rt-bt-select-wrap">
                    <span>進場時間</span>
                    <select id="rtBtTimeSelectV94" class="rt-bt-select">
                      ${availTimes.map((t) => `<option value="${esc(t)}" ${t === curManualTime ? 'selected' : ''}>${esc(t)}</option>`).join('')}
                    </select>
                  </label>
                  ${
                    isDT
                      ? `<div class="rt-seg" role="group" aria-label="模擬進場方向">
                          <button type="button" class="${state.backtestSide === 'LONG' ? 'is-active' : ''}" data-rt-bt-side="LONG">作多</button>
                          <button type="button" class="${state.backtestSide === 'SHORT' ? 'is-active' : ''}" data-rt-bt-side="SHORT">放空</button>
                        </div>`
                      : ''
                  }
                `
                : ''
            }
          </div>
        </div>
        ${rowsHtml}
        ${openHtml}
      </div>
    `;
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

    const evalTimeStr = getTaipeiHHMM();
    const built = Engine.buildSnapshotFromMisAnd5m({
      mis,
      bars5m: payload.bars5m || [],
      premarket: pre,
      nowTime: evalTimeStr,
      aggregator: state.aggregator,
    });
    state.aggregator = built.aggregator;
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
    const replay =
      typeof Engine.replayIntradaySignals === 'function'
        ? Engine.replayIntradaySignals({
            bars5m: payload.bars5m || [],
            mis,
            premarket: pre,
            mode: state.activeStrategy,
            marketRegime,
            directionOverride: isDT ? dtDirOverride : null,
            manualEntryTime: state.backtestMode === 'manual' ? state.backtestEntryTime : '',
            manualEntrySide: isDT ? state.backtestSide : 'LONG',
          })
        : null;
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
          <button type="button" class="mini-btn rt-mini-btn ${state.backtestOpen ? 'is-active' : ''}" id="rtBacktestBtnV94">⏪ 當日訊號回測</button>
          <button type="button" class="mini-btn rt-mini-btn" id="rtCopyAlertBtnV93">📋 複製警示</button>
          <button type="button" class="mini-btn rt-mini-btn rt-help-trigger" id="rtHelpBtnV94" aria-haspopup="dialog">📖 使用說明</button>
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

      ${state.backtestOpen ? renderIntradayBacktestSection(replay, isDT, mis) : ''}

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
    host.querySelector('#rtHelpBtnV94')?.addEventListener('click', openRealtimeHelpModal);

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
    host.querySelector('#rtBacktestBtnV94')?.addEventListener('click', () => {
      state.backtestOpen = !state.backtestOpen;
      renderEvaluatedCard();
      if (state.backtestOpen) {
        host.querySelector('#rtBacktestBoxV94')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
    host.querySelectorAll('[data-rt-bt-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = btn.getAttribute('data-rt-bt-mode');
        if (nextMode === 'auto' || nextMode === 'manual') {
          state.backtestMode = nextMode;
          const avail = replay?.summary?.availableTimes || [];
          if (nextMode === 'manual' && avail.length && !avail.includes(state.backtestEntryTime)) {
            state.backtestEntryTime = avail[0];
          }
          renderEvaluatedCard();
        }
      });
    });
    host.querySelector('#rtBtTimeSelectV94')?.addEventListener('change', (e) => {
      state.backtestEntryTime = e.target.value || '09:20';
      renderEvaluatedCard();
    });
    host.querySelectorAll('[data-rt-bt-side]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextSide = btn.getAttribute('data-rt-bt-side');
        if (nextSide === 'LONG' || nextSide === 'SHORT') {
          state.backtestSide = nextSide;
          renderEvaluatedCard();
        }
      });
    });
    host.querySelector('#rtBtQuickSimBtnV94')?.addEventListener('click', () => {
      const avail = replay?.summary?.availableTimes || [];
      if (avail.length && !avail.includes(state.backtestEntryTime)) {
        state.backtestEntryTime = avail[0];
      }
      state.backtestMode = 'manual';
      renderEvaluatedCard();
    });
  }

  function closeRealtimeHelpModal() {
    const modal = $('rtHelpModalV94');
    if (!modal) return;
    modal.hidden = true;
    modal.classList.remove('is-open');
    if (doc?.body) doc.body.classList.remove('rt-help-modal-open');
  }

  function ensureRealtimeHelpModal() {
    let modal = $('rtHelpModalV94');
    if (modal) return modal;
    if (!doc?.body) return null;
    modal = doc.createElement('div');
    modal.id = 'rtHelpModalV94';
    modal.className = 'rt-help-modal';
    modal.hidden = true;
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'rtHelpModalTitleV94');
    modal.innerHTML = `
      <div class="rt-help-backdrop" data-rt-help-close="1"></div>
      <div class="rt-help-dialog">
        <div class="rt-help-head">
          <strong id="rtHelpModalTitleV94">📖 ⚡ 證交所即時買賣｜功能使用說明</strong>
          <button type="button" class="rt-help-close" data-rt-help-close="1" aria-label="關閉使用說明">✕</button>
        </div>
        <div class="rt-help-body">
          <section class="rt-help-sec">
            <h4>1. 快速操作流程</h4>
            <ul>
              <li>於上方輸入 4 碼股票代號或中文名稱（如 <code>2330</code>、<code>台積電</code>），按下 <strong>「⚡ 證交所即時買賣」</strong> 即可連線證交所 MIS 取得即時成交價、五檔委買賣、漲跌停價與當日 5 分 K。</li>
              <li>盤中可開啟 <strong>「⏱️ 每10秒監控」</strong> 自動輪詢，或點擊 <strong>「📋 複製警示」</strong> 一鍵複製含價位／停損／目標的標準化警示文字。</li>
              <li>點擊 <strong>「⏪ 當日訊號回測」</strong> 可逐根重播當日 5 分 K，列出自動觸發的進場／出場／減碼精確時間點與模擬損益，亦可切換「指定時間進場模擬」檢查任一時間進場後的停損／停利／強制平倉時間。</li>
            </ul>
          </section>

          <section class="rt-help-sec">
            <h4>2. 三態決策列（🔴 買進 ／ 🟡 持有 ／ 🟢 賣出）</h4>
            <ul>
              <li><strong>系統建議標章</strong>：系統會依即時價格、量能與風控規則，在對應決策卡上自動點亮「系統建議」。</li>
              <li><strong>🔴 買進</strong>：切換至空手作多進場檢核（當沖破 ORB 高、波段突破 N 字頸線或回測支撐）。</li>
              <li><strong>🟡 持有</strong>：切換至持倉防守管理，可輸入實際「進場價」與「已持倉分鐘數」，即時監控硬停損、軟停損與時間停損。</li>
              <li><strong>🟢 賣出</strong>：當沖模式下可檢視放空雙劇本與防標借風險；波段模式下立即檢視破線停損與爆量分批減碼（TRIM）條件。</li>
            </ul>
          </section>

          <section class="rt-help-sec">
            <h4>3. ⚡ 當沖即時模式（DAYTRADE — 多空雙向）</h4>
            <ul>
              <li><strong>大盤燈號自動分流</strong>：🟢 綠燈作多、🟡 黃燈多空雙向、🔴 紅燈專走放空（亦可於「當沖方向」手動切換作多／放空）。</li>
              <li><strong>作多進場（09:15–11:30）</strong>：站穩 VWAP ＋ 突破 ORB 開盤高點 ＋ U 型預估量 ≥ 5 日均量 1.8 倍 ＋ 外盤比 ≥ 62% ＋ 紅 5 分 K ＋ 五檔價差 ≤ 0.35%。</li>
              <li><strong>放空雙劇本（09:15–11:30）</strong>：<strong>S1 破 ORB 低</strong>（壓於 VWAP 下＋內盤比 ≥ 62%＋黑 K＋量 ≥ 1.8x）；<strong>S2 反彈不過 VWAP</strong>（跌破後反彈觸及均價線遇壓收黑＋內盤比 ≥ 58%＋當根 5 分 K 出量）。</li>
              <li><strong>防標借避雷＆持倉熔斷優先序</strong>：
                <br>① <strong>防鎖漲停標借強制回補 (CRITICAL)</strong>：空單距漲停 ≤ 2.5%、漲幅 ≥ 7.5% 或賣一歸零鎖漲停，立即市價回補；空手距漲停 ≤ 3.5% 或禁先賣後買／處置股／平盤下禁空一律跳過放空。
                <br>② <strong>13:15 強制平倉 (CRITICAL)</strong>：多空皆於 13:15 強制結清不留倉。
                <br>③ <strong>0.6x ATR / ORB 硬停損 (CRITICAL)</strong> ＞ <strong>1R 停利</strong>（買氣／殺盤鈍化＜48%）＞ <strong>30 分鐘時間停損</strong> ＞ <strong>連 2 根 5 分 K 破／站回 VWAP</strong>。
              </li>
            </ul>
          </section>

          <section class="rt-help-sec">
            <h4>4. 📈 波段即時模式（SWING）</h4>
            <ul>
              <li><strong>劇本 A（09:20–11:30 突破）</strong>：帶量突破日線 N 字頸線 ＋ 站穩 VWAP ＋ U 型預估量 ≥ 1.5x ＋ 外盤比 ≥ 60% ＋ 紅 5 分 K（價差 ≤ 0.50%）。</li>
              <li><strong>劇本 B（10:00–13:15 回測）</strong>：回測 VWAP 或 HVN 支撐區（±0.5%）有守 ＋ 5 分 K 補量重站 VWAP ＋ 外盤比 ≥ 55%。</li>
              <li><strong>持倉風控優先序</strong>：破日線關鍵低點 <code>KEY_LOW</code> 或 <code>1.5x ATR</code> 硬停損 (CRITICAL) ＞ <code>13:10</code> 尾盤失守 MA5／20MA 中軌 ＞ 連 2 根 5 分 K 破 VWAP ＞ 達標 1.5x ATR 且爆量 ≥ 2.5x 並自高點回吐 ≥ 3% 建議分批減碼（<code>TRIM</code>）。</li>
            </ul>
          </section>

          <section class="rt-help-sec">
            <h4>5. 核心盤中指標速查</h4>
            <ul>
              <li><strong>估計 VWAP</strong>：當日成交量加權均價線，作為盤中多空分水嶺。</li>
              <li><strong>U 型預估量</strong>：依台股開盤後分鐘數對照經驗 U 型成交量曲線，推估全日成交張數並與 5 日均量比較。</li>
              <li><strong>外盤比 / 內盤比</strong>：依成交價貼近賣一或買一歸類主動買盤（外盤）與主動倒貨（內盤）比例。</li>
              <li><strong>ORB 開盤區間</strong>：09:00–09:15 前 15 分鐘最高／最低價，用來界定當沖突破與防守邊界。</li>
              <li><strong>距漲停緩衝</strong>：現價距離當日漲停價（TWSE <code>u</code>）的剩餘空間，放空時用以控管嘎空與標借風險。</li>
            </ul>
          </section>
        </div>
        <div class="rt-help-foot">
          <span class="rt-help-note">※ 本模組為量化規則與風險控制輔助工具，非投資建議；實單交易請留意流動性與券源狀況。</span>
          <button type="button" class="mini-btn rt-mini-btn is-active" data-rt-help-close="1">我知道了</button>
        </div>
      </div>
    `;
    modal.querySelectorAll('[data-rt-help-close]').forEach((el) => {
      el.addEventListener('click', closeRealtimeHelpModal);
    });
    doc.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !modal.hidden) closeRealtimeHelpModal();
    });
    doc.body.appendChild(modal);
    return modal;
  }

  function openRealtimeHelpModal() {
    const modal = ensureRealtimeHelpModal();
    if (!modal) return;
    modal.hidden = false;
    modal.classList.add('is-open');
    if (doc?.body) doc.body.classList.add('rt-help-modal-open');
  }

  function renderRealtimeIdlePrompt() {
    const host = ensureCardHost();
    if (!host) return;
    host.hidden = false;
    host.className = 'rt-signal-card';
    host.innerHTML = `
      <div class="rt-idle-box">
        <div class="rt-idle-head">
          <strong>⚡ 證交所雙模式即時買賣建議（雙向當沖 DAYTRADE ｜ 波段 SWING）</strong>
          <button type="button" class="mini-btn rt-mini-btn rt-help-trigger" id="rtHelpBtnV94" aria-haspopup="dialog">📖 使用說明</button>
        </div>
        <p>請在上方輸入股票代號或中文名稱（例如 <code>2330</code> 或 <code>台積電</code>），點擊「⚡ 證交所即時買賣」即可即時連線證交所取得五檔委買賣、漲跌停價、U 型預估量、ORB 開盤區間與 5分K，於上方明顯處提供 <strong>買進／持有／賣出</strong> 三態決策，並支援 <strong>多空雙向即時當沖（大盤燈號切換放空＋防標借熔斷＋13:15強制平倉）</strong> 與 <strong>波段即時模式（N字頸線／1.5x ATR／13:10尾盤確認）</strong>。</p>
      </div>
    `;
    host.querySelector('#rtHelpBtnV94')?.addEventListener('click', openRealtimeHelpModal);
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
      state.backtestMode = 'auto';
      state.backtestEntryTime = '09:20';
      state.backtestSide = 'LONG';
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
    openHelp: openRealtimeHelpModal,
    closeHelp: closeRealtimeHelpModal,
    stopAutoPoll,
    getState: () => state,
  });
  root.runStockRealtimeSignalV1 = runStockRealtimeSignalV1;
  root.setStockSubtabV93 = setStockSubtab;
})(globalThis);
