/* 孫悟空STOCK 9.2LX｜16:9 桌面版 ＆ 行動版自動偵測切換引擎 */
(function (root) {
  'use strict';
  const doc = root.document;
  if (!doc) return;

  const STORAGE_KEY = 'sunwukong_viewport_mode_v90'; // 'auto' | 'mobile' | 'desktop'
  const MOBILE_WIDTH_BREAKPOINT = 820;

  let manualPref = 'auto';
  try {
    const q = new URLSearchParams(root.location?.search || '').get('view');
    if (q === 'mobile' || q === 'desktop' || q === 'auto') {
      manualPref = q;
      root.localStorage?.setItem(STORAGE_KEY, q);
    } else {
      const saved = root.localStorage?.getItem(STORAGE_KEY);
      if (saved === 'mobile' || saved === 'desktop' || saved === 'auto') manualPref = saved;
    }
  } catch (_) {}

  function detectMobileDevice() {
    const nav = root.navigator || {};
    const ua = String(nav.userAgent || '');
    const uaMobile = nav.userAgentData && typeof nav.userAgentData.mobile === 'boolean' ? nav.userAgentData.mobile : null;
    const mobileUaRegex = /Android|iPhone|iPod|BlackBerry|IEMobile|Opera Mini|Mobile/i.test(ua);
    const coarse = typeof root.matchMedia === 'function' && root.matchMedia('(pointer: coarse)').matches;
    const width = Number(root.innerWidth || doc.documentElement?.clientWidth || 1440);
    if (width <= MOBILE_WIDTH_BREAKPOINT) return true;
    if (uaMobile === true) return true;
    if (mobileUaRegex) return true;
    if (coarse && width <= 1024) return true;
    return false;
  }

  function resolveMode() {
    if (manualPref === 'mobile' || manualPref === 'desktop') return manualPref;
    return detectMobileDevice() ? 'mobile' : 'desktop';
  }

  function updateToggleButton(mode) {
    const btn = doc.getElementById('viewportModeToggleV90');
    if (!btn) return;
    const isMobile = mode === 'mobile';
    const isAuto = manualPref === 'auto';
    btn.textContent = isMobile ? '🖥️ 桌面版' : '📱 行動版';
    btn.setAttribute('aria-pressed', String(isMobile));
    btn.title = isAuto
      ? `目前為自動偵測（${isMobile ? '行動版' : '16:9 桌面版'}），點擊可手動切換`
      : `目前為手動指定（${isMobile ? '行動版' : '16:9 桌面版'}），點擊切換介面模式`;
  }

  function applyViewportMode() {
    const mode = resolveMode();
    const isMobile = mode === 'mobile';
    doc.documentElement.dataset.viewportMode = mode;
    doc.documentElement.dataset.viewportSource = manualPref === 'auto' ? 'auto' : 'manual';
    if (doc.body) {
      doc.body.classList.toggle('viewport-mobile', isMobile);
      doc.body.classList.toggle('viewport-desktop', !isMobile);
      doc.body.dataset.viewportMode = mode;
    }
    updateToggleButton(mode);
    syncMobileDockActive();
    return mode;
  }

  function setMode(nextPref) {
    if (!['auto', 'mobile', 'desktop'].includes(nextPref)) return;
    manualPref = nextPref;
    try {
      root.localStorage?.setItem(STORAGE_KEY, nextPref);
    } catch (_) {}
    applyViewportMode();
  }

  function toggleMode() {
    const current = resolveMode();
    setMode(current === 'mobile' ? 'desktop' : 'mobile');
  }

  function mountHeaderToggle() {
    const tools = doc.querySelector('.header-right-tools');
    if (!tools || doc.getElementById('viewportModeToggleV90')) return;
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.id = 'viewportModeToggleV90';
    btn.className = 'kachi-viewport-toggle';
    btn.addEventListener('click', toggleMode);
    tools.prepend(btn);
    updateToggleButton(resolveMode());
  }

  function closeAllSheets() {
    const marketSheet = doc.getElementById('mobileMarketSheetV90');
    const stockSheet = doc.getElementById('mobileStockSheetV90');
    const stratSheet = doc.getElementById('mobileStrategySheetV90');
    const chipsSheet = doc.getElementById('mobileChipsSheetV90');
    const backdrop = doc.getElementById('mobileSheetBackdropV90');
    if (marketSheet) marketSheet.hidden = true;
    if (stockSheet) stockSheet.hidden = true;
    if (stratSheet) stratSheet.hidden = true;
    if (chipsSheet) chipsSheet.hidden = true;
    if (backdrop) backdrop.hidden = true;
  }

  function toggleSheet(sheetId) {
    const target = doc.getElementById(sheetId);
    const backdrop = doc.getElementById('mobileSheetBackdropV90');
    if (!target) return;
    const wasHidden = target.hidden;
    closeAllSheets();
    if (wasHidden) {
      target.hidden = false;
      if (backdrop) backdrop.hidden = false;
    }
  }

  function selectTab(tab, filter) {
    closeAllSheets();
    root.ShitouWorkspaceV831?.select?.(tab, filter);
    root.scrollTo?.({ top: 0, behavior: 'smooth' });
    syncMobileDockActive();
  }

  function selectStockSubtab(subMode) {
    const target = subMode === 'realtime' ? 'realtime' : 'postclose';
    closeAllSheets();
    root.ShitouWorkspaceV831?.select?.('stock');
    if (typeof root.setStockSubtabV93 === 'function') {
      root.setStockSubtabV93(target, { autoRun: false });
    } else if (root.ShitouRealtimeUiV1?.setSubtab) {
      root.ShitouRealtimeUiV1.setSubtab(target, { autoRun: false });
    }
    root.scrollTo?.({ top: 0, behavior: 'smooth' });
    syncMobileDockActive();
  }

  function syncMobileDockActive() {
    const dock = doc.getElementById('mobileBottomDockV90');
    if (!dock) return;
    const tab = doc.body?.dataset?.workspaceV831 || 'market';
    const filter = doc.body?.dataset?.workspaceFilterV831 || '';
    const isMarketGroup = tab === 'market' || (tab === 'filters' && filter === 'sentiment');
    const isChipsGroup = tab === 'filters' && ['chips', 'etf'].includes(filter);
    const isStrategyGroup = tab === 'filters' && ['momentum', 'daytrade', 'strong', 'macdplus', 'aiscreener', 'swingperf'].includes(filter);

    dock.querySelectorAll('[data-mdock]').forEach((btn) => {
      const k = btn.dataset.mdock;
      let active = false;
      if (k === 'market') active = isMarketGroup;
      else if (k === 'stock') active = tab === 'stock';
      else if (k === 'chips') active = isChipsGroup;
      else if (k === 'strategies') active = isStrategyGroup;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-current', active ? 'page' : 'false');
    });

    const marketSheet = doc.getElementById('mobileMarketSheetV90');
    if (marketSheet) {
      marketSheet.querySelectorAll('[data-msheet-market]').forEach((btn) => {
        const mode = btn.dataset.msheetMarket;
        btn.classList.toggle('is-active', mode === 'market' ? tab === 'market' : tab === 'filters' && filter === 'sentiment');
      });
    }

    const stockSheet = doc.getElementById('mobileStockSheetV90');
    if (stockSheet) {
      const subtab = doc.body?.dataset?.stockSubtab === 'realtime' ? 'realtime' : 'postclose';
      stockSheet.querySelectorAll('[data-msheet-stock]').forEach((btn) => {
        btn.classList.toggle('is-active', tab === 'stock' && btn.dataset.msheetStock === subtab);
      });
    }

    for (const id of ['mobileChipsSheetV90', 'mobileStrategySheetV90']) {
      const sheet = doc.getElementById(id);
      if (!sheet) continue;
      sheet.querySelectorAll('[data-msheet-filter]').forEach((btn) => {
        btn.classList.toggle('is-active', tab === 'filters' && filter === btn.dataset.msheetFilter);
      });
    }
  }

  function mountMobileDock() {
    if (!doc.body || doc.getElementById('mobileBottomDockV90')) return;

    const backdrop = doc.createElement('div');
    backdrop.id = 'mobileSheetBackdropV90';
    backdrop.className = 'mobile-sheet-backdrop';
    backdrop.hidden = true;
    backdrop.addEventListener('click', closeAllSheets);

    const marketSheet = doc.createElement('div');
    marketSheet.id = 'mobileMarketSheetV90';
    marketSheet.className = 'mobile-strategy-sheet';
    marketSheet.hidden = true;
    marketSheet.setAttribute('role', 'dialog');
    marketSheet.setAttribute('aria-label', '大盤與情緒波動切換');
    marketSheet.innerHTML = `
      <div class="mobile-sheet-head">
        <span>大盤與情緒波動</span>
        <button type="button" class="mobile-sheet-close" aria-label="關閉">✕</button>
      </div>
      <div class="mobile-sheet-grid">
        <button type="button" data-msheet-market="market"><strong>📈 大盤分析</strong><small>加權趨勢與20日模型</small></button>
        <button type="button" data-msheet-market="sentiment"><strong>🌡️ 情緒波動</strong><small>多空情緒與波動率監控</small></button>
      </div>
    `;
    marketSheet.querySelector('.mobile-sheet-close')?.addEventListener('click', closeAllSheets);
    marketSheet.querySelector('[data-msheet-market="market"]')?.addEventListener('click', () => selectTab('market'));
    marketSheet.querySelector('[data-msheet-market="sentiment"]')?.addEventListener('click', () => selectTab('filters', 'sentiment'));

    const stockSheet = doc.createElement('div');
    stockSheet.id = 'mobileStockSheetV90';
    stockSheet.className = 'mobile-strategy-sheet';
    stockSheet.hidden = true;
    stockSheet.setAttribute('role', 'dialog');
    stockSheet.setAttribute('aria-label', '個股分析功能切換');
    stockSheet.innerHTML = `
      <div class="mobile-sheet-head">
        <span>個股分析功能</span>
        <button type="button" class="mobile-sheet-close" aria-label="關閉">✕</button>
      </div>
      <div class="mobile-sheet-grid">
        <button type="button" data-msheet-stock="postclose"><strong>📊 盤後分析</strong><small>日線結構、法人籌碼與隔日計畫</small></button>
        <button type="button" data-msheet-stock="realtime"><strong>⚡ 即時分析</strong><small>盤中當沖／波段五檔與多檔雷達</small></button>
      </div>
    `;
    stockSheet.querySelector('.mobile-sheet-close')?.addEventListener('click', closeAllSheets);
    stockSheet.querySelector('[data-msheet-stock="postclose"]')?.addEventListener('click', () => selectStockSubtab('postclose'));
    stockSheet.querySelector('[data-msheet-stock="realtime"]')?.addEventListener('click', () => selectStockSubtab('realtime'));

    const chipsSheet = doc.createElement('div');
    chipsSheet.id = 'mobileChipsSheetV90';
    chipsSheet.className = 'mobile-strategy-sheet';
    chipsSheet.hidden = true;
    chipsSheet.setAttribute('role', 'dialog');
    chipsSheet.setAttribute('aria-label', '籌碼與ETF功能切換');
    chipsSheet.innerHTML = `
      <div class="mobile-sheet-head">
        <span>籌碼與 ETF 功能</span>
        <button type="button" class="mobile-sheet-close" aria-label="關閉">✕</button>
      </div>
      <div class="mobile-sheet-grid">
        <button type="button" data-msheet-filter="chips"><strong>💰 籌碼板塊</strong><small>三大法人板塊泡泡圖</small></button>
        <button type="button" data-msheet-filter="etf"><strong>🏦 ETF持股</strong><small>ETF每日新買/加減碼/出清</small></button>
      </div>
    `;
    chipsSheet.querySelector('.mobile-sheet-close')?.addEventListener('click', closeAllSheets);
    chipsSheet.querySelectorAll('[data-msheet-filter]').forEach((b) => {
      b.addEventListener('click', () => selectTab('filters', b.dataset.msheetFilter));
    });

    const sheet = doc.createElement('div');
    sheet.id = 'mobileStrategySheetV90';
    sheet.className = 'mobile-strategy-sheet';
    sheet.hidden = true;
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-label', '選股策略切換');
    sheet.innerHTML = `
      <div class="mobile-sheet-head">
        <span>選股策略工具</span>
        <button type="button" class="mobile-sheet-close" aria-label="關閉">✕</button>
      </div>
      <div class="mobile-sheet-grid">
        <button type="button" data-msheet-filter="momentum"><strong>🚀 主升段</strong><small>主升段 v2.1 三軌平衡</small></button>
        <button type="button" data-msheet-filter="daytrade"><strong>⚡ 當沖標的</strong><small>明日當沖盤前適配</small></button>
        <button type="button" data-msheet-filter="strong"><strong>🔥 強勢飆股</strong><small>強勢飆股 v2.1 三軌分流</small></button>
        <button type="button" data-msheet-filter="macdplus"><strong>📊 MACD+</strong><small>強化 MACD+黃金交叉</small></button>
        <button type="button" data-msheet-filter="aiscreener"><strong>🤖 AI篩選</strong><small>雙軌蓄勢＋強勢初動 v2</small></button>
        <button type="button" data-msheet-filter="swingperf"><strong>🏆 5日績效</strong><small>波段四策略5日漲跌與命中率</small></button>
      </div>
    `;
    sheet.querySelector('.mobile-sheet-close')?.addEventListener('click', closeAllSheets);
    sheet.querySelectorAll('[data-msheet-filter]').forEach((b) => {
      b.addEventListener('click', () => selectTab('filters', b.dataset.msheetFilter));
    });

    const dock = doc.createElement('nav');
    dock.id = 'mobileBottomDockV90';
    dock.className = 'mobile-bottom-dock';
    dock.setAttribute('aria-label', '行動版底部導覽');
    dock.innerHTML = `
      <button type="button" data-mdock="market"><i>📈</i><span>大盤</span></button>
      <button type="button" data-mdock="stock"><i>🔎</i><span>個股</span></button>
      <button type="button" data-mdock="chips"><i>💰</i><span>籌碼</span></button>
      <button type="button" data-mdock="strategies"><i>🎯</i><span>策略</span></button>
    `;

    dock.querySelector('[data-mdock="market"]')?.addEventListener('click', () => toggleSheet('mobileMarketSheetV90'));
    dock.querySelector('[data-mdock="stock"]')?.addEventListener('click', () => toggleSheet('mobileStockSheetV90'));
    dock.querySelector('[data-mdock="chips"]')?.addEventListener('click', () => toggleSheet('mobileChipsSheetV90'));
    dock.querySelector('[data-mdock="strategies"]')?.addEventListener('click', () => toggleSheet('mobileStrategySheetV90'));

    doc.body.append(backdrop, marketSheet, stockSheet, chipsSheet, sheet, dock);
    syncMobileDockActive();
  }

  function boot() {
    mountHeaderToggle();
    mountMobileDock();
    applyViewportMode();

    let resizeTimer = 0;
    const onResize = () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (manualPref === 'auto') applyViewportMode();
      }, 90);
    };
    root.addEventListener('resize', onResize, { passive: true });
    root.addEventListener('orientationchange', onResize, { passive: true });

    if (doc.body) {
      new MutationObserver(syncMobileDockActive).observe(doc.body, {
        attributes: true,
        attributeFilter: ['data-workspace-v831', 'data-workspace-filter-v831', 'data-stock-subtab'],
      });
    }
  }

  // Apply early on <html> to prevent flash before DOMContentLoaded
  doc.documentElement.dataset.viewportMode = resolveMode();
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();

  root.SunWukongViewportV90 = Object.freeze({
    detectMobileDevice,
    getMode: resolveMode,
    getPreference: () => manualPref,
    setMode,
    toggleMode,
  });
})(globalThis);
