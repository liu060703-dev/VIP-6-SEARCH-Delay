/* 孫悟空STOCK 9.2LX｜台股 ETF 每日持股買賣超（新購買・加碼・減碼・出清）互動儀表板 */
(function (root) {
  'use strict';
  const doc = root.document;
  if (!doc) return;

  const state = {
    docData: null,
    loading: null,
    selectedEtf: 'ALL', // 'ALL' (跨ETF總覽) | ETF code (e.g. '00991A')
    category: 'all', // 'all' | 'active' | 'passive'
    actionTab: 'overview', // 'overview' | 'new' | 'add' | 'reduce' | 'exit' | 'top'
    query: '',
  };

  const ACTION_META = {
    new: { key: 'new', icon: '🆕', label: '新購買', sub: '今日新建倉', tone: 'new' },
    add: { key: 'add', icon: '📈', label: '加碼', sub: '持股數增加', tone: 'add' },
    reduce: { key: 'reduce', icon: '📉', label: '減碼', sub: '持股數減少', tone: 'reduce' },
    exit: { key: 'exit', icon: '🚪', label: '出清', sub: '持股全數賣出', tone: 'exit' },
  };

  const $ = (id) => doc.getElementById(id);
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function fmtLots(v, showPlus = true) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const sign = n > 0 && showPlus ? '+' : '';
    return `${sign}${Math.round(n).toLocaleString('en-US')} 張`;
  }

  function fmtYi(v, showPlus = true) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const sign = n > 0 && showPlus ? '+' : '';
    const abs = Math.abs(n);
    const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
    return `${sign}${n.toFixed(digits)}億`;
  }

  function fmtAum(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return '—';
    if (n >= 10000) return `${(n / 10000).toFixed(2)} 兆`;
    return `${n >= 100 ? Math.round(n).toLocaleString('en-US') : n.toFixed(1)} 億`;
  }

  function fmtPct(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return `${n > 0 ? '+' : ''}${n.toFixed(2)}%`;
  }

  function flowCls(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n === 0) return 'chips-flat';
    return n > 0 ? 'chips-buy' : 'chips-sell';
  }

  function jumpToStock(code) {
    const input = $('stockInput');
    if (input) input.value = String(code);
    root.ShitouWorkspaceV831?.select?.('stock');
    if (typeof root.analyzeStock === 'function') {
      setTimeout(() => root.analyzeStock(), 40);
    }
  }

  async function loadEtfDoc() {
    if (state.docData) return state.docData;
    if (!state.loading) {
      const loader =
        typeof root.ShitouPostCloseHubV1?.getDataset === 'function'
          ? () => root.ShitouPostCloseHubV1.getDataset('data/etf/holdings-latest.json')
          : () =>
              fetch(`./data/etf/holdings-latest.json?t=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store' }).then((r) => {
                if (!r.ok) throw new Error(`HTTP ${r.status}`);
                return r.json();
              });
      state.loading = loader()
        .then((d) => {
          state.docData = d;
          return d;
        })
        .catch((err) => {
          state.loading = null;
          throw err;
        });
    }
    return state.loading;
  }

  function getFilteredEtfs(docData) {
    const all = Array.isArray(docData?.etfs) ? docData.etfs : [];
    if (state.category === 'active') return all.filter((e) => e.category === 'active');
    if (state.category === 'passive') return all.filter((e) => e.category === 'passive');
    return all;
  }

  function matchesQuery(row) {
    const q = state.query.trim().toLowerCase();
    if (!q) return true;
    const hay = [
      row.code,
      row.name,
      row.sector,
      row.industry,
      ...(row.etfs || []).map((x) => `${x.code} ${x.name}`),
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  }

  function aggregateCrossEtf(etfList) {
    const byStock = new Map();
    const counts = { new: 0, add: 0, reduce: 0, exit: 0 };

    for (const etf of etfList) {
      if (!etf.hasDiff) continue;
      for (const action of ['new', 'add', 'reduce', 'exit']) {
        const list = etf.changes?.[action] || [];
        counts[action] += list.length;
        for (const item of list) {
          let rec = byStock.get(item.code);
          if (!rec) {
            rec = {
              code: item.code,
              name: item.name,
              market: item.market || 'TWSE',
              industry: item.industry || '',
              sector: item.sector || item.industry || '',
              close: item.close || 0,
              pct: item.pct || 0,
              newCount: 0,
              addCount: 0,
              reduceCount: 0,
              exitCount: 0,
              netDeltaLots: 0,
              netDeltaYi: 0,
              etfs: [],
            };
            byStock.set(item.code, rec);
          }
          rec[`${action}Count`]++;
          rec.netDeltaLots += item.deltaLots;
          rec.netDeltaYi = Math.round((rec.netDeltaYi + item.deltaYi) * 100) / 100;
          rec.etfs.push({
            code: etf.code,
            name: etf.name,
            category: etf.category,
            action,
            deltaLots: item.deltaLots,
            deltaYi: item.deltaYi,
            currWeight: item.currWeight,
          });
        }
      }
    }

    const all = [...byStock.values()];
    for (const r of all) {
      r.etfs.sort((a, b) => Math.abs(b.deltaYi) - Math.abs(a.deltaYi));
    }

    return {
      counts,
      new: all.filter((r) => r.newCount > 0 && matchesQuery(r)).sort((a, b) => b.newCount - a.newCount || b.netDeltaYi - a.netDeltaYi),
      exit: all.filter((r) => r.exitCount > 0 && matchesQuery(r)).sort((a, b) => b.exitCount - a.exitCount || a.netDeltaYi - b.netDeltaYi),
      add: all
        .filter((r) => (r.addCount > 0 || r.newCount > 0) && r.netDeltaLots > 0 && matchesQuery(r))
        .sort((a, b) => b.netDeltaYi - a.netDeltaYi || b.netDeltaLots - a.netDeltaLots),
      reduce: all
        .filter((r) => (r.reduceCount > 0 || r.exitCount > 0) && r.netDeltaLots < 0 && matchesQuery(r))
        .sort((a, b) => a.netDeltaYi - b.netDeltaYi || a.netDeltaLots - b.netDeltaLots),
    };
  }

  function renderActionBadge(action) {
    const m = ACTION_META[action];
    if (!m) return '<span class="etf-act-pill is-hold">不變</span>';
    return `<span class="etf-act-pill is-${m.tone}">${m.icon} ${m.label}</span>`;
  }

  function renderCrossStockRow(rec, focusAction) {
    const mktZh = rec.market === 'TPEX' ? '上櫃' : '上市';
    const relevantEtfs =
      focusAction === 'new' || focusAction === 'exit'
        ? rec.etfs.filter((x) => x.action === focusAction)
        : rec.etfs;
    const etfChips = relevantEtfs
      .slice(0, 4)
      .map((x) => {
        const tag = ACTION_META[x.action]?.label || '';
        return `<span class="etf-mini-chip is-${x.action}" data-pick-etf="${esc(x.code)}" title="切換檢視 ${esc(x.code)} ${esc(x.name)}">${esc(x.code)} ${esc(tag)} ${fmtLots(x.deltaLots)}</span>`;
      })
      .join('');
    const more = relevantEtfs.length > 4 ? `<span class="etf-mini-more">+${relevantEtfs.length - 4} 檔</span>` : '';

    return `
      <div class="etf-stock-row">
        <button type="button" class="etf-sr-main" data-jump-code="${esc(rec.code)}">
          <div class="etf-sr-title">
            <strong>${esc(rec.code)} ${esc(rec.name)}</strong>
            <span class="etf-sr-tag">${esc(mktZh)}・${esc(rec.sector || rec.industry)}</span>
          </div>
          <div class="etf-sr-sub">
            <span>收 ${rec.close || '—'}（<em class="${flowCls(rec.pct)}">${fmtPct(rec.pct)}</em>）</span>
          </div>
        </button>
        <div class="etf-sr-etfs">${etfChips}${more}</div>
        <div class="etf-sr-nums ${flowCls(rec.netDeltaLots)}">
          <strong>${fmtLots(rec.netDeltaLots)}</strong>
          <small>估 ${fmtYi(rec.netDeltaYi)}</small>
        </div>
      </div>
    `;
  }

  function renderSingleStockRow(item, showHoldingWeight = false) {
    const mktZh = item.market === 'TPEX' ? '上櫃' : '上市';
    const lotsVal = showHoldingWeight ? item.lots : item.deltaLots;
    const wLine = showHoldingWeight
      ? `權重 ${Number(item.weight || 0).toFixed(2)}%${item.deltaLots ? `｜異動 ${fmtLots(item.deltaLots)}` : ''}`
      : `持股 ${fmtLots(item.prevLots, false)} → ${fmtLots(item.currLots, false)}｜權重 ${Number(item.currWeight || 0).toFixed(2)}%`;

    return `
      <div class="etf-stock-row">
        <button type="button" class="etf-sr-main" data-jump-code="${esc(item.code)}">
          <div class="etf-sr-title">
            ${renderActionBadge(item.action)}
            <strong>${esc(item.code)} ${esc(item.name)}</strong>
            <span class="etf-sr-tag">${esc(mktZh)}・${esc(item.sector || item.industry || '')}</span>
          </div>
          <div class="etf-sr-sub">
            <span>收 ${item.close || '—'}（<em class="${flowCls(item.pct)}">${fmtPct(item.pct)}</em>）｜${esc(wLine)}</span>
          </div>
        </button>
        <div class="etf-sr-nums ${showHoldingWeight ? flowCls(item.deltaLots) : flowCls(item.deltaLots)}">
          <strong>${showHoldingWeight ? fmtLots(lotsVal, false) : fmtLots(lotsVal)}</strong>
          <small>${showHoldingWeight ? (item.deltaYi ? `異動 ${fmtYi(item.deltaYi)}` : '持股不變') : `估 ${fmtYi(item.deltaYi)}`}</small>
        </div>
      </div>
    `;
  }

  function renderCrossBody(agg) {
    const emptyMsg = '<div class="etf-empty-row">此條件下今日無異動紀錄。</div>';
    if (state.actionTab === 'overview') {
      return `
        <div class="etf-overview-grid">
          <section class="etf-card-panel">
            <div class="etf-panel-head">
              <h3>🆕 新購買（新建倉）</h3>
              <span class="etf-panel-count">${agg.new.length} 檔</span>
            </div>
            ${agg.new.length ? agg.new.slice(0, 10).map((r) => renderCrossStockRow(r, 'new')).join('') : emptyMsg}
          </section>
          <section class="etf-card-panel">
            <div class="etf-panel-head">
              <h3>🚪 出清（全數清倉）</h3>
              <span class="etf-panel-count">${agg.exit.length} 檔</span>
            </div>
            ${agg.exit.length ? agg.exit.slice(0, 10).map((r) => renderCrossStockRow(r, 'exit')).join('') : emptyMsg}
          </section>
        </div>
        <div class="etf-overview-grid" style="margin-top:12px">
          <section class="etf-card-panel">
            <div class="etf-panel-head">
              <h3>📈 ETF 加碼金額排行（Top 12）</h3>
              <span class="etf-panel-count">共 ${agg.add.length} 檔</span>
            </div>
            ${agg.add.length ? agg.add.slice(0, 12).map((r) => renderCrossStockRow(r, 'add')).join('') : emptyMsg}
          </section>
          <section class="etf-card-panel">
            <div class="etf-panel-head">
              <h3>📉 ETF 減碼金額排行（Top 12）</h3>
              <span class="etf-panel-count">共 ${agg.reduce.length} 檔</span>
            </div>
            ${agg.reduce.length ? agg.reduce.slice(0, 12).map((r) => renderCrossStockRow(r, 'reduce')).join('') : emptyMsg}
          </section>
        </div>
      `;
    }

    const tabMap = {
      new: { title: '🆕 ETF 新購買（新建倉）完整清單', list: agg.new, act: 'new' },
      add: { title: '📈 ETF 加碼排行完整清單', list: agg.add, act: 'add' },
      reduce: { title: '📉 ETF 減碼排行完整清單', list: agg.reduce, act: 'reduce' },
      exit: { title: '🚪 ETF 出清（清倉）完整清單', list: agg.exit, act: 'exit' },
    };
    const cfg = tabMap[state.actionTab] || tabMap.new;
    return `
      <section class="etf-card-panel">
        <div class="etf-panel-head">
          <h3>${cfg.title}</h3>
          <span class="etf-panel-count">共 ${cfg.list.length} 檔（點擊個股查完整分析）</span>
        </div>
        ${cfg.list.length ? cfg.list.slice(0, 60).map((r) => renderCrossStockRow(r, cfg.act)).join('') : emptyMsg}
      </section>
    `;
  }

  function renderSingleEtfBody(etf) {
    const emptyMsg = '<div class="etf-empty-row">此 ETF 今日於此類別無異動紀錄。</div>';
    const filt = (arr) => (arr || []).filter(matchesQuery);
    const listNew = filt(etf.changes?.new);
    const listAdd = filt(etf.changes?.add);
    const listRed = filt(etf.changes?.reduce);
    const listExit = filt(etf.changes?.exit);
    const listTop = filt(etf.topHoldings);

    const inst = etf.twseInst;
    const instHtml = inst
      ? `
        <div class="etf-inst-bar">
          <span class="etf-inst-label">🏛️ 證交所 T86 本日三大法人買賣超該 ETF：</span>
          <span>外資 <strong class="${flowCls(inst.foreignLots)}">${fmtLots(inst.foreignLots)}</strong></span>
          <span>投信 <strong class="${flowCls(inst.trustLots)}">${fmtLots(inst.trustLots)}</strong></span>
          <span>自營商 <strong class="${flowCls(inst.dealerLots)}">${fmtLots(inst.dealerLots)}</strong></span>
          <span>合計 <strong class="${flowCls(inst.totalLots)}">${fmtLots(inst.totalLots)}</strong></span>
        </div>
      `
      : '';

    const banner = `
      <section class="etf-detail-banner">
        <div class="etf-db-head">
          <div class="etf-db-title">
            <span class="etf-cat-pill is-${etf.category}">${etf.category === 'active' ? '⚡ 主動式 ETF' : '📦 被動／高股息'}</span>
            <strong>${esc(etf.code)} ${esc(etf.name)}</strong>
            <small>${esc(etf.issuer)}｜比對 ${esc(etf.tradeDate)} vs ${esc(etf.prevDate || '—')}</small>
          </div>
          <div class="etf-db-kpis">
            <span>規模 <strong>${fmtAum(etf.aumYi)}</strong></span>
            <span>淨值 <strong>${etf.nav ? etf.nav.toFixed(2) : '—'}</strong></span>
            <span>台股持股 <strong>${etf.totalHoldings} 檔</strong></span>
          </div>
        </div>
        ${instHtml}
      </section>
    `;

    let bodyHtml = '';
    if (state.actionTab === 'top') {
      bodyHtml = `
        <section class="etf-card-panel">
          <div class="etf-panel-head">
            <h3>🏆 ${esc(etf.code)} 前 20 大成分股持股</h3>
            <span class="etf-panel-count">顯示 ${listTop.length} 檔（點擊查個股）</span>
          </div>
          ${listTop.length ? listTop.map((r) => renderSingleStockRow(r, true)).join('') : emptyMsg}
        </section>
      `;
    } else if (state.actionTab === 'overview') {
      const hasAny = listNew.length || listAdd.length || listRed.length || listExit.length;
      if (!hasAny) {
        bodyHtml = `
          <section class="etf-card-panel">
            <div class="etf-panel-head">
              <h3>📋 本日持股異動</h3>
              <span class="etf-panel-count">持股皆維持不變（${etf.counts?.hold || etf.totalHoldings} 檔）</span>
            </div>
            <div class="etf-empty-row">此 ETF 於 ${esc(etf.tradeDate)} 與前一日（${esc(etf.prevDate || '—')}）持股張數完全一致，無新增、加減碼或出清。下方列出前 20 大持股：</div>
            ${listTop.map((r) => renderSingleStockRow(r, true)).join('')}
          </section>
        `;
      } else {
        bodyHtml = `
          <div class="etf-overview-grid">
            <section class="etf-card-panel">
              <div class="etf-panel-head"><h3>🆕 新購買（${listNew.length}）</h3></div>
              ${listNew.length ? listNew.map((r) => renderSingleStockRow(r)).join('') : emptyMsg}
            </section>
            <section class="etf-card-panel">
              <div class="etf-panel-head"><h3>🚪 出清（${listExit.length}）</h3></div>
              ${listExit.length ? listExit.map((r) => renderSingleStockRow(r)).join('') : emptyMsg}
            </section>
          </div>
          <div class="etf-overview-grid" style="margin-top:12px">
            <section class="etf-card-panel">
              <div class="etf-panel-head"><h3>📈 加碼（${listAdd.length}）</h3></div>
              ${listAdd.length ? listAdd.map((r) => renderSingleStockRow(r)).join('') : emptyMsg}
            </section>
            <section class="etf-card-panel">
              <div class="etf-panel-head"><h3>📉 減碼（${listRed.length}）</h3></div>
              ${listRed.length ? listRed.map((r) => renderSingleStockRow(r)).join('') : emptyMsg}
            </section>
          </div>
        `;
      }
    } else {
      const map = {
        new: { title: `🆕 ${etf.code} 新購買清單`, list: listNew },
        add: { title: `📈 ${etf.code} 加碼清單`, list: listAdd },
        reduce: { title: `📉 ${etf.code} 減碼清單`, list: listRed },
        exit: { title: `🚪 ${etf.code} 出清清單`, list: listExit },
      };
      const cfg = map[state.actionTab] || map.new;
      bodyHtml = `
        <section class="etf-card-panel">
          <div class="etf-panel-head">
            <h3>${esc(cfg.title)}</h3>
            <span class="etf-panel-count">共 ${cfg.list.length} 檔</span>
          </div>
          ${cfg.list.length ? cfg.list.map((r) => renderSingleStockRow(r)).join('') : emptyMsg}
        </section>
      `;
    }

    return banner + bodyHtml;
  }

  function renderBoard(docData) {
    const app = $('etfHoldingsApp');
    if (!app) return;

    const allEtfs = docData.etfs || [];
    const filteredEtfs = getFilteredEtfs(docData);
    const activeEtf = state.selectedEtf !== 'ALL' ? allEtfs.find((e) => e.code === state.selectedEtf) : null;
    if (state.selectedEtf !== 'ALL' && !activeEtf) {
      state.selectedEtf = 'ALL';
    }

    const agg = aggregateCrossEtf(filteredEtfs);
    const kpiCounts = activeEtf ? activeEtf.counts || { new: 0, add: 0, reduce: 0, exit: 0 } : agg.counts;

    const formatOptionLabel = (e) => {
      const parts = [];
      if (e.counts?.new) parts.push(`+${e.counts.new}新`);
      if (e.counts?.exit) parts.push(`-${e.counts.exit}出`);
      if (e.counts?.add) parts.push(`+${e.counts.add}加`);
      if (e.counts?.reduce) parts.push(`-${e.counts.reduce}減`);
      const tag = parts.length ? `（${parts.join(' / ')}）` : '（持股不變）';
      return `${e.code} ${e.name}${tag}`;
    };

    const activeGroupEtfs = filteredEtfs.filter((e) => e.category === 'active');
    const passiveGroupEtfs = filteredEtfs.filter((e) => e.category === 'passive');
    const dropdownOptionsHtml = [
      `<option value="ALL" ${state.selectedEtf === 'ALL' ? 'selected' : ''}>🌐 跨 ETF 同步總覽（${
        state.category === 'active'
          ? `主動式 ${filteredEtfs.length} 檔`
          : state.category === 'passive'
          ? `被動／高息 ${filteredEtfs.length} 檔`
          : `全部 ${filteredEtfs.length} 檔`
      }）</option>`,
      activeGroupEtfs.length
        ? `<optgroup label="⚡ 主動式台股 ETF（${activeGroupEtfs.length} 檔）">${activeGroupEtfs
            .map((e) => `<option value="${esc(e.code)}" ${state.selectedEtf === e.code ? 'selected' : ''}>${esc(formatOptionLabel(e))}</option>`)
            .join('')}</optgroup>`
        : '',
      passiveGroupEtfs.length
        ? `<optgroup label="📦 被動／高股息台股 ETF（${passiveGroupEtfs.length} 檔）">${passiveGroupEtfs
            .map((e) => `<option value="${esc(e.code)}" ${state.selectedEtf === e.code ? 'selected' : ''}>${esc(formatOptionLabel(e))}</option>`)
            .join('')}</optgroup>`
        : '',
    ]
      .filter(Boolean)
      .join('');

    const activeCount = allEtfs.filter((e) => e.category === 'active').length;
    const passiveCount = allEtfs.filter((e) => e.category === 'passive').length;

    app.innerHTML = `
      <div class="etf-top-header">
        <div>
          <h2 class="etf-main-title">🏦 台股 ETF 每日持股買賣超追蹤</h2>
          <div class="etf-main-sub">比對日期：<strong>${esc(docData.tradeDate)}</strong> vs <strong>${esc(docData.prevDate || '—')}</strong>｜追蹤 ${allEtfs.length} 檔主力台股 ETF（主動 ${activeCount}・被動 ${passiveCount}）｜來源：證交所 T86 ＋ 各投信官方每日 PCF</div>
        </div>
        <div class="etf-search-wrap">
          <input type="search" id="etfHoldingsSearch" class="etf-search-input" placeholder="篩選股號／股名／ETF（例：2330、00991A）" value="${esc(state.query)}" />
        </div>
      </div>

      <div class="etf-kpi-rail" role="group" aria-label="四大買賣超動作統計">
        ${['new', 'add', 'reduce', 'exit']
          .map((k) => {
            const m = ACTION_META[k];
            const isAct = state.actionTab === k;
            return `
              <button type="button" class="etf-kpi-card is-${m.tone} ${isAct ? 'is-active' : ''}" data-etf-action="${k}">
                <span class="etf-kc-label">${m.icon} ${m.label}</span>
                <strong class="etf-kc-num">${kpiCounts[k] ?? 0}</strong>
                <span class="etf-kc-sub">${m.sub}</span>
              </button>
            `;
          })
          .join('')}
      </div>

      <div class="etf-toolbar">
        <div class="etf-tb-group etf-select-group">
          <label class="etf-select-label" for="etfSelectDropdown">📌 選擇 ETF</label>
          <select id="etfSelectDropdown" class="etf-select-dropdown" aria-label="選擇追蹤之 ETF">
            ${dropdownOptionsHtml}
          </select>
          <div class="chips-seg">
            <button type="button" class="${state.category === 'all' ? 'is-active' : ''}" data-etf-cat="all">全部 (${allEtfs.length})</button>
            <button type="button" class="${state.category === 'active' ? 'is-active' : ''}" data-etf-cat="active">⚡ 主動式 (${activeCount})</button>
            <button type="button" class="${state.category === 'passive' ? 'is-active' : ''}" data-etf-cat="passive">📦 被動／高息 (${passiveCount})</button>
          </div>
        </div>
        <div class="etf-tb-group">
          <div class="chips-seg">
            <button type="button" class="${state.actionTab === 'overview' ? 'is-active' : ''}" data-etf-action="overview">🔥 異動全景</button>
            <button type="button" class="${state.actionTab === 'new' ? 'is-active' : ''}" data-etf-action="new">🆕 新購買</button>
            <button type="button" class="${state.actionTab === 'add' ? 'is-active' : ''}" data-etf-action="add">📈 加碼</button>
            <button type="button" class="${state.actionTab === 'reduce' ? 'is-active' : ''}" data-etf-action="reduce">📉 減碼</button>
            <button type="button" class="${state.actionTab === 'exit' ? 'is-active' : ''}" data-etf-action="exit">🚪 出清</button>
            ${activeEtf ? `<button type="button" class="${state.actionTab === 'top' ? 'is-active' : ''}" data-etf-action="top">🏆 前20大持股</button>` : ''}
          </div>
        </div>
      </div>

      <div class="etf-body-stage">
        ${activeEtf ? renderSingleEtfBody(activeEtf) : renderCrossBody(agg)}
      </div>
    `;

    // Bind events
    const etfDropdown = $('etfSelectDropdown');
    if (etfDropdown) {
      etfDropdown.addEventListener('change', (e) => {
        state.selectedEtf = e.target.value || 'ALL';
        if (state.selectedEtf === 'ALL' && state.actionTab === 'top') state.actionTab = 'overview';
        renderBoard(docData);
      });
    }
    app.querySelectorAll('[data-etf-cat]').forEach((b) => {
      b.addEventListener('click', () => {
        state.category = b.dataset.etfCat;
        state.selectedEtf = 'ALL';
        if (state.actionTab === 'top') state.actionTab = 'overview';
        renderBoard(docData);
      });
    });
    app.querySelectorAll('[data-etf-action]').forEach((b) => {
      b.addEventListener('click', () => {
        const next = b.dataset.etfAction;
        state.actionTab = state.actionTab === next && next !== 'overview' ? 'overview' : next;
        renderBoard(docData);
      });
    });
    app.querySelectorAll('[data-pick-etf]').forEach((b) => {
      b.addEventListener('click', () => {
        state.selectedEtf = b.dataset.pickEtf;
        if (state.selectedEtf === 'ALL' && state.actionTab === 'top') state.actionTab = 'overview';
        renderBoard(docData);
      });
    });
    app.querySelectorAll('[data-jump-code]').forEach((b) => {
      b.addEventListener('click', () => jumpToStock(b.dataset.jumpCode));
    });
    const searchInput = $('etfHoldingsSearch');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        state.query = e.target.value || '';
        const stage = app.querySelector('.etf-body-stage');
        if (!stage) return;
        const nextEtfs = getFilteredEtfs(docData);
        const curEtf = state.selectedEtf !== 'ALL' ? allEtfs.find((x) => x.code === state.selectedEtf) : null;
        stage.innerHTML = curEtf ? renderSingleEtfBody(curEtf) : renderCrossBody(aggregateCrossEtf(nextEtfs));
        stage.querySelectorAll('[data-jump-code]').forEach((b) => b.addEventListener('click', () => jumpToStock(b.dataset.jumpCode)));
        stage.querySelectorAll('[data-pick-etf]').forEach((b) =>
          b.addEventListener('click', () => {
            state.selectedEtf = b.dataset.pickEtf;
            renderBoard(docData);
          })
        );
      });
    }
  }

  async function ensureEtfBoardLoaded() {
    const app = $('etfHoldingsApp');
    if (!app) return;
    if (state.docData) {
      renderBoard(state.docData);
      return;
    }
    app.innerHTML = '<div class="chips-loading">⏳ 正在載入證交所與各投信官方 ETF 每日持股買賣超資料…</div>';
    try {
      const docData = await loadEtfDoc();
      renderBoard(docData);
    } catch (err) {
      app.innerHTML = `<div class="chips-error">⚠️ ETF 持股資料載入失敗：${esc(err?.message || err)}</div>`;
    }
  }

  function boot() {
    const obs = new MutationObserver(() => {
      if (doc.body.dataset.workspaceV831 === 'filters' && doc.body.dataset.workspaceFilterV831 === 'etf') {
        ensureEtfBoardLoaded();
      }
    });
    obs.observe(doc.body, { attributes: true, attributeFilter: ['data-workspace-v831', 'data-workspace-filter-v831'] });
    if (doc.body.dataset.workspaceV831 === 'filters' && doc.body.dataset.workspaceFilterV831 === 'etf') {
      ensureEtfBoardLoaded();
    }
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();

  async function reloadBoard() {
    state.docData = null;
    state.loading = null;
    if (doc.body.dataset.workspaceV831 === 'filters' && doc.body.dataset.workspaceFilterV831 === 'etf') {
      await ensureEtfBoardLoaded();
    }
  }

  root.ShitouEtfHoldingsUiV1 = Object.freeze({
    ensureEtfBoardLoaded,
    reloadBoard,
    getState: () => ({ ...state }),
  });
})(globalThis);
