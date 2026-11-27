'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const ROOT=path.resolve(__dirname,'..');
const Recovery=require('./taiex-source-recovery.cjs');
const json=Recovery.json;
const rwdHolidayUrl=year=>`https://www.twse.com.tw/rwd/zh/holidaySchedule/holidaySchedule?date=${year}0101&response=json`;
function date(value){const s=String(value).replace(/\D/g,'');if(s.length===7)return `${+s.slice(0,3)+1911}-${s.slice(3,5)}-${s.slice(5)}`;if(s.length===8)return `${s.slice(0,4)}-${s.slice(4,6)}-${s.slice(6)}`;throw Error('Invalid official date');}
function holidayRecords(payload){
 if(Array.isArray(payload))return payload;
 if(payload?.stat==='ok'&&Array.isArray(payload.data)){
  const fields=Array.isArray(payload.fields)?payload.fields:['日期','名稱','說明'];
  const di=Math.max(0,fields.indexOf('日期')),ni=fields.indexOf('名稱'),ei=fields.indexOf('說明');
  return payload.data.filter(r=>Array.isArray(r)&&r[di]).map(r=>({Date:r[di],Name:ni>=0?r[ni]:'',Description:ei>=0?r[ei]:''}));
 }
 return [];
}
function calendar(records,asOf,extras=[]){
 const list=holidayRecords(records);
 if(!Array.isArray(list)||list.length<10)throw Error('Official annual calendar unavailable');
 const year=asOf.slice(0,4),nextYear=String(+year+1),byYear=new Map();
 for(const r of list){const d=date(r.Date??r.date),y=d.slice(0,4);if(y!==year&&y!==nextYear)throw Error('Calendar year does not match source date');if(!byYear.has(y))byYear.set(y,[]);byYear.get(y).push({...r,_iso:d});}
 if((byYear.get(year)?.length||0)<10)throw Error('Calendar year does not match source date');
 const coveredYears=[year];if((byYear.get(nextYear)?.length||0)>=10)coveredYears.push(nextYear);
 const closed=new Set(),special=new Set();
 for(const y of coveredYears){
  for(const r of byYear.get(y)){const d=r._iso,text=[r.Name,r.Description,r.name,r.description].join(' ');if(/開始交易|恢復交易|補行交易/.test(text))special.add(d);else closed.add(d);}
  for(const r of extras)if(String(r.date).startsWith(y))closed.add(date(r.date));
 }
 const all=[];
 for(const y of coveredYears){
  for(let t=new Date(y+'-01-01T00:00:00Z');t.getUTCFullYear()===+y;t.setUTCDate(t.getUTCDate()+1)){
   const d=t.toISOString().slice(0,10);
   if(!closed.has(d)&&(![0,6].includes(t.getUTCDay())||special.has(d)))all.push(d);
  }
 }
 const next=all.filter(d=>d>asOf).slice(0,5);
 if(!next.length)throw Error('No verified future session in annual schedule');
 return {verified:true,source:coveredYears.length>1?rwdHolidayUrl(year)+' + '+rwdHolidayUrl(nextYear):rwdHolidayUrl(year),coverageYear:coveredYears.length>1?coveredYears.join('-'):year,dates:all,generatedAt:new Date().toISOString(),futureSessionPolicy:'依目前公告交易日；臨時休市可能變更',sourceSha256:crypto.createHash('sha256').update(JSON.stringify(list)).digest('hex')};
}
function indexSource(raw,cal){const b=raw.dailySeries;if(raw.index!=='TAIEX'||raw.type!=='MARKET_INDEX'||!Array.isArray(b)||b.length<63||raw.dailySeriesMeta?.onlyCompletedBars!==true||b.at(-1)?.date!==raw.closeDate||raw.close!==b.at(-1).close)throw Error('TAIEX identity, history or completed day mismatch');if(!b.every((z,i)=>cal.dates.includes(z.date)&&(!i||z.date>b[i-1].date)&&['open','high','low','close'].every(k=>Number.isFinite(z[k])&&z[k]>0)&&z.high>=Math.max(z.open,z.close)&&z.low<=Math.min(z.open,z.close)))throw Error('Invalid official index bars');return {instrumentType:'TAIEX',symbol:'TAIEX',market:'TWSE_INDEX',name:'臺灣加權股價指數',closeDate:raw.closeDate,close:raw.close,completed:true,dailySeries:b,dailySeriesMeta:{...raw.dailySeriesMeta,source:raw.source},volumeUnit:'shares',priceAdjustment:{verified:true,basis:'OFFICIAL_INDEX_LEVEL',corporateActionsVerified:null},tradingCalendar:cal,sourceReceipt:{url:raw.officialSourceRecovery?.priceSource||Recovery.WORKER,officialRecovery:raw.officialSourceRecovery||null,retrievedAt:new Date().toISOString(),sha256:crypto.createHash('sha256').update(JSON.stringify(raw)).digest('hex')}};}
async function fetchOfficialHolidaySchedule(year){
 const cur=holidayRecords(await json(rwdHolidayUrl(year)));
 let next=[];
 try{next=holidayRecords(await json(rwdHolidayUrl(String(+year+1))));}catch{}
 return next.length>=10?[...cur,...next]:cur;
}
async function main(){let raw,records;const capture=process.argv.indexOf('--capture');if(capture>=0){const r=JSON.parse(fs.readFileSync(process.argv[capture+1],'utf8').replace(/^\uFEFF/,''));raw=r.market;records=r.calendar;}else{const expected=JSON.parse(fs.readFileSync(path.join(ROOT,'data/market/latest.json'))).tradeDateIso;[raw,records]=await Promise.all([Recovery.load({expected}),fetchOfficialHolidaySchedule(expected.slice(0,4))]);}const cal=calendar(records,raw.closeDate,JSON.parse(fs.readFileSync(path.join(ROOT,'config/verified-market-closures.json'))));const realized=JSON.parse(fs.readFileSync(path.join(ROOT,'data/market/research-calendar.json'),'utf8'));if(realized.verified!==true||realized.end!==raw.closeDate||!realized.sourceSnapshotHash)throw Error('Actual-session calendar has not caught up with index source');cal.dates=[...realized.dates,...cal.dates.filter(d=>d>raw.closeDate)];cal.historicalSource=realized.source;cal.historicalSnapshotHash=realized.sourceSnapshotHash;const index=indexSource(raw,cal),check=require('../structure-context-v1.js').confirmationInput(index);if(!check.ok||!check.volumeUsable)throw Error('大盤來源未通過日K、股數與交易日核對：'+(check.reason||'成交股數不可用'));const existingPath=path.join(ROOT,'data/index/TAIEX.json'),existing=fs.existsSync(existingPath)?JSON.parse(fs.readFileSync(existingPath,'utf8')):null;if(existing?.closeDate>index.closeDate)throw Error('拒絕以較舊大盤覆蓋已核驗資料');for(const [file,value] of [['data/index/TAIEX.json',index],['data/kronos/calendar.json',cal]]){if(file==='data/index/TAIEX.json'&&existing?.closeDate===index.closeDate&&existing.sourceReceipt?.officialChecks?.length)continue;const f=path.join(ROOT,file);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(value,null,2));}console.log(JSON.stringify({indexDate:index.closeDate,indexBars:index.dailySeries.length,nextSessions:cal.dates.filter(d=>d>index.closeDate).slice(0,5),futureSessionCount:cal.dates.filter(d=>d>index.closeDate).length}));}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});module.exports={calendar,indexSource,holidayRecords,rwdHolidayUrl};
