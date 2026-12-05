/* 孫悟空STOCK 9.2LX｜籌碼板塊泡泡圖（證交所／櫃買中心盤後籌碼）＋ 個股三大法人籌碼卡 */
(function (root) {
  'use strict';
  const doc = root.document;
  if (!doc) return;

  const state = {
    sectorDoc: null,
    sectorLoading: null,
    stocksDoc: null,
    stocksLoading: null,
    sectorMode: 'fine', // 'fine' (細分板塊) | 'official' (官方產業)
    bubbleMode: 'focus', // 'focus' (四角重點12) | 'all' (全部板塊)
    quadrantFilter: null, // null | 'accelerate' | 'weaken' | 'bottoming' | 'receding'
    sidebarRange: '1d', // '1d' | '5d'
    moverTab: 'buy', // 'buy' | 'sell'
    selectedSector: null,
    sectorDailyCache: null,
    stockChartSeries: 'total', // 'total' | 'foreign' | 'trust' | 'dealer'
    klineWindow: 60, // 30 | 60 | 120
    lastStockCode: '',
    lastKlineKey: '',
  };

  const BUBBLE_LABEL_MAP = {
    'DRAM / 記憶體': ['DRAM', '記憶體'],
    'ABF 載板 / PCB': ['ABF載板', 'PCB'],
    'AI 伺服器 / EMS': ['AI伺服器', 'EMS'],
    'CCL 銅箔基板': ['CCL', '銅箔基板'],
    'IC 封測與測試': ['IC封測', '測試'],
    '半導體設備與材料': ['半導體', '設備材料'],
    '散熱與機構軸承': ['散熱', '機構軸承'],
    '電源 / 被動元件': ['電源', '被動元件'],
    '矽光子 / 光通訊': ['矽光子', '光通訊'],
    '重電與電力儲能': ['重電', '電力儲能'],
    '光學鏡頭 / 面板': ['光學鏡頭', '面板'],
    '其他電子零組件': ['其他電子', '零組件'],
    '其他電腦週邊': ['其他電腦', '週邊'],
    '其他通信網路': ['其他通信', '網路'],
    '電腦及週邊設備業': ['電腦週邊'],
    '電子零組件業': ['電子', '零組件'],
  };

  function getActiveSectorSet(docData) {
    if (state.sectorMode === 'official' && Array.isArray(docData?.officialSectors) && docData.officialSectors.length) {
      return {
        sectors: docData.officialSectors,
        quadrantCounts: docData.officialQuadrantCounts || {},
      };
    }
    return {
      sectors: Array.isArray(docData?.sectors) ? docData.sectors : [],
      quadrantCounts: docData?.quadrantCounts || {},
    };
  }

  function formatBubbleLines(name, r) {
    const mapped = BUBBLE_LABEL_MAP[name];
    if (mapped) {
      if (mapped.length === 2 && r < 26) return [mapped[0]];
      return mapped;
    }
    const clean = String(name || '')
      .replace(/及週邊設備業$/, '週邊')
      .replace(/工業$/, '')
      .replace(/業$/, '')
      .trim();
    if (clean.length <= 5 || r < 26) return [clean.slice(0, 5)];
    if (clean.length <= 8) {
      const mid = Math.ceil(clean.length / 2);
      return [clean.slice(0, mid), clean.slice(mid)];
    }
    return [clean.slice(0, 4), clean.slice(4, 8)];
  }

  function formatMarketZh(market) {
    const m = String(market || '').trim().toUpperCase();
    if (m === 'TWSE' || m === 'TSE' || m === 'LISTED' || m === '上市') return { code: 'TWSE', label: '上市' };
    if (m === 'TPEX' || m === 'OTC' || m === 'TWO' || m === '上櫃') return { code: 'TPEX', label: '上櫃' };
    return { code: '', label: '' };
  }

  function normalizeIndustryText(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (s === '91') return '存託憑證';
    return s;
  }

  function ensureStockBadgeEl() {
    let badge = $('stockMarketIndustryBadgeV91');
    if (badge) return badge;
    const stockName = $('stockName');
    if (!stockName || !stockName.parentElement) return null;
    badge = doc.createElement('span');
    badge.id = 'stockMarketIndustryBadgeV91';
    badge.className = 'stock-mkt-ind-badge';
    badge.hidden = true;
    stockName.insertAdjacentElement('afterend', badge);
    return badge;
  }

  function renderStockIdentityBadge(report, st) {
    const badge = ensureStockBadgeEl();
    if (!badge) return;
    const mkt = formatMarketZh(st?.m || report?.market || report?.exchange || (String(report?.symbol || '').endsWith('.TWO') ? 'TPEX' : String(report?.symbol || '').endsWith('.TW') ? 'TWSE' : ''));
    const ind = normalizeIndustryText(st?.ind || report?.industryName || report?.industry || '');
    const fineSec = String(st?.sec || '').trim();

    if (mkt.label && ind) {
      badge.textContent = `${mkt.label}・${ind}`;
      badge.dataset.market = mkt.code;
      badge.title = fineSec && fineSec !== ind ? `${mkt.label}・${ind}｜細分籌碼板塊：${fineSec}` : `${mkt.label}・${ind}`;
      badge.hidden = false;
      return;
    }
    if (mkt.label) {
      const isEtf = /^00\d+/.test(String(report?.code || report?.stock || '').trim());
      badge.textContent = isEtf ? `${mkt.label}・ETF` : mkt.label;
      badge.dataset.market = mkt.code;
      badge.title = badge.textContent;
      badge.hidden = false;
      return;
    }
    badge.textContent = '';
    badge.hidden = true;
  }

  const QUADRANT_META = {
    accelerate: { key: 'accelerate', label: '加速', sub: '加速流入', fill: '#B84A39', stroke: '#F09A6A', glow: 'rgba(240, 154, 106, 0.35)', text: '#FDE8D7' },
    weaken: { key: 'weaken', label: '轉弱', sub: '流入放緩', fill: '#9E7B26', stroke: '#E8CC7D', glow: 'rgba(232, 204, 125, 0.34)', text: '#FCF3CF' },
    bottoming: { key: 'bottoming', label: '築底', sub: '流出收斂', fill: '#3B426B', stroke: '#9BA5CF', glow: 'rgba(155, 165, 207, 0.28)', text: '#E7E9F5' },
    receding: { key: 'receding', label: '退潮', sub: '持續流出', fill: '#146B54', stroke: '#45C496', glow: 'rgba(69, 196, 150, 0.32)', text: '#CCF5E5' },
  };

  const $ = (id) => doc.getElementById(id);
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function fmtYi(v, showPlus = true) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const sign = n > 0 && showPlus ? '+' : '';
    const abs = Math.abs(n);
    const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
    return `${sign}${n.toFixed(digits)}億`;
  }

  function fmtLots(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const sign = n > 0 ? '+' : '';
    return `${sign}${Math.round(n).toLocaleString('en-US')} 張`;
  }

  function flowClass(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n === 0) return 'chips-flat';
    return n > 0 ? 'chips-buy' : 'chips-sell';
  }

  function streakBadge(label, val) {
    const n = Number(val) || 0;
    if (n === 0) return '';
    const cls = n > 0 ? 'chips-streak-buy' : 'chips-streak-sell';
    return `<span class="chips-streak ${cls}">${esc(label)}連 ${Math.abs(n)} ${n > 0 ? '買' : '賣'}</span>`;
  }

  function jumpToStock(code) {
    const input = $('stockInput');
    if (input) input.value = String(code);
    root.ShitouWorkspaceV831?.select?.('stock');
    if (typeof root.analyzeStock === 'function') {
      setTimeout(() => root.analyzeStock(), 40);
    }
  }

  async function loadSectorDoc() {
    if (state.sectorDoc) return state.sectorDoc;
    if (!state.sectorLoading) {
      const loader =
        typeof root.ShitouPostCloseHubV1?.getDataset === 'function'
          ? () => root.ShitouPostCloseHubV1.getDataset('data/chips/sector-flow.json')
          : () =>
              fetch(`./data/chips/sector-flow.json?t=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store' }).then((r) => {
                if (!r.ok) throw new Error(`HTTP ${r.status}`);
                return r.json();
              });
      state.sectorLoading = loader()
        .then((d) => {
          state.sectorDoc = d;
          return d;
        })
        .catch((err) => {
          state.sectorLoading = null;
          throw err;
        });
    }
    return state.sectorLoading;
  }

  async function loadStocksDoc() {
    if (state.stocksDoc) return state.stocksDoc;
    if (!state.stocksLoading) {
      const loader =
        typeof root.ShitouPostCloseHubV1?.getDataset === 'function'
          ? () => root.ShitouPostCloseHubV1.getDataset('data/chips/stocks-latest.json')
          : () =>
              fetch(`./data/chips/stocks-latest.json?t=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store' }).then((r) => {
                if (!r.ok) throw new Error(`HTTP ${r.status}`);
                return r.json();
              });
      state.stocksLoading = loader()
        .then((d) => {
          state.stocksDoc = d;
          return d;
        })
        .catch((err) => {
          state.stocksLoading = null;
          throw err;
        });
    }
    return state.stocksLoading;
  }

  // Symlog transform for smooth separation of mega & mid sectors
  function symlog(v, linthresh) {
    return Math.sign(v) * Math.log10(1 + Math.abs(v) / linthresh);
  }

  function lerpRgb(c1, c2, t) {
    const k = Math.max(0, Math.min(1, Number(t) || 0));
    const r = Math.round(c1[0] + (c2[0] - c1[0]) * k);
    const g = Math.round(c1[1] + (c2[1] - c1[1]) * k);
    const b = Math.round(c1[2] + (c2[2] - c1[2]) * k);
    return `rgb(${r}, ${g}, ${b})`;
  }

  function sampleMultiStopRgb(stops, t) {
    const k = Math.max(0, Math.min(1, Number(t) || 0));
    if (k <= stops[0][0]) return `rgb(${stops[0][1].join(', ')})`;
    for (let i = 1; i < stops.length; i++) {
      const [p0, c0] = stops[i - 1];
      const [p1, c1] = stops[i];
      if (k <= p1) {
        const local = p1 > p0 ? (k - p0) / (p1 - p0) : 0;
        return lerpRgb(c0, c1, local);
      }
    }
    const last = stops[stops.length - 1][1];
    return `rgb(${last.join(', ')})`;
  }

  /**
   * 籌碼熱力圖平滑色階（配合網站勝色×鎏金暗底風格）：
   * - 以冪次曲線 (p=0.62) 讓微幅／中度／大幅流向都有清晰漸進層次，不刺眼、不擠壓
   * - 流入 (>0)：深暮玫紅 → 胭脂紅 → 珊瑚朱紅 → 亮玫紅
   * - 持平 (=0)：沉穩靛灰（與卡片底色自然融合）
   * - 流出 (<0)：深松石青 → 墨玉綠 → 翡翠綠 → 亮青翠綠
   */
  function computeSectorHeatColor(val, maxPos, maxNeg) {
    const n = Number(val) || 0;
    const NEUTRAL_SLATE = [45, 52, 84];
    const INFLOW_STOPS = [
      [0.0, [86, 52, 74]],
      [0.25, [138, 60, 76]],
      [0.55, [196, 74, 90]],
      [0.82, [232, 98, 114]],
      [1.0, [252, 124, 136]],
    ];
    const OUTFLOW_STOPS = [
      [0.0, [34, 68, 76]],
      [0.25, [28, 102, 92]],
      [0.55, [34, 144, 114]],
      [0.82, [52, 186, 138]],
      [1.0, [84, 222, 166]],
    ];

    if (n > 0) {
      const denom = Math.max(Number(maxPos) || 1, 1e-6);
      const t = Math.pow(Math.max(0, Math.min(1, n / denom)), 0.62);
      return sampleMultiStopRgb(INFLOW_STOPS, t);
    }
    if (n < 0) {
      const denom = Math.max(Number(maxNeg) || 1, 1e-6);
      const t = Math.pow(Math.max(0, Math.min(1, Math.abs(n) / denom)), 0.62);
      return sampleMultiStopRgb(OUTFLOW_STOPS, t);
    }
    return `rgb(${NEUTRAL_SLATE.join(', ')})`;
  }

  function buildSectorDailyIndex(stocksDoc, sectorMode = 'fine') {
    const dates = Array.isArray(stocksDoc?.dates) ? stocksDoc.dates : [];
    const mmdds = dates.map((d) => String(d).slice(5, 10));
    const dateIdx = new Map(mmdds.map((m, i) => [m, i]));
    const stocks = stocksDoc?.stocks || {};
    const field = sectorMode === 'official' ? 'ind' : 'sec';
    const bySector = new Map();

    for (const st of Object.values(stocks)) {
      const secName = String(st?.[field] || '').trim();
      if (!secName || !Array.isArray(st?.s)) continue;
      let buckets = bySector.get(secName);
      if (!buckets) {
        buckets = dates.map((fullDate, i) => ({
          fullDate,
          date: mmdds[i],
          yi: 0,
          foreignLots: 0,
          trustLots: 0,
          dealerLots: 0,
          totalLots: 0,
        }));
        bySector.set(secName, buckets);
      }
      for (const row of st.s) {
        const idx = dateIdx.get(String(row?.[0] || ''));
        if (idx === undefined) continue;
        const b = buckets[idx];
        b.foreignLots += Number(row[1]) || 0;
        b.trustLots += Number(row[2]) || 0;
        b.dealerLots += Number(row[3]) || 0;
        b.totalLots += Number(row[4]) || 0;
        b.yi += Number(row[5]) || 0;
      }
    }
    return { dates, bySector };
  }

  /**
   * 建構「當前選取類股」近一個月（近 20 交易日）每日籌碼流入／流出熱力圖資料：
   * - 左邊為最舊交易日、右邊為最新交易日
   * - 紅色代表流入（> 0）、綠色代表流出（< 0）
   */
  function buildSectorDailyHeatmapModel(stocksDoc, sectorName, sectorMode = 'fine', cacheHost = null) {
    if (!stocksDoc || !sectorName) return null;
    const modeKey = sectorMode === 'official' ? 'official' : 'fine';
    let index;
    if (cacheHost && cacheHost.docRef === stocksDoc && cacheHost[modeKey]) {
      index = cacheHost[modeKey];
    } else {
      index = buildSectorDailyIndex(stocksDoc, modeKey);
      if (cacheHost) {
        if (cacheHost.docRef !== stocksDoc) {
          cacheHost.docRef = stocksDoc;
          cacheHost.fine = null;
          cacheHost.official = null;
        }
        cacheHost[modeKey] = index;
      }
    }

    const rawDays = index.bySector.get(sectorName);
    if (!rawDays || !rawDays.length) return null;

    const cleaned = rawDays.map((d) => ({
      ...d,
      yi: Math.round(d.yi * 100) / 100,
      foreignLots: Math.round(d.foreignLots),
      trustLots: Math.round(d.trustLots),
      dealerLots: Math.round(d.dealerLots),
      totalLots: Math.round(d.totalLots),
    }));

    const maxPos = Math.max(1, ...cleaned.map((d) => (d.yi > 0 ? d.yi : 0)));
    const maxNeg = Math.max(1, ...cleaned.map((d) => (d.yi < 0 ? Math.abs(d.yi) : 0)));
    const scaleMax = Math.max(maxPos, maxNeg);

    const days = cleaned.map((d, i) => ({
      ...d,
      isLatest: i === cleaned.length - 1,
      color: computeSectorHeatColor(d.yi, scaleMax, scaleMax),
    }));

    let maxInflow = null;
    let maxOutflow = null;
    for (const d of days) {
      if (d.yi > 0 && (!maxInflow || d.yi > maxInflow.yi)) maxInflow = d;
      if (d.yi < 0 && (!maxOutflow || d.yi < maxOutflow.yi)) maxOutflow = d;
    }

    return {
      sectorName,
      totalDays: days.length,
      firstDate: days[0]?.date || '',
      lastDate: days[days.length - 1]?.date || '',
      inflowDays: days.filter((d) => d.yi > 0).length,
      outflowDays: days.filter((d) => d.yi < 0).length,
      flatDays: days.filter((d) => d.yi === 0).length,
      maxInflow,
      maxOutflow,
      days,
    };
  }

  function formatDayReadoutHtml(d) {
    if (!d) return '<span>移至任一色塊檢視當日籌碼明細</span>';
    const dirWord = d.yi > 0 ? '流入' : d.yi < 0 ? '流出' : '持平';
    const tag = d.isLatest ? '（最新）' : '';
    return `<span><strong>${esc(d.date)}${tag}</strong> ${dirWord}</span> <strong class="${flowClass(d.yi)}">${fmtYi(d.yi)}</strong> <small>外資 ${fmtLots(d.foreignLots)}｜投信 ${fmtLots(d.trustLots)}｜自營 ${fmtLots(d.dealerLots)}</small>`;
  }

  function renderSectorHeatmapHtml(sec) {
    if (!sec) return '';
    if (!state.stocksDoc) {
      return `
        <div class="chips-hm-box" id="chipsSectorHeatmapV95" aria-label="近一月類股籌碼熱力圖">
          <div class="chips-hm-head">
            <div class="chips-hm-title"><strong>🔥 ${esc(sec.name)}｜近一月每日籌碼熱力圖</strong></div>
          </div>
          <div class="chips-empty-row">⏳ 正在載入近 20 交易日每日籌碼序列…</div>
        </div>
      `;
    }
    if (!state.sectorDailyCache) state.sectorDailyCache = {};
    const model = buildSectorDailyHeatmapModel(state.stocksDoc, sec.name, state.sectorMode, state.sectorDailyCache);
    if (!model || !model.totalDays) return '';

    const latestDay = model.days[model.days.length - 1];
    const cellsHtml = model.days
      .map((d, idx) => {
        const dirWord = d.yi > 0 ? '流入' : d.yi < 0 ? '流出' : '持平';
        return `
          <button type="button"
            class="chips-hm-cell ${d.isLatest ? 'is-latest' : ''}"
            style="--hm-color:${d.color}"
            data-hm-day-idx="${idx}"
            data-hm-date="${esc(d.date)}"
            data-hm-yi="${d.yi}"
            title="${esc(d.fullDate)}｜${esc(sec.name)} ${dirWord} ${fmtYi(d.yi)}（外資 ${fmtLots(d.foreignLots)}／投信 ${fmtLots(d.trustLots)}／自營 ${fmtLots(d.dealerLots)}）"
            aria-label="${esc(d.fullDate)} ${dirWord} ${fmtYi(d.yi)}">
          </button>
        `;
      })
      .join('');

    return `
      <div class="chips-hm-box" id="chipsSectorHeatmapV95" aria-label="${esc(sec.name)} 近一月籌碼熱力圖">
        <div class="chips-hm-head">
          <div class="chips-hm-title">
            <strong>🔥 ${esc(sec.name)}｜近一月籌碼熱力圖（${model.totalDays} 交易日）</strong>
            <span class="chips-hm-counts"><em class="chips-buy">紅流入 ${model.inflowDays} 天</em>・<em class="chips-sell">綠流出 ${model.outflowDays} 天</em></span>
          </div>
          <div class="chips-hm-legend" aria-label="色階圖例：左紅強流入、中暗平盤、右綠強流出">
            <span class="chips-hm-dot is-inflow">流入</span>
            <span class="chips-hm-scale-bar" aria-hidden="true"></span>
            <span class="chips-hm-dot is-outflow">流出</span>
          </div>
        </div>
        <div class="chips-hm-frame">
          <div class="chips-hm-track" role="list" aria-label="近一月每日籌碼流向，左舊右新">${cellsHtml}</div>
        </div>
        <div class="chips-hm-foot">
          <span class="chips-hm-end is-oldest">← 最舊 ${esc(model.firstDate)}</span>
          <span class="chips-hm-readout" id="chipsHeatmapReadoutV95">${formatDayReadoutHtml(latestDay)}</span>
          <span class="chips-hm-end is-newest">最新 ${esc(model.lastDate)} →</span>
        </div>
      </div>
    `;
  }

  function pickVisibleSectors(docData) {
    const all = getActiveSectorSet(docData).sectors;
    if (state.quadrantFilter) {
      return all.filter((s) => s.quadrant === state.quadrantFilter);
    }
    if (state.bubbleMode === 'all') return all;
    // 'focus': up to 3 most active sectors per quadrant (12 total, matching Tide 四角重點)
    const buckets = { accelerate: [], weaken: [], bottoming: [], receding: [] };
    for (const s of all) {
      if (buckets[s.quadrant]) buckets[s.quadrant].push(s);
    }
    const picked = [];
    for (const key of ['accelerate', 'weaken', 'bottoming', 'receding']) {
      buckets[key].sort((a, b) => Math.abs(b.net5dYi) + b.abs20dYi * 0.25 - (Math.abs(a.net5dYi) + a.abs20dYi * 0.25));
      picked.push(...buckets[key].slice(0, 3));
    }
    return picked;
  }

  function renderBubbleSvg(docData) {
    const host = $('chipsBubbleChartHost');
    if (!host) return;
    const sectors = pickVisibleSectors(docData);
    const W = 860;
    const H = 540;
    const padL = 74;
    const padR = 28;
    const padT = 26;
    const padB = 46;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const xThresh = 6;
    const yThresh = 1.2;
    const allSecs = getActiveSectorSet(docData).sectors;
    const maxAbsX = Math.max(50, ...allSecs.map((s) => Math.abs(s.net5dYi || 0)));
    const maxAbsY = Math.max(5, ...allSecs.map((s) => Math.abs(s.accelYiPerDay || 0)));
    const xMaxLog = symlog(maxAbsX * 1.15, xThresh);
    const yMaxLog = symlog(maxAbsY * 1.15, yThresh);

    const mapX = (v) => padL + ((symlog(v, xThresh) + xMaxLog) / (2 * xMaxLog)) * plotW;
    const mapY = (v) => padT + ((yMaxLog - symlog(v, yThresh)) / (2 * yMaxLog)) * plotH;
    const zeroX = mapX(0);
    const zeroY = mapY(0);

    // Bubble radius based on log(abs20dYi)
    const maxAbs20 = Math.max(10, ...allSecs.map((s) => s.abs20dYi || 0));
    const mapR = (abs20) => {
      const ratio = Math.log10(1 + Math.max(0, abs20)) / Math.log10(1 + maxAbs20);
      return Math.round(23 + ratio * 23); // 23px .. 46px
    };

    const nodes = sectors.map((s) => {
      const r = mapR(s.abs20dYi);
      return {
        sector: s,
        x: Math.max(padL + r + 2, Math.min(W - padR - r - 2, mapX(s.net5dYi))),
        y: Math.max(padT + r + 2, Math.min(H - padB - r - 2, mapY(s.accelYiPerDay))),
        r,
      };
    });

    // Gentle collision relaxation while preserving quadrant membership
    for (let iter = 0; iter < 45; iter++) {
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const a = nodes[i];
          const b = nodes[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.hypot(dx, dy) || 0.01;
          const minDist = a.r + b.r + 5;
          if (dist < minDist) {
            const push = (minDist - dist) * 0.45;
            const ux = dx / dist;
            const uy = dy / dist;
            a.x -= ux * push;
            a.y -= uy * push;
            b.x += ux * push;
            b.y += uy * push;
          }
        }
      }
      for (const n of nodes) {
        // Keep inside plot bounds and respect quadrant side of zero crosshair
        const s = n.sector;
        const minX = s.net5dYi > 0 ? zeroX + n.r + 3 : padL + n.r + 2;
        const maxX = s.net5dYi <= 0 ? zeroX - n.r - 3 : W - padR - n.r - 2;
        const minY = s.accelYiPerDay <= 0 ? zeroY + n.r + 3 : padT + n.r + 2;
        const maxY = s.accelYiPerDay > 0 ? zeroY - n.r - 3 : H - padB - n.r - 2;
        if (minX <= maxX) n.x = Math.max(minX, Math.min(maxX, n.x));
        if (minY <= maxY) n.y = Math.max(minY, Math.min(maxY, n.y));
      }
    }

    const xTicks = [-1000, -200, -50, -10, -2, 0, 2, 10, 50, 200, 1000].filter((v) => Math.abs(v) <= maxAbsX * 1.15);
    const yTicks = [-50, -10, -2, -1, 0, 1, 2, 5, 10, 50].filter((v) => Math.abs(v) <= maxAbsY * 1.15);

    const gridLines = [
      ...xTicks.map((v) => {
        const x = mapX(v);
        const isZero = v === 0;
        const label = v > 0 ? `+${v}` : `${v}`;
        return `
          <line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${H - padB}"
            stroke="${isZero ? 'rgba(201,162,63,0.48)' : 'rgba(201,162,63,0.11)'}"
            stroke-width="${isZero ? 1.4 : 1}" />
          <text x="${x.toFixed(1)}" y="${H - padB + 18}" text-anchor="middle" fill="#9E9A90" font-size="11">${label}</text>
        `;
      }),
      ...yTicks.map((v) => {
        const y = mapY(v);
        const isZero = v === 0;
        const label = v === 0 ? '0億/天' : `${v > 0 ? '+' : ''}${v}億/天`;
        return `
          <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"
            stroke="${isZero ? 'rgba(201,162,63,0.48)' : 'rgba(201,162,63,0.11)'}"
            stroke-width="${isZero ? 1.4 : 1}" />
          <text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#9E9A90" font-size="11">${label}</text>
        `;
      }),
    ].join('');

    const bubblesSvg = nodes
      .map((n) => {
        const s = n.sector;
        const qm = QUADRANT_META[s.quadrant] || QUADRANT_META.receding;
        const isSel = state.selectedSector === s.name;
        const lines = formatBubbleLines(s.name, n.r);
        const fontSize = lines.length > 1 ? (n.r >= 36 ? 11.2 : n.r >= 29 ? 10.4 : 9.6) : n.r >= 36 ? 12.5 : n.r >= 29 ? 11.5 : 10.5;
        const valSize = n.r >= 34 ? 10.8 : 9.8;
        const labelSvg =
          lines.length > 1
            ? `
              <text x="${n.x.toFixed(1)}" y="${(n.y - 9).toFixed(1)}" text-anchor="middle" fill="#ffffff" font-size="${fontSize}" font-weight="700" pointer-events="none">${esc(lines[0])}</text>
              <text x="${n.x.toFixed(1)}" y="${(n.y + 3).toFixed(1)}" text-anchor="middle" fill="#ffffff" font-size="${fontSize}" font-weight="700" pointer-events="none">${esc(lines[1])}</text>
              <text x="${n.x.toFixed(1)}" y="${(n.y + 16).toFixed(1)}" text-anchor="middle" fill="${qm.text}" font-size="${valSize}" font-weight="600" pointer-events="none">${fmtYi(s.net5dYi)}</text>
            `
            : `
              <text x="${n.x.toFixed(1)}" y="${(n.y - 3).toFixed(1)}" text-anchor="middle" fill="#ffffff" font-size="${fontSize}" font-weight="700" pointer-events="none">${esc(lines[0])}</text>
              <text x="${n.x.toFixed(1)}" y="${(n.y + 12).toFixed(1)}" text-anchor="middle" fill="${qm.text}" font-size="${valSize}" font-weight="600" pointer-events="none">${fmtYi(s.net5dYi)}</text>
            `;
        return `
          <g class="chips-bubble-node ${isSel ? 'is-selected' : ''}" data-sector-name="${esc(s.name)}" role="button" tabindex="0" aria-label="${esc(s.name)} 近5日 ${fmtYi(s.net5dYi)}">
            <title>${esc(s.name)}（${s.stockCount}檔）｜近5日 ${fmtYi(s.net5dYi)}｜今日 ${fmtYi(s.net1dYi)}</title>
            <circle cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="${n.r}"
              fill="${qm.fill}" fill-opacity="${isSel ? '0.96' : '0.82'}"
              stroke="${isSel ? '#ffffff' : qm.stroke}" stroke-width="${isSel ? 2.8 : 1.8}" />
            ${labelSvg}
          </g>
        `;
      })
      .join('');

    host.innerHTML = `
      <svg class="chips-bubble-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="三大法人板塊籌碼四象限泡泡圖">
        <defs>
          <radialGradient id="chipsQuadBg" cx="50%" cy="50%" r="65%">
            <stop offset="0%" stop-color="#1A2042" />
            <stop offset="100%" stop-color="#0E1228" />
          </radialGradient>
        </defs>
        <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" rx="10" fill="url(#chipsQuadBg)" stroke="rgba(201,162,63,0.22)" />
        <text x="${padL + 14}" y="${padT + 22}" fill="rgba(182,177,166,0.42)" font-size="13" font-weight="800">築底｜流出收斂</text>
        <text x="${W - padR - 14}" y="${padT + 22}" text-anchor="end" fill="rgba(240,154,106,0.50)" font-size="13" font-weight="800">加速｜持續流入</text>
        <text x="${padL + 14}" y="${H - padB - 12}" fill="rgba(69,196,150,0.46)" font-size="13" font-weight="800">退潮｜持續流出</text>
        <text x="${W - padR - 14}" y="${H - padB - 12}" text-anchor="end" fill="rgba(232,204,125,0.48)" font-size="13" font-weight="800">轉弱｜流入放緩</text>
        ${gridLines}
        <text x="${padL + 4}" y="${H - 8}" fill="#45C496" font-size="11.5" font-weight="700">← 資金流出（近 5 日億元）</text>
        <text x="${W - padR - 4}" y="${H - 8}" text-anchor="end" fill="#E86A7A" font-size="11.5" font-weight="700">資金流入（近 5 日億元） →</text>
        ${bubblesSvg}
      </svg>
    `;

    host.querySelectorAll('.chips-bubble-node').forEach((g) => {
      const name = g.dataset.sectorName;
      const select = () => {
        state.selectedSector = name;
        renderBubbleSvg(docData);
        renderSectorDetail(docData);
      };
      g.addEventListener('click', select);
      g.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          select();
        }
      });
    });
  }

  function renderSectorDetail(docData) {
    const box = $('chipsSectorDetail');
    if (!box) return;
    const sec = getActiveSectorSet(docData).sectors.find((s) => s.name === state.selectedSector);
    if (!sec) {
      box.innerHTML = `<div class="chips-detail-placeholder">點擊任一板塊泡泡或右側資金排行，查看該板塊三大法人分項與買賣超前 5 檔代表股。</div>`;
      return;
    }
    const qm = QUADRANT_META[sec.quadrant] || QUADRANT_META.receding;
    const buyers = state.sidebarRange === '1d' ? sec.topBuyers1d : sec.topBuyers5d;
    const sellers = state.sidebarRange === '1d' ? sec.topSellers1d : sec.topSellers5d;
    const valKey = state.sidebarRange === '1d' ? 'tot1Yi' : 'tot5Yi';
    const lotsKey = state.sidebarRange === '1d' ? 'tot1Lots' : 'tot5Lots';
    const rangeLabel = state.sidebarRange === '1d' ? '今日' : '近 5 日';

    const renderStockRows = (list) => {
      if (!list || !list.length) return '<div class="chips-empty-row">無明顯紀錄</div>';
      return list
        .map(
          (st) => `
          <button type="button" class="chips-stock-row" data-jump-code="${esc(st.code)}">
            <span class="chips-sr-left"><strong>${esc(st.code)} ${esc(st.name)}</strong><small>收 ${st.close}（${st.pct >= 0 ? '+' : ''}${st.pct}%）</small></span>
            <span class="chips-sr-right ${flowClass(st[valKey])}"><strong>${fmtYi(st[valKey])}</strong><small>${fmtLots(st[lotsKey])}</small></span>
          </button>
        `
        )
        .join('');
    };

    box.innerHTML = `
      <div class="chips-detail-head">
        <div class="chips-detail-title">
          <span class="chips-quad-pill" style="background:${qm.fill};border-color:${qm.stroke};color:#fff">${esc(qm.label)}・${esc(qm.sub)}</span>
          <strong>${esc(sec.name)}</strong>
          <small>共 ${sec.stockCount} 檔（近 5 日 ${sec.buyCount5d} 買 / ${sec.sellCount5d} 賣）</small>
        </div>
        <div class="chips-detail-kpis">
          <span>今日 <strong class="${flowClass(sec.net1dYi)}">${fmtYi(sec.net1dYi)}</strong></span>
          <span>近 5 日 <strong class="${flowClass(sec.net5dYi)}">${fmtYi(sec.net5dYi)}</strong></span>
          <span>動能差 <strong class="${flowClass(sec.accelYiPerDay)}">${fmtYi(sec.accelYiPerDay)}/天</strong></span>
        </div>
      </div>
      <div class="chips-breakdown-row">
        <span>5日外資 <strong class="${flowClass(sec.breakdown5d.foreignYi)}">${fmtYi(sec.breakdown5d.foreignYi)}</strong></span>
        <span>5日投信 <strong class="${flowClass(sec.breakdown5d.trustYi)}">${fmtYi(sec.breakdown5d.trustYi)}</strong></span>
        <span>5日自營商 <strong class="${flowClass(sec.breakdown5d.dealerYi)}">${fmtYi(sec.breakdown5d.dealerYi)}</strong></span>
        <span>近 20 日累計 <strong class="${flowClass(sec.net20dYi)}">${fmtYi(sec.net20dYi)}</strong></span>
      </div>
      ${renderSectorHeatmapHtml(sec)}
      <div class="chips-detail-cols">
        <div class="chips-detail-col">
          <h4>🔴 ${rangeLabel}法人買超前 5 檔（點擊查個股）</h4>
          ${renderStockRows(buyers)}
        </div>
        <div class="chips-detail-col">
          <h4>🟢 ${rangeLabel}法人賣超前 5 檔（點擊查個股）</h4>
          ${renderStockRows(sellers)}
        </div>
      </div>
    `;

    const readoutEl = box.querySelector('#chipsHeatmapReadoutV95');
    const dailyModel = state.stocksDoc
      ? buildSectorDailyHeatmapModel(state.stocksDoc, sec.name, state.sectorMode, state.sectorDailyCache || (state.sectorDailyCache = {}))
      : null;
    if (dailyModel && readoutEl) {
      let pinnedIdx = dailyModel.days.length - 1;
      const syncCells = (activeIdx) => {
        box.querySelectorAll('[data-hm-day-idx]').forEach((el) => {
          el.classList.toggle('is-selected', Number(el.getAttribute('data-hm-day-idx')) === activeIdx);
        });
      };
      syncCells(pinnedIdx);
      box.querySelectorAll('[data-hm-day-idx]').forEach((cell) => {
        const idx = Number(cell.getAttribute('data-hm-day-idx'));
        const dayObj = dailyModel.days[idx];
        if (!dayObj) return;
        const preview = () => {
          readoutEl.innerHTML = formatDayReadoutHtml(dayObj);
        };
        cell.addEventListener('mouseenter', preview);
        cell.addEventListener('focus', preview);
        cell.addEventListener('click', () => {
          pinnedIdx = idx;
          syncCells(pinnedIdx);
          readoutEl.innerHTML = formatDayReadoutHtml(dayObj);
        });
      });
      box.querySelector('.chips-hm-track')?.addEventListener('mouseleave', () => {
        readoutEl.innerHTML = formatDayReadoutHtml(dailyModel.days[pinnedIdx]);
      });
    }

    box.querySelectorAll('[data-jump-code]').forEach((btn) => {
      btn.addEventListener('click', () => jumpToStock(btn.dataset.jumpCode));
    });
  }

  function renderSidebar(docData) {
    const side = $('chipsSectorSidebar');
    if (!side) return;
    const ms = docData.marketSummary || {};
    const latest = ms.latest || { foreignYi: 0, trustYi: 0, dealerYi: 0, totalYi: 0 };
    const hist = ms.history10d || [];
    const maxHist = Math.max(20, ...hist.map((h) => Math.abs(h.totalYi || 0)));
    const miniBars = hist
      .map((h, i) => {
        const barH = Math.max(4, Math.round((Math.abs(h.totalYi) / maxHist) * 28));
        const x = i * 24 + 4;
        const y = h.totalYi >= 0 ? 32 - barH : 32;
        const color = h.totalYi >= 0 ? '#fb7185' : '#34d399';
        return `<rect x="${x}" y="${y}" width="16" height="${barH}" rx="3" fill="${color}"><title>${h.date}：合計 ${fmtYi(h.totalYi)}（外資 ${fmtYi(h.foreignYi)}）</title></rect>`;
      })
      .join('');

    const sectors = getActiveSectorSet(docData).sectors;
    const sortKey = state.sidebarRange === '1d' ? 'net1dYi' : 'net5dYi';
    const buyTop = [...sectors].sort((a, b) => b[sortKey] - a[sortKey]).filter((s) => s[sortKey] > 0).slice(0, 4);
    const sellTop = [...sectors].sort((a, b) => a[sortKey] - b[sortKey]).filter((s) => s[sortKey] < 0).slice(0, 4);

    const renderSecList = (list, isBuy) => {
      if (!list.length) return '<div class="chips-empty-row">今日無明顯淨流向</div>';
      return list
        .map((s) => {
          const reps = (state.sidebarRange === '1d'
            ? isBuy
              ? s.topBuyers1d
              : s.topSellers1d
            : isBuy
            ? s.topBuyers5d
            : s.topSellers5d
          )
            .slice(0, 2)
            .map((x) => x.name)
            .join('、');
          const cnt =
            state.sidebarRange === '1d'
              ? isBuy
                ? `${s.buyCount1d}/${s.stockCount} 檔買超`
                : `${s.sellCount1d}/${s.stockCount} 檔賣超`
              : isBuy
              ? `${s.buyCount5d}/${s.stockCount} 檔買超`
              : `${s.sellCount5d}/${s.stockCount} 檔賣超`;
          return `
            <button type="button" class="chips-flow-item ${state.selectedSector === s.name ? 'is-selected' : ''}" data-pick-sector="${esc(s.name)}">
              <div class="chips-fi-left">
                <strong>${esc(s.name)}</strong>
                <small>${esc(cnt)}${reps ? `・${esc(reps)}` : ''}</small>
              </div>
              <span class="chips-fi-val ${flowClass(s[sortKey])}">${fmtYi(s[sortKey])}</span>
            </button>
          `;
        })
        .join('');
    };

    const moverList =
      state.sidebarRange === '1d'
        ? state.moverTab === 'buy'
          ? docData.topStocks?.buy1d || []
          : docData.topStocks?.sell1d || []
        : state.moverTab === 'buy'
        ? docData.topStocks?.buy5d || []
        : docData.topStocks?.sell5d || [];
    const mvKey = state.sidebarRange === '1d' ? 'tot1Yi' : 'tot5Yi';
    const mvLots = state.sidebarRange === '1d' ? 'tot1Lots' : 'tot5Lots';

    side.innerHTML = `
      <div class="chips-side-card">
        <div class="chips-side-head">
          <strong>今日盤後三大法人</strong>
          <small>${esc(docData.tradeDate)}</small>
        </div>
        <div class="chips-mkt-total ${flowClass(latest.totalYi)}">${fmtYi(latest.totalYi)}</div>
        <div class="chips-mkt-sub-grid">
          <div><span>外資</span><strong class="${flowClass(latest.foreignYi)}">${fmtYi(latest.foreignYi)}</strong></div>
          <div><span>投信</span><strong class="${flowClass(latest.trustYi)}">${fmtYi(latest.trustYi)}</strong></div>
          <div><span>自營商</span><strong class="${flowClass(latest.dealerYi)}">${fmtYi(latest.dealerYi)}</strong></div>
        </div>
        <div class="chips-mini-hist">
          <div class="chips-mini-label">近 10 日大盤三大法人合計（億元）</div>
          <svg viewBox="0 0 244 64" width="100%" height="58">
            <line x1="0" y1="32" x2="244" y2="32" stroke="rgba(148,163,184,0.28)" stroke-width="1" />
            ${miniBars}
          </svg>
        </div>
      </div>

      <div class="chips-side-card">
        <div class="chips-side-head">
          <strong>資金去向（板塊）</strong>
          <div class="chips-seg">
            <button type="button" class="${state.sidebarRange === '1d' ? 'is-active' : ''}" data-side-range="1d">今日</button>
            <button type="button" class="${state.sidebarRange === '5d' ? 'is-active' : ''}" data-side-range="5d">近 5 日</button>
          </div>
        </div>
        <div class="chips-flow-group-label chips-buy">● 法人買最多</div>
        ${renderSecList(buyTop, true)}
        <div class="chips-flow-group-label chips-sell" style="margin-top:10px">● 法人賣最多</div>
        ${renderSecList(sellTop, false)}
      </div>

      <div class="chips-side-card">
        <div class="chips-side-head">
          <strong>個股法人焦點</strong>
          <div class="chips-seg">
            <button type="button" class="${state.moverTab === 'buy' ? 'is-active' : ''}" data-mover-tab="buy">買超 Top 5</button>
            <button type="button" class="${state.moverTab === 'sell' ? 'is-active' : ''}" data-mover-tab="sell">賣超 Top 5</button>
          </div>
        </div>
        ${moverList
          .slice(0, 5)
          .map(
            (st) => `
          <button type="button" class="chips-stock-row" data-jump-code="${esc(st.code)}">
            <span class="chips-sr-left"><strong>${esc(st.code)} ${esc(st.name)}</strong><small>${esc(st.industry || '')}</small></span>
            <span class="chips-sr-right ${flowClass(st[mvKey])}"><strong>${fmtYi(st[mvKey])}</strong><small>${fmtLots(st[mvLots])}</small></span>
          </button>
        `
          )
          .join('')}
      </div>
    `;

    side.querySelectorAll('[data-side-range]').forEach((b) => {
      b.addEventListener('click', () => {
        state.sidebarRange = b.dataset.sideRange;
        renderSidebar(docData);
        renderSectorDetail(docData);
      });
    });
    side.querySelectorAll('[data-mover-tab]').forEach((b) => {
      b.addEventListener('click', () => {
        state.moverTab = b.dataset.moverTab;
        renderSidebar(docData);
      });
    });
    side.querySelectorAll('[data-pick-sector]').forEach((b) => {
      b.addEventListener('click', () => {
        state.selectedSector = b.dataset.pickSector;
        if (state.quadrantFilter) state.quadrantFilter = null;
        if (state.bubbleMode === 'focus') {
          const visible = pickVisibleSectors(docData);
          if (!visible.some((x) => x.name === state.selectedSector)) state.bubbleMode = 'all';
        }
        renderSectorBoard(docData);
      });
    });
    side.querySelectorAll('[data-jump-code]').forEach((b) => {
      b.addEventListener('click', () => jumpToStock(b.dataset.jumpCode));
    });
  }

  function renderSectorBoard(docData) {
    const activeSet = getActiveSectorSet(docData);
    const qCounts = activeSet.quadrantCounts || {};
    const rail = $('chipsQuadRail');
    if (rail) {
      rail.innerHTML = ['accelerate', 'weaken', 'bottoming', 'receding']
        .map((k) => {
          const m = QUADRANT_META[k];
          const active = state.quadrantFilter === k;
          return `
            <button type="button" class="chips-quad-card ${active ? 'is-active' : ''}" data-quad="${k}" style="--q-accent:${m.stroke}">
              <span class="chips-qc-name" style="color:${m.stroke}">${m.label}</span>
              <strong class="chips-qc-num">${qCounts[k] ?? 0}</strong>
              <span class="chips-qc-sub">${m.sub}</span>
            </button>
          `;
        })
        .join('');
      rail.querySelectorAll('[data-quad]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const q = btn.dataset.quad;
          state.quadrantFilter = state.quadrantFilter === q ? null : q;
          renderSectorBoard(docData);
        });
      });
    }

    const toolbar = $('chipsBubbleToolbar');
    if (toolbar) {
      const fineCount = (docData.sectors || []).length;
      const officialCount = (docData.officialSectors || []).length;
      const totalSecs = activeSet.sectors.length;
      const hasOfficial = officialCount > 0;
      toolbar.innerHTML = `
        <div class="chips-tb-left">
          <span class="chips-tb-title">💰 板塊泡泡圖</span>
          ${
            hasOfficial
              ? `<div class="chips-seg chips-mode-seg" role="group" aria-label="產業分類切換">
                  <button type="button" class="${state.sectorMode === 'fine' ? 'is-active' : ''}" data-smode="fine">細分板塊 (${fineCount})</button>
                  <button type="button" class="${state.sectorMode === 'official' ? 'is-active' : ''}" data-smode="official">官方產業 (${officialCount})</button>
                </div>`
              : ''
          }
          <div class="chips-seg">
            <button type="button" class="${state.bubbleMode === 'focus' && !state.quadrantFilter ? 'is-active' : ''}" data-bmode="focus">四角重點 (12)</button>
            <button type="button" class="${state.bubbleMode === 'all' && !state.quadrantFilter ? 'is-active' : ''}" data-bmode="all">全部板塊 (${totalSecs})</button>
          </div>
          ${state.quadrantFilter ? '<button type="button" class="mini-btn chips-reset-btn" id="chipsResetFilter">✕ 清除象限篩選</button>' : ''}
        </div>
        <div class="chips-tb-legend">橫軸＝近 5 日淨買賣超（億）｜縱軸＝比近 20 日均額加減速（億/天）｜圈越大＝近 20 日進出規模越大｜資料日期 ${esc(docData.tradeDate)}</div>
      `;
      toolbar.querySelectorAll('[data-smode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const nextMode = btn.dataset.smode;
          if (state.sectorMode === nextMode) return;
          state.sectorMode = nextMode;
          state.quadrantFilter = null;
          state.selectedSector = null;
          renderSectorBoard(docData);
        });
      });
      toolbar.querySelectorAll('[data-bmode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.quadrantFilter = null;
          state.bubbleMode = btn.dataset.bmode;
          renderSectorBoard(docData);
        });
      });
      $('chipsResetFilter')?.addEventListener('click', () => {
        state.quadrantFilter = null;
        renderSectorBoard(docData);
      });
    }

    if ((!state.selectedSector || !activeSet.sectors.some((s) => s.name === state.selectedSector)) && activeSet.sectors.length) {
      state.selectedSector = activeSet.sectors[0].name;
    }

    renderBubbleSvg(docData);
    renderSectorDetail(docData);
    renderSidebar(docData);
  }

  async function ensureSectorBoardLoaded() {
    const host = $('chipsBubbleChartHost');
    if (!host) return;
    if (state.sectorDoc) {
      renderSectorBoard(state.sectorDoc);
      if (!state.stocksDoc) {
        loadStocksDoc()
          .then(() => {
            if (state.sectorDoc) renderSectorDetail(state.sectorDoc);
          })
          .catch(() => {});
      }
      return;
    }
    host.innerHTML = '<div class="chips-loading">⏳ 正在載入證交所／櫃買中心近 20 日盤後籌碼板塊資料…</div>';
    try {
      const [docData] = await Promise.all([loadSectorDoc(), loadStocksDoc().catch(() => null)]);
      renderSectorBoard(docData);
    } catch (err) {
      host.innerHTML = `<div class="chips-error">⚠️ 籌碼板塊資料載入失敗：${esc(err?.message || err)}</div>`;
    }
  }

  // ---- Part 2: Individual Stock Three-Institutions Card inside #result ----
  function renderStockChipsBarSvg(series, mode) {
    if (!Array.isArray(series) || !series.length) return '';
    const idx = mode === 'foreign' ? 1 : mode === 'trust' ? 2 : mode === 'dealer' ? 3 : 4;
    const vals = series.map((r) => Number(r[idx]) || 0);
    const maxAbs = Math.max(10, ...vals.map((v) => Math.abs(v)));
    const W = 680;
    const H = 128;
    const padX = 14;
    const midY = 58;
    const maxBarH = 44;
    const step = (W - padX * 2) / series.length;
    const barW = Math.max(10, Math.min(22, step - 6));

    const bars = series
      .map((row, i) => {
        const v = vals[i];
        const h = v === 0 ? 2 : Math.max(4, Math.round((Math.abs(v) / maxAbs) * maxBarH));
        const x = padX + i * step + (step - barW) / 2;
        const y = v >= 0 ? midY - h : midY;
        const color = v > 0 ? '#fb7185' : v < 0 ? '#34d399' : '#475569';
        const showLabel = i === 0 || i === series.length - 1 || i % 4 === 0;
        return `
          <g>
            <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h}" rx="3" fill="${color}">
              <title>${row[0]}：${fmtLots(v)}（合計 ${fmtYi(row[5])}）</title>
            </rect>
            ${showLabel ? `<text x="${(x + barW / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle" fill="#64748b" font-size="10.5">${esc(row[0])}</text>` : ''}
          </g>
        `;
      })
      .join('');

    return `
      <svg class="stock-chips-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="近 20 交易日三大法人買賣超柱狀圖">
        <line x1="${padX}" y1="${midY}" x2="${W - padX}" y2="${midY}" stroke="rgba(148,163,184,0.32)" stroke-width="1" />
        ${bars}
      </svg>
    `;
  }

  function fmtUnsignedLots(v) {
    if (!Number.isFinite(v)) return '—';
    const r = Math.round(v);
    return `${r.toLocaleString('zh-TW')} 張`;
  }

  function fmtSignedLots(v) {
    if (!Number.isFinite(v)) return '—';
    const r = Math.round(v);
    return `${r > 0 ? '+' : ''}${r.toLocaleString('zh-TW')} 張`;
  }

  function fmtPriceNum(v) {
    if (!Number.isFinite(v)) return '—';
    return v >= 1000
      ? v.toLocaleString('zh-TW', { minimumFractionDigits: 0, maximumFractionDigits: 1 })
      : v.toLocaleString('zh-TW', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function parseStockBarsForKline(report) {
    const raw = Array.isArray(report?.dailySeries)
      ? report.dailySeries
      : Array.isArray(report?.canonicalBars)
        ? report.canonicalBars
        : [];
    const explicitUnit = String(report?.dailySeriesMeta?.volumeUnit ?? report?.volumeUnit ?? '').trim().toLowerCase();
    const isLots = ['lot', 'lots', '張'].includes(explicitUnit);
    const bars = [];
    for (const row of raw) {
      const o = Number(row?.open);
      const h = Number(row?.high);
      const l = Number(row?.low);
      const c = Number(row?.close);
      const rawV = Number(row?.volume);
      if (!row?.date || ![o, h, l, c].every((n) => Number.isFinite(n) && n > 0)) continue;
      const lots = Number.isFinite(rawV) && rawV >= 0 ? (isLots ? rawV : rawV / 1000) : 0;
      bars.push({ date: String(row.date), open: o, high: h, low: l, close: c, lots });
    }
    bars.sort((a, b) => a.date.localeCompare(b.date));
    return bars;
  }

  function computeMaSeries(bars, key, period) {
    const out = new Array(bars.length).fill(null);
    let sum = 0;
    for (let i = 0; i < bars.length; i++) {
      sum += bars[i][key];
      if (i >= period) sum -= bars[i - period][key];
      if (i >= period - 1) out[i] = sum / period;
    }
    return out;
  }

  function buildStockKlineSvg(allBars, windowSize) {
    const count = Math.min(allBars.length, Math.max(15, Number(windowSize) || 60));
    const startIdx = Math.max(0, allBars.length - count);
    const bars = allBars.slice(startIdx);
    if (bars.length < 2) {
      return '<div class="chips-empty-row">完成日K資料不足，暫無法繪製 K 線與量能圖。</div>';
    }

    const ma5Full = computeMaSeries(allBars, 'close', 5);
    const ma20Full = computeMaSeries(allBars, 'close', 20);
    const ma60Full = computeMaSeries(allBars, 'close', 60);
    const mv5Full = computeMaSeries(allBars, 'lots', 5);
    const ma5 = ma5Full.slice(startIdx);
    const ma20 = ma20Full.slice(startIdx);
    const ma60 = ma60Full.slice(startIdx);
    const mv5 = mv5Full.slice(startIdx);

    const W = 960;
    const H = 358;
    const padL = 14;
    const padR = 72;
    const plotW = W - padL - padR;
    const kTop = 14;
    const kH = 212;
    const kBot = kTop + kH;
    const vTop = 246;
    const vH = 86;
    const vBot = vTop + vH;

    const priceVals = [];
    for (let i = 0; i < bars.length; i++) {
      priceVals.push(bars[i].high, bars[i].low);
      if (Number.isFinite(ma5[i])) priceVals.push(ma5[i]);
      if (Number.isFinite(ma20[i])) priceVals.push(ma20[i]);
      if (Number.isFinite(ma60[i])) priceVals.push(ma60[i]);
    }
    const rawMin = Math.min(...priceVals);
    const rawMax = Math.max(...priceVals);
    const span = Math.max(rawMax - rawMin, rawMax * 0.015, 0.1);
    const pMin = rawMin - span * 0.06;
    const pMax = rawMax + span * 0.06;
    const maxLots = Math.max(1, ...bars.map((b) => b.lots), ...mv5.filter(Number.isFinite));

    const step = plotW / bars.length;
    const candleW = Math.max(2.2, Math.min(12, step * 0.62));
    const cx = (i) => padL + (i + 0.5) * step;
    const py = (p) => kTop + ((pMax - p) / (pMax - pMin)) * kH;
    const vy = (v) => vBot - (v / maxLots) * vH;

    // Horizontal price grid
    let gridSvg = '';
    for (let g = 0; g <= 4; g++) {
      const y = kTop + (kH * g) / 4;
      const val = pMax - ((pMax - pMin) * g) / 4;
      gridSvg += `
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="rgba(201,162,63,0.14)" stroke-width="1" />
        <text x="${W - padR + 8}" y="${(y + 4).toFixed(1)}" fill="#9ba4bf" font-size="11" font-weight="600">${fmtPriceNum(val)}</text>
      `;
    }

    // Volume pane grid
    const vMidY = vTop + vH / 2;
    const volGridSvg = `
      <line x1="${padL}" y1="${vTop}" x2="${W - padR}" y2="${vTop}" stroke="rgba(201,162,63,0.18)" stroke-width="1" />
      <line x1="${padL}" y1="${vMidY.toFixed(1)}" x2="${W - padR}" y2="${vMidY.toFixed(1)}" stroke="rgba(201,162,63,0.10)" stroke-dasharray="3 4" stroke-width="1" />
      <line x1="${padL}" y1="${vBot}" x2="${W - padR}" y2="${vBot}" stroke="rgba(201,162,63,0.22)" stroke-width="1" />
      <text x="${W - padR + 8}" y="${vTop + 10}" fill="#9ba4bf" font-size="10.5" font-weight="600">${Math.round(maxLots).toLocaleString('zh-TW')}張</text>
      <text x="${W - padR + 8}" y="${(vMidY + 4).toFixed(1)}" fill="#7f89a6" font-size="10">${Math.round(maxLots / 2).toLocaleString('zh-TW')}</text>
      <text x="${padL + 2}" y="${vTop - 6}" fill="#9ba4bf" font-size="10.5" font-weight="700">成交量（張｜黃虛線 5日均量）</text>
    `;

    // Candles + volume bars
    let candlesSvg = '';
    let volBarsSvg = '';
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const prevClose = i > 0 ? bars[i - 1].close : b.open;
      const chgPct = prevClose > 0 ? ((b.close - prevClose) / prevClose) * 100 : 0;
      const isUp = b.close >= b.open;
      const color = isUp ? '#e86174' : '#3ec794';
      const x = cx(i);
      const yH = py(b.high);
      const yL = py(b.low);
      const yO = py(b.open);
      const yC = py(b.close);
      const bodyTop = Math.min(yO, yC);
      const bodyH = Math.max(1.6, Math.abs(yC - yO));
      const tip = `${b.date}｜開 ${fmtPriceNum(b.open)} 高 ${fmtPriceNum(b.high)} 低 ${fmtPriceNum(b.low)} 收 ${fmtPriceNum(b.close)} (${chgPct >= 0 ? '+' : ''}${chgPct.toFixed(2)}%)｜量 ${Math.round(b.lots).toLocaleString('zh-TW')} 張`;

      candlesSvg += `
        <g>
          <title>${esc(tip)}</title>
          <line x1="${x.toFixed(1)}" y1="${yH.toFixed(1)}" x2="${x.toFixed(1)}" y2="${yL.toFixed(1)}" stroke="${color}" stroke-width="1.35" />
          <rect x="${(x - candleW / 2).toFixed(1)}" y="${bodyTop.toFixed(1)}" width="${candleW.toFixed(1)}" height="${bodyH.toFixed(1)}" rx="1" fill="${color}" />
        </g>
      `;

      const vh = Math.max(1.5, vBot - vy(b.lots));
      volBarsSvg += `
        <rect x="${(x - candleW / 2).toFixed(1)}" y="${(vBot - vh).toFixed(1)}" width="${candleW.toFixed(1)}" height="${vh.toFixed(1)}" rx="1" fill="${color}" fill-opacity="0.82">
          <title>${esc(b.date)} 成交量：${Math.round(b.lots).toLocaleString('zh-TW')} 張</title>
        </rect>
      `;
    }

    const buildPolyline = (series, yFn, stroke, width, dash = '') => {
      const segments = [];
      let pts = [];
      for (let i = 0; i < series.length; i++) {
        const val = series[i];
        if (Number.isFinite(val)) {
          pts.push(`${cx(i).toFixed(1)},${yFn(val).toFixed(1)}`);
        } else if (pts.length) {
          if (pts.length > 1) segments.push(pts.join(' '));
          pts = [];
        }
      }
      if (pts.length > 1) segments.push(pts.join(' '));
      return segments
        .map(
          (p) =>
            `<polyline fill="none" stroke="${stroke}" stroke-width="${width}" ${dash ? `stroke-dasharray="${dash}"` : ''} stroke-linejoin="round" stroke-linecap="round" points="${p}" />`
        )
        .join('');
    };

    const maSvg =
      buildPolyline(ma60, py, '#b48bff', 1.55) +
      buildPolyline(ma20, py, '#5ba9ff', 1.65) +
      buildPolyline(ma5, py, '#f0c762', 1.75);
    const mv5Svg = buildPolyline(mv5, vy, '#f0c762', 1.5, '4 3');

    // X-axis date ticks (up to 6 evenly spaced labels)
    const tickCount = Math.min(6, bars.length);
    const tickIndices = new Set([0, bars.length - 1]);
    for (let t = 1; t < tickCount - 1; t++) {
      tickIndices.add(Math.round((t * (bars.length - 1)) / (tickCount - 1)));
    }
    const ticksSvg = [...tickIndices]
      .sort((a, b) => a - b)
      .map((idx) => {
        const anchor = idx === 0 ? 'start' : idx === bars.length - 1 ? 'end' : 'middle';
        const tx = idx === 0 ? padL : idx === bars.length - 1 ? W - padR : cx(idx);
        return `<text x="${tx.toFixed(1)}" y="${H - 6}" text-anchor="${anchor}" fill="#9ba4bf" font-size="11">${esc(bars[idx].date.slice(5))}</text>`;
      })
      .join('');

    return `
      <svg class="stock-kline-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="個股日K線與成交量能圖">
        ${gridSvg}
        ${candlesSvg}
        ${maSvg}
        ${volGridSvg}
        ${volBarsSvg}
        ${mv5Svg}
        ${ticksSvg}
      </svg>
    `;
  }

  function renderStockKlineCard(report) {
    const result = $('result');
    const cmdCenter = $('beginnerCommandCenterV46');
    if (!result || !cmdCenter) return;
    const code = String(report?.code || report?.stock || '').trim();
    if (!code) return;

    const bars = parseStockBarsForKline(report);
    const key = `${code}|${report?.closeDate || ''}|${bars.length}|${state.klineWindow}`;

    let card = $('stockKlineCardV92');
    if (!card) {
      card = doc.createElement('section');
      card.id = 'stockKlineCardV92';
      card.className = 'panel stock-kline-card';
      card.setAttribute('aria-label', '個股日K線與成交量能');
    }

    // Ensure #stockKlineCardV92 sits directly ABOVE #stockChipsCardV90 (or #stockReportActionsPanel / #beginnerCommandCenterV46)
    const chipsCard = $('stockChipsCardV90');
    const actionsPanel = $('stockReportActionsPanel');
    const anchor =
      chipsCard && chipsCard.parentElement === result
        ? chipsCard
        : actionsPanel && actionsPanel.parentElement === result
          ? actionsPanel
          : cmdCenter;
    if (card.nextElementSibling !== anchor) {
      anchor.before(card);
    }

    if (state.lastKlineKey === key && card.dataset.rendered === '1') return;
    state.lastKlineKey = key;

    const rawName = String(report?.name || '').trim();
    const titleLabel = rawName && rawName !== code ? `${rawName}(${code})` : code;

    if (bars.length < 2) {
      card.innerHTML = `
        <div class="stock-kline-head">
          <div class="section-title">📈 日K線與成交量能｜${esc(titleLabel)}</div>
        </div>
        <div class="chips-empty-row">此標的暫無足夠的完成日 K 與成交量資料。</div>
      `;
      card.dataset.rendered = '1';
      return;
    }

    const latest = bars[bars.length - 1];
    const prev = bars[bars.length - 2];
    const currLots = latest.lots;
    const prevLots = prev.lots;
    const dodDiffLots = currLots - prevLots;
    const dodPct = prevLots > 0 ? (dodDiffLots / prevLots) * 100 : null;
    const dodRatio = prevLots > 0 ? currLots / prevLots : null;

    const prev5 = bars.slice(Math.max(0, bars.length - 6), bars.length - 1);
    const avg5Lots = prev5.length ? prev5.reduce((s, b) => s + b.lots, 0) / prev5.length : prevLots;
    const ratio5 = avg5Lots > 0 ? currLots / avg5Lots : null;

    const prev20 = bars.slice(Math.max(0, bars.length - 21), bars.length - 1);
    const avg20Lots = prev20.length ? prev20.reduce((s, b) => s + b.lots, 0) / prev20.length : avg5Lots;
    const ratio20 = avg20Lots > 0 ? currLots / avg20Lots : null;

    let volLabel = '量能持平';
    let volTone = 'flat';
    if (Number.isFinite(dodPct)) {
      if (dodPct >= 20 || (dodPct >= 10 && Number.isFinite(ratio5) && ratio5 >= 1.2)) {
        volLabel = '量能放大';
        volTone = 'expand';
      } else if (dodPct >= 5) {
        volLabel = '量能增加';
        volTone = 'expand';
      } else if (dodPct <= -20 || (dodPct <= -10 && Number.isFinite(ratio5) && ratio5 <= 0.8)) {
        volLabel = '量能縮減';
        volTone = 'shrink';
      } else if (dodPct <= -5) {
        volLabel = '量能減少';
        volTone = 'shrink';
      }
    }

    const dodPctStr = Number.isFinite(dodPct) ? `${dodPct > 0 ? '+' : ''}${dodPct.toFixed(1)}%` : '—';
    const dodRatioStr = Number.isFinite(dodRatio) ? `（昨日 ${dodRatio.toFixed(2)} 倍）` : '';

    const drawKline = () => {
      card.innerHTML = `
        <div class="stock-kline-head">
          <div>
            <div class="section-title">📈 日K線與成交量能｜${esc(titleLabel)}</div>
            <div class="stock-kline-meta">基準日 ${esc(latest.date)}｜紅漲綠跌｜<span class="kl-ma5">MA5</span>・<span class="kl-ma20">MA20</span>・<span class="kl-ma60">MA60</span>｜單位：元／張</div>
          </div>
          <div class="chips-seg" aria-label="K線顯示區間">
            <button type="button" class="${state.klineWindow === 30 ? 'is-active' : ''}" data-kl-win="30">30日</button>
            <button type="button" class="${state.klineWindow === 60 ? 'is-active' : ''}" data-kl-win="60">60日</button>
            <button type="button" class="${state.klineWindow === 120 ? 'is-active' : ''}" data-kl-win="120">120日</button>
          </div>
        </div>
        <div class="stock-kline-kpi-grid">
          <div class="stock-kline-kpi is-dod ${volTone}">
            <div class="k">與昨日相比量能</div>
            <div class="v">${esc(volLabel)} <span class="kl-pct">${esc(dodPctStr)}</span></div>
            <div class="s">較昨日 ${esc(fmtSignedLots(dodDiffLots))}${esc(dodRatioStr)}</div>
          </div>
          <div class="stock-kline-kpi">
            <div class="k">今日成交量</div>
            <div class="v">${esc(fmtUnsignedLots(currLots))}</div>
            <div class="s">收盤 ${esc(fmtPriceNum(latest.close))} 元（${esc(latest.date)}）</div>
          </div>
          <div class="stock-kline-kpi">
            <div class="k">昨日成交量</div>
            <div class="v">${esc(fmtUnsignedLots(prevLots))}</div>
            <div class="s">收盤 ${esc(fmtPriceNum(prev.close))} 元（${esc(prev.date)}）</div>
          </div>
          <div class="stock-kline-kpi">
            <div class="k">近 5 日均量比</div>
            <div class="v">${Number.isFinite(ratio5) ? `${ratio5.toFixed(2)}×` : '—'}</div>
            <div class="s">5日均 ${esc(fmtUnsignedLots(avg5Lots))}${Number.isFinite(ratio20) ? `｜20日比 ${ratio20.toFixed(2)}×` : ''}</div>
          </div>
        </div>
        <div class="stock-kline-chart-wrap">
          ${buildStockKlineSvg(bars, state.klineWindow)}
        </div>
      `;
      card.dataset.rendered = '1';
      card.querySelectorAll('[data-kl-win]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const nextWin = Number(btn.dataset.klWin) || 60;
          if (state.klineWindow === nextWin) return;
          state.klineWindow = nextWin;
          state.lastKlineKey = `${code}|${report?.closeDate || ''}|${bars.length}|${state.klineWindow}`;
          drawKline();
        });
      });
    };
    drawKline();
  }

  async function renderStockChipsCard(report) {
    const result = $('result');
    const cmdCenter = $('beginnerCommandCenterV46');
    if (!result || !cmdCenter) return;
    const code = String(report?.code || report?.stock || '').trim();
    if (!code) return;

    // Immediately render identity badge if cached or from report metadata
    renderStockIdentityBadge(report, state.stocksDoc?.stocks?.[code] || null);
    renderStockKlineCard(report);

    if (!/^[1-9]\d{3}$/.test(code)) {
      state.lastStockCode = code;
      const existingCard = $('stockChipsCardV90');
      if (existingCard) existingCard.remove();
      renderStockKlineCard(report);
      return;
    }

    let card = $('stockChipsCardV90');
    if (!card) {
      card = doc.createElement('section');
      card.id = 'stockChipsCardV90';
      card.className = 'panel stock-chips-card';
      card.setAttribute('aria-label', '個股三大法人盤後籌碼');
      const actionsPanel = $('stockReportActionsPanel');
      if (actionsPanel && actionsPanel.parentElement === result) {
        actionsPanel.before(card);
      } else {
        cmdCenter.before(card);
      }
    }
    renderStockKlineCard(report);
    root.ShitouWorkspaceV831?.renderSummary?.();

    state.lastStockCode = code;
    card.innerHTML = '<div class="chips-loading">⏳ 正在讀取證交所／櫃買中心三大法人籌碼資料…</div>';

    try {
      const stocksDoc = await loadStocksDoc();
      if (state.lastStockCode !== code) return;
      const st = stocksDoc?.stocks?.[code];
      renderStockIdentityBadge(report, st || null);
      if (!st) {
        card.innerHTML = `
          <div class="stock-chips-head">
            <div class="section-title">🏦 三大法人盤後籌碼</div>
            <span class="meta">基準日 ${esc(stocksDoc?.tradeDate || '—')}</span>
          </div>
          <div class="chips-empty-row">此標的暫無官方三大法人盤後買賣超資料。</div>
        `;
        return;
      }

      const [stF, stT, stD, stTot] = st.st || [0, 0, 0, 0];
      const streaks = [
        streakBadge('外資', stF),
        streakBadge('投信', stT),
        streakBadge('自營商', stD),
        streakBadge('三大法人', stTot),
      ]
        .filter(Boolean)
        .join('');
      const mktInfo = formatMarketZh(st.m);
      const indName = normalizeIndustryText(st.ind);
      const fineSec = String(st.sec || '').trim();
      const sectorLine = [
        mktInfo.label && indName ? `${mktInfo.label}・${indName}` : '',
        fineSec && fineSec !== indName ? `細分板塊：${fineSec}` : '',
      ]
        .filter(Boolean)
        .join('｜');

      const drawCard = () => {
        card.innerHTML = `
          <div class="stock-chips-head">
            <div>
              <div class="section-title">🏦 三大法人盤後籌碼｜${esc(st.n)}（${esc(code)}）</div>
              <div class="stock-chips-meta">${sectorLine ? `${esc(sectorLine)}｜` : ''}資料日期：${esc(stocksDoc.tradeDate)}｜來源：證交所 T86／櫃買中心官方盤後資料（1 張 = 1,000 股）</div>
            </div>
            <div class="stock-chips-streaks">${streaks || '<span class="chips-streak">今日無連續買賣超</span>'}</div>
          </div>
          <div class="stock-chips-grid">
            <div class="stock-chips-kpi">
              <div class="k">外資及陸資</div>
              <div class="v ${flowClass(st.f1)}">${fmtLots(st.f1)}</div>
              <div class="s">估 ${fmtYi(st.f1Yi)}｜5日 ${fmtLots(st.f5)}｜20日 ${fmtLots(st.f20)}</div>
            </div>
            <div class="stock-chips-kpi">
              <div class="k">投信</div>
              <div class="v ${flowClass(st.t1)}">${fmtLots(st.t1)}</div>
              <div class="s">估 ${fmtYi(st.t1Yi)}｜5日 ${fmtLots(st.t5)}｜20日 ${fmtLots(st.t20)}</div>
            </div>
            <div class="stock-chips-kpi">
              <div class="k">自營商</div>
              <div class="v ${flowClass(st.d1)}">${fmtLots(st.d1)}</div>
              <div class="s">估 ${fmtYi(st.d1Yi)}｜5日 ${fmtLots(st.d5)}｜20日 ${fmtLots(st.d20)}</div>
            </div>
            <div class="stock-chips-kpi is-total">
              <div class="k">三大法人合計</div>
              <div class="v ${flowClass(st.tot1)}">${fmtLots(st.tot1)}</div>
              <div class="s">今日 ${fmtYi(st.tot1Yi)}｜5日 ${fmtYi(st.tot5Yi)}｜20日 ${fmtYi(st.tot20Yi)}</div>
            </div>
          </div>
          <div class="stock-chips-chart-wrap">
            <div class="stock-chips-chart-head">
              <span>近 ${st.s?.length || 20} 交易日買賣超趨勢（張數｜紅買綠賣）</span>
              <div class="chips-seg">
                <button type="button" class="${state.stockChartSeries === 'total' ? 'is-active' : ''}" data-sc-series="total">合計</button>
                <button type="button" class="${state.stockChartSeries === 'foreign' ? 'is-active' : ''}" data-sc-series="foreign">外資</button>
                <button type="button" class="${state.stockChartSeries === 'trust' ? 'is-active' : ''}" data-sc-series="trust">投信</button>
                <button type="button" class="${state.stockChartSeries === 'dealer' ? 'is-active' : ''}" data-sc-series="dealer">自營商</button>
              </div>
            </div>
            ${renderStockChipsBarSvg(st.s, state.stockChartSeries)}
          </div>
        `;
        card.querySelectorAll('[data-sc-series]').forEach((b) => {
          b.addEventListener('click', () => {
            state.stockChartSeries = b.dataset.scSeries;
            drawCard();
          });
        });
      };
      drawCard();
    } catch (err) {
      card.innerHTML = `<div class="chips-error">⚠️ 三大法人籌碼載入失敗：${esc(err?.message || err)}</div>`;
    }
  }

  function hookStockAnalysis() {
    const tryRefresh = () => {
      const result = $('result');
      if (!result || result.style.display !== 'block') return;
      const report = root.shitouGetLastReportV82?.();
      const code = String(report?.code || report?.stock || '').trim();
      if (code && (code !== state.lastStockCode || !$('stockChipsCardV90') || !$('stockKlineCardV92'))) {
        renderStockChipsCard(report);
      }
    };

    const result = $('result');
    if (result) {
      new MutationObserver(tryRefresh).observe(result, { attributes: true, attributeFilter: ['style'], childList: true });
    }
    const stockName = $('stockName');
    if (stockName) {
      new MutationObserver(tryRefresh).observe(stockName, { childList: true, characterData: true, subtree: true });
    }
    const bodyObserver = new MutationObserver(() => {
      if (doc.body.dataset.workspaceV831 === 'filters' && doc.body.dataset.workspaceFilterV831 === 'chips') {
        ensureSectorBoardLoaded();
      }
    });
    bodyObserver.observe(doc.body, { attributes: true, attributeFilter: ['data-workspace-v831', 'data-workspace-filter-v831'] });

    // Also load immediately if already on chips tab
    if (doc.body.dataset.workspaceV831 === 'filters' && doc.body.dataset.workspaceFilterV831 === 'chips') {
      ensureSectorBoardLoaded();
    }
    tryRefresh();
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', hookStockAnalysis, { once: true });
  else hookStockAnalysis();

  async function reloadBoard() {
    state.sectorDoc = null;
    state.sectorLoading = null;
    state.stocksDoc = null;
    state.stocksLoading = null;
    state.sectorDailyCache = null;
    state.lastStockCode = '';
    if (doc.body.dataset.workspaceV831 === 'filters' && doc.body.dataset.workspaceFilterV831 === 'chips') {
      await ensureSectorBoardLoaded();
    }
    const result = $('result');
    if (result && result.style.display === 'block') {
      const report = root.shitouGetLastReportV82?.();
      if (report?.code || report?.stock) {
        await renderStockChipsCard(report);
      }
    }
  }

  root.ShitouChipsUiV1 = Object.freeze({
    ensureSectorBoardLoaded,
    reloadBoard,
    renderStockChipsCard,
    renderStockKlineCard,
    renderStockIdentityBadge,
    computeSectorHeatColor,
    buildSectorDailyHeatmapModel,
    getState: () => ({ ...state }),
  });
})(globalThis);
