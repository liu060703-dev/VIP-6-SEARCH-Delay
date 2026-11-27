/* UX Enhancement Layer V1:
 * 1. Market Regime Banner + Live Snapshot Status
 * 2. Instant Chinese/Ticker Autocomplete Search + Recent History + Watchlist (localStorage)
 * 3. Executive 3-Second Stock Summary Card (Key 3 Prices, Liquidity NTD, Consensus)
 * 4. Smart Multi-Factor Consensus Screener (Turnover NTD + RS + Industry Toggle)
 * 5. Consolidated Export / Share Hub (declutters 25+ duplicate export buttons while preserving DOM)
 */
(function (root) {
  'use strict';
  if (typeof document === 'undefined' || !root.ShitouStrategyEnhanceV1) return;

  const S = root.ShitouStrategyEnhanceV1;
  const WATCHLIST_KEY = 'shitou_ux_watchlist_v1';
  const RECENT_KEY = 'shitou_ux_recent_v1';
  const PREFS_KEY = 'shitou_ux_prefs_v1';

  const state = {
    marketDoc: null,
    taiexDoc: null,
    regime: null,
    rowsByCode: new Map(),
    watchlist: [],
    recent: [],
    prefs: { minTurnoverNtd: 3e7, includeFinancial: false, includeBiotech: false, mode: 'BALANCED', screenerOpen: false },
    activeSuggestIdx: -1,
    currentMatches: [],
  };

  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function loadStorage(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }
  function saveStorage(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) {}
  }

  function syncIndustryPrefs() {
    root.ShitouIndustryFilterPrefs = {
      includeFinancial: !!state.prefs.includeFinancial,
      includeBiotech: !!state.prefs.includeBiotech,
    };
  }

  function addRecent(code) {
    code = String(code || '').trim();
    if (!/^\d{4,6}$/.test(code)) return;
    state.recent = [code, ...state.recent.filter((c) => c !== code)].slice(0, 8);
    saveStorage(RECENT_KEY, state.recent);
    renderChipBars();
  }

  function toggleWatchlist(code) {
    code = String(code || '').trim();
    if (!/^\d{4,6}$/.test(code)) return false;
    const exists = state.watchlist.includes(code);
    state.watchlist = exists ? state.watchlist.filter((c) => c !== code) : [code, ...state.watchlist].slice(0, 30);
    saveStorage(WATCHLIST_KEY, state.watchlist);
    renderChipBars();
    renderExecutiveSummary(code);
    return !exists;
  }

  function triggerAnalyze(code) {
    code = String(code || '').trim();
    if (!code) return;
    const input = document.getElementById('stockInput');
    if (input) {
      input.value = code;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    addRecent(code);
    renderExecutiveSummary(code);
    if (typeof root.analyzeStock === 'function') {
      root.analyzeStock();
    } else {
      document.getElementById('searchButton')?.click();
    }
    const resEl = document.getElementById('uxExecutiveSummary') || document.getElementById('result');
    if (resEl) resEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function formatPct(p) {
    if (!Number.isFinite(p)) return '—';
    const sign = p > 0 ? '+' : '';
    return `${sign}${p.toFixed(2)}%`;
  }

  function pctClass(p) {
    if (!Number.isFinite(p)) return '';
    return p > 0 ? 'ux-up' : p < 0 ? 'ux-down' : '';
  }

  function buildCommandBar() {
    const main = document.querySelector('main.container');
    if (!main || document.getElementById('uxCommandBar')) return;

    const shell = document.createElement('section');
    shell.id = 'uxCommandBar';
    shell.className = 'ux-shell';
    shell.setAttribute('aria-label', '大盤位階、快捷搜尋與自選股控制台');
    shell.innerHTML = `
      <div class="ux-regime-bar" id="uxRegimeBar">
        <div class="ux-regime-main">
          <span class="ux-badge neutral" id="uxRegimeBadge">⏳ 讀取大盤位階中...</span>
          <div class="ux-regime-stats" id="uxRegimeStats"></div>
        </div>
        <p class="ux-regime-hint" id="uxRegimeHint"></p>
      </div>

      <div class="ux-search-wrap">
        <div class="ux-search-input-box">
          <input id="uxQuickSearch" class="ux-search-input" type="search" autocomplete="off"
            placeholder="⚡ 快捷搜尋台股代號、中文名稱或產業（例如：2330、台積、鴻海、半導體）..." />
          <div id="uxSuggestList" class="ux-suggest-list" role="listbox"></div>
        </div>
        <button type="button" class="ux-btn primary" id="uxQuickGoBtn">🔍 立即分析</button>
        <button type="button" class="ux-btn" id="uxScreenerToggleBtn">🎯 智能多因子交集篩選 ▾</button>
      </div>

      <div id="uxWatchlistBar" class="ux-chip-bar"></div>
      <div id="uxRecentBar" class="ux-chip-bar"></div>

      <div id="uxScreenerPanel" style="display:none; margin-top:14px; padding-top:14px; border-top:1px solid var(--ux-border);">
        <div class="ux-screener-controls">
          <label>篩選模式：
            <select id="uxScreenerMode">
              <option value="BALANCED">⚖️ 均衡共識（強於大盤＋收盤健康）</option>
              <option value="MOMENTUM">🚀 強勢領漲（漲幅≥2%＋收最高區）</option>
              <option value="PULLBACK_SAFE">🛡️ 溫和轉強不追高（漲幅0.5%～5%）</option>
            </select>
          </label>
          <label>最低成交金額：
            <select id="uxScreenerTurnover">
              <option value="10000000">≥ 1,000 萬</option>
              <option value="30000000" selected>≥ 3,000 萬（建議）</option>
              <option value="100000000">≥ 1 億元</option>
              <option value="300000000">≥ 3 億元</option>
            </select>
          </label>
          <label><input type="checkbox" id="uxIncludeFinancial" /> 納入金融股</label>
          <label><input type="checkbox" id="uxIncludeBiotech" /> 納入生技股</label>
          <span id="uxScreenerMeta" style="color:var(--ux-muted); margin-left:auto;"></span>
        </div>
        <div class="ux-table-wrap">
          <table class="ux-table">
            <thead>
              <tr>
                <th>#</th>
                <th>股票</th>
                <th>產業</th>
                <th>收盤 / 漲跌</th>
                <th>成交金額</th>
                <th>相對大盤</th>
                <th>共識分數與亮點</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody id="uxScreenerBody"></tbody>
          </table>
        </div>
      </div>
    `;

    main.insertBefore(shell, main.firstChild);

    // Wire events
    const qInput = document.getElementById('uxQuickSearch');
    const sList = document.getElementById('uxSuggestList');
    const goBtn = document.getElementById('uxQuickGoBtn');
    const scToggle = document.getElementById('uxScreenerToggleBtn');
    const scPanel = document.getElementById('uxScreenerPanel');

    const closeSuggest = () => { sList.classList.remove('open'); state.activeSuggestIdx = -1; };

    qInput.addEventListener('input', () => {
      const q = qInput.value.trim().toLowerCase();
      if (!q) { closeSuggest(); return; }
      const matches = [];
      for (const r of state.rowsByCode.values()) {
        const code = String(r.code || '').toLowerCase();
        const name = String(r.name || '').toLowerCase();
        const ind = String(r.industryName || r.industry || '').toLowerCase();
        let rank = 9;
        if (code === q || name === q) rank = 0;
        else if (code.startsWith(q) || name.startsWith(q)) rank = 1;
        else if (code.includes(q) || name.includes(q)) rank = 2;
        else if (ind.includes(q)) rank = 3;
        if (rank < 9) matches.push({ r, rank });
      }
      matches.sort((a, b) => a.rank - b.rank || (b.r.tradeValue || 0) - (a.r.tradeValue || 0));
      state.currentMatches = matches.slice(0, 12).map((x) => x.r);
      state.activeSuggestIdx = -1;

      if (!state.currentMatches.length) {
        sList.innerHTML = '<div class="ux-suggest-item"><span class="ux-suggest-sec">查無相符台股標的</span></div>';
        sList.classList.add('open');
        return;
      }
      sList.innerHTML = state.currentMatches
        .map(
          (r, i) => `
          <div class="ux-suggest-item" data-idx="${i}" data-code="${esc(r.code)}" role="option">
            <div class="ux-suggest-left">
              <span class="ux-suggest-code">${esc(r.code)}</span>
              <span>${esc(r.name)}</span>
              <span class="ux-suggest-sec">${esc(r.industryName || r.industry || '')}</span>
            </div>
            <div class="ux-suggest-right ${pctClass(r.pct)}">${esc(r.close)} (${formatPct(r.pct)})</div>
          </div>`
        )
        .join('');
      sList.classList.add('open');
    });

    qInput.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' && state.currentMatches.length) {
        e.preventDefault();
        state.activeSuggestIdx = (state.activeSuggestIdx + 1) % state.currentMatches.length;
        sList.querySelectorAll('.ux-suggest-item').forEach((el, idx) => el.classList.toggle('active', idx === state.activeSuggestIdx));
      } else if (e.key === 'ArrowUp' && state.currentMatches.length) {
        e.preventDefault();
        state.activeSuggestIdx = (state.activeSuggestIdx - 1 + state.currentMatches.length) % state.currentMatches.length;
        sList.querySelectorAll('.ux-suggest-item').forEach((el, idx) => el.classList.toggle('active', idx === state.activeSuggestIdx));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const pick = state.currentMatches[state.activeSuggestIdx] || state.currentMatches[0];
        const code = pick ? pick.code : qInput.value.trim();
        closeSuggest();
        if (code) {
          qInput.value = pick ? `${pick.code} ${pick.name}` : code;
          triggerAnalyze(code);
        }
      } else if (e.key === 'Escape') {
        closeSuggest();
      }
    });

    sList.addEventListener('click', (e) => {
      const item = e.target.closest('.ux-suggest-item[data-code]');
      if (!item) return;
      const code = item.getAttribute('data-code');
      const r = state.rowsByCode.get(code);
      qInput.value = r ? `${r.code} ${r.name}` : code;
      closeSuggest();
      triggerAnalyze(code);
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.ux-search-input-box')) closeSuggest();
    });

    goBtn.addEventListener('click', () => {
      const raw = qInput.value.trim();
      const m = raw.match(/\d{4,6}/);
      const pick = m ? m[0] : (state.currentMatches[0]?.code || raw);
      closeSuggest();
      if (pick) triggerAnalyze(pick);
    });

    // Screener controls
    const modeSel = document.getElementById('uxScreenerMode');
    const turnSel = document.getElementById('uxScreenerTurnover');
    const finChk = document.getElementById('uxIncludeFinancial');
    const bioChk = document.getElementById('uxIncludeBiotech');
    modeSel.value = state.prefs.mode || 'BALANCED';
    turnSel.value = String(state.prefs.minTurnoverNtd || 3e7);
    finChk.checked = !!state.prefs.includeFinancial;
    bioChk.checked = !!state.prefs.includeBiotech;
    if (state.prefs.screenerOpen) {
      scPanel.style.display = 'block';
      scToggle.classList.add('active');
    }

    const onScreenerChange = () => {
      state.prefs.mode = modeSel.value;
      state.prefs.minTurnoverNtd = Number(turnSel.value) || 3e7;
      state.prefs.includeFinancial = finChk.checked;
      state.prefs.includeBiotech = bioChk.checked;
      syncIndustryPrefs();
      saveStorage(PREFS_KEY, state.prefs);
      renderScreener();
    };
    modeSel.addEventListener('change', onScreenerChange);
    turnSel.addEventListener('change', onScreenerChange);
    finChk.addEventListener('change', onScreenerChange);
    bioChk.addEventListener('change', onScreenerChange);

    scToggle.addEventListener('click', () => {
      const open = scPanel.style.display === 'none';
      scPanel.style.display = open ? 'block' : 'none';
      scToggle.classList.toggle('active', open);
      state.prefs.screenerOpen = open;
      saveStorage(PREFS_KEY, state.prefs);
      if (open) renderScreener();
    });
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

  function renderChipBars() {
    const wlBar = document.getElementById('uxWatchlistBar');
    const rcBar = document.getElementById('uxRecentBar');
    if (wlBar) {
      if (!state.watchlist.length) {
        wlBar.innerHTML = '<span class="ux-chip-label">⭐ 自選追蹤：</span><span class="ux-suggest-sec">尚未收藏標的，分析個股或在下方交集清單按 ⭐ 即可加入</span>';
      } else {
        wlBar.innerHTML =
          '<span class="ux-chip-label">⭐ 自選追蹤：</span>' +
          state.watchlist
            .map((code) => {
              const r = state.rowsByCode.get(code);
              const label = r ? `${code} ${r.name} ${r.close} (${formatPct(r.pct)})` : code;
              return `<span class="ux-chip" data-ux-go="${esc(code)}">${esc(label)}<span class="ux-chip-del" data-ux-unwatch="${esc(code)}" title="移除自選">×</span></span>`;
            })
            .join('');
      }
    }
    if (rcBar) {
      if (!state.recent.length) {
        rcBar.innerHTML = '';
      } else {
        rcBar.innerHTML =
          '<span class="ux-chip-label">🕘 最近查詢：</span>' +
          state.recent
            .map((code) => {
              const r = state.rowsByCode.get(code);
              const label = r ? `${code} ${r.name}` : code;
              return `<span class="ux-chip" data-ux-go="${esc(code)}">${esc(label)}</span>`;
            })
            .join('');
      }
    }
  }

  function renderScreener() {
    const tbody = document.getElementById('uxScreenerBody');
    const meta = document.getElementById('uxScreenerMeta');
    if (!tbody || !state.marketDoc?.rows?.length) return;
    const res = S.scoreAndRankCandidates(state.marketDoc.rows, {
      minTurnoverNtd: state.prefs.minTurnoverNtd,
      includeFinancial: state.prefs.includeFinancial,
      includeBiotech: state.prefs.includeBiotech,
      mode: state.prefs.mode,
      limit: 25,
      regime: state.regime,
    });
    if (meta) {
      meta.textContent = `掃描 ${res.totalScanned} 檔 → 符合 ${res.passedCount} 檔（顯示前 ${res.candidates.length} 檔｜依共識分數、相對強弱 RS 與成交金額排序）`;
    }
    if (!res.candidates.length) {
      tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;color:var(--ux-muted);padding:16px;">目前條件下無符合標的，可嘗試放寬成交金額或切換模式。</td></tr>';
      return;
    }
    tbody.innerHTML = res.candidates
      .map((c, idx) => {
        const watched = state.watchlist.includes(c.code);
        const badges = c.signals.map((s) => `<span class="ux-check-pill pass">${esc(s)}</span>`).join(' ');
        const riskHtml = c.risks.length ? ` <span class="ux-badge neutral">⚠️ ${esc(c.risks[0])}</span>` : '';
        return `
          <tr>
            <td><strong>${idx + 1}</strong></td>
            <td><strong>${esc(c.code)}</strong> ${esc(c.name)}</td>
            <td>${esc(c.industry)}</td>
            <td class="${pctClass(c.pct)}"><strong>${esc(c.close)}</strong> (${formatPct(c.pct)})</td>
            <td>${esc(c.turnoverLabel)}</td>
            <td class="${pctClass(c.rsMarket)}">${formatPct(c.rsMarket)}</td>
            <td><strong>${c.score}分</strong> ${badges}${riskHtml}</td>
            <td>
              <button type="button" class="ux-btn" data-ux-go="${esc(c.code)}">🔍 分析</button>
              <button type="button" class="ux-btn ${watched ? 'active' : ''}" data-ux-watch="${esc(c.code)}">${watched ? '★ 已藏' : '☆ 自選'}</button>
            </td>
          </tr>`;
      })
      .join('');
  }

  async function renderExecutiveSummary(rawCode) {
    const m = String(rawCode || '').match(/\d{4,6}/);
    const code = m ? m[0] : '';
    if (!code) return;
    const quote = state.rowsByCode.get(code);
    if (!quote) return;

    const resultEl = document.getElementById('result');
    if (!resultEl) return;

    let card = document.getElementById('uxExecutiveSummary');
    if (!card) {
      card = document.createElement('section');
      card.id = 'uxExecutiveSummary';
      card.className = 'ux-summary-card';
      resultEl.parentNode.insertBefore(card, resultEl);
    }

    let bars = null;
    try {
      const hist = root.ShitouOfficialResearchHistory;
      if (hist?.load) {
        const rep = await hist.load(code);
        bars = rep?.dailySeries || null;
      }
    } catch (_) {}

    const sum = S.buildExecutiveSummary(quote, bars, state.regime);
    const watched = state.watchlist.includes(code);

    card.innerHTML = `
      <div class="ux-summary-head">
        <div class="ux-summary-title">
          <h3>${esc(sum.code)} ${esc(sum.name)}</h3>
          <span class="ux-badge accent">${esc(sum.industry)} · ${esc(sum.market)}</span>
          <span class="ux-badge ${sum.tone}">${esc(sum.headline)}</span>
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          <span class="ux-badge accent">共識 ${sum.passedCount} / ${sum.verifiedCount}</span>
          <button type="button" class="ux-btn ${watched ? 'active' : ''}" data-ux-watch="${esc(code)}">${watched ? '★ 已在自選' : '☆ 加入自選'}</button>
        </div>
      </div>

      <div class="ux-summary-grid">
        <div class="ux-kpi">
          <div class="ux-kpi-label">最新收盤 / 漲跌幅</div>
          <div class="ux-kpi-val ${pctClass(sum.pct)}">${sum.close ?? '—'} <small>(${formatPct(sum.pct)})</small></div>
          <div class="ux-kpi-sub">行情日：${esc(state.regime?.snapshotDate || '—')}</div>
        </div>
        <div class="ux-kpi">
          <div class="ux-kpi-label">流動性（成交金額口徑）</div>
          <div class="ux-kpi-val">${esc(sum.liquidity.formattedToday)}</div>
          <div class="ux-kpi-sub">${esc(sum.liquidity.label)}</div>
        </div>
        <div class="ux-kpi">
          <div class="ux-kpi-label">參考觸發／觀察位</div>
          <div class="ux-kpi-val">${sum.triggerPrice ? sum.triggerPrice.toFixed(2) : '—'}</div>
          <div class="ux-kpi-sub">${sum.gap20Pct !== null ? `距 20MA：${formatPct(sum.gap20Pct)}` : '前高／當日高點參考'}</div>
        </div>
        <div class="ux-kpi">
          <div class="ux-kpi-label">結構防守失效線</div>
          <div class="ux-kpi-val">${sum.invalidationPrice ? sum.invalidationPrice.toFixed(2) : '—'}</div>
          <div class="ux-kpi-sub">${sum.riskPct !== null ? `防守距離約 -${sum.riskPct.toFixed(1)}%` : '待日K完整計算'}${sum.rrEstimate ? `｜估風報比 ${sum.rrEstimate.toFixed(1)}x` : ''}</div>
        </div>
      </div>

      <div class="ux-checks">
        ${sum.checks
          .filter((c) => c.pass !== null)
          .map((c) => `<span class="ux-check-pill ${c.pass ? 'pass' : 'fail'}">${c.pass ? '✓' : '✕'} ${esc(c.label)}</span>`)
          .join('')}
      </div>
    `;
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

  function wireGlobalDelegation() {
    document.addEventListener('click', (e) => {
      const unwatch = e.target.closest('[data-ux-unwatch]');
      if (unwatch) {
        e.stopPropagation();
        toggleWatchlist(unwatch.getAttribute('data-ux-unwatch'));
        renderScreener();
        return;
      }
      const watch = e.target.closest('[data-ux-watch]');
      if (watch) {
        e.stopPropagation();
        toggleWatchlist(watch.getAttribute('data-ux-watch'));
        renderScreener();
        return;
      }
      const go = e.target.closest('[data-ux-go]');
      if (go) {
        triggerAnalyze(go.getAttribute('data-ux-go'));
      }
    });

    const searchBtn = document.getElementById('searchButton');
    if (searchBtn) {
      searchBtn.addEventListener('click', () => {
        const v = document.getElementById('stockInput')?.value?.trim();
        if (v) {
          const m = v.match(/\d{4,6}/);
          if (m) { addRecent(m[0]); renderExecutiveSummary(m[0]); }
        }
      });
    }
  }

  async function initData() {
    try {
      const [mktRes, taiexRes] = await Promise.all([
        fetch('./data/market/latest.json?v=' + Date.now(), { cache: 'no-store' }),
        fetch('./data/index/TAIEX.json?v=' + Date.now(), { cache: 'no-store' }).catch(() => null),
      ]);
      if (mktRes && mktRes.ok) {
        state.marketDoc = await mktRes.json();
        for (const r of state.marketDoc.rows || []) {
          if (r?.code) state.rowsByCode.set(String(r.code), r);
        }
      }
      if (taiexRes && taiexRes.ok) {
        state.taiexDoc = await taiexRes.json();
      }
      state.regime = S.evaluateMarketRegime(state.taiexDoc, state.marketDoc);
      renderRegimeBanner();
      renderChipBars();
      if (state.prefs.screenerOpen) renderScreener();

      const initialCode = document.getElementById('stockInput')?.value?.trim();
      if (initialCode) renderExecutiveSummary(initialCode);
    } catch (_) {
      const badge = document.getElementById('uxRegimeBadge');
      if (badge) badge.textContent = '⚠️ 行情快照載入中（可直接使用下方查詢）';
    }
  }

  function boot() {
    state.watchlist = loadStorage(WATCHLIST_KEY, []);
    state.recent = loadStorage(RECENT_KEY, []);
    state.prefs = { ...state.prefs, ...loadStorage(PREFS_KEY, {}) };
    syncIndustryPrefs();
    buildCommandBar();
    consolidateExportGroups();
    wireGlobalDelegation();
    renderChipBars();
    initData();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(globalThis);
