/* UX Enhancement Layer V1:
 * 1. Market Regime Banner (大盤位階區塊)
 * 2. Consolidated Export / Share Hub (declutters duplicate export buttons while preserving DOM)
 */
(function (root) {
  'use strict';
  if (typeof document === 'undefined' || !root.ShitouStrategyEnhanceV1) return;

  const S = root.ShitouStrategyEnhanceV1;
  const state = {
    marketDoc: null,
    taiexDoc: null,
    regime: null,
  };

  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function formatPct(p) {
    if (!Number.isFinite(p)) return '—';
    const sign = p > 0 ? '+' : '';
    return `${sign}${p.toFixed(2)}%`;
  }

  function pctClass(p) {
    if (!Number.isFinite(p)) return '';
    return p > 0 ? 'ux-up' : p < 0 ? 'ux-down' : '';
  }

  function buildRegimeCard() {
    const main = document.querySelector('main.container');
    if (!main || document.getElementById('uxCommandBar')) return;

    const shell = document.createElement('section');
    shell.id = 'uxCommandBar';
    shell.className = 'ux-shell';
    shell.setAttribute('aria-label', '大盤位階總覽');
    shell.innerHTML = `
      <div class="ux-regime-bar" id="uxRegimeBar">
        <div class="ux-regime-main">
          <span class="ux-badge neutral" id="uxRegimeBadge">⏳ 讀取大盤位階中...</span>
          <div class="ux-regime-stats" id="uxRegimeStats"></div>
        </div>
        <p class="ux-regime-hint" id="uxRegimeHint"></p>
      </div>
    `;

    main.insertBefore(shell, main.firstChild);
  }

  function renderRegimeBanner() {
    const r = state.regime;
    if (!r) return;
    const badge = document.getElementById('uxRegimeBadge');
    const stats = document.getElementById('uxRegimeStats');
    const hint = document.getElementById('uxRegimeHint');
    if (!badge || !stats || !hint) return;

    badge.className = `ux-badge ${r.tone}`;
    badge.textContent = `${r.tone === 'bull' ? '🟢' : r.tone === 'bear' ? '🔴' : '🟡'} 大盤位階：${r.label}`;
    const breadthPct = r.breadthRatio !== null ? `${(r.breadthRatio * 100).toFixed(0)}%` : '—';
    stats.innerHTML = `
      <span>行情日期 <strong>${esc(r.snapshotDate || '—')}</strong></span>
      <span>上漲/下跌 <strong class="ux-up">${r.advancers}</strong> / <strong class="ux-down">${r.decliners}</strong>（廣度 ${breadthPct}）</span>
      <span>市場中位數 <strong class="${pctClass(r.medianPct)}">${formatPct(r.medianPct)}</strong></span>
      ${r.taiexClose ? `<span>加權基準 <strong>${r.taiexClose.toLocaleString('zh-TW')}</strong>（${esc(r.taiexDate)}）</span>` : ''}
    `;
    hint.textContent = `💡 ${r.positionHint}`;
  }

  function consolidateExportGroups() {
    const targets = [
      { selector: '.momentum-image-actions', title: '主升掃描報告匯出 / 分享' },
      { selector: '.daytrade-image-actions', title: '當沖盤前報告匯出 / 分享' },
      { selector: '.strong-stock-image-actions', title: '強勢飆股報告匯出 / 分享' },
      { selector: '.market-copy-actions', title: '大盤戰報與分析圖匯出 / 分享' },
    ];
    for (const t of targets) {
      const container = document.querySelector(t.selector);
      if (!container || container.dataset.uxHubWrapped === '1') continue;
      container.dataset.uxHubWrapped = '1';

      const buttons = [...container.querySelectorAll('button')];
      if (buttons.length < 3) continue;

      const hub = document.createElement('div');
      hub.className = 'ux-export-hub';

      const findBtn = (rx, wantWatermark) =>
        buttons.find((b) => rx.test(b.textContent || '') && (/浮水印/.test(b.textContent || '') === !!wantWatermark));

      hub.innerHTML = `
        <div class="ux-export-hub-bar">
          <span class="ux-export-hub-title">📤 ${esc(t.title)}（已收斂 ${buttons.length} 項匯出）</span>
          <div class="ux-export-hub-controls">
            <label style="font-size:12px;display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
              <input type="checkbox" class="ux-wm-toggle" /> 防盜浮水印
            </label>
            <button type="button" class="ux-btn ux-quick-text">📋 複製文字</button>
            <button type="button" class="ux-btn ux-quick-img">🖼️ 生成圖片</button>
            <button type="button" class="ux-btn ux-toggle-all">展開全部選項 ▾</button>
          </div>
        </div>
        <div class="ux-export-drawer ux-collapsed"></div>
      `;

      const drawer = hub.querySelector('.ux-export-drawer');
      container.parentNode.insertBefore(hub, container);
      drawer.appendChild(container);

      const wmToggle = hub.querySelector('.ux-wm-toggle');
      hub.querySelector('.ux-quick-text').addEventListener('click', () => {
        const b = buttons.find((x) => /複製/.test(x.textContent || '') && !/圖片/.test(x.textContent || '')) || buttons[0];
        b?.click();
      });
      hub.querySelector('.ux-quick-img').addEventListener('click', () => {
        const wm = wmToggle.checked;
        const b = findBtn(/圖片|分析圖/, wm) || findBtn(/圖片|分析圖/, !wm) || buttons[0];
        b?.click();
      });
      hub.querySelector('.ux-toggle-all').addEventListener('click', (e) => {
        const collapsed = drawer.classList.toggle('ux-collapsed');
        e.currentTarget.textContent = collapsed ? '展開全部選項 ▾' : '收合詳細按鈕 ▴';
      });
    }
  }

  async function initData() {
    try {
      const [mktRes, taiexRes] = await Promise.all([
        fetch('./data/market/latest.json?v=' + Date.now(), { cache: 'no-store' }),
        fetch('./data/index/TAIEX.json?v=' + Date.now(), { cache: 'no-store' }).catch(() => null),
      ]);
      if (mktRes && mktRes.ok) state.marketDoc = await mktRes.json();
      if (taiexRes && taiexRes.ok) state.taiexDoc = await taiexRes.json();
      state.regime = S.evaluateMarketRegime(state.taiexDoc, state.marketDoc);
      renderRegimeBanner();
    } catch (_) {
      const badge = document.getElementById('uxRegimeBadge');
      if (badge) badge.textContent = '⚠️ 行情快照載入中（可直接使用下方查詢）';
    }
  }

  function syncEmbeddedOutlook() {
    const frame = document.getElementById('embeddedMarketOutlookFrame');
    if (!frame) return;
    window.addEventListener('message', (e) => {
      if (e?.data?.type === 'SHITOU_OUTLOOK_HEIGHT' && Number.isFinite(e.data.height)) {
        frame.style.height = Math.max(560, Math.ceil(e.data.height) + 24) + 'px';
      }
    });
    const pushTheme = () => {
      try {
        frame.contentWindow?.postMessage(
          { type: 'SHITOU_THEME_SYNC', dark: document.body.classList.contains('dark-mode') },
          '*'
        );
      } catch (_) {}
    };
    frame.addEventListener('load', pushTheme);
    new MutationObserver(pushTheme).observe(document.body, { attributes: true, attributeFilter: ['class', 'data-workspace-v831'] });
  }

  function boot() {
    buildRegimeCard();
    consolidateExportGroups();
    syncEmbeddedOutlook();
    initData();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(globalThis);
