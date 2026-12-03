/* ============================================================================
 * 孫悟空STOCK V9.3｜個股分頁「證交所即時 API＋買進賣出建議」互動模組 (realtime-signal-ui-v1.js)
 * ----------------------------------------------------------------------------
 * - 獨立掛載於「🔎 個股分析」搜尋列按鍵 (#stockRealtimeBtnV93)
 * - 串聯 vip-6-market-api (?market=TWSE_REALTIME&code=XXXX) 取得證交所 MIS 即時五檔＋當日 5分K
 * - 串接 ShitouRealtimeSignalV1.evaluateRealtimeSignal (1:1 Python 買進／賣出／減碼／停損規則)
 * ============================================================================ */
(function (root) {
  'use strict';
  const doc = root.document;
  if (!doc) return;

  const MARKET_API_BASE = 'https://vip-6-market-api.liu060703.workers.dev';
  const STOCK_API_BASE = 'https://vip-6-stock-api.liu060703.workers.dev';

  const ACTION_META = {
    BUY_BREAKOUT: { label: '買進・強勢突破', badge: 'BUY_BREAKOUT', tone: 'buy', icon: '🚀' },
    BUY_PULLBACK: { label: '買進・回測轉強', badge: 'BUY_PULLBACK', tone: 'buy', icon: '🎯' },
    HOLD: { label: '續抱防守', badge: 'HOLD', tone: 'hold', icon: '🛡️' },
    TRIM: { label: '分批減碼', badge: 'TRIM', tone: 'warn', icon: '✂️' },
    STOP_LOSS_SOFT: { label: '警戒出場（軟停損）', badge: 'STOP_LOSS_SOFT', tone: 'sell', icon: '⚠️' },
    STOP_LOSS_HARD: { label: '強制停損出場', badge: 'STOP_LOSS_HARD', tone: 'sell', icon: '🛑' },
    WATCH: { label: '觀望留意', badge: 'WATCH', tone: 'warn', icon: '👀' },
    WAIT: { label: '等待觸發', badge: 'WAIT', tone: 'wait', icon: '⏳' },
    DATA_STALE: { label: '無有效成交價', badge: 'DATA_STALE', tone: 'err', icon: '❌' },
  };

  const state = {
    subtab: 'postclose', // 'postclose' | 'realtime'
    code: '',
    loading: false,
    autoPoll: false,
    pollTimer: null,
    posMode: 'none', // 'none' | 'daytrade' | 'swing'
    entryPrice: '',
    timeMode: 'live', // 'live' | 'quote' | 'custom'
    customTime: '10:30',
    lastPayload: null,
    lastPremarket: null,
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

    // Lookup Chinese name via shared latest.json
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

  async function loadPremarketForCode(code, excludeDate) {
    const Engine = root.ShitouRealtimeSignalV1;
    if (!Engine) return null;

    // 1. Check local research verified daily series first (fast & zero external latency)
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
          return Engine.computePremarketCache(series, { excludeDate, volumeInShares: true });
        }
      }
    } catch {
      /* fallback to stock worker */
    }

    // 2. Fallback to stock-api Worker (DAILY_ONLY)
    try {
      const res = await fetchJson(`${STOCK_API_BASE}/?stock=${encodeURIComponent(code)}&mode=DAILY_ONLY`, 12000);
      const series = res.data?.dailySeries || res.data?.canonicalBars || [];
      if (series.length >= 10) {
        return Engine.computePremarketCache(series, { excludeDate, volumeInShares: true });
      }
    } catch {
      /* fallback null */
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
    host.setAttribute('aria-label', '證交所即時報價與買進賣出建議');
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

  function buildPositionObj(fallbackPrice) {
    if (state.posMode === 'none') return null;
    const ep = Number(state.entryPrice);
    return {
      entry_price: Number.isFinite(ep) && ep > 0 ? ep : Number(fallbackPrice) || 0,
      is_daytrade: state.posMode === 'daytrade',
    };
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
    const pre = state.lastPremarket || {
      asOfDate: '—',
      N_HIGH: mis.high || mis.price || 0,
      KEY_LOW: mis.low || mis.prevClose || 0,
      HVN_SUPPORT: mis.low || mis.prevClose || 0,
      HVN_RESIST: mis.high || mis.price || 0,
      ATR14: Math.max(0.5, Math.round(((mis.high || mis.price || 100) - (mis.low || mis.price || 100)) * 100) / 100),
      VOL_5D: mis.volumeLots || 1000,
      BB_UPPER: mis.high || mis.price || 0,
      BB_MID: mis.prevClose || mis.price || 0,
      MA5: mis.prevClose || mis.price || 0,
    };

    const evalTimeStr = getEvalTimeString(mis);
    const derived = Engine.deriveRealtimeAndBar5m({
      mis,
      bars5m: payload.bars5m || [],
      premarket: pre,
      nowTime: evalTimeStr,
    });
    const position = buildPositionObj(mis.prevClose || mis.price);
    const sig = Engine.evaluateRealtimeSignal({
      now_time: evalTimeStr,
      premarket: pre,
      rt: derived.rt,
      bar5m: derived.bar5m,
      position,
    });

    const meta = ACTION_META[sig.action] || ACTION_META.WAIT;
    const pctNum = Number(mis.pct);
    const pctCls = pctNum > 0 ? 'ux-up' : pctNum < 0 ? 'ux-down' : '';
    const pctTxt = Number.isFinite(pctNum) ? `${pctNum >= 0 ? '+' : ''}${pctNum.toFixed(2)}%` : '—';
    const chgTxt = Number.isFinite(Number(mis.change)) ? `${mis.change >= 0 ? '+' : ''}${mis.change}` : '—';
    const spreadPctTxt = Number.isFinite(sig.spread_pct) ? `${(sig.spread_pct * 100).toFixed(2)}%` : '—';
    const volRatio = pre.VOL_5D > 0 ? (derived.rt.est_vol / pre.VOL_5D).toFixed(2) : '—';
    const outerPct = `${(derived.rt.outer_ratio * 100).toFixed(1)}%`;

    const updatedLocal = new Date(payload.fetchedAt || Date.now()).toLocaleTimeString('zh-TW', { hour12: false });

    host.hidden = false;
    host.innerHTML = `
      <div class="rt-head">
        <div class="rt-head-left">
          <span class="rt-live-dot ${state.autoPoll ? 'is-live' : ''}"></span>
          <strong class="rt-title">${esc(mis.code)} ${esc(mis.name)}</strong>
          <span class="rt-tag">${mis.market === 'TPEx' ? '上櫃' : '上市'}</span>
          <span class="rt-tag">${esc(payload.source || 'TWSE MIS')}</span>
          <span class="rt-meta">報價 ${esc(mis.date || '—')} ${esc(mis.time || '—')}｜抓取 ${esc(updatedLocal)}（${esc(payload.elapsedMs ?? '—')}ms）</span>
        </div>
        <div class="rt-head-actions">
          <button type="button" class="mini-btn rt-mini-btn" id="rtRefreshNowBtnV93">🔄 立即更新</button>
          <button type="button" class="mini-btn rt-mini-btn ${state.autoPoll ? 'is-active' : ''}" id="rtAutoPollBtnV93">${state.autoPoll ? '⏸ 停止10秒輪詢' : '⏱️ 每10秒監控'}</button>
          <button type="button" class="mini-btn rt-close-btn" id="rtCloseCardBtnV93" aria-label="關閉即時視窗">✕</button>
        </div>
      </div>

      <div class="rt-signal-banner is-${meta.tone}">
        <div class="rt-signal-main">
          <span class="rt-signal-badge is-${meta.tone}">${meta.icon} ${esc(meta.label)} <small>${esc(meta.badge)}</small></span>
          <div class="rt-signal-reason">${esc(sig.reason)}</div>
        </div>
        <div class="rt-signal-stop">
          <span>防守停損參考 (stop_price)</span>
          <strong>${sig.stop_price ? fmtPrice(sig.stop_price) : '—'}</strong>
        </div>
      </div>

      <div class="rt-controls-bar">
        <div class="rt-ctrl-group">
          <span class="rt-ctrl-label">持倉狀態</span>
          <div class="rt-seg" role="group" aria-label="持倉模式切換">
            <button type="button" class="${state.posMode === 'none' ? 'is-active' : ''}" data-rt-pos="none">空手（買進判斷）</button>
            <button type="button" class="${state.posMode === 'daytrade' ? 'is-active' : ''}" data-rt-pos="daytrade">當沖持倉 (0.6x ATR)</button>
            <button type="button" class="${state.posMode === 'swing' ? 'is-active' : ''}" data-rt-pos="swing">波段持倉 (1.5x ATR)</button>
          </div>
        </div>
        ${
          state.posMode !== 'none'
            ? `<label class="rt-ctrl-input"><span>進場價</span><input type="number" step="0.05" id="rtEntryPriceInputV93" value="${esc(state.entryPrice || mis.prevClose || mis.price || '')}"></label>`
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
      </div>

      <div class="rt-metrics-grid">
        <div class="momentum-metric">
          <div class="k">證交所即時成交價</div>
          <div class="v">${fmtPrice(mis.price)} <small class="${pctCls}">${chgTxt} (${pctTxt})</small></div>
          <div class="macdplus-sub">開 ${fmtPrice(mis.open)}｜高 ${fmtPrice(mis.high)}｜低 ${fmtPrice(mis.low)}｜昨收 ${fmtPrice(mis.prevClose)}</div>
        </div>
        <div class="momentum-metric">
          <div class="k">估計均價線 VWAP / 預估量</div>
          <div class="v">${fmtPrice(derived.rt.est_vwap)} <small>${volRatio}x</small></div>
          <div class="macdplus-sub">預估 ${fmtLots(derived.rt.est_vol)}｜累計 ${fmtLots(derived.rt.cum_vol)}｜5日均 ${fmtLots(pre.VOL_5D)}</div>
        </div>
        <div class="momentum-metric">
          <div class="k">外盤力道 / 五檔價差</div>
          <div class="v">${outerPct} <small>${spreadPctTxt}</small></div>
          <div class="macdplus-sub">買一 ${fmtPrice(derived.rt.bid1)} / 賣一 ${fmtPrice(derived.rt.ask1)}（門檻 ≤ 0.50%）</div>
        </div>
        <div class="momentum-metric">
          <div class="k">盤前結構基準 (${esc(pre.asOfDate)})</div>
          <div class="v">${fmtPrice(pre.N_HIGH)} / ${fmtPrice(pre.KEY_LOW)}</div>
          <div class="macdplus-sub">MA5 ${fmtPrice(pre.MA5)}｜ATR14 ${fmtPrice(pre.ATR14)}｜HVN ${fmtPrice(pre.HVN_SUPPORT)}~${fmtPrice(pre.HVN_RESIST)}</div>
        </div>
      </div>

      <div class="rt-bottom-grid">
        <div class="rt-bar5m-box">
          <div class="rt-sub-title">📊 當日 5分K即時狀態（共 ${esc(derived.bar5m.barCount)} 根）</div>
          <div class="rt-pill-row">
            <span>5分K收盤：<strong>${fmtPrice(derived.bar5m.close)}</strong>（${derived.bar5m.is_red ? '紅K' : '黑K'}）</span>
            <span>當根量 / 前3均量：<strong>${fmtLots(derived.bar5m.vol)} / ${fmtLots(derived.bar5m.avg_vol_3)}</strong></span>
            <span>連破VWAP：<strong>${esc(derived.bar5m.consec_below_vwap)} 根</strong></span>
            <span>回測支撐：<strong>${derived.bar5m.touched_support ? '是（有守）' : '否'}</strong></span>
          </div>
          <div class="rt-rule-hint">規則引擎：<code>evaluate_realtime_signal</code>｜空手進場時段 09:20–13:15（突破 ≤11:30、回測 ≥10:00）；持倉優先執行 KEY_LOW / ATR 移動停損 / 連2根破VWAP / 13:10失守MA5 / 1.5ATR爆量減碼。</div>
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
          if (!state.code || host.hidden) {
            stopAutoPoll();
            return;
          }
          runStockRealtimeSignalV1({ silentCode: state.code, quiet: true });
        }, 10000);
      }
    });
    host.querySelector('#rtCloseCardBtnV93')?.addEventListener('click', () => {
      stopAutoPoll();
      host.hidden = true;
    });

    host.querySelectorAll('[data-rt-pos]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.posMode = btn.getAttribute('data-rt-pos') || 'none';
        if (state.posMode !== 'none' && !state.entryPrice) {
          state.entryPrice = String(mis.prevClose || mis.price || '');
        }
        renderEvaluatedCard();
      });
    });
    host.querySelector('#rtEntryPriceInputV93')?.addEventListener('change', (e) => {
      state.entryPrice = e.target.value;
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
    host.innerHTML = `
      <div class="rt-idle-box">
        <strong>⚡ 證交所即時買賣建議（TWSE MIS 即時五檔＋5分K）</strong>
        <p>請在上方輸入股票代號或中文名稱（例如 <code>2330</code> 或 <code>台積電</code>），點擊「⚡ 證交所即時買賣」即可即時連線證交所取得五檔委買賣、估計 VWAP、當日 5分K，並依 <code>evaluate_realtime_signal</code> 規則輸出即時買進／賣出／減碼／停損建議。</p>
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

    // Enter key inside #stockInput respects active subtab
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

    // Wrap analyzeStock so any post-close analysis trigger switches to postclose subtab cleanly
    if (typeof root.analyzeStock === 'function' && !root.analyzeStock.__rtSubtabWrapped) {
      const origAnalyze = root.analyzeStock;
      const wrapped = function (...args) {
        setStockSubtab('postclose');
        return origAnalyze.apply(this, args);
      };
      wrapped.__rtSubtabWrapped = true;
      root.analyzeStock = wrapped;
    }

    // Stop polling automatically when leaving the stock workspace tab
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
      state.entryPrice = '';
      state.lastPremarket = null;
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
      host.innerHTML = `<div class="rt-loading-box">⏳ 正在串聯證交所 MIS 即時五檔 API 與 5分K，計算 <strong>${esc(code)}</strong> 即時買進／賣出建議…</div>`;
    }

    try {
      const rtData = await fetchTwseRealtime(code);
      const excludeDate = rtData?.mis?.date || '';
      if (!state.lastPremarket || state.lastPayload?.code !== code) {
        state.lastPremarket = await loadPremarketForCode(code, excludeDate);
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
