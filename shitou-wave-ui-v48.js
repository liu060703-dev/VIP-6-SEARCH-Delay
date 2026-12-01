/* V49 共同白話顯示層：量價波段＋費波回撤量尺，接到個股／大盤／主升／當沖文字與圖片；不改既有資料來源與原硬性風控。 */
(function(root){'use strict';
const Copy=root.ShitouReportCopyV88,explain=value=>Copy?Copy.line(value):String(value??'');
const W=root.ShitouWaveCoreV48;if(!W)return;
const RELEASE=W.RELEASE||'石頭少爺 Agent V50 正式版｜R5.3.2.7｜三盤量價與個股報告優化版';
const esc=s=>explain(s).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
function analyze(x){return W.analyzeReport(x?.report||x);}
function fibShort(a){const f=a?.fib;if(!f?.ok)return '📏 波段量尺：資料不足，不硬算';const pos=f.inRange&&f.band?`📍${f.band.label} 約 ${f.band.low.toFixed(2)}～${f.band.high.toFixed(2)}`:`📍${f.positionText||'已離開0%～100%回撤區'}`;return `📏 ${f.directionText} ${f.ratioText}｜${f.zone.label}｜${pos}｜${f.priceConfirm?'✅已有價格確認':'🟡仍等價格確認'}`;}
function compact(a){if(!a?.ok)return '量價波段資料不足';const g=W.grade(a);return `${g.label}｜${a.phaseLabel}｜${a.threeBreakout?'✅三盤突破':a.threeBreakdown?'⚠️三盤跌破':'三盤未轉折'}｜${fibShort(a)}`;}
function prependOnce(text,block,key='【📚 新版量價波段判讀】'){const s=String(text||'');return s.includes(key)?s:`${block}\n\n${s}`;}
function candidateDisplayName(c){if(typeof root.momentumSafeStockNameV377712==='function')return root.momentumSafeStockNameV377712(c);return c?.name||c?.report?.name||c?.report?.stock||c?.code||'-';}
function multiBlock(scan,title){const list=(scan?.candidates||[]).slice(0,8);if(!list.length)return `【📚 ${title}】\n目前沒有可分析候選。`;return `【📚 ${title}】\n${list.map((c,i)=>{const a=analyze(c);return `${i+1}. ${candidateDisplayName(c)}｜${compact(a)}${a?.risk?.length?`｜⚠️ ${a.risk.slice(0,2).join('、')}`:''}`;}).join('\n')}\n說明：先看三盤、價格三線和量能三線，再用費波回撤量「這一波吐回多少」。比例只是一個區域量尺，不是碰到61.8%就會反彈；最後仍要等價格與成交量確認。`;}
function cardHtml(a,title='📚 新版量價波段＋回撤量尺'){
 if(!a?.ok)return `<div class="rule wave-v49-card"><strong>${title}</strong><br>資料不足，保留原系統判讀，不硬補結論。</div>`;
 const g=W.grade(a),f=a.fib;const fibPos=f?.inRange&&f?.band?`<strong>📍 目前觀察帶：</strong>${esc(f.band.label)}，約 <b>${f.band.low.toFixed(2)}～${f.band.high.toFixed(2)}</b>`:`<strong>📍 目前位置：</strong>${esc(f?.positionText||'已離開0%～100%回撤區')}`;const fib=f?.ok?`<div class="wave-fib-line"><strong>📏 波段量尺：</strong>${esc(f.directionText)} ${esc(f.ratioText)}｜<strong>${esc(f.zone.label)}</strong><br>${fibPos}｜${f.priceConfirm?'✅ 已有價格確認':'🟡 仍要等價格確認'}<br><span class="wave-note">${f.inRange?'比例只描述回吐／回補幅度，不是精準反轉點。':'已越過波段端點，不再硬套23.6%～100%回撤區。'}</span></div>`:'<div class="wave-fib-line"><strong>📏 波段量尺：</strong>找不到已確認完整波段，這一層不硬算。</div>';
 return `<div class="rule wave-v49-card" style="border-left:6px solid ${g.key==='S'?'#1f7a4f':g.key==='A'?'#24628a':g.key==='REJECT'?'#b52a34':'#a66e1e'}"><strong>${title}｜${esc(g.label)}｜${esc(a.phaseLabel)}</strong><br><span>${esc(a.plain)}</span><div class="wave-price-row"><b>🎯 觀察價 ${a.trigger.toFixed(2)}</b><b>🛡️ 防守參考 ${a.support.toFixed(2)}</b></div><span class="meta"><strong>價格三線：</strong>${esc(a.maText)}<br><strong>量能三線：</strong>${esc(a.mvText)}<br>${a.threeBreakout?'✅ 三盤突破':a.threeBreakdown?'⚠️ 三盤跌破':'三盤尚未轉折'}</span>${fib}${f?.ok&&Copy?`<div class="wave-note">${esc(Copy.fibRatios)}<br>${esc(Copy.fibNote)}</div>`:''}${a.risk.length?`<div class="wave-risk"><strong>⚠️ 風險：</strong>${esc(a.risk.join('、'))}</div>`:''}</div>`;
}
function ensureStyle(){if(document.getElementById('waveV49Style'))return;const s=document.createElement('style');s.id='waveV49Style';s.textContent=`
.wave-v49-card{margin:12px 0;padding:15px 16px;line-height:1.75;background:linear-gradient(145deg,#fff,#f4f8fb);border-radius:12px;overflow-wrap:anywhere}.wave-v49-card>strong{font-size:1.08rem}.wave-v49-card .meta{display:block;margin-top:8px}.wave-price-row{display:flex;gap:10px;flex-wrap:wrap;margin:9px 0}.wave-price-row b{background:#eef6ff;border:1px solid #bad1e6;border-radius:9px;padding:7px 10px;font-size:1.02rem}.wave-fib-line{margin-top:10px;padding:10px 12px;border-radius:10px;background:#fff8e6;border:1px solid #edd08c}.wave-fib-line b{font-size:1.04rem}.wave-note{font-size:.92rem;color:#6b7280;font-weight:700}.wave-risk{margin-top:8px;color:#9f2733;font-weight:800}@media(max-width:600px){.wave-v49-card{padding:14px}.wave-price-row b{font-size:.98rem}}`;document.head.appendChild(s);}ensureStyle();
function applyRelease(){document.title=RELEASE;document.documentElement.dataset.releaseVersion=RELEASE;document.querySelectorAll('.version-pill,footer strong').forEach(el=>{el.textContent=RELEASE+(el.classList?.contains('version-pill')?'｜盤後資料｜比例是量尺，不是反轉保證':'');});}applyRelease();
// 個股文字與介面
if(typeof root.buildReportText==='function'){const old=root.buildReportText;root.buildReportText=function(report){const a=W.analyzeReport(report);return prependOnce(old(report),explain(W.textBlock(a,'📚 新版量價波段＋回撤量尺')),'【📚 新版量價波段＋回撤量尺】');};}
if(typeof root.renderBeginnerCommandCenterV46==='function'){const old=root.renderBeginnerCommandCenterV46;root.renderBeginnerCommandCenterV46=function(report){const out=old(report);let box=document.getElementById('waveStockCardV49');if(!box){box=document.createElement('div');box.id='waveStockCardV49';const target=document.getElementById('stockStageCardV53245')||document.getElementById('beginnerCommandCenterV46');target?.insertAdjacentElement('afterend',box);}if(box)box.innerHTML=cardHtml(W.analyzeReport(report),'📚 個股量價波段＋回撤量尺｜新手先看');return out;};}
// 大盤文字與介面；資料不足時明確保留原大盤核心，不把個股規則硬套到指數。
if(typeof root.buildMarketWorkerReportText==='function'){const old=root.buildMarketWorkerReportText;root.buildMarketWorkerReportText=function(data){const a=W.analyzeReport(data);const block=a.ok?explain(W.textBlock(a,'📚 大盤量價波段＋回撤量尺')):'【📚 大盤量價波段＋回撤量尺】\n大盤回傳資料未含足夠60根完整日K，本區不硬算8／21／55、5／13／34與回撤比例，沿用原大盤環境判讀。';return prependOnce(old(data),block,'【📚 大盤量價波段＋回撤量尺】');};}
if(typeof root.renderMarketWorkerData==='function'){const old=root.renderMarketWorkerData;root.renderMarketWorkerData=function(data){const out=old(data);const a=W.analyzeReport(data);let box=document.getElementById('waveMarketCardV49');if(!box){box=document.createElement('div');box.id='waveMarketCardV49';const target=document.getElementById('marketStageCardV53245')||document.getElementById('marketStatusBox');target?.insertAdjacentElement('afterend',box);}if(box)box.innerHTML=a.ok?cardHtml(a,'📚 大盤量價波段＋回撤量尺｜說明'):'<div class="rule wave-v49-card"><strong>📚 大盤量價波段＋回撤量尺</strong><br>目前大盤歷史資料不足，沿用原本大盤判讀，不硬補均線、量潮或費波數字。</div>';return out;};}
// 主升／當沖文字同步加入回撤位置，不取代原本硬性Gate。
for(const name of ['buildMomentumScanTextReportV3763','buildMomentumScanCompactTextReportV377713']){if(typeof root[name]==='function'){const old=root[name];root[name]=function(scan){return prependOnce(old(scan),multiBlock(scan,'主升候選｜量價＋回撤位置二次確認'),'【📚 主升候選｜量價＋回撤位置二次確認】');};}}
if(typeof root.buildDayTradeTextReportV1==='function'){const old=root.buildDayTradeTextReportV1;root.buildDayTradeTextReportV1=function(scan){return prependOnce(old(scan),multiBlock(scan,'明日當沖｜量價＋回撤位置二次確認'),'【📚 明日當沖｜量價＋回撤位置二次確認】');};}
function renderMomentumMacdCardsV92(scan){
 const host=document.getElementById('momentumList');if(!host)return;
 const rawList=[];const seen=new Set();
 for(const src of [scan?.launchCandidates,scan?.candidates]){
  if(!Array.isArray(src))continue;
  for(const c of src){
   const code=String(c?.code||c?.report?.stock||c?.report?.code||'').trim();
   if(!code||seen.has(code))continue;
   seen.add(code);rawList.push(c);
  }
 }
 const list=rawList.slice(0,10);
 const meta=document.getElementById('momentumMeta');
 if(meta){
  const dateStr=scan?.dataDate||scan?.marketBundleMeta?.targetTradeDate||list[0]?.report?.closeDate||'—';
  meta.textContent=`市場日期 ${dateStr}｜掃描 ${Number(scan?.done||0).toLocaleString()} 檔｜符合候選 ${list.length} 檔（S ${scan?.sCount||0}／A ${scan?.aCount||0}／B ${scan?.bCount||0}）`;
 }
 if(!list.length){
  host.innerHTML='<div class="macdplus-empty">本交易日尚無符合主升段條件之候選個股。</div>';
  return;
 }
 const numFmt=(v,d=2)=>Number.isFinite(Number(v))?Number(v).toFixed(d):'—';
 const jumpToStock=code=>{
  const input=document.getElementById('stockInput');
  if(input)input.value=String(code);
  root.ShitouWorkspaceV831?.select?.('stock');
  if(typeof root.analyzeStock==='function')setTimeout(()=>root.analyzeStock(),40);
 };
 host.classList.toggle('is-single-card',list.length===1);
 host.innerHTML=list.map((c,i)=>{
  const a=analyze(c),g=a?.ok?W.grade(a):{key:'WATCH',label:'待確認'};
  const r=c?.report||c||{};
  const code=String(c?.code||r.stock||r.code||'').trim();
  const fullName=candidateDisplayName(c).replace(new RegExp(`[（(]?${code}[）)]?`,'g'),'').trim()||code;
  const gradeRaw=String(c?.grade||c?.tier||g.key||'B').toUpperCase();
  const gradeChar=/^S/.test(gradeRaw)?'S':/^A/.test(gradeRaw)?'A':'B';
  const gradeCls=gradeChar==='S'?'s':gradeChar==='A'?'a':'b';
  const scoreVal=Number.isFinite(Number(c?.launchScore))?Math.round(Number(c.launchScore)):Number.isFinite(Number(c?.score))?Math.round(Number(c.score)):Number.isFinite(Number(a?.score))?Math.round(Number(a.score)):null;
  const closeVal=Number.isFinite(Number(r.close))?Number(r.close):Number.isFinite(Number(a?.close))?Number(a.close):null;
  const pctVal=Number.isFinite(Number(c?.pct))?Number(c.pct):Number.isFinite(Number(r?.pct))?Number(r.pct):null;
  const pctCls=pctVal>0?'ux-up':pctVal<0?'ux-down':'';
  const pctStr=pctVal!==null?`${pctVal>=0?'+':''}${pctVal.toFixed(2)}%`:'';
  const dateStr=r.closeDate||c?.date||scan?.dataDate||'';
  const rsiStr=root.ShitouScanPolicy5328?.rsiText?root.ShitouScanPolicy5328.rsiText(c,true):'';
  const volStr=root.ShitouScanPolicy5328?.volumeText?root.ShitouScanPolicy5328.volumeText(c):'資料不足';
  const volRatio=Number.isFinite(Number(a?.threePanVolumeRatio))?`${Number(a.threePanVolumeRatio).toFixed(2)}×`:'—';
  const trigVal=Number.isFinite(Number(a?.trigger))?numFmt(a.trigger):numFmt(c?.trigger);
  const supVal=Number.isFinite(Number(a?.support))?numFmt(a.support):numFmt(c?.support);
  const panState=a?.ok?(a.threeBreakout?'✅ 三盤突破':a.threeBreakdown?'⚠️ 三盤跌破':'三盤未轉折'):'資料不足';
  const gapVal=Number.isFinite(Number(a?.gap21Pct))?`距 21 日線 ${a.gap21Pct>=0?'+':''}${Number(a.gap21Pct).toFixed(1)}%`:'';
  return `
   <article class="momentum-card macdplus-card momentum-v92-card ${gradeCls}">
    <div class="macdplus-card-head">
     <div class="macdplus-card-title-wrap">
      <span class="macdplus-rank">#${i+1}</span>
      <span class="momentum-badge ${gradeCls}">${esc(gradeChar)}級${scoreVal!==null?`｜${scoreVal} 分`:''}</span>
      <strong class="momentum-name">${esc(code)} ${esc(fullName)}</strong>
      <span class="macdplus-tag macdplus-cap-tag">${esc(g.label)}</span>
      ${dateStr?`<span class="macdplus-tag">${esc(dateStr)}</span>`:''}
      ${rsiStr?`<span class="macdplus-tag">${esc(rsiStr)}</span>`:''}
     </div>
     <button type="button" class="mini-btn macdplus-jump-btn" data-momentum-stock="${esc(code)}">🔎 查個股詳情</button>
    </div>
    <div class="macdplus-metrics-grid">
     <div class="momentum-metric">
      <div class="k">最新收盤</div>
      <div class="v">${numFmt(closeVal)} ${pctStr?`<small class="${pctCls}">${esc(pctStr)}</small>`:''}</div>
      <div class="macdplus-sub">${esc(gapVal||'完成日K收盤價')}</div>
     </div>
     <div class="momentum-metric">
      <div class="k">量能與 5 日量比</div>
      <div class="v">${esc(volRatio)}</div>
      <div class="macdplus-sub">${esc(volStr)}</div>
     </div>
     <div class="momentum-metric">
      <div class="k">🎯 觀察價／防守</div>
      <div class="v">${esc(trigVal)}</div>
      <div class="macdplus-sub">🛡️ 防守參考 ${esc(supVal)}</div>
     </div>
     <div class="momentum-metric">
      <div class="k">量價階段與三盤</div>
      <div class="v strong-phase-v">${esc(a?.phaseLabel||'待確認')}</div>
      <div class="macdplus-sub">${esc(panState)}</div>
     </div>
    </div>
    <div class="macdplus-score-pills">
     <span>價格三線：<strong>${esc(a?.maText||'資料不足')}</strong></span>
     <span>量能三線：<strong>${esc(a?.mvText||'資料不足')}</strong></span>
     <span>${esc(fibShort(a))}</span>
     ${a?.risk?.length?`<span>⚠️ ${esc(a.risk.slice(0,2).join('、'))}</span>`:''}
    </div>
   </article>
  `;
 }).join('');
 host.querySelectorAll('[data-momentum-stock]').forEach(btn=>{
  btn.addEventListener('click',()=>jumpToStock(btn.dataset.momentumStock));
 });
}
function scanUi(scan,rootId,id,title){const host=document.getElementById(rootId);if(!host)return;let box=document.getElementById(id);if(!box){box=document.createElement('div');box.id=id;host.prepend(box);}const list=(scan?.candidates||[]).slice(0,3);box.innerHTML=`<div class="rule wave-v49-card"><strong>📚 ${title}</strong><br>${list.length?list.map((c,i)=>`${i+1}. ${esc(candidateDisplayName(c))}｜${esc(compact(analyze(c)))}`).join('<br>'):'目前沒有候選可做量價與回撤位置確認。'}<br><span class="meta">這一層先確認「突破有沒有量、價格線有沒有助漲」，再用回撤比例量目前位置；比例不是買點，也不把條件分當成勝率。</span></div>`;}
if(typeof root.renderMomentumScanResultV3765==='function'){const old=root.renderMomentumScanResultV3765;root.renderMomentumScanResultV3765=function(scan){const out=old(scan);renderMomentumMacdCardsV92(scan);return out;};}
function renderDayTradeMacdCardsV92(scan){
 const host=document.getElementById('dayTradeList');if(!host)return;
 const rawList=Array.isArray(scan?.candidates)?scan.candidates:[];
 const list=rawList.slice(0,12);
 const meta=document.getElementById('dayTradeMeta');
 if(meta){
  const dateStr=scan?.dataDate||scan?.marketBundleMeta?.targetTradeDate||list[0]?.report?.closeDate||'—';
  const formal=list.filter(c=>c?.actionGate?.top3Eligible===true).length;
  meta.textContent=`市場日期 ${dateStr}｜已分析 ${Number(scan?.done||0).toLocaleString()}/${Number(scan?.total||0).toLocaleString()} 檔｜候選 ${rawList.length} 檔（安全優先 ${formal}｜顯示前 ${list.length} 名）`;
 }
 host.classList.toggle('is-single-card',list.length===1);
 if(!list.length){
  host.innerHTML='<div class="macdplus-empty">本交易日尚無符合明日當沖條件之候選個股。</div>';
  return;
 }
 const numFmt=(v,d=2)=>Number.isFinite(Number(v))?Number(v).toFixed(d):'—';
 const jumpToStock=code=>{
  const input=document.getElementById('stockInput');
  if(input)input.value=String(code);
  root.ShitouWorkspaceV831?.select?.('stock');
  if(typeof root.analyzeStock==='function')setTimeout(()=>root.analyzeStock(),40);
 };
 host.innerHTML=list.map((c,i)=>{
  const r=c?.report||c||{};
  const m=c?.metrics||{};
  const s=c?.score||{};
  const lv=c?.levels||{};
  const gate=c?.actionGate||{};
  const code=String(r.stock||r.code||c?.code||'').trim();
  const fullName=candidateDisplayName(c).replace(new RegExp(`[（(]?${code}[）)]?`,'g'),'').trim()||code;
  const gradeRaw=String(c?.grade||'B').toUpperCase();
  const gradeChar=/^S/.test(gradeRaw)?'S':/^A/.test(gradeRaw)?'A':'B';
  const gradeCls=gradeChar==='S'?'s':gradeChar==='A'?'a':'b';
  const finalScore=Number.isFinite(Number(s.final))?Math.round(Number(s.final)):null;
  const mktRaw=String(r.market||m.market||'').toUpperCase();
  const mktLabel=/TPEX|OTC|TWO|上櫃/.test(mktRaw)?'上櫃':/TWSE|TSE|上市/.test(mktRaw)?'上市':'';
  const setupLabel=c?.earlyWatchOnly?'🌱 提前注意':(c?.setup?.label||'當沖觀察');
  const dateStr=r.closeDate||c?.date||scan?.dataDate||'';
  const closeVal=Number.isFinite(Number(c?.close))?Number(c.close):Number.isFinite(Number(m.close))?Number(m.close):null;
  const pctVal=Number.isFinite(Number(c?.dayPct))?Number(c.dayPct):Number.isFinite(Number(m.dayPct))?Number(m.dayPct):null;
  const pctCls=pctVal>0?'ux-up':pctVal<0?'ux-down':'';
  const pctStr=pctVal!==null?`${pctVal>=0?'+':''}${pctVal.toFixed(2)}%`:'';
  const gapVal=Number.isFinite(Number(c?.gap))?Number(c.gap):Number.isFinite(Number(m.ma20GapPct))?Number(m.ma20GapPct):null;
  const gapStr=gapVal!==null?`20MA乖離 ${gapVal>=0?'+':''}${gapVal.toFixed(1)}%`:'20MA乖離 —';
  const rsiVal=Number.isFinite(Number(c?.rsi))?Number(c.rsi):Number.isFinite(Number(m.rsi))?Number(m.rsi):null;
  const rsiStr=rsiVal!==null?`RSI5 ${rsiVal.toFixed(1)}`:'';
  const volRatio=Number.isFinite(Number(c?.volRatio))?`${Number(c.volRatio).toFixed(2)}×`:'—';
  const avg5Lots=Number.isFinite(Number(c?.avg5Lots))?`${Math.round(Number(c.avg5Lots)).toLocaleString('en-US')} 張`:'—';
  const tvYi=Number.isFinite(Number(c?.tradeValue))?`成交 ${(Number(c.tradeValue)/1e8).toFixed(2)} 億`:'';
  const trigVal=Number.isFinite(Number(lv?.triggerShadow?.value))?numFmt(lv.triggerShadow.value):Number.isFinite(Number(lv?.trigger))?numFmt(lv.trigger):'—';
  const supVal=Number.isFinite(Number(lv?.support?.value))?numFmt(lv.support.value):'—';
  const supLabel=lv?.support?.label?`（${lv.support.label}）`:'';
  const resVal=Number.isFinite(Number(lv?.resistance?.value))?numFmt(lv.resistance.value):'待盤中建立';
  const spaceVal=Number.isFinite(Number(gate?.firstResistanceSpacePct))?`${Number(gate.firstResistanceSpacePct).toFixed(1)}%`:'—';
  const rrVal=Number.isFinite(Number(lv?.rrRatio))?`1:${Number(lv.rrRatio).toFixed(2)}`:'—';
  const gateText=gate?.label?`${gate.icon||''} ${gate.label}`.trim():'';
  const actionLine=String(c?.action||c?.entryNote||'隔日開盤後須確認量價與站穩，勿直接追高。').trim();
  const fakePen=Number.isFinite(Number(c?.fake?.penalty))&&Number(c.fake.penalty)>0?Math.round(Number(c.fake.penalty)):0;
  return `
   <article class="momentum-card macdplus-card daytrade-v92-card ${gradeCls}">
    <div class="macdplus-card-head">
     <div class="macdplus-card-title-wrap">
      <span class="macdplus-rank">#${i+1}</span>
      <span class="momentum-badge ${gradeCls}">${esc(gradeChar)}級${finalScore!==null?`｜${finalScore} 分`:''}</span>
      <strong class="momentum-name">${esc(code)} ${esc(fullName)}</strong>
      <span class="macdplus-tag macdplus-cap-tag">${esc(setupLabel)}</span>
      ${mktLabel?`<span class="macdplus-tag">${esc(mktLabel)}</span>`:''}
      ${dateStr?`<span class="macdplus-tag">${esc(dateStr)}</span>`:''}
      ${gateText?`<span class="macdplus-tag">${esc(gateText)}</span>`:''}
     </div>
     <button type="button" class="mini-btn macdplus-jump-btn" data-daytrade-stock="${esc(code)}">🔎 查個股詳情</button>
    </div>
    <div class="macdplus-metrics-grid">
     <div class="momentum-metric">
      <div class="k">最新收盤</div>
      <div class="v">${numFmt(closeVal)} ${pctStr?`<small class="${pctCls}">${esc(pctStr)}</small>`:''}</div>
      <div class="macdplus-sub">${esc(gapStr)}${rsiStr?`｜${esc(rsiStr)}`:''}</div>
     </div>
     <div class="momentum-metric">
      <div class="k">量能與 5 日量比</div>
      <div class="v">${esc(volRatio)}</div>
      <div class="macdplus-sub">5日均量 ${esc(avg5Lots)}${tvYi?`｜${esc(tvYi)}`:''}</div>
     </div>
     <div class="momentum-metric">
      <div class="k">🎯 明日觀察價</div>
      <div class="v">${esc(trigVal)}</div>
      <div class="macdplus-sub">🛡️ 防守 ${esc(supVal)}${esc(supLabel)}</div>
     </div>
     <div class="momentum-metric">
      <div class="k">🧱 近端上方壓力</div>
      <div class="v">${esc(resVal)}</div>
      <div class="macdplus-sub">空間 ${esc(spaceVal)}｜賺賠比 ${esc(rrVal)}</div>
     </div>
    </div>
    <div class="macdplus-score-pills">
     <span>趨勢：<strong>${numFmt(s.trend,0)}/20</strong></span>
     <span>位置：<strong>${numFmt(s.position,0)}/20</strong></span>
     <span>量價：<strong>${numFmt(s.volume,0)}/20</strong></span>
     <span>突破：<strong>${numFmt(s.breakout,0)}/20</strong></span>
     <span>金流：<strong>${numFmt(s.money,0)}/20</strong></span>
     ${Number(s.signalBonus)>0?`<span>訊號：<strong>+${numFmt(s.signalBonus,1)}</strong></span>`:''}
     ${Number(s.chipBonus)>0?`<span>籌碼：<strong>+${numFmt(s.chipBonus,1)}</strong></span>`:''}
     ${fakePen>0?`<span>風險扣分：<strong>-${fakePen}</strong></span>`:''}
    </div>
    <div class="macdplus-summary">${esc(actionLine)}</div>
   </article>
  `;
 }).join('');
 host.querySelectorAll('[data-daytrade-stock]').forEach(btn=>{
  btn.addEventListener('click',()=>jumpToStock(btn.dataset.daytradeStock));
 });
}
if(typeof root.renderDayTradeScanResultV1==='function'){const old=root.renderDayTradeScanResultV1;root.renderDayTradeScanResultV1=function(scan){const out=old(scan);renderDayTradeMacdCardsV92(scan);return out;};}
// 明確轉弱保護維持：三盤跌破＋跌到21日線下＋21日線下彎時，不列正式順位；Fib不單獨當淘汰理由。
function severeWaveWeak(c){const a=analyze(c);return !!(a?.ok&&a.threeBreakdown&&a.close<a.ma21&&a.maSlope?.ma21<0);}
if(typeof root.applyMomentumLifecycleFilterV53247==='function'){const old=root.applyMomentumLifecycleFilterV53247;root.applyMomentumLifecycleFilterV53247=function(scan){if(Array.isArray(scan?.candidates))for(const c of scan.candidates){const a=analyze(c);c.waveV49=a;if(severeWaveWeak(c)){c.formalLaunchEligible=false;c.warnings=[...(c.warnings||[]),'新版量價保護：三盤跌破＋跌破強弱分界線且分界線下彎，不列正式主升順位'];}}return old(scan);};}
if(typeof root.dayTradeFormalRankEligibleV53249==='function'){const old=root.dayTradeFormalRankEligibleV53249;root.dayTradeFormalRankEligibleV53249=function(c){return old(c)&&!severeWaveWeak(c);};}
// 排名只在原排序完全相同時才用新版狀態做次順位；Fib只是量尺位置的最後一層 tie-break，不改原分數與原硬性資格。
function waveRank(c){const a=analyze(c),g=W.grade(a);return (({S:0,A:1,B:2,WATCH:3,REJECT:9,DATA:8}[g.key]??5)*100)-(a?.score||0)+(a?.fibTieRank||0)*.01;}
if(typeof root.momentumLaunchCompareV37617==='function'){const old=root.momentumLaunchCompareV37617;root.momentumLaunchCompareV37617=function(a,b){const base=old(a,b);if(base!==0)return base;return waveRank(a)-waveRank(b);};}
if(typeof root.dayTradeCompareV1==='function'){const old=root.dayTradeCompareV1;root.dayTradeCompareV1=function(a,b){const base=old(a,b);if(base!==0)return base;return waveRank(a)-waveRank(b);};}
// 圖片使用獨立安全插卡：只放短句，不把長說明壓到K線。完整說明留在文字區。
function stageFromWave(a){
 const g=W.grade(a),f=a?.fib;
 const keyPrice=a?.ok?`🎯${Number(a.trigger).toFixed(2)}｜🛡️${Number(a.support).toFixed(2)}`:'';
 const fib=f?.ok?`📏${f.directionText} ${f.ratioText}・${f.zone.label}・${f.inRange&&f.band?f.band.label:(f.positionText||'已離開回撤區')}`:'📏波段量尺資料不足';
 const headline=[keyPrice,fib].filter(Boolean).join('｜');
 return {key:`WAVE_${g.key}`,label:`${g.key==='S'?'🟢':g.key==='A'?'🔵':g.key==='REJECT'?'🔴':'🟡'} ${g.label}｜${a?.phaseLabel||'待確認'}`,headline,plainText:headline,colorRole:g.key==='S'?'early':g.key==='A'?'main':g.key==='REJECT'?'late':'unknown'};
}
function insert(base,a,title){
 if(typeof root.insertStageCanvasCardV53245!=='function')return base;
 const stage=a?.ok?stageFromWave(a):{key:'WAVE_DATA',label:'⚪ 資料不足｜沿用原判讀',headline:'這一層不硬算價格三線、量能三線或回撤比例。',plainText:'這一層不硬算價格三線、量能三線或回撤比例。',colorRole:'unknown'};
 let insertY=Math.min(210,Math.max(110,Math.round(base.height*.055)));
 try{
  const audit=base?.dataset?.layoutAudit?JSON.parse(decodeURIComponent(base.dataset.layoutAudit)):null;
  const cards=Array.isArray(audit?.stageCards)?audit.stageCards:[];
  if(cards.length){
   const last=cards[cards.length-1];
   const stacked=Number(last?.insertY)+Number(last?.height);
   if(Number.isFinite(stacked))insertY=Math.max(insertY,Math.round(stacked));
  }
 }catch(_){/* keep fallback */}
 insertY=Math.max(0,Math.min(base.height-154,insertY));
 return root.insertStageCanvasCardV53245(base,stage,title,insertY,154);
}
for(const name of ['renderStockInfographicV46','renderStockProfessionalInfographicV51']){if(typeof root[name]==='function'){const old=root[name];root[name]=function(report){return insert(old(report),W.analyzeReport(report),'📚 量價波段＋回撤量尺');};}}
if(typeof root.renderMarketInfographicV3328==='function'){const old=root.renderMarketInfographicV3328;root.renderMarketInfographicV3328=function(data){return insert(old(data),W.analyzeReport(data),'📚 大盤量價＋回撤量尺');};}
root.SHITOU_WAVE_V48_ACCEPTANCE={model:W.MODEL,release:RELEASE,loaded:true,plainChinese:true,fibAsRuler:true,fibNotReversalPromise:true,strongFilterReplaced:true,existingHardGatesPreserved:true};
})(window);
