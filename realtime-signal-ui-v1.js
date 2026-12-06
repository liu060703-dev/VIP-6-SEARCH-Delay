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
  const RADAR_STORAGE_KEY = 'shitou_rt_radar_watchlist_v96';
  const RADAR_SWING_STORAGE_KEY = 'shitou_rt_radar_swing_watchlist_v95';
  const NOTIFY_STORAGE_KEY = 'shitou_rt_desktop_notify_v95';
  const RADAR_MAX_CODES = 12;
  const RADAR_POPULAR_PRESET = ['2330', '2317', '2454', '2382', '3231', '2603', '2303', '2881'];
  const SWING_STRATEGY_SOURCES = [
    { key: 'ALL', label: '全部篩選策略（共振優先）', short: '全策略' },
    { key: 'momentum', label: '🚀 主升段', short: '🚀主升' },
    { key: 'strong', label: '🔥 強勢飆股', short: '🔥飆股' },
    { key: 'macdPlus', label: '📊 MACD+', short: '📊MACD+' },
    { key: 'aiScreener', label: '🤖 AI篩選', short: '🤖AI篩選' },
  ];

  const ACTION_META = {
    BUY_DAYTRADE: { label: '當沖買進・突破ORB', badge: 'BUY_DAYTRADE', tone: 'buy', icon: '⚡' },
    BUY_VWAP_PULLBACK: { label: '當沖買進・回測VWAP有守', badge: 'BUY_VWAP_PULLBACK', tone: 'buy', icon: '🎯' },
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
    posExtreme: { DAYTRADE: { high: null, low: null }, SWING: { high: null, low: null } },
    heldMinutes: 15,
    enableTimeStop: false, // 預設關閉，採純軟硬停損；勾選開啟 45 分鐘保本時間停損
    backtestOpen: true,
    backtestMode: 'auto', // 'auto' | 'manual'
    backtestEntryTime: '09:20',
    backtestSide: 'LONG', // 'LONG' | 'SHORT'
    lastPayload: null,
    lastPremarket: null,
    aggregator: null,
    lastAlertText: '',
    radar: {
      mode: 'DAYTRADE', // 'DAYTRADE' | 'SWING'
      initialized: false,
      codes: [],
      direction: 'AUTO', // 'AUTO' | 'LONG' | 'SHORT'
      scanning: false,
      progressDone: 0,
      progressTotal: 0,
      autoPoll: false,
      pollTimer: null,
      lastScanAt: null,
      sourceNote: '',
      rows: [],
      premarketCache: {},
      sourceTags: {}, // code -> '當沖多' | '當沖空' | '強勢' | '主升' | 'MACD+'
      swing: {
        initialized: false,
        strategySource: 'ALL', // 'ALL' | 'momentum' | 'strong' | 'macdPlus' | 'aiScreener'
        codes: [],
        sourceNote: '',
        rows: [],
        lastScanAt: null,
        sourceTags: {}, // code -> '🚀主升＋🤖AI'
        strategyPlans: {}, // code -> { strategies, grade, score, actionTag, triggerPrice, stopLoss, maxGapUpPrice, trackLabel }
        allPlansIndex: {}, // full postclose-hub index across all 4 swing strategies for manual-added codes
      },
    },
    notify: {
      enabled: false,
      seenKeys: new Set(),
      toastTimer: null,
    },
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

  function isDesktopMode() {
    if (!doc?.body) return false;
    if (doc.body.classList.contains('viewport-mobile')) return false;
    if (typeof root.innerWidth === 'number' && root.innerWidth > 0 && root.innerWidth <= 640) return false;
    return true;
  }

  let notifySwRegPromise = null;

  function ensureNotifyServiceWorker() {
    if (notifySwRegPromise) return notifySwRegPromise;
    try {
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        notifySwRegPromise = navigator.serviceWorker
          .register('./sw-notify.js?v=9.6.2', { scope: './' })
          .then((reg) => navigator.serviceWorker.ready.catch(() => reg))
          .catch(() => null);
        return notifySwRegPromise;
      }
    } catch {
      /* ignore */
    }
    notifySwRegPromise = Promise.resolve(null);
    return notifySwRegPromise;
  }

  function isIosNonStandalone() {
    try {
      const ua = String(navigator?.userAgent || '');
      const isIos = /iPhone|iPad|iPod/i.test(ua);
      const standalone =
        Boolean(root.navigator?.standalone) ||
        Boolean(root.matchMedia?.('(display-mode: standalone)')?.matches);
      return isIos && !standalone;
    } catch {
      return false;
    }
  }

  function loadNotifyPreference() {
    try {
      return root.localStorage?.getItem(NOTIFY_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  function saveNotifyPreference(enabled) {
    try {
      root.localStorage?.setItem(NOTIFY_STORAGE_KEY, enabled ? '1' : '0');
    } catch {
      /* ignore */
    }
  }

  function getDesktopNotifyBtnLabel() {
    if (!state.notify.enabled) return '🔕 即時通知';
    const perm = typeof root.Notification === 'function' ? root.Notification.permission : 'unsupported';
    return perm === 'granted' ? '🔔 通知已開啟' : '🔔 音效提示中';
  }

  function playAlertChime(tone = 'info') {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(tone === 'critical' ? [180, 60, 180, 60, 180] : [110, 50, 110]);
      }
    } catch {
      /* ignore */
    }
    try {
      const AudioCtx = root.AudioContext || root.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const notes =
        tone === 'buy'
          ? [
              { freq: 659.25, t: 0, dur: 0.11 },
              { freq: 880.0, t: 0.12, dur: 0.18 },
            ]
          : tone === 'sell' || tone === 'critical'
          ? [
              { freq: 880.0, t: 0, dur: 0.1 },
              { freq: 587.33, t: 0.11, dur: 0.14 },
              ...(tone === 'critical' ? [{ freq: 880.0, t: 0.28, dur: 0.16 }] : []),
            ]
          : [{ freq: 739.99, t: 0, dur: 0.14 }];
      for (const n of notes) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(n.freq, now + n.t);
        gain.gain.setValueAtTime(0.001, now + n.t);
        gain.gain.exponentialRampToValueAtTime(0.12, now + n.t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + n.t + n.dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + n.t);
        osc.stop(now + n.t + n.dur + 0.02);
      }
      setTimeout(() => {
        try {
          ctx.close?.();
        } catch {
          /* ignore */
        }
      }, 800);
    } catch {
      /* ignore audio block */
    }
  }

  function showDesktopNotifyToast({ title, body, tone = 'info', code = '', showTestSwitch = false }) {
    if (!doc?.body) return;
    let toast = $('rtNotifyToastV95');
    if (!toast) {
      toast = doc.createElement('div');
      toast.id = 'rtNotifyToastV95';
      toast.className = 'rt-notify-toast';
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');
      doc.body.appendChild(toast);
    }
    toast.className = `rt-notify-toast is-${tone} is-show`;
    const testBtnsHtml = showTestSwitch
      ? `
        <button type="button" class="mini-btn rt-mini-btn rt-toast-test-btn" data-rt-toast-test="ENTRY">🔴 測試進場通知</button>
        <button type="button" class="mini-btn rt-mini-btn rt-toast-test-btn" data-rt-toast-test="EXIT">🛑 測試出場通知</button>
      `
      : '';
    const jumpBtnHtml = code
      ? `<button type="button" class="mini-btn rt-mini-btn rt-toast-jump" data-rt-toast-code="${esc(code)}">⚡ 檢視 ${esc(code)}</button>`
      : '';
    const actionsHtml = testBtnsHtml || jumpBtnHtml ? `<div class="rt-toast-actions">${testBtnsHtml}${jumpBtnHtml}</div>` : '';
    toast.innerHTML = `
      <div class="rt-toast-head">
        <strong>${esc(title)}</strong>
        <button type="button" class="rt-toast-close" aria-label="關閉通知">✕</button>
      </div>
      <div class="rt-toast-body">${esc(body)}</div>
      ${actionsHtml}
    `;
    toast.querySelector('.rt-toast-close')?.addEventListener('click', () => {
      toast.classList.remove('is-show');
    });
    toast.querySelectorAll('[data-rt-toast-test]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.getAttribute('data-rt-toast-test') || 'ENTRY';
        testRealtimeNotification(kind);
      });
    });
    toast.querySelector('[data-rt-toast-code]')?.addEventListener('click', (e) => {
      const targetCode = e.currentTarget.getAttribute('data-rt-toast-code');
      toast.classList.remove('is-show');
      if (targetCode) {
        const inp = $('stockInput');
        if (inp) inp.value = targetCode;
        runStockRealtimeSignalV1({ silentCode: targetCode });
      }
    });
    if (state.notify.toastTimer) clearTimeout(state.notify.toastTimer);
    state.notify.toastTimer = setTimeout(() => {
      toast.classList.remove('is-show');
    }, showTestSwitch ? 12000 : 8000);
  }

  async function dispatchSystemNotification({ title, body, tag, code = '' }) {
    if (typeof root.Notification !== 'function' || root.Notification.permission !== 'granted') {
      return { delivered: false, channel: 'in-page' };
    }
    const opts = {
      body,
      tag,
      icon: './icon-192.png?v=9.6.3',
      badge: './favicon-32x32.png?v=9.6.3',
      vibrate: [120, 60, 120],
      data: { code },
    };
    try {
      const reg = await ensureNotifyServiceWorker();
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(title, opts);
        return { delivered: true, channel: 'service-worker' };
      }
    } catch {
      /* fallback to window Notification */
    }
    try {
      const n = new root.Notification(title, { body, tag, icon: './icon-192.png?v=9.6.3' });
      n.onclick = () => {
        try {
          root.focus?.();
          if (code) {
            const inp = $('stockInput');
            if (inp) inp.value = code;
            runStockRealtimeSignalV1({ silentCode: code });
          }
          n.close();
        } catch {
          /* ignore */
        }
      };
      return { delivered: true, channel: 'window-notification' };
    } catch {
      return { delivered: false, channel: 'in-page' };
    }
  }

  function fireDesktopSignalAlert({ key, title, body, tone = 'info', priority = 'NORMAL', code = '', force = false }) {
    if (!force && !state.notify.enabled) return false;
    const dedupeKey = force
      ? `FORCE|${Date.now()}`
      : priority === 'CRITICAL'
      ? `${key}|${Math.floor(Date.now() / 60000)}`
      : String(key || `${title}|${body}`);
    if (!force && state.notify.seenKeys.has(dedupeKey)) return false;
    if (!force) {
      state.notify.seenKeys.add(dedupeKey);
      if (state.notify.seenKeys.size > 200) {
        const first = state.notify.seenKeys.values().next().value;
        state.notify.seenKeys.delete(first);
      }
    }

    playAlertChime(priority === 'CRITICAL' ? 'critical' : tone);
    showDesktopNotifyToast({ title, body, tone: priority === 'CRITICAL' ? 'sell' : tone, code });
    dispatchSystemNotification({ title, body, tag: dedupeKey, code });
    return true;
  }

  async function toggleDesktopNotify() {
    if (state.notify.enabled) {
      state.notify.enabled = false;
      saveNotifyPreference(false);
      if (state.lastPayload) renderEvaluatedCard();
      if (state.subtab === 'realtime') renderRadarPanel();
      return;
    }

    let perm = typeof root.Notification === 'function' ? root.Notification.permission : 'unsupported';
    if (perm === 'default' && typeof root.Notification?.requestPermission === 'function') {
      try {
        perm = await root.Notification.requestPermission();
      } catch {
        perm = 'denied';
      }
    }
    if (perm === 'granted') ensureNotifyServiceWorker();
    state.notify.enabled = true;
    saveNotifyPreference(true);
    playAlertChime('buy');
    const iosHint = isIosNonStandalone()
      ? '（iPhone 請點下方「分享 → 加入主畫面」以啟用系統推播，網頁開啟中已啟用站內提示窗＋音效）'
      : '';
    showDesktopNotifyToast({
      title: perm === 'granted' ? '🔔 即時系統通知已開啟' : '🔔 站內提示窗與音效已開啟',
      body:
        perm === 'granted'
          ? '開啟「每10秒監控」或「每30秒自動雷達」時，出現新買進／放空／停損訊號將自動推播系統通知、提示音與震動提醒。'
          : `目前未取得系統通知權限（${perm}），已改用站內提示窗與音效／震動提醒。${iosHint}`,
      tone: 'buy',
    });
    if (state.lastPayload) renderEvaluatedCard();
    if (state.subtab === 'realtime') renderRadarPanel();
  }

  async function testRealtimeNotification(kind = 'ENTRY') {
    const testKind = String(kind || 'ENTRY').toUpperCase() === 'EXIT' ? 'EXIT' : 'ENTRY';
    let perm = typeof root.Notification === 'function' ? root.Notification.permission : 'unsupported';
    if (perm === 'default' && typeof root.Notification?.requestPermission === 'function') {
      try {
        perm = await root.Notification.requestPermission();
      } catch {
        perm = 'denied';
      }
    }
    if (!state.notify.enabled) {
      state.notify.enabled = true;
      saveNotifyPreference(true);
    }

    const nowTxt = getTaipeiHHMM();
    const isSwingCtx = isSwingRadarMode() || state.activeStrategy === 'SWING';
    const bucket = getActiveRadarBucket();
    const firstRow = Array.isArray(bucket?.rows) ? bucket.rows.find((r) => r && !r.error) : null;
    const sampleCode = state.code || firstRow?.code || bucket?.codes?.[0] || '2330';
    const mis = state.lastPayload?.mis;
    const sampleName =
      (mis && mis.code === sampleCode && mis.name) ||
      (firstRow && firstRow.code === sampleCode && firstRow.name) ||
      (sampleCode === '2330' ? '台積電' : '');
    const stockLabel = sampleName && sampleName !== sampleCode ? `${sampleCode} ${sampleName}` : sampleCode;
    const refPx = Number((mis && mis.code === sampleCode ? mis.price : firstRow?.price) || 100);
    const refStop = Number(firstRow?.stopLoss || (refPx * 0.965));
    const refTrig = Number(firstRow?.triggerPrice || refPx);

    const isExit = testKind === 'EXIT';
    const title = isExit
      ? isSwingCtx
        ? `🛑 [測試・出場] ${stockLabel}｜波段破停損防守出場（CRITICAL）`
        : `🛑 [測試・出場] ${stockLabel}｜當沖硬停損強制出場（CRITICAL）`
      : isSwingCtx
      ? `🚀 [測試・進場] ${stockLabel}｜波段突破買進（直接進場 BUY）`
      : `⚡ [測試・進場] ${stockLabel}｜當沖買進・突破 ORB`;

    const signalBody = isExit
      ? `模擬現價 ${fmtPrice(refStop * 0.995)}｜跌破防守停損 ${fmtPrice(refStop)}｜建議立即執行風控出場（${nowTxt}）`
      : `模擬現價 ${fmtPrice(refPx)}｜達觸發價 ${fmtPrice(refTrig)}／防守 ${fmtPrice(refStop)}｜U型量 1.95x・外盤 64%（${nowTxt}）`;

    const sysRes = await dispatchSystemNotification({
      title,
      body: signalBody,
      tag: `test-notify-${testKind.toLowerCase()}-${Date.now()}`,
      code: sampleCode,
    });
    playAlertChime(isExit ? 'critical' : 'buy');

    let channelNote = '';
    if (sysRes.delivered) {
      channelNote = `✅ 已送出原生系統通知（${sysRes.channel === 'service-worker' ? 'Service Worker 支援手機／桌機' : '瀏覽器通知'}）＋${isExit ? '緊急三音提示＋強震動' : '進場提示音＋震動'}。`;
    } else if (isIosNonStandalone()) {
      channelNote = '🔔 站內橫幅＋音效已觸發；iPhone 請點 Safari「分享 → 加入主畫面」啟用系統鎖屏通知。';
    } else if (perm === 'denied') {
      channelNote = '🔔 站內橫幅＋音效已觸發；瀏覽器目前封鎖系統通知，請於網址列改為「允許」。';
    } else {
      channelNote = '🔔 站內橫幅＋音效已觸發（目前環境不支援原生系統推播）。';
    }

    showDesktopNotifyToast({
      title,
      body: `${signalBody}\n${channelNote}`,
      tone: isExit ? 'sell' : 'buy',
      code: sampleCode,
      showTestSwitch: true,
    });
    if (state.lastPayload) renderEvaluatedCard();
    if (state.subtab === 'realtime') renderRadarPanel();
    return { ok: true, kind: testKind, permission: perm, delivered: sysRes.delivered, channel: sysRes.channel };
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
      BUY_VWAP_PULLBACK: '回測VWAP守穩多',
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
    const dtCfg = { ...Engine.DEFAULT_DUAL_CONFIG.modes.DAYTRADE, enable_time_stop: Boolean(state.enableTimeStop) };
    const dtStrat = new Engine.DaytradeStrategy(dtCfg, marketRegime);
    const swStrat = new Engine.SwingStrategy(Engine.DEFAULT_DUAL_CONFIG.modes.SWING, marketRegime);

    const buildPos = (modeKey) => {
      if (!state.hasPosition[modeKey]) return null;
      const ep = Number(state.entryPrice[modeKey]);
      const entryPrice = Number.isFinite(ep) && ep > 0 ? ep : Number(mis.prevClose || mis.price || 0);
      const curPx = Number(snap?.price || mis.price || entryPrice) || entryPrice;
      const ext = state.posExtreme[modeKey] || { high: null, low: null };
      const hi = Math.max(Number(ext.high) || entryPrice, entryPrice, curPx);
      const lo = Math.min(Number(ext.low) || entryPrice, entryPrice, curPx);
      state.posExtreme[modeKey] = { high: hi, low: lo };
      return {
        symbol: mis.code,
        mode: modeKey,
        side: modeKey === 'DAYTRADE' ? state.positionSide.DAYTRADE || 'LONG' : 'LONG',
        entry_price: entryPrice,
        highest_since_entry: hi,
        lowest_since_entry: lo,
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
            enableTimeStop: Boolean(state.enableTimeStop),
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
      ? `雙向當沖 DaytradeStrategy｜大盤綠燈作多、黃燈多空雙向、紅燈專走放空（09:15–11:30）。作多：L1破ORB高(U型量≥1.8x＋外盤≥62%)／L2回測VWAP守穩收紅(外盤≥58%＋出量)；放空：S1破ORB低(內盤≥62%)／S2反彈不過VWAP(內盤≥58%＋出量)＋防標借鎖漲停熔斷＋13:15強制結清。`
      : `SwingStrategy｜突破時窗 09:20–11:30（破N字頸線＋U型量≥1.5x＋外盤≥60%）／回測時窗 10:00–13:15（觸支撐±0.5%＋5分K補量站VWAP）；採日線級留倉防守：破KEY_LOW / 1.5x ATR硬停損(CRITICAL) ＞ 13:10尾盤失守MA5 ＞ 1.5ATR+2.5x量+3%回吐分批減碼（盤中5分K破VWAP僅提示不洗出）。`;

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
          <button type="button" class="mini-btn rt-mini-btn ${state.notify.enabled ? 'is-active' : ''}" id="rtNotifyBtnV95" title="桌機／手機通用：有新買進／放空／停損訊號時發出系統通知、提示音與震動提醒">${esc(getDesktopNotifyBtnLabel())}</button>
          <button type="button" class="mini-btn rt-mini-btn" id="rtNotifyTestBtnV96" title="立即測試通知、提示音與站內橫幅是否運作正常">🧪 測試通知</button>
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
          holding && isDT && state.enableTimeStop
            ? `<label class="rt-ctrl-input"><span>已持倉(分)</span><input type="number" min="0" max="270" step="5" id="rtHeldMinsInputV93" value="${esc(state.heldMinutes)}"></label>`
            : ''
        }
        ${
          isDT
            ? `
              <div class="rt-ctrl-group rt-guard-group">
                <span class="rt-ctrl-label">風控開關</span>
                <label class="rt-guard-chk" title="預設關閉採純軟硬停損；勾選後持倉滿 45 分鐘且仍未獲利（帳面損益 ≤ 0）觸發時間停損，不洗出已獲利趨勢單"><input type="checkbox" id="rtTimeStopToggleV94" ${state.enableTimeStop ? 'checked' : ''}>45分保本時間停損</label>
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
    host.querySelector('#rtNotifyBtnV95')?.addEventListener('click', toggleDesktopNotify);
    host.querySelector('#rtNotifyTestBtnV96')?.addEventListener('click', () => testRealtimeNotification('ENTRY'));
    host.querySelector('#rtHelpBtnV94')?.addEventListener('click', openRealtimeHelpModal);

    // 桌機／手機即時通知：單股出現可執行訊號或盤中輪詢產生新 5 分 K 訊號時自動推播提醒
    if (state.notify.enabled) {
      if (Engine.ACTIONABLE?.has(activeSig.action)) {
        fireDesktopSignalAlert({
          key: `${mis.code}|LIVE|${modeKey}|${activeSig.action}|${mis.date || ''}|${String(mis.time || '').slice(0, 5)}`,
          title: `${meta.icon} ${mis.code} ${mis.name}｜${dec3.label}（${meta.label}）`,
          body: `現價 ${fmtPrice(mis.price)}（${pctTxt}）｜${activeSig.reason}`,
          tone: meta.tone === 'buy' ? 'buy' : 'sell',
          priority: activeSig.priority || 'NORMAL',
          code: mis.code,
        });
      } else if (state.autoPoll && replay?.events?.length) {
        const latestEv = replay.events[replay.events.length - 1];
        if (latestEv && latestEv.time === replay.lastTime) {
          fireDesktopSignalAlert({
            key: `${mis.code}|BT|${modeKey}|${latestEv.action}|${latestEv.time}`,
            title: `⏪ ${mis.code} ${mis.name}｜${latestEv.time} 新 5 分 K 訊號`,
            body: `${latestEv.type === 'ENTRY' ? '進場' : '出場'} @ ${fmtPrice(latestEv.price)}｜${latestEv.reason}`,
            tone: latestEv.type === 'ENTRY' && latestEv.side !== 'SHORT' ? 'buy' : 'sell',
            priority: latestEv.priority || 'NORMAL',
            code: mis.code,
          });
        }
      }
    }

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
          state.posExtreme[modeKey] = { high: null, low: null };
          state.decisionIntent[modeKey] = 'AUTO';
        } else if (val === 'LONG' || val === 'SHORT') {
          state.hasPosition[modeKey] = true;
          state.positionSide[modeKey] = val;
          state.decisionIntent[modeKey] = 'HOLD';
          if (!state.entryPrice[modeKey]) {
            state.entryPrice[modeKey] = String(mis.price || mis.prevClose || '');
          }
          const epNum = Number(state.entryPrice[modeKey]) || Number(mis.price || mis.prevClose || 0) || null;
          state.posExtreme[modeKey] = { high: epNum, low: epNum };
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
    host.querySelector('#rtTimeStopToggleV94')?.addEventListener('change', (e) => {
      state.enableTimeStop = Boolean(e.target.checked);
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
          <strong id="rtHelpModalTitleV94">📖 ⚡ 即時分析｜功能使用說明</strong>
          <button type="button" class="rt-help-close" data-rt-help-close="1" aria-label="關閉使用說明">✕</button>
        </div>
        <div class="rt-help-body">
          <section class="rt-help-sec">
            <h4>1. 快速操作流程</h4>
            <ul>
              <li>於上方輸入 4 碼股票代號或中文名稱（如 <code>2330</code>、<code>台積電</code>），按下 <strong>「⚡ 即時分析」</strong> 即可連線證交所 MIS 取得即時成交價、五檔委買賣、漲跌停價與當日 5 分 K。</li>
              <li>盤中可開啟 <strong>「⏱️ 每10秒監控」</strong> 自動輪詢，或點擊 <strong>「📋 複製警示」</strong> 一鍵複製含價位／停損／目標的標準化警示文字。</li>
              <li>點擊 <strong>「⏪ 當日訊號回測」</strong> 可逐根重播當日 5 分 K，列出自動觸發的進場／出場／減碼精確時間點與模擬損益，亦可切換「指定時間進場模擬」檢查任一時間進場後的停損／停利／強制平倉時間。</li>
              <li>下方 <strong>「📡 盤中多檔當沖雷達」</strong> 支援一鍵匯入「明日當沖」清單或自訂最多 12 檔股票，同步掃描並將觸發買進／放空或 U 型預估量 ≥ 1.8 倍的標的自動排到最上方，點擊即可展開完整五檔與回測。</li>
              <li>桌機與手機皆提供 <strong>「🔔 即時通知」</strong> 與 <strong>「🧪 測試通知」</strong>：搭配「每10秒監控」或「每30秒自動雷達」時，出現新進場／出場／破停損訊號將自動送出系統通知、站內提示窗、提示音與震動提醒（iPhone 請先「分享 → 加入主畫面」以啟用 iOS 系統推播）。</li>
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
              <li><strong>作多雙劇本（09:15–11:30）</strong>：<strong>L1 破 ORB 高</strong>（站穩 VWAP＋U 型預估量 ≥ 1.8x＋外盤比 ≥ 62%＋紅 5 分 K）；<strong>L2 回測 VWAP 守穩低接</strong>（站上後拉回觸及均價線有守收紅＋外盤比 ≥ 58%＋當根 5 分 K 出量）。</li>
              <li><strong>放空雙劇本（09:15–11:30）</strong>：<strong>S1 破 ORB 低</strong>（壓於 VWAP 下＋內盤比 ≥ 62%＋黑 K＋量 ≥ 1.8x）；<strong>S2 反彈不過 VWAP</strong>（跌破後反彈觸及均價線遇壓收黑＋內盤比 ≥ 58%＋當根 5 分 K 出量）。</li>
              <li><strong>防標借避雷＆持倉熔斷優先序</strong>：
                <br>① <strong>防鎖漲停標借強制回補 (CRITICAL)</strong>：空單距漲停 ≤ 2.5%、漲幅 ≥ 7.5% 或賣一歸零鎖漲停，立即市價回補；空手距漲停 ≤ 3.5% 或禁先賣後買／處置股／平盤下禁空一律跳過放空。
                <br>② <strong>13:15 強制平倉 (CRITICAL)</strong>：多空皆於 13:15 強制結清不留倉。
                <br>③ <strong>0.6x ATR / ORB 硬停損 (CRITICAL)</strong> ＞ <strong>1R 停利</strong>（買氣／殺盤鈍化＜48%）＞ <strong>連 2 根 5 分 K 破／站回 VWAP 軟停損</strong>（預設採純軟硬停損；可選勾選開啟 <strong>45 分鐘保本時間停損</strong>，僅對未獲利單生效、不洗出獲利趨勢單）。
              </li>
            </ul>
          </section>

          <section class="rt-help-sec">
            <h4>4. 📈 波段即時模式（SWING）</h4>
            <ul>
              <li><strong>劇本 A（09:20–11:30 突破）</strong>：帶量突破日線 N 字頸線 ＋ 站穩 VWAP ＋ U 型預估量 ≥ 1.5x ＋ 外盤比 ≥ 60% ＋ 紅 5 分 K（價差 ≤ 0.50%）。</li>
              <li><strong>劇本 B（10:00–13:15 回測）</strong>：回測 VWAP 或 HVN 支撐區（±0.5%）有守 ＋ 5 分 K 補量重站 VWAP ＋ 外盤比 ≥ 55%。</li>
              <li><strong>持倉風控優先序（日線級留倉）</strong>：破日線關鍵低點 <code>KEY_LOW</code> 或 <code>1.5x ATR</code> 硬停損 (CRITICAL) ＞ <code>13:10</code> 尾盤確認失守 <code>MA5</code> ＞ 達標 1.5x ATR 且爆量 ≥ 2.5x 並自高點回吐 ≥ 3% 建議分批減碼（<code>TRIM</code>）。盤中 5 分 K 短暫跌破 VWAP 僅標註提醒，不會將波段單強制洗出。</li>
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

  function ensureRadarHost() {
    let host = $('stockRealtimeRadarV94');
    if (host) return host;
    const card = ensureCardHost();
    const panel = card?.parentElement || doc.querySelector('.search-row')?.closest('section.panel');
    if (!panel) return null;
    host = doc.createElement('section');
    host.id = 'stockRealtimeRadarV94';
    host.className = 'rt-radar-card';
    host.hidden = true;
    host.setAttribute('aria-label', '盤中多檔雷達（當沖／波段篩選策略）');
    if (card && card.nextSibling) panel.insertBefore(host, card.nextSibling);
    else panel.appendChild(host);
    return host;
  }

  function isSwingRadarMode() {
    return state.radar.mode === 'SWING';
  }

  function getActiveRadarBucket() {
    return isSwingRadarMode() ? state.radar.swing : state.radar;
  }

  function stopRadarPoll() {
    state.radar.autoPoll = false;
    if (state.radar.pollTimer) {
      clearInterval(state.radar.pollTimer);
      state.radar.pollTimer = null;
    }
  }

  function saveRadarWatchlist(mode = state.radar.mode) {
    try {
      if (mode === 'SWING') {
        root.localStorage?.setItem(
          RADAR_SWING_STORAGE_KEY,
          JSON.stringify({
            strategySource: state.radar.swing.strategySource,
            codes: state.radar.swing.codes,
          })
        );
      } else {
        root.localStorage?.setItem(RADAR_STORAGE_KEY, JSON.stringify(state.radar.codes));
      }
    } catch {
      /* ignore */
    }
  }

  function loadRadarWatchlistFromStorage(mode = 'DAYTRADE') {
    try {
      const Engine = root.ShitouRealtimeSignalV1;
      if (mode === 'SWING') {
        const raw = root.localStorage?.getItem(RADAR_SWING_STORAGE_KEY);
        if (!raw) return null;
        const parsedObj = JSON.parse(raw);
        const arr = Array.isArray(parsedObj) ? parsedObj : parsedObj?.codes;
        const parsed = Engine?.parseRadarCodes ? Engine.parseRadarCodes(arr, RADAR_MAX_CODES) : [];
        return parsed.length
          ? {
              codes: parsed,
              strategySource: String(parsedObj?.strategySource || 'ALL'),
            }
          : null;
      }
      const raw = root.localStorage?.getItem(RADAR_STORAGE_KEY);
      if (!raw) return null;
      const arr = JSON.parse(raw);
      const parsed = Engine?.parseRadarCodes ? Engine.parseRadarCodes(arr, RADAR_MAX_CODES) : [];
      return parsed.length ? parsed : null;
    } catch {
      return null;
    }
  }

  function normalizeSwingPlanEntry(item, stratKey, stratShort) {
    const code = String(item?.code || item?.symbol || '').trim().toUpperCase();
    if (!/^\d{4,6}[A-Za-z]?$/.test(code)) return null;
    const m = item?.metrics || {};
    const triggerPrice = Number(m.triggerPrice ?? item?.trigger_price ?? item?.trigger);
    const stopLoss = Number(m.stopLoss ?? item?.stop_loss ?? item?.support);
    const maxGapUpPrice = Number(m.maxAllowedGapUpPrice ?? item?.maxAllowedGapUpPrice);
    const score = Number(item?.score ?? item?.totalScore ?? 0);
    const grade = String(item?.grade || 'B').toUpperCase();
    const rawAction = String(item?.actionTag ?? item?.action_tag ?? '').toUpperCase();
    const actionTag = rawAction === 'BUY' ? 'BUY' : 'WAIT_PULLBACK';
    const trackLabel = String(
      item?.trackLabel || item?.trackName || (item?.sub_track === 'TRACK_A_SQUEEZE' ? '蓄勢壓縮' : item?.sub_track === 'TRACK_B_BREAKOUT' ? '強勢初動' : item?.sub_track === 'MACD_SECOND_EXPAND' ? '零軸二次翻紅' : item?.sub_track ? '近3日金叉' : '')
    );
    return {
      code,
      name: String(item?.name || code),
      strategyKey: stratKey,
      strategyShort: stratShort,
      grade,
      score: Number.isFinite(score) ? score : 0,
      actionTag,
      triggerPrice: Number.isFinite(triggerPrice) && triggerPrice > 0 ? triggerPrice : null,
      stopLoss: Number.isFinite(stopLoss) && stopLoss > 0 ? stopLoss : null,
      maxGapUpPrice: Number.isFinite(maxGapUpPrice) && maxGapUpPrice > 0 ? maxGapUpPrice : null,
      trackLabel,
    };
  }

  async function collectSwingStrategyCandidates(strategySource = 'ALL', maxCount = RADAR_MAX_CODES) {
    const src = ['ALL', 'momentum', 'strong', 'macdPlus', 'aiScreener'].includes(strategySource)
      ? strategySource
      : 'ALL';

    let hubDate = '';
    let reps = {};
    try {
      const hub = root.ShitouPostCloseHubV1?.loadHub
        ? await root.ShitouPostCloseHubV1.loadHub()
        : root.ShitouPostCloseHubV1?.getHubSync?.() || (await fetchJson('./data/market/postclose-hub.json', 8000)).data;
      hubDate = String(hub?.tradeDateIso || hub?.tradeDate || '');
      reps = hub?.reports || {};
    } catch {
      /* ignore */
    }

    // Also inspect local scan cache if fresher or populated (ShitouScanCacheV1.load is async)
    const cacheApi = root.ShitouScanCacheV1 || root.ShitouScanResultCacheV1;
    const cacheKeyMap = {
      momentum: 'momentum_v21',
      strong: 'strong_v21',
      macdPlus: 'macdplus_v2',
      aiScreener: 'aiscreener',
    };
    const cachedLists = {};
    if (cacheApi?.load) {
      for (const [k, ck] of Object.entries(cacheKeyMap)) {
        try {
          const hit = await cacheApi.load(ck);
          const topArr = hit?.payload?.top || hit?.report?.top || hit?.top;
          if (Array.isArray(topArr) && topArr.length) cachedLists[k] = topArr;
        } catch {
          /* ignore */
        }
      }
    }
    const getStrategyList = (key) => {
      if (Array.isArray(cachedLists[key]) && cachedLists[key].length) return cachedLists[key];
      return Array.isArray(reps[key]?.top) ? reps[key].top : [];
    };

    const specs = [
      { key: 'momentum', short: '🚀主升', label: '🚀 主升段' },
      { key: 'strong', short: '🔥飆股', label: '🔥 強勢飆股' },
      { key: 'macdPlus', short: '📊MACD+', label: '📊 MACD+' },
      { key: 'aiScreener', short: '🤖AI', label: '🤖 AI篩選' },
    ];

    // Build full cross-strategy index (for manual-added stocks & resonance display)
    const fullMap = new Map();
    for (const sp of specs) {
      const list = getStrategyList(sp.key);
      for (const raw of list) {
        const norm = normalizeSwingPlanEntry(raw, sp.key, sp.short);
        if (!norm) continue;
        const prev = fullMap.get(norm.code);
        if (!prev) {
          fullMap.set(norm.code, {
            code: norm.code,
            name: norm.name,
            strategies: [sp.short],
            strategyKeys: [sp.key],
            grade: norm.grade,
            score: norm.score,
            actionTag: norm.actionTag,
            triggerPrice: norm.triggerPrice,
            stopLoss: norm.stopLoss,
            maxGapUpPrice: norm.maxGapUpPrice,
            trackLabel: norm.trackLabel,
          });
        } else {
          if (!prev.strategies.includes(sp.short)) prev.strategies.push(sp.short);
          if (!prev.strategyKeys.includes(sp.key)) prev.strategyKeys.push(sp.key);
          if (norm.score > prev.score) {
            prev.score = norm.score;
            prev.grade = norm.grade;
          }
          if (norm.actionTag === 'BUY') prev.actionTag = 'BUY';
          if (!prev.triggerPrice && norm.triggerPrice) prev.triggerPrice = norm.triggerPrice;
          if (!prev.stopLoss && norm.stopLoss) prev.stopLoss = norm.stopLoss;
          if (!prev.maxGapUpPrice && norm.maxGapUpPrice) prev.maxGapUpPrice = norm.maxGapUpPrice;
        }
      }
    }

    const allPlansIndex = {};
    for (const [c, v] of fullMap.entries()) allPlansIndex[c] = v;

    let selected = [];
    if (src === 'ALL') {
      selected = [...fullMap.values()].sort((a, b) => {
        if (b.strategies.length !== a.strategies.length) return b.strategies.length - a.strategies.length;
        if (a.actionTag !== b.actionTag) return a.actionTag === 'BUY' ? -1 : 1;
        if (b.score !== a.score) return b.score - a.score;
        return a.code.localeCompare(b.code);
      });
    } else {
      const sp = specs.find((x) => x.key === src) || specs[0];
      const list = getStrategyList(sp.key);
      const seen = new Set();
      for (const raw of list) {
        const norm = normalizeSwingPlanEntry(raw, sp.key, sp.short);
        if (!norm || seen.has(norm.code)) continue;
        seen.add(norm.code);
        const merged = fullMap.get(norm.code);
        selected.push({
          ...norm,
          strategies: merged?.strategies || [sp.short],
          strategyKeys: merged?.strategyKeys || [sp.key],
        });
      }
    }

    const picked = selected.slice(0, maxCount);
    const codes = picked.map((x) => x.code);
    const tags = {};
    const plans = {};
    for (const item of picked) {
      tags[item.code] = item.strategies.slice(0, 2).join('＋') + (item.strategies.length > 2 ? `+${item.strategies.length - 2}` : '');
      plans[item.code] = item;
    }

    const srcMeta = SWING_STRATEGY_SOURCES.find((x) => x.key === src) || SWING_STRATEGY_SOURCES[0];
    if (!codes.length) {
      return {
        codes: RADAR_POPULAR_PRESET.slice(0, 6),
        tags: {},
        plans: {},
        allPlansIndex,
        note: `${srcMeta.label} 目前無入選標的，暫載預設權值股`,
      };
    }
    return {
      codes,
      tags,
      plans,
      allPlansIndex,
      note: hubDate
        ? `已套用 ${hubDate} ${srcMeta.label}（${codes.length} 檔）`
        : `已套用 ${srcMeta.label}（${codes.length} 檔）`,
    };
  }

  async function collectDaytradeCandidates(maxCount = 8) {
    const out = [];
    const seen = new Set();
    const tags = {};
    let coreCount = 0;
    let watchCount = 0;

    const addItems = (arr, tag, isWatch = false) => {
      for (const item of Array.isArray(arr) ? arr : []) {
        const code = String(item?.code || item?.symbol || '').trim().toUpperCase();
        if (!/^\d{4,6}[A-Za-z]?$/.test(code) || seen.has(code)) continue;
        seen.add(code);
        out.push(code);
        if (tag && !tags[code]) tags[code] = tag;
        if (isWatch) watchCount += 1;
        else coreCount += 1;
        if (out.length >= maxCount) return;
      }
    };

    // 1. 優先讀取使用者剛跑過的「明日當沖」當日快取 (ShitouScanCacheV1)
    let cachedLong = null;
    let cachedShort = null;
    try {
      const cacheApi = root.ShitouScanCacheV1 || root.ShitouScanResultCacheV1;
      if (cacheApi?.load) {
        const hitLong = await cacheApi.load('daytrade_long_v5');
        const hitShort = await cacheApi.load('daytrade_short_v5');
        cachedLong = hitLong?.payload || hitLong?.report || hitLong || null;
        cachedShort = hitShort?.payload || hitShort?.report || hitShort || null;
      }
    } catch {
      /* ignore */
    }

    // 2. 讀取共用的盤後中心 postclose-hub.json（純當沖口徑：核心 Top 3 優先 → 再補當沖初選合格的次核心觀察股，絕不混入波段股）
    let hubDate = '';
    let hubLong = null;
    let hubShort = null;
    try {
      const hub = root.ShitouPostCloseHubV1?.loadHub
        ? await root.ShitouPostCloseHubV1.loadHub()
        : root.ShitouPostCloseHubV1?.getHubSync?.() || (await fetchJson('./data/market/postclose-hub.json', 8000)).data;
      hubDate = String(hub?.tradeDateIso || hub?.tradeDate || '');
      const reps = hub?.reports || {};
      hubLong = reps.daytradeLong || null;
      hubShort = reps.daytradeShort || null;
    } catch {
      /* ignore */
    }

    const longSrc = Array.isArray(cachedLong?.top) ? cachedLong : hubLong;
    const shortSrc = Array.isArray(cachedShort?.top) ? cachedShort : hubShort;

    // 先匯入核心標的（HVN 空間 ≥ 2x 收斂核心）
    addItems(longSrc?.top, '當沖多(核)', false);
    addItems(shortSrc?.top, '當沖空(核)', false);

    // 再補入純當沖次核心觀察標的（通過當沖流動性／振幅／模型門檻，未混入任何波段股）
    if (out.length < maxCount) addItems(longSrc?.watchCandidates, '當沖多(觀)', true);
    if (out.length < maxCount) addItems(shortSrc?.watchCandidates, '當沖空(觀)', true);

    if (!out.length) {
      return {
        codes: [],
        tags: {},
        note: hubDate
          ? `${hubDate} 明日當沖多／空均無符合嚴格條件之標的（可手動輸入自訂代號）`
          : '目前無符合條件之明日當沖標的（可手動輸入自訂代號）',
      };
    }

    const summaryDetail =
      watchCount > 0
        ? `核心 ${coreCount} 檔＋當沖觀察 ${watchCount} 檔（純當沖 ${out.length} 檔）`
        : `當沖核心 ${coreCount} 檔`;
    return {
      codes: out.slice(0, maxCount),
      tags,
      note: hubDate ? `已匯入 ${hubDate} 明日當沖：${summaryDetail}` : `已匯入明日當沖：${summaryDetail}`,
    };
  }

  async function ensureRadarInitialized(mode = state.radar.mode) {
    if (mode === 'SWING') {
      const sw = state.radar.swing;
      if (sw.initialized) return;
      sw.initialized = true;
      const saved = loadRadarWatchlistFromStorage('SWING');
      const src = saved?.strategySource || sw.strategySource || 'ALL';
      const imported = await collectSwingStrategyCandidates(src, RADAR_MAX_CODES);
      sw.allPlansIndex = imported.allPlansIndex || {};
      if (saved && saved.codes.length) {
        sw.strategySource = src;
        sw.codes = saved.codes;
        sw.strategyPlans = {};
        sw.sourceTags = {};
        for (const c of saved.codes) {
          const p = sw.allPlansIndex[c];
          if (p) {
            sw.strategyPlans[c] = p;
            sw.sourceTags[c] = p.strategies.slice(0, 2).join('＋');
          }
        }
        sw.sourceNote = `自訂波段清單（${saved.codes.length} 檔｜策略套用每日篩選）`;
      } else {
        sw.strategySource = src;
        sw.codes = imported.codes;
        sw.sourceTags = imported.tags;
        sw.strategyPlans = imported.plans;
        sw.sourceNote = imported.note;
        saveRadarWatchlist('SWING');
      }
      return;
    }
    if (state.radar.initialized) return;
    state.radar.initialized = true;
    const saved = loadRadarWatchlistFromStorage('DAYTRADE');
    if (saved && saved.length) {
      state.radar.codes = saved;
      state.radar.sourceNote = `自訂監控清單（${saved.length} 檔）`;
    } else {
      const imported = await collectDaytradeCandidates(8);
      state.radar.codes = imported.codes;
      state.radar.sourceTags = imported.tags;
      state.radar.sourceNote = imported.note;
      saveRadarWatchlist('DAYTRADE');
    }
  }

  async function importDaytradePicksToRadar({ autoScan = false } = {}) {
    const imported = await collectDaytradeCandidates(8);
    state.radar.codes = imported.codes;
    state.radar.sourceTags = { ...state.radar.sourceTags, ...imported.tags };
    state.radar.sourceNote = imported.note;
    state.radar.rows = [];
    saveRadarWatchlist('DAYTRADE');
    renderRadarPanel();
    if (autoScan) await scanRadarWatchlist();
  }

  async function importSwingStrategyPicksToRadar(strategySource = state.radar.swing.strategySource || 'ALL', { autoScan = false } = {}) {
    const sw = state.radar.swing;
    sw.initialized = true;
    sw.strategySource = strategySource;
    const imported = await collectSwingStrategyCandidates(strategySource, RADAR_MAX_CODES);
    sw.codes = imported.codes;
    sw.sourceTags = imported.tags;
    sw.strategyPlans = imported.plans;
    sw.allPlansIndex = imported.allPlansIndex || {};
    sw.sourceNote = imported.note;
    sw.rows = [];
    saveRadarWatchlist('SWING');
    renderRadarPanel();
    if (autoScan) await scanRadarWatchlist();
  }

  async function setRadarMode(nextMode) {
    const target = nextMode === 'SWING' ? 'SWING' : 'DAYTRADE';
    if (state.radar.mode === target) return;
    stopRadarPoll();
    state.radar.mode = target;
    await ensureRadarInitialized(target);
    renderRadarPanel();
  }

  async function evaluateSingleRadarStock(code, marketRegime, directionOverride, radarMode = 'DAYTRADE') {
    const Engine = root.ShitouRealtimeSignalV1;
    const isSwing = radarMode === 'SWING';
    const rtData = await fetchTwseRealtime(code);
    const mis = rtData?.mis || {};
    const excludeDate = mis.date || '';
    let pre = state.radar.premarketCache[code];
    if (!pre) {
      pre = await loadPremarketForCode(code, mis.market || 'TWSE', excludeDate);
      if (pre) state.radar.premarketCache[code] = pre;
    }
    const basePre = pre || {
      symbol: code,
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

    const evalTimeStr = getTaipeiHHMM();
    const built = Engine.buildSnapshotFromMisAnd5m({
      mis,
      bars5m: rtData.bars5m || [],
      premarket: basePre,
      nowTime: evalTimeStr,
    });
    const snap = built.snap;

    const volRatio = basePre.vol_5d > 0 ? Number((snap.est_vol / basePre.vol_5d).toFixed(2)) : 0;
    const outerRatio = Number.isFinite(Number(snap.outer_ratio)) ? Number(snap.outer_ratio) : 0.5;
    const innerRatio = Number.isFinite(Number(snap.inner_ratio)) ? Number(snap.inner_ratio) : Math.max(0, 1 - outerRatio);
    const price = Number(mis.price) || Number(snap.price) || 0;
    const vwap = Number(snap.est_vwap) || 0;

    if (isSwing) {
      const sw = state.radar.swing;
      const plan = sw.strategyPlans[code] || sw.allPlansIndex[code] || null;
      const sig = Engine.evaluateSwingRadarSignal
        ? Engine.evaluateSwingRadarSignal(snap, basePre, plan, marketRegime)
        : new Engine.SwingStrategy(Engine.DEFAULT_DUAL_CONFIG.modes.SWING, marketRegime).evaluate(snap, basePre, null);
      const replay =
        typeof Engine.replayIntradaySignals === 'function'
          ? Engine.replayIntradaySignals({
              bars5m: rtData.bars5m || [],
              mis,
              premarket: basePre,
              mode: 'SWING',
              marketRegime,
            })
          : null;

      const trigPx = Number(sig.trigger_price ?? plan?.triggerPrice ?? basePre.n_high) || 0;
      const stopPx = Number(sig.stop_price ?? plan?.stopLoss ?? basePre.key_low) || 0;
      const maxGapPx = Number(sig.max_gap_up_price ?? plan?.maxGapUpPrice) || 0;
      const distToTriggerPct = trigPx > 0 && price > 0 ? Number((((price - trigPx) / trigPx) * 100).toFixed(2)) : null;

      const posHints = [];
      if (vwap > 0) posHints.push(price >= vwap ? '站VWAP' : '壓VWAP');
      if (stopPx > 0 && price <= stopPx) posHints.push('破防守停損');
      else if (maxGapPx > 0 && price > maxGapPx) posHints.push('逾+3.5%上限');
      else if (trigPx > 0 && price >= trigPx) posHints.push('過策略觸發');
      else if (trigPx > 0 && distToTriggerPct !== null && distToTriggerPct >= -2) posHints.push(`距觸發 ${distToTriggerPct}%`);
      else if (basePre.ma5 > 0) posHints.push(price >= basePre.ma5 ? '守MA5' : '弱於MA5');

      const stratList = Array.isArray(plan?.strategies) ? plan.strategies : [];
      return {
        radarMode: 'SWING',
        code,
        name: String(mis.name || plan?.name || code),
        market: mis.market === 'TPEx' ? '上櫃' : '上市',
        sourceTag: sw.sourceTags[code] || stratList.slice(0, 2).join('＋') || '自訂波段',
        strategies: stratList,
        strategyCount: stratList.length,
        grade: plan?.grade || '',
        score: plan?.score ?? null,
        planActionTag: plan?.actionTag || '',
        triggerPrice: trigPx || null,
        stopLoss: stopPx || null,
        maxGapUpPrice: maxGapPx || null,
        distToTriggerPct,
        price,
        change: Number(mis.change),
        pct: Number(mis.pct),
        volRatio,
        estVol: Number(snap.est_vol) || 0,
        vol5d: Number(basePre.vol_5d) || 0,
        outerRatio,
        innerRatio,
        spreadPct: Number(snap.spread_pct) || 0,
        vwap,
        posHint: posHints.join('・') || '—',
        action: sig.action,
        side: 'LONG',
        priority: sig.priority || 'NORMAL',
        reason: sig.reason,
        backtestEntries: Number(replay?.summary?.entryCount) || 0,
        backtestPnlPct: Number(replay?.summary?.totalPnlPct) || 0,
        quoteTime: String(mis.time || ''),
        error: null,
      };
    }

    const dtCfg = { ...Engine.DEFAULT_DUAL_CONFIG.modes.DAYTRADE, enable_time_stop: Boolean(state.enableTimeStop) };
    const dtStrat = new Engine.DaytradeStrategy(dtCfg, marketRegime);
    const sig = dtStrat.evaluate(snap, basePre, null, { directionOverride });
    const dec3 = Engine.mapActionToDecision3 ? Engine.mapActionToDecision3(sig.action, sig.extra) : { key: 'HOLD', label: '持有', detail: '' };
    const replay =
      typeof Engine.replayIntradaySignals === 'function'
        ? Engine.replayIntradaySignals({
            bars5m: rtData.bars5m || [],
            mis,
            premarket: basePre,
            mode: 'DAYTRADE',
            marketRegime,
            directionOverride,
            enableTimeStop: Boolean(state.enableTimeStop),
          })
        : null;

    const orbH = Number(snap.orb_high) || 0;
    const orbL = Number(snap.orb_low) || 0;

    const posHints = [];
    if (vwap > 0) posHints.push(price >= vwap ? '站VWAP' : '壓VWAP');
    if (orbH > 0 && price > orbH) posHints.push('破ORB高');
    else if (orbL > 0 && price < orbL) posHints.push('破ORB低');
    else if (orbH > 0 && orbL > 0) posHints.push('ORB區間內');

    return {
      radarMode: 'DAYTRADE',
      code,
      name: String(mis.name || code),
      market: mis.market === 'TPEx' ? '上櫃' : '上市',
      sourceTag: state.radar.sourceTags[code] || '',
      price,
      change: Number(mis.change),
      pct: Number(mis.pct),
      volRatio,
      estVol: Number(snap.est_vol) || 0,
      vol5d: Number(basePre.vol_5d) || 0,
      outerRatio,
      innerRatio,
      spreadPct: Number(snap.spread_pct) || 0,
      vwap,
      orbHigh: orbH,
      orbLow: orbL,
      posHint: posHints.join('・') || '—',
      action: sig.action,
      side: String(sig?.extra?.side || 'LONG').toUpperCase(),
      decisionKey: dec3.key,
      decisionLabel: dec3.label,
      reason: sig.reason,
      backtestEntries: Number(replay?.summary?.entryCount) || 0,
      backtestPnlPct: Number(replay?.summary?.totalPnlPct) || 0,
      quoteTime: String(mis.time || ''),
      error: null,
    };
  }

  async function scanRadarWatchlist({ quiet = false } = {}) {
    if (state.radar.scanning) return;
    const radarMode = state.radar.mode;
    const isSwing = radarMode === 'SWING';
    await ensureRadarInitialized(radarMode);
    const bucket = isSwing ? state.radar.swing : state.radar;
    const codes = bucket.codes.slice(0, RADAR_MAX_CODES);
    if (!codes.length) {
      renderRadarPanel();
      return;
    }

    const Engine = root.ShitouRealtimeSignalV1;
    const marketRegime = getCurrentMarketRegime();
    const dirOverride = isSwing ? null : state.radar.direction === 'AUTO' ? null : state.radar.direction;

    state.radar.scanning = true;
    state.radar.progressDone = 0;
    state.radar.progressTotal = codes.length;
    if (!quiet) renderRadarPanel();

    const results = new Array(codes.length);
    let cursor = 0;
    const concurrency = Math.min(3, codes.length);

    const worker = async () => {
      while (cursor < codes.length) {
        const idx = cursor++;
        const code = codes[idx];
        try {
          results[idx] = await evaluateSingleRadarStock(code, marketRegime, dirOverride, radarMode);
        } catch (err) {
          results[idx] = {
            radarMode,
            code,
            name: code,
            market: '',
            sourceTag: bucket.sourceTags[code] || '',
            error: String(err?.message || err || '抓取失敗'),
          };
        }
        state.radar.progressDone += 1;
        bucket.rows = Engine?.sortRadarRows ? Engine.sortRadarRows(results.filter(Boolean)) : results.filter(Boolean);
        renderRadarPanel();
      }
    };

    try {
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
      bucket.lastScanAt = Date.now();
      if (state.notify.enabled) {
        const triggered = bucket.rows.filter((x) => {
          if (x.error) return false;
          if (isSwing) {
            return (
              x.action === 'SWING_BUY_TRIGGER' ||
              x.action === 'SWING_PULLBACK_ENTRY' ||
              x.action === 'BUY_BREAKOUT' ||
              x.action === 'BUY_PULLBACK' ||
              x.action === 'SWING_STOP_BREAK'
            );
          }
          return (
            x.action === 'BUY_DAYTRADE' ||
            x.action === 'BUY_VWAP_PULLBACK' ||
            x.action === 'SHORT_ORB_BREAK' ||
            x.action === 'SHORT_VWAP_REJECT'
          );
        });
        for (const row of triggered.slice(0, 3)) {
          const isStop = row.action === 'SWING_STOP_BREAK';
          const isBuy =
            !isStop &&
            (row.action === 'BUY_DAYTRADE' ||
              row.action === 'BUY_VWAP_PULLBACK' ||
              row.action === 'SWING_BUY_TRIGGER' ||
              row.action === 'SWING_PULLBACK_ENTRY' ||
              row.action === 'BUY_BREAKOUT' ||
              row.action === 'BUY_PULLBACK');
          const tagTitle = isSwing
            ? isStop
              ? '波段破停損警戒'
              : row.action === 'SWING_PULLBACK_ENTRY' || row.action === 'BUY_PULLBACK'
              ? '波段回測低接'
              : '波段策略突破'
            : isBuy
            ? '當沖作多'
            : '當沖放空';
          fireDesktopSignalAlert({
            key: `${row.code}|RADAR|${radarMode}|${row.action}|${String(row.quoteTime || '').slice(0, 5)}`,
            title: `📡 ${isSwing ? '波段' : '當沖'}雷達觸發：${row.code} ${row.name}（${tagTitle}）`,
            body: `現價 ${fmtPrice(row.price)}｜U型量 ${row.volRatio.toFixed(2)}x｜${row.reason}`,
            tone: isBuy ? 'buy' : 'sell',
            priority: isStop ? 'CRITICAL' : 'NORMAL',
            code: row.code,
          });
        }
      }
    } finally {
      state.radar.scanning = false;
      renderRadarPanel();
    }
  }

  function renderRadarBadge(row) {
    if (row.error) return '<span class="rt-radar-badge is-err">❌ 失敗</span>';
    if (row.radarMode === 'SWING') {
      if (row.action === 'SWING_BUY_TRIGGER' || row.action === 'BUY_BREAKOUT') {
        return '<span class="rt-radar-badge is-buy">🔴 波段突破買</span>';
      }
      if (row.action === 'SWING_PULLBACK_ENTRY' || row.action === 'BUY_PULLBACK') {
        return '<span class="rt-radar-badge is-buy">🔴 回測低接買</span>';
      }
      if (row.action === 'SWING_STOP_BREAK') {
        return '<span class="rt-radar-badge is-stop">🛑 破停損防守</span>';
      }
      if (row.action === 'SWING_NEAR_TRIGGER') {
        return '<span class="rt-radar-badge is-near">👀 逼近觸發價</span>';
      }
      if (row.action === 'SWING_GAP_OVERHEAT') {
        return '<span class="rt-radar-badge is-overheat">⚠️ 過熱不追高</span>';
      }
      if (row.volRatio >= 1.5) return '<span class="rt-radar-badge is-surge">🔥 爆量轉強</span>';
      if (row.backtestEntries > 0) return '<span class="rt-radar-badge is-watch">🎯 今日曾觸發</span>';
      return '<span class="rt-radar-badge is-wait">⏳ 等待位階</span>';
    }
    if (row.action === 'BUY_DAYTRADE') return '<span class="rt-radar-badge is-buy">🔴 當沖買進</span>';
    if (row.action === 'BUY_VWAP_PULLBACK') return '<span class="rt-radar-badge is-buy">🔴 回測VWAP多</span>';
    if (row.action === 'SHORT_ORB_BREAK') return '<span class="rt-radar-badge is-sell">🟢 破ORB放空</span>';
    if (row.action === 'SHORT_VWAP_REJECT') return '<span class="rt-radar-badge is-sell">🟢 反彈不過空</span>';
    if (row.volRatio >= 1.8) return '<span class="rt-radar-badge is-surge">🔥 爆量警戒</span>';
    if (row.backtestEntries > 0) return '<span class="rt-radar-badge is-watch">🎯 今日曾觸發</span>';
    return '<span class="rt-radar-badge is-wait">⏳ 等待</span>';
  }

  function renderRadarPanel() {
    const host = ensureRadarHost();
    if (!host) return;
    const ws = doc.body?.getAttribute('data-workspace-v831');
    if (state.subtab !== 'realtime' || (ws && ws !== 'stock')) {
      host.hidden = true;
      return;
    }
    host.hidden = false;

    const r = state.radar;
    const isSwing = isSwingRadarMode();
    const bucket = isSwing ? r.swing : r;
    const regime = getCurrentMarketRegime();

    const triggerCnt = bucket.rows.filter((x) => {
      if (x.error) return false;
      if (isSwing) {
        return (
          x.action === 'SWING_BUY_TRIGGER' ||
          x.action === 'SWING_PULLBACK_ENTRY' ||
          x.action === 'BUY_BREAKOUT' ||
          x.action === 'BUY_PULLBACK'
        );
      }
      return (
        x.action === 'BUY_DAYTRADE' ||
        x.action === 'BUY_VWAP_PULLBACK' ||
        x.action === 'SHORT_ORB_BREAK' ||
        x.action === 'SHORT_VWAP_REJECT'
      );
    }).length;
    const surgeThreshold = isSwing ? 1.5 : 1.8;
    const surgeCnt = bucket.rows.filter((x) => !x.error && x.volRatio >= surgeThreshold).length;
    const nearOrStopCnt = isSwing
      ? bucket.rows.filter((x) => !x.error && (x.action === 'SWING_NEAR_TRIGGER' || x.action === 'SWING_STOP_BREAK')).length
      : 0;
    const btHitCnt = bucket.rows.filter((x) => !x.error && x.backtestEntries > 0).length;
    const lastScanTxt = bucket.lastScanAt ? new Date(bucket.lastScanAt).toLocaleTimeString('zh-TW', { hour12: false }) : '尚未掃描';

    const chipsHtml = bucket.codes.length
      ? bucket.codes
          .map((code) => {
            const plan = isSwing ? r.swing.strategyPlans[code] || r.swing.allPlansIndex[code] : null;
            const tagTxt = bucket.sourceTags[code] || '';
            const tag = tagTxt ? `<em>${esc(tagTxt)}</em>` : '';
            const actPill =
              isSwing && plan
                ? `<span class="rt-radar-chip-act ${plan.actionTag === 'BUY' ? 'is-buy' : 'is-wait'}">${plan.actionTag === 'BUY' ? 'BUY' : '低接'}</span>`
                : '';
            return `<span class="rt-radar-chip"><button type="button" class="rt-radar-chip-open" data-rt-radar-open="${esc(code)}" title="載入 ${esc(code)} ${isSwing ? '波段' : '當沖'}即時詳細卡片">${esc(code)}${tag}${actPill}</button><button type="button" class="rt-radar-chip-del" data-rt-radar-del="${esc(code)}" aria-label="移除 ${esc(code)}">✕</button></span>`;
          })
          .join('')
      : `<span class="rt-radar-empty-chips">${isSwing ? '尚未加入波段監控標的，可點選下方篩選策略按鈕匯入或輸入代號加入。' : '尚未加入監控標的，可點擊「📥 匯入明日當沖」或輸入代號加入。'}</span>`;

    const tableHtml = bucket.rows.length
      ? isSwing
        ? `
          <div class="rt-radar-table-wrap">
            <table class="rt-radar-table is-swing-radar">
              <thead>
                <tr>
                  <th>波段訊號</th>
                  <th>股票 / 篩選策略</th>
                  <th>現價／漲跌</th>
                  <th>策略觸發 / 停損</th>
                  <th>U型量 / 外盤</th>
                  <th>盤中位階</th>
                  <th>當日波段</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                ${bucket.rows
                  .map((row) => {
                    if (row.error) {
                      return `
                        <tr class="is-err">
                          <td>${renderRadarBadge(row)}</td>
                          <td><strong>${esc(row.code)}</strong></td>
                          <td colspan="5" class="rt-radar-reason">${esc(row.error)}</td>
                          <td><button type="button" class="mini-btn rt-mini-btn" data-rt-radar-open="${esc(row.code)}">重試</button></td>
                        </tr>
                      `;
                    }
                    const pctCls = row.pct > 0 ? 'ux-up' : row.pct < 0 ? 'ux-down' : '';
                    const pctTxt = Number.isFinite(row.pct) ? `${row.pct >= 0 ? '+' : ''}${row.pct.toFixed(2)}%` : '—';
                    const isSurge = row.volRatio >= 1.5;
                    const volTxt = row.volRatio > 0 ? `${row.volRatio.toFixed(2)}x` : '—';
                    const outerTxt = `外 ${(row.outerRatio * 100).toFixed(0)}%`;
                    const btCls = row.backtestPnlPct > 0 ? 'ux-up' : row.backtestPnlPct < 0 ? 'ux-down' : '';
                    const btTxt =
                      row.backtestEntries > 0
                        ? `<strong>${row.backtestEntries}次</strong> <small class="${btCls}">(${row.backtestPnlPct > 0 ? '+' : ''}${row.backtestPnlPct.toFixed(2)}%)</small>`
                        : '<span class="rt-radar-muted">0次</span>';
                    const planPillHtml = row.planActionTag
                      ? `<span class="strategy-action-pill rt-radar-plan-pill ${row.planActionTag === 'BUY' ? 'is-buy' : 'is-wait'}">${row.planActionTag === 'BUY' ? '直接進場 BUY' : '等回測低接'}</span>`
                      : '';
                    const gradeTxt = row.grade ? `${row.grade}級${row.score != null ? ` ${row.score}` : ''}` : '';
                    const trigStr = row.triggerPrice ? fmtPrice(row.triggerPrice) : '—';
                    const stopStr = row.stopLoss ? fmtPrice(row.stopLoss) : '—';
                    const rowCls =
                      row.action === 'SWING_BUY_TRIGGER' ||
                      row.action === 'SWING_PULLBACK_ENTRY' ||
                      row.action === 'BUY_BREAKOUT' ||
                      row.action === 'BUY_PULLBACK'
                        ? 'is-row-buy'
                        : row.action === 'SWING_STOP_BREAK'
                        ? 'is-row-sell'
                        : isSurge || row.action === 'SWING_NEAR_TRIGGER'
                        ? 'is-row-surge'
                        : '';
                    return `
                      <tr class="${rowCls}" title="${esc(row.reason || '')}">
                        <td>${renderRadarBadge(row)}</td>
                        <td class="rt-radar-stock">
                          <button type="button" class="rt-radar-stock-btn" data-rt-radar-open="${esc(row.code)}">
                            <strong>${esc(row.code)} ${esc(row.name)} ${planPillHtml}</strong>
                            <small>${esc(row.market)}${row.sourceTag ? ` · ${esc(row.sourceTag)}` : ''}${gradeTxt ? ` · ${esc(gradeTxt)}` : ''}</small>
                          </button>
                        </td>
                        <td class="rt-radar-num"><strong>${fmtPrice(row.price)}</strong> <span class="${pctCls}">${esc(pctTxt)}</span></td>
                        <td class="rt-radar-num">
                          <div class="rt-radar-levels"><span>觸 ${esc(trigStr)}</span><small>損 ${esc(stopStr)}</small></div>
                        </td>
                        <td class="rt-radar-num ${isSurge ? 'is-vol-hot' : ''}">${isSurge ? '🔥 ' : ''}${esc(volTxt)} <small>${esc(outerTxt)}</small></td>
                        <td class="rt-radar-pos">${esc(row.posHint)}</td>
                        <td class="rt-radar-num">${btTxt}</td>
                        <td><button type="button" class="mini-btn rt-mini-btn rt-radar-open-btn" data-rt-radar-open="${esc(row.code)}">📈 詳細</button></td>
                      </tr>
                    `;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>
        `
        : `
          <div class="rt-radar-table-wrap">
            <table class="rt-radar-table">
              <thead>
                <tr>
                  <th>狀態／訊號</th>
                  <th>股票</th>
                  <th>現價／漲跌</th>
                  <th>U型預估量</th>
                  <th>外盤 / 內盤</th>
                  <th>VWAP / ORB 位階</th>
                  <th>當日訊號</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                ${bucket.rows
                  .map((row) => {
                    if (row.error) {
                      return `
                        <tr class="is-err">
                          <td>${renderRadarBadge(row)}</td>
                          <td><strong>${esc(row.code)}</strong></td>
                          <td colspan="5" class="rt-radar-reason">${esc(row.error)}</td>
                          <td><button type="button" class="mini-btn rt-mini-btn" data-rt-radar-open="${esc(row.code)}">重試</button></td>
                        </tr>
                      `;
                    }
                    const pctCls = row.pct > 0 ? 'ux-up' : row.pct < 0 ? 'ux-down' : '';
                    const pctTxt = Number.isFinite(row.pct) ? `${row.pct >= 0 ? '+' : ''}${row.pct.toFixed(2)}%` : '—';
                    const isSurge = row.volRatio >= 1.8;
                    const volTxt = row.volRatio > 0 ? `${row.volRatio.toFixed(2)}x` : '—';
                    const flowTxt = `${(row.outerRatio * 100).toFixed(0)}% / ${(row.innerRatio * 100).toFixed(0)}%`;
                    const btCls = row.backtestPnlPct > 0 ? 'ux-up' : row.backtestPnlPct < 0 ? 'ux-down' : '';
                    const btTxt =
                      row.backtestEntries > 0
                        ? `<strong>${row.backtestEntries}次</strong> <small class="${btCls}">(${row.backtestPnlPct > 0 ? '+' : ''}${row.backtestPnlPct.toFixed(2)}%)</small>`
                        : '<span class="rt-radar-muted">0次</span>';
                    const rowCls =
                      row.action === 'BUY_DAYTRADE' || row.action === 'BUY_VWAP_PULLBACK'
                        ? 'is-row-buy'
                        : row.action === 'SHORT_ORB_BREAK' || row.action === 'SHORT_VWAP_REJECT'
                        ? 'is-row-sell'
                        : isSurge
                        ? 'is-row-surge'
                        : '';
                    return `
                      <tr class="${rowCls}">
                        <td>${renderRadarBadge(row)}</td>
                        <td class="rt-radar-stock">
                          <button type="button" class="rt-radar-stock-btn" data-rt-radar-open="${esc(row.code)}">
                            <strong>${esc(row.code)} ${esc(row.name)}</strong>
                            <small>${esc(row.market)}${row.sourceTag ? ` · ${esc(row.sourceTag)}` : ''}</small>
                          </button>
                        </td>
                        <td class="rt-radar-num"><strong>${fmtPrice(row.price)}</strong> <span class="${pctCls}">${esc(pctTxt)}</span></td>
                        <td class="rt-radar-num ${isSurge ? 'is-vol-hot' : ''}">${isSurge ? '🔥 ' : ''}${esc(volTxt)}</td>
                        <td class="rt-radar-num">${esc(flowTxt)}</td>
                        <td class="rt-radar-pos">${esc(row.posHint)}</td>
                        <td class="rt-radar-num">${btTxt}</td>
                        <td><button type="button" class="mini-btn rt-mini-btn rt-radar-open-btn" data-rt-radar-open="${esc(row.code)}">⚡ 詳細</button></td>
                      </tr>
                    `;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>
        `
      : `
        <div class="rt-radar-placeholder">
          <span>${
            isSwing
              ? `點選右上角 <strong>「📡 立即掃描全部」</strong>，將以每日篩選策略（🚀 主升段／🔥 強勢飆股／📊 MACD+／🤖 AI篩選）之觸發價、呼吸帶停損與 +3.5% 不追高紀律，即時監控清單內 ${esc(bucket.codes.length)} 檔標的，將達標突破、回測低接或跌破停損的標的自動排到最上方。`
              : `點選右上角 <strong>「📡 立即掃描全部」</strong>，即可同時掃描清單內 ${esc(bucket.codes.length)} 檔股票的即時五檔與 5 分 K，將觸發買進／放空或 U 型預估量 ≥ 1.8x 的標的自動排到最上方。`
          }</span>
        </div>
      `;

    const swingStratBarHtml = isSwing
      ? `
        <div class="rt-radar-strat-bar" role="group" aria-label="篩選策略來源">
          <span class="rt-ctrl-label">篩選策略來源</span>
          <div class="rt-radar-strat-pills">
            ${SWING_STRATEGY_SOURCES.map(
              (s) =>
                `<button type="button" class="mini-btn rt-mini-btn ${r.swing.strategySource === s.key ? 'is-active' : ''}" data-rt-swing-src="${esc(s.key)}" ${r.scanning ? 'disabled' : ''}>${esc(s.label)}</button>`
            ).join('')}
          </div>
        </div>
      `
      : '';

    const rightControlsHtml = isSwing
      ? ''
      : `
        <div class="rt-ctrl-group">
          <span class="rt-ctrl-label">雷達方向</span>
          <div class="rt-seg" role="group" aria-label="雷達方向篩選">
            <button type="button" class="${r.direction === 'AUTO' ? 'is-active' : ''}" data-rt-radar-dir="AUTO">自動(${esc(REGIME_ALLOWED_SHORT[regime] || '多/空')})</button>
            <button type="button" class="${r.direction === 'LONG' ? 'is-active' : ''}" data-rt-radar-dir="LONG">僅看多</button>
            <button type="button" class="${r.direction === 'SHORT' ? 'is-active' : ''}" data-rt-radar-dir="SHORT">僅看空</button>
          </div>
        </div>
      `;

    host.innerHTML = `
      <div class="rt-radar-mode-row">
        <div class="rt-radar-mode-tabs" role="tablist" aria-label="盤中多檔雷達模式切換">
          <button type="button" role="tab" aria-selected="${!isSwing ? 'true' : 'false'}" class="rt-radar-mode-btn ${!isSwing ? 'is-active' : ''}" data-rt-radar-mode="DAYTRADE">⚡ 盤中多檔當沖雷達</button>
          <button type="button" role="tab" aria-selected="${isSwing ? 'true' : 'false'}" class="rt-radar-mode-btn ${isSwing ? 'is-active' : ''}" data-rt-radar-mode="SWING">📈 盤中多檔波段雷達（篩選策略）</button>
        </div>
      </div>

      <div class="rt-radar-head">
        <div class="rt-radar-title-wrap">
          <div class="rt-radar-title-row">
            <strong class="rt-radar-title">${isSwing ? '📈 盤中多檔波段雷達' : '📡 盤中多檔當沖雷達'}</strong>
            <span class="rt-tag">${esc(REGIME_LABELS[regime] || regime)}</span>
            <span class="rt-radar-meta">監控 ${esc(bucket.codes.length)}/${RADAR_MAX_CODES} 檔｜更新 ${esc(lastScanTxt)}${r.scanning ? `｜掃描中 ${r.progressDone}/${r.progressTotal}…` : ''}</span>
          </div>
          <div class="rt-radar-stats">
            <span>即時觸發 <strong class="${triggerCnt > 0 ? 'ux-up' : ''}">${esc(triggerCnt)}</strong></span>
            <span>${isSwing ? '爆量 ≥1.5x' : '爆量 ≥1.8x'} <strong class="${surgeCnt > 0 ? 'rt-radar-hot-num' : ''}">${esc(surgeCnt)}</strong></span>
            ${isSwing ? `<span>逼近／破防 <strong>${esc(nearOrStopCnt)}</strong></span>` : ''}
            <span>今日曾觸發訊號 <strong>${esc(btHitCnt)}</strong></span>
            ${bucket.sourceNote ? `<span class="rt-radar-note">${esc(bucket.sourceNote)}</span>` : ''}
          </div>
        </div>
        <div class="rt-radar-actions">
          <button type="button" class="mini-btn rt-mini-btn is-active" id="rtRadarScanBtnV94" ${r.scanning ? 'disabled' : ''}>${r.scanning ? `⏳ 掃描中 (${r.progressDone}/${r.progressTotal})` : '📡 立即掃描全部'}</button>
          <button type="button" class="mini-btn rt-mini-btn ${r.autoPoll ? 'is-active' : ''}" id="rtRadarAutoBtnV94">${r.autoPoll ? '⏸ 停止30秒雷達' : '⏱️ 每30秒自動雷達'}</button>
          <button type="button" class="mini-btn rt-mini-btn ${state.notify.enabled ? 'is-active' : ''}" id="rtRadarNotifyBtnV95" title="桌機／手機通用：雷達偵測到進場或停損訊號時自動發出通知與提示音">${esc(getDesktopNotifyBtnLabel())}</button>
          <button type="button" class="mini-btn rt-mini-btn" id="rtRadarNotifyTestBtnV96" title="立即測試通知、提示音與站內橫幅是否運作正常">🧪 測試通知</button>
          ${
            isSwing
              ? `<button type="button" class="mini-btn rt-mini-btn" id="rtRadarImportSwingBtnV95" ${r.scanning ? 'disabled' : ''}>📥 匯入篩選策略</button>`
              : `<button type="button" class="mini-btn rt-mini-btn" id="rtRadarImportBtnV94" ${r.scanning ? 'disabled' : ''}>📥 匯入明日當沖</button>`
          }
        </div>
      </div>

      ${swingStratBarHtml}

      <div class="rt-radar-toolbar">
        <div class="rt-radar-add-group">
          <input type="text" id="rtRadarAddInputV94" class="rt-radar-input" placeholder="輸入代號或中文名（可空白/逗號多檔，如 2548 2474 4919）" autocomplete="off">
          <button type="button" class="mini-btn rt-mini-btn" id="rtRadarAddBtnV94">＋ 加入清單</button>
          <button type="button" class="mini-btn rt-mini-btn" id="rtRadarClearBtnV94">清空</button>
        </div>
        ${rightControlsHtml}
      </div>

      <div class="rt-radar-chips">${chipsHtml}</div>
      ${tableHtml}
    `;

    host.querySelectorAll('[data-rt-radar-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = btn.getAttribute('data-rt-radar-mode');
        setRadarMode(nextMode);
      });
    });

    host.querySelectorAll('[data-rt-swing-src]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const src = btn.getAttribute('data-rt-swing-src') || 'ALL';
        importSwingStrategyPicksToRadar(src, { autoScan: false });
      });
    });

    host.querySelector('#rtRadarScanBtnV94')?.addEventListener('click', () => scanRadarWatchlist());
    host.querySelector('#rtRadarNotifyBtnV95')?.addEventListener('click', toggleDesktopNotify);
    host.querySelector('#rtRadarNotifyTestBtnV96')?.addEventListener('click', () => testRealtimeNotification('ENTRY'));
    host.querySelector('#rtRadarAutoBtnV94')?.addEventListener('click', () => {
      if (state.radar.autoPoll) {
        stopRadarPoll();
        renderRadarPanel();
      } else {
        state.radar.autoPoll = true;
        renderRadarPanel();
        scanRadarWatchlist();
        state.radar.pollTimer = setInterval(() => {
          const curWs = doc.body?.getAttribute('data-workspace-v831');
          if (state.subtab !== 'realtime' || (curWs && curWs !== 'stock')) {
            stopRadarPoll();
            return;
          }
          scanRadarWatchlist({ quiet: true });
        }, 30000);
      }
    });
    host.querySelector('#rtRadarImportBtnV94')?.addEventListener('click', () => importDaytradePicksToRadar({ autoScan: false }));
    host.querySelector('#rtRadarImportSwingBtnV95')?.addEventListener('click', () =>
      importSwingStrategyPicksToRadar(state.radar.swing.strategySource || 'ALL', { autoScan: false })
    );
    host.querySelector('#rtRadarClearBtnV94')?.addEventListener('click', () => {
      stopRadarPoll();
      const targetBucket = getActiveRadarBucket();
      targetBucket.codes = [];
      targetBucket.rows = [];
      targetBucket.sourceNote = '清單已清空';
      saveRadarWatchlist(state.radar.mode);
      renderRadarPanel();
    });

    const handleAdd = async () => {
      const inp = host.querySelector('#rtRadarAddInputV94');
      const raw = String(inp?.value || '').trim();
      if (!raw) return;
      const tokens = raw.split(/[\s,，、;；/|]+/).filter(Boolean);
      const targetBucket = getActiveRadarBucket();
      const next = [...targetBucket.codes];
      let added = 0;
      for (const tok of tokens) {
        if (next.length >= RADAR_MAX_CODES) break;
        const resolved = await resolveStockCode(tok);
        if (resolved && !next.includes(resolved)) {
          next.push(resolved);
          if (isSwing) {
            const p = targetBucket.allPlansIndex[resolved];
            if (p) {
              targetBucket.strategyPlans[resolved] = p;
              targetBucket.sourceTags[resolved] = p.strategies.slice(0, 2).join('＋');
            }
          }
          added += 1;
        }
      }
      if (added > 0) {
        targetBucket.codes = next;
        targetBucket.sourceNote = isSwing
          ? `自訂波段清單（${next.length} 檔｜策略套用每日篩選）`
          : `自訂監控清單（${next.length} 檔）`;
        saveRadarWatchlist(state.radar.mode);
      }
      if (inp) inp.value = '';
      renderRadarPanel();
    };
    host.querySelector('#rtRadarAddBtnV94')?.addEventListener('click', handleAdd);
    host.querySelector('#rtRadarAddInputV94')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleAdd();
      }
    });

    host.querySelectorAll('[data-rt-radar-dir]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextDir = btn.getAttribute('data-rt-radar-dir') || 'AUTO';
        if (nextDir === 'AUTO' || nextDir === 'LONG' || nextDir === 'SHORT') {
          state.radar.direction = nextDir;
          renderRadarPanel();
          if (state.radar.rows.length) scanRadarWatchlist();
        }
      });
    });

    host.querySelectorAll('[data-rt-radar-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const delCode = btn.getAttribute('data-rt-radar-del');
        const targetBucket = getActiveRadarBucket();
        targetBucket.codes = targetBucket.codes.filter((c) => c !== delCode);
        targetBucket.rows = targetBucket.rows.filter((x) => x.code !== delCode);
        saveRadarWatchlist(state.radar.mode);
        renderRadarPanel();
      });
    });

    host.querySelectorAll('[data-rt-radar-open]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const openCode = btn.getAttribute('data-rt-radar-open');
        if (!openCode) return;
        state.activeStrategy = isSwing ? 'SWING' : 'DAYTRADE';
        const inp = $('stockInput');
        if (inp) inp.value = openCode;
        runStockRealtimeSignalV1({ silentCode: openCode }).then(() => {
          $('stockRealtimeCardV93')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      });
    });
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
        <p>請在上方輸入股票代號或中文名稱（例如 <code>2330</code> 或 <code>台積電</code>），點擊「⚡ 即時分析」即可即時連線證交所取得五檔委買賣、漲跌停價、U 型預估量、ORB 開盤區間與 5分K，於上方明顯處提供 <strong>買進／持有／賣出</strong> 三態決策，並支援 <strong>多空雙向即時當沖（大盤燈號切換放空＋防標借熔斷＋13:15強制平倉）</strong> 與 <strong>波段即時模式（N字頸線／1.5x ATR／13:10尾盤確認）</strong>。</p>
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
          ? '⚡ 即時分析｜輸入股票代號或中文名稱'
          : '📊 個股盤後分析｜輸入股票代號或中文名稱';
    }
    if (next === 'postclose') {
      stopAutoPoll();
      stopRadarPoll();
      const radarHost = $('stockRealtimeRadarV94');
      if (radarHost) radarHost.hidden = true;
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
      ensureRadarInitialized().then(() => {
        if (state.subtab === 'realtime') renderRadarPanel();
      });
    }
  }

  function initSubtabs() {
    if (!doc?.body) return;
    state.notify.enabled = loadNotifyPreference();
    if (state.notify.enabled) ensureNotifyServiceWorker();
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
      const radarHost = $('stockRealtimeRadarV94');
      if (ws && ws !== 'stock') {
        if (state.autoPoll) stopAutoPoll();
        if (state.radar.autoPoll) stopRadarPoll();
        if (radarHost) radarHost.hidden = true;
      } else if (ws === 'stock' && state.subtab === 'realtime') {
        ensureRadarInitialized().then(() => {
          if (state.subtab === 'realtime' && doc.body.getAttribute('data-workspace-v831') === 'stock') {
            renderRadarPanel();
          }
        });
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
      host.innerHTML = `<div class="rt-error-box">⚠️ 請先在上方輸入股票代號或中文名稱（例如 <strong>2330</strong> 或 <strong>台積電</strong>），再點擊「⚡ 即時分析」。</div>`;
      return;
    }

    if (state.code !== code) {
      state.entryPrice = { DAYTRADE: '', SWING: '' };
      state.posExtreme = { DAYTRADE: { high: null, low: null }, SWING: { high: null, low: null } };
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
        btn.textContent = '⚡ 即時分析';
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
    toggleDesktopNotify,
    testNotification: testRealtimeNotification,
    fireDesktopSignalAlert,
    setRadarMode,
    scanRadar: scanRadarWatchlist,
    importDaytradePicks: importDaytradePicksToRadar,
    importSwingStrategyPicks: importSwingStrategyPicksToRadar,
    collectSwingStrategyCandidates,
    stopRadarPoll,
    stopAutoPoll,
    getState: () => state,
  });
  root.runStockRealtimeSignalV1 = runStockRealtimeSignalV1;
  root.setStockSubtabV93 = setStockSubtab;
})(globalThis);
