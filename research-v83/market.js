(function(){
'use strict';
const $=id=>document.getElementById(id),M=ShitouIndependentMarket,F=ShitouForecastPreview,n=v=>String(+v.toFixed(2)),records=new Map(),models=new Map();
if(!$('market-type')||!$('market-refresh'))return;
let state=null,reportSnapshot=null,backtest=null;
function element(tag,text,cls){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;}
function draw(a,forecast){const bars=a.input.bars,visible=bars.slice(-(ShitouElliottVisual.enabled()?120:40)),future=forecast?.daily||[],W=680,H=320,L=74,R=20,T=ShitouElliottVisual.enabled()?55:25,B=ShitouElliottVisual.enabled()?80:45,total=visible.length+Math.max(5,future.length),values=[...(ShitouElliottVisual.enabled()?visible.flatMap(b=>[b.low,b.high]):visible.map(b=>b.close)),...future.flatMap(b=>[b.low,b.high])],lo=Math.min(...values)*.995,hi=Math.max(...values)*1.005,x=i=>L+i*(W-L-R)/(total-1),y=v=>T+(hi-v)/(hi-lo)*(H-T-B),ma=k=>visible.map((_,i)=>{const end=bars.length-visible.length+i+1;return end>=k?bars.slice(end-k,end).reduce((s,b)=>s+b.close,0)/k:null;}),path=(values,start=0)=>{let pen=false;return values.map((v,i)=>{if(!Number.isFinite(v)){pen=false;return '';}const part=(pen?'L':'M')+x(i+start)+','+y(v);pen=true;return part;}).join(' ');};
 let svg=`<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="大盤指數歷史、均線與模型推演，單位為點">`;
 for(let i=0;i<5;i++){const v=lo+(hi-lo)*i/4;svg+=`<line x1="${L}" y1="${y(v)}" x2="${W-R}" y2="${y(v)}" stroke="#285369"/><text x="${L-8}" y="${y(v)+4}" text-anchor="end">${n(v)}</text>`;}
 for(const [values,color] of [[visible.map(b=>b.close),'#91d8ff'],[ma(5),'#edcc77'],[ma(20),'#c4adf5']])svg+=`<path d="${path(values)}" fill="none" stroke="${color}" stroke-width="2"/>`;
 const lastIndex=visible.length-1,cut=x(lastIndex);svg+=`<line x1="${cut}" y1="${T}" x2="${cut}" y2="${H-B}" stroke="#7799a9" stroke-dasharray="4 4"/>`;
 if(future.length){svg+=`<path d="M${cut},${y(visible.at(-1).close)} ${future.map((b,i)=>`L${x(lastIndex+1+i)},${y(b.median)}`).join(' ')}" fill="none" stroke="#79e4d1" stroke-width="2" stroke-dasharray="5 4"/>`;svg+=`<polygon points="${future.map((b,i)=>`${x(lastIndex+1+i)},${y(b.high)}`).concat([...future].reverse().map((b,i)=>`${x(lastIndex+future.length-i)},${y(b.low)}`)).join(' ')}" fill="#79e4d1" opacity=".15"/>`;}
 if(future.length===1){const b=future[0],xx=x(lastIndex+1);svg+=`<rect x="${xx-5}" y="${y(b.high)}" width="10" height="${Math.max(1,y(b.low)-y(b.high))}" fill="#79e4d1" opacity=".25"/><line x1="${xx}" y1="${y(b.high)}" x2="${xx}" y2="${y(b.low)}" stroke="#79e4d1"/><circle cx="${xx}" cy="${y(b.median)}" r="3" fill="#79e4d1"/>`;}
 if(ShitouElliottVisual.enabled()){const historical=!a.elliottWave?.primary&&!!a.elliottWave?.historicalCounts?.length,points=(a.elliottWave?.primary||a.elliottWave?.historicalCounts?.[0])?.points||[],at=new Map(visible.map((b,i)=>[b.date,i]));a.elliottSvgAudit=[];let previous=null;for(const [i,p] of points.entries()){if(!at.has(p.pivotDate)){previous=null;continue;}const px=x(at.get(p.pivotDate)),py=y(p.price),color=historical?'#afbdd0':i>=6?'#ffa34d':'#65bbff';if(previous)svg+=`<line x1="${previous.x}" y1="${previous.y}" x2="${px}" y2="${py}" stroke="${color}" stroke-width="3" ${p.confirmedAt?'':'stroke-dasharray="5 4"'}/>`;if(i){const text=(historical?'歷史':i>=6?'修正':'浪')+p.label+(p.confirmedAt?'':'待確認'),ly=p.type==='HIGH'?T-13:H-B+30;svg+=`<circle cx="${px}" cy="${py}" r="4" fill="${color}"/><text x="${Math.max(L+8,Math.min(W-R-35,px))}" y="${ly}" fill="${color}" font-size="13">${text}</text>`;a.elliottSvgAudit.push({historical,current:!historical&&i===points.length-1,label:p.label,date:p.pivotDate,price:p.price,x:px,y:py,confirmedAt:p.confirmedAt});}previous={x:px,y:py};}}
 svg+=`<text x="${L}" y="15">指數（點）</text><text x="${L}" y="${H-20}">${visible[0].date}</text><text x="${cut}" y="${H-20}" text-anchor="end">${a.date}</text><text x="${W-R}" y="${H-20}" text-anchor="end">未來</text><text x="${W/2}" y="${H-2}">交易日（日K）</text></svg>`;$('market-chart').innerHTML=svg;
}
function render(){const type=$('market-type').value,data=records.get(type),a=M.analyze(data);state=a;reportSnapshot=null;
 const engulfHost=$('market-engulf-range');if(engulfHost){engulfHost.replaceChildren();if(a.state==='AVAILABLE')engulfHost.append(ShitouEngulfRangeReport.mount(document,a));}
 $('market-levels').replaceChildren();$('market-observations').replaceChildren();const elliottHost=$('market-elliott');if(elliottHost){elliottHost.replaceChildren();if(ShitouElliottVisual.enabled())for(const line of ShitouElliottVisual.linesFor(a.elliottWave||ShitouElliottVisual.result(a)))elliottHost.append(element('p',line));}
 const evidenceHost=$('market-evidence');
 if(a.state!=='AVAILABLE'){$('market-source').textContent='尚未載入'+(type==='TAIEX'?'加權指數':'櫃買指數')+'行情；使用獨立指數資料來源。';$('market-verdict').textContent='等待指數資料';$('market-plain').textContent=a.reason;$('market-next').textContent='下一交易日模型推斷：尚無結果。';$('market-chart').replaceChildren(element('p','尚無指數歷史，暫不畫線。','muted'));$('market-scenarios').textContent='指數資料尚未齊全，暫不填關卡。';if(evidenceHost)evidenceHost.textContent='等待同一指數的完成日K與來源。';return;}
 const f=F.evaluate(a.input,models.get(type)),r=ShitouMarketRegimeV86.analyze(a.input,f);a.regimeAnalysis=r;const observations=ShitouReportObservations.fromMarket(a.input);a.reportObservations=observations;if(observations.state==='AVAILABLE'){for(const text of ['漲跌力道：'+observations.momentum.text,observations.divergence?.text,...observations.levels.map(x=>x.text),observations.action?'明天先看：'+observations.action:null].filter(Boolean))$('market-observations').append(element('p',text));}reportSnapshot={analysis:a,forecast:f,backtest,source:{name:data.name||type,source:data.dailySeriesMeta.source}};$('market-source').textContent=(a.illustration?'獨立合成指數示意，非真實行情｜':'指數歷史｜')+`${data.name||type}｜截止 ${a.date}｜來源：${data.dailySeriesMeta.source}`;
 $('market-verdict').textContent=r.combinedState+'｜急跌風險：'+r.crashRisk.label;$('market-plain').textContent=r.summary;
 const runLabel=f.executionVerified?'Kronos實跑收據已核對':'Kronos歷史輸出／執行收據未核驗';
 $('market-next').textContent=f.state==='UNAVAILABLE'?'Kronos模型不可用：'+f.reason:`【${runLabel}｜${f.dates[0]}】原始${f.label}，${f.openingLabel}；收盤中位數 ${n(f.closing.median)} 點（${((f.closing.median/a.close-1)*100).toFixed(2)}%）。多 ${+(f.bullish*100).toFixed(1)}%／空 ${+(f.bearish*100).toFixed(1)}%／平 ${+(f.flat*100).toFixed(1)}%；${f.sampleCount}條取樣占比不是實際勝率。`;
 for(const l of r.levels){const c=element('div',undefined,'price-item');c.append(element('span',l.role),element('strong',n(l.price)+' 點'),element('span',l.note));$('market-levels').append(c);}
 $('market-scenarios').replaceChildren();for(const s of r.scenarios)$('market-scenarios').append(element('p',s.title+'：'+s.trigger+' 失效：'+s.invalid));
 if(evidenceHost){evidenceHost.replaceChildren();for(const line of [...r.reasons,'模型方向是否清楚：'+(r.uncertainty.level==='HIGH'?'結果分散，或與目前走勢不一致，先保留判斷。':'結果較集中，仍要等價格確認。'),'資料完整度：'+(r.dataQuality.complete?'日K及交易日曆核對通過':'日曆／資料核驗仍有限制'),f.provenance?.inputQuality?.warning||'',f.provenance?.outputQuality?.warning||'',ShitouMarketSimpleReport.validationText(backtest),'模型範圍與近期波動估計，都還沒證實能準確涵蓋明日走勢。'])if(line)evidenceHost.append(element('p',line));}draw(a,f);

}
let pending=null,lastAttempt=0;
const dataBase=new URL('../',new URL('research-v83/market.js',location.href));
const LIVE_TAIEX_API='https://vip-6-market-api.liu060703.workers.dev/?market=TAIEX';
async function fetchLiveTaiexFallback(staticHistory){
 try{
  const live=await ShitouMarketFreshness.getJSON(LIVE_TAIEX_API,{attempts:2,timeout:18000});
  if(!live||live.index!=='TAIEX'||!Array.isArray(live.dailySeries)||live.dailySeries.length<60||!live.closeDate)return null;
  if(staticHistory?.closeDate&&live.closeDate<=staticHistory.closeDate)return null;
  const cal=staticHistory?.tradingCalendar?{...staticHistory.tradingCalendar,end:live.closeDate}:null;
  return {
   ...(staticHistory||{}),
   instrumentType:'TAIEX',
   symbol:'TAIEX',
   market:'TWSE_INDEX',
   name:live.name||staticHistory?.name||'臺灣加權股價指數',
   closeDate:live.closeDate,
   close:live.close,
   completed:true,
   dailySeries:live.dailySeries,
   dailySeriesMeta:{...(live.dailySeriesMeta||{}),source:(live.source||'TWSE Official')+'（Worker 即時補抓）'},
   tradingCalendar:cal||live.tradingCalendar||staticHistory?.tradingCalendar
  };
 }catch(_){return null;}
}
function load(){
 if(pending)return pending;
 lastAttempt=Date.now();$('market-refresh').disabled=true;$('market-error').textContent='正在核對最新大盤資料…';
 pending=(async()=>{
  records.clear();models.clear();backtest=null;
  const get=path=>ShitouMarketFreshness.getJSON(new URL(path,dataBase));
  try{
   const [historyResult,modelResult,comparison]=await Promise.allSettled([get('data/index/TAIEX.json'),get('data/kronos/TAIEX.json'),get('data/backtest/v86/comparison.json')]);
   let history=historyResult.status==='fulfilled'?historyResult.value:null;
   let timeliness=history?ShitouMarketFreshness.historyStatus(history):{stale:true,message:'靜態大盤檔未載入'};
   let usedLiveFallback=false;
   if(!history||timeliness.stale){
    const live=await fetchLiveTaiexFallback(history);
    if(live){history=live;timeliness=ShitouMarketFreshness.historyStatus(history);usedLiveFallback=true;}
   }
   if(!history)throw Error('大盤行情暫未載入，請重新載入；系統稍後會自動重試。');
   records.set('TAIEX',history);
   if(timeliness.stale)throw Error(timeliness.message+' 網頁會每5分鐘重新檢查。');
   if(comparison.status==='fulfilled'&&comparison.value.schema==='v86-comparison-v1'&&comparison.value.improvementEstablished===false)backtest=comparison.value;
   if(modelResult.status!=='fulfilled'){
    $('market-error').textContent=usedLiveFallback?`大盤行情已即時同步至 ${history.closeDate}（模型待盤後自動更新）。`:'模型資料暫未載入，請重新載入；系統稍後會自動重試。';
    return;
   }
   const f=modelResult.value,valid=ShitouMarketFreshness.check(f,history);
   if(!valid.ready){
    $('market-error').textContent=usedLiveFallback?`大盤行情已即時同步至 ${history.closeDate}；Kronos 模型（截至 ${f?.asOf||'—'}）等待盤後自動更新。`:valid.reason;
    return;
   }
   models.set('TAIEX',f);$('market-error').textContent='';
  }catch(e){$('market-error').textContent=e.message;}
  finally{render();$('market-refresh').disabled=false;pending=null;}
 })();return pending;
}
function refreshVisible(){if(document.visibilityState!=='hidden'&&Date.now()-lastAttempt>60000)load();}
$('market-refresh').onclick=load;window.addEventListener('focus',refreshVisible);document.addEventListener('visibilitychange',refreshVisible);
setInterval(()=>{if(document.visibilityState!=='hidden')load();},300000);
window.addEventListener('shitou-elliott-change',render);$('market-type').onchange=render;window.independentMarketState=()=>state;window.independentMarketReportSnapshot=()=>reportSnapshot;load();
})();

