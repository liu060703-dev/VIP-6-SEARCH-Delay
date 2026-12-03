/* ============================================================================
 * 孫悟空STOCK V9.3｜盤後證交所共享資料匯流層 (postclose-shared-hub-v1.js)
 * ----------------------------------------------------------------------------
 * 職責：
 *   1. 全站單一盤後資料快取 (getDataset / loadHub)，避免 8 大版塊重複抓取證交所資料
 *   2. 優先供應每日盤後預先算妥的六大策略共享報告 (getStrategyReport) 達成 0 秒秒開，
 *      同時保留各版塊「🔄 重新掃描」即時重算能力
 *   3. 跨版塊共振共享：
 *      - 頂部「📡 盤後證交所共享資料列」一鍵切換 8 大功能區
 *      - 六大策略字卡自動附掛「同日其他入選策略＋💰三大法人＋🧺ETF異動」
 *      - 法人籌碼／ETF 持股／個股分析頁自動附掛「今日六大策略入選共振徽章」
 * ============================================================================ */
(function (root) {
  'use strict';
  const doc = root.document;

  const datasetPromises = new Map();
  let hubPromise = null;
  let hubData = null;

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

  function getDataset(relPath, { force = false } = {}) {
    const clean = String(relPath || '').replace(/^\.\//, '');
    if (!force && datasetPromises.has(clean)) {
      return datasetPromises.get(clean);
    }
    const p = fetch(`./${clean}?t=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store' })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status} (${clean})`);
        return res.json();
      })
      .catch((err) => {
        datasetPromises.delete(clean);
        throw err;
      });
    datasetPromises.set(clean, p);
    return p;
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

  function boot() {
    if (!doc) return;
    doc.getElementById('postCloseHubBarV93')?.remove();
    loadHub().then((data) => {
      if (!data) return;
      scheduleEnhance();
      let timer = null;
      const obs = new MutationObserver(() => {
        if (timer) return;
        timer = setTimeout(() => {
          timer = null;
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

  root.ShitouPostCloseHubV1 = Object.freeze({
    loadHub,
    getDataset,
    getStrategyReport,
    getStockSummary,
    buildCrossStripHtml,
    jumpToStrategy,
    getHubSync: () => hubData,
  });
})(globalThis);
