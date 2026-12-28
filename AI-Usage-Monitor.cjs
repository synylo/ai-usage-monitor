// AI Usage Monitor v1.0.0 - local, read-only dashboard. supported Node.js LTS; no project dependencies.
'use strict';
const http = require('node:http');
const os = require('node:os');
const crypto = require('node:crypto');
const {spawn, execFile} = require('node:child_process');
const readline = require('node:readline');
const fs = require('node:fs');
const path = require('node:path');
const LAN = process.argv.includes('--lan');
const portArg = process.argv.find(x => x.startsWith('--port='));
const PORT = portArg ? Number(portArg.split('=')[1]) : 8765;
if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535) throw Error('Invalid port');
const REFRESH_MS = 300000;
const HISTORY = path.join(os.homedir(), '.ai-usage-monitor');
fs.mkdirSync(HISTORY,{recursive:true,mode:0o700});
const KEY_FILE = path.join(HISTORY,'access-key');
function persistentKey(){
  try { fs.writeFileSync(KEY_FILE,crypto.randomBytes(18).toString('hex'),{flag:'wx',mode:0o600}); }
  catch(e){if(e.code!=='EEXIST')throw e;}
  const key=fs.readFileSync(KEY_FILE,'utf8').trim();
  if(!/^[a-f0-9]{36}$/.test(key))throw Error('Invalid saved dashboard access key');
  return key;
}
const KEY = persistentKey();
const BASE = '/' + KEY + '/';
// Usage stays in memory only. Never load a previous account's cached snapshot.
const legacyCache = path.join(HISTORY, 'usage.json');
try { fs.unlinkSync(legacyCache); } catch(e) {
  if(e.code!=='ENOENT')console.warn('Legacy usage cache could not be removed.');
}
const num = x => typeof x === 'number' && Number.isFinite(x) ? x : null;
const record = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const count = x => Number.isSafeInteger(x) && x >= 0 ? x : null;
function safeDate(x){
  if(typeof x !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x))return false;
  const d=new Date(x+'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0,10)===x;
}
function normalizeLimits(r) {
  const byId=record(r?.rateLimitsByLimitId)?r.rateLimitsByLimitId:{};
  const explicit=[byId.codex,...Object.values(byId).filter(x=>x?.limitId==='codex')]
    .find(x=>record(x)&&(x.limitId==null||x.limitId==='codex'));
  const legacy=record(r?.rateLimits)&&(r.rateLimits.limitId==null||r.rateLimits.limitId==='codex')?r.rateLimits:null;
  const now=Date.now()/1000;
  const windows=new Map();
  for(const main of [explicit,legacy]){
    for(const w of [main?.primary,main?.secondary]){
      if(!record(w)||![300,10080].includes(w.windowDurationMins))continue;
      const used=num(w.usedPercent),reset=num(w.resetsAt);
      // Bound the window to prevent malformed values driving unbounded UI work.
      if(used===null||used<0||used>100||!Number.isSafeInteger(reset)||reset<=0||reset>now+w.windowDurationMins*60+600)continue;
      const previous=windows.get(w.windowDurationMins);
      // Prefer a fresh explicit Codex window; use the compatible legacy window
      // only if the explicit window is missing or expired. Never use another product.
      if(!previous||(previous.reset<=now&&reset>now)){
        windows.set(w.windowDurationMins,{minutes:w.windowDurationMins,used,reset});
      }
    }
  }
  return [...windows.values()];
}
function normalizeUsage(r) {
  const seen = new Map();
  for (const d of Array.isArray(r?.dailyUsageBuckets)?r.dailyUsageBuckets:[]) {
    if (record(d)&&safeDate(d.startDate)&&count(d.tokens)!==null) seen.set(d.startDate,d.tokens);
  }
  return {lifetime:count(r?.summary?.lifetimeTokens), peak:count(r?.summary?.peakDailyTokens),
    days:[...seen].map(([date,tokens])=>({date,tokens})).sort((a,b)=>a.date.localeCompare(b.date))};
}
let snapshot = null, busy = false, status = 'loading', lastError = null, active = null, closing = false;
function rpcClient() {
  const win = process.platform === 'win32';
  // Resolve the official npm entry point from PATH, then launch it without a shell.
  // Avoid Windows' implicit current-directory executable search.
  const dirs=(process.env.PATH || process.env.Path || '').split(path.delimiter)
    .map(x=>x.replace(/^"|"$/g,'')).filter(x=>path.isAbsolute(x));
  let executable, args=['app-server','--listen','stdio://'];
  for(const dir of dirs){
    if(win){
      const entry=path.join(dir,'node_modules','@openai','codex','bin','codex.js');
      const native=path.join(dir,'codex.exe');
      if(fs.existsSync(entry)){executable=process.execPath;args.unshift(entry);break;}
      if(fs.existsSync(native)){executable=native;break;}
    }else{
      const candidate=path.join(dir,'codex');
      try{fs.accessSync(candidate,fs.constants.X_OK);executable=candidate;break;}catch{}
    }
  }
  if(!executable)throw Error('Codex CLI not found on PATH. Install the official CLI first.');
  const child=spawn(executable,args,{windowsHide:true,stdio:['pipe','pipe','pipe'],cwd:HISTORY});
  active = child;
  let sequence = 0, closed = false;
  const pending = new Map();
  const rl = readline.createInterface({input:child.stdout,crlfDelay:Infinity});
  const fail = reason => {
    for (const {reject,timer} of pending.values()) {clearTimeout(timer);reject(Error(reason));}
    pending.clear();
  };
  // Drain stderr but do not store raw logs, user identifiers, or credentials.
  child.stderr.resume();
  child.on('error',()=>fail('Codex CLI could not be started.'));
  child.on('exit',()=>fail('Codex app-server closed.'));
  child.stdin.on('error',()=>fail('Codex input closed.'));
  rl.on('line',line=>{
    let m;try {m=JSON.parse(line);}catch{return;}
    if (!record(m) || !Object.hasOwn(m,'id') || m.method || !pending.has(m.id)) return;
    const item=pending.get(m.id);pending.delete(m.id);clearTimeout(item.timer);
    if(m.error) item.reject(Error(item.method+' returned RPC error'+(Number.isSafeInteger(m.error.code)?' '+m.error.code:'')));
    else if(!Object.hasOwn(m,'result') || m.result == null) item.reject(Error(item.method+' returned no data.'));
    else item.resolve(m.result);
  });
  const notify = (method,params) => child.stdin.write(JSON.stringify({method,params})+'\n');
  function request(method,params) {
    return new Promise((resolve,reject)=>{
      if(closed || child.exitCode!==null){reject(Error('Codex process closed.'));return;}
      const id=++sequence;
      const timer=setTimeout(()=>{pending.delete(id);reject(Error(method+' timed out.'));},35000);
      pending.set(id,{resolve,reject,timer,method});
      child.stdin.write(JSON.stringify({id,method,...(params===undefined?{}:{params})})+'\n');
    });
  }
  function close(){
    if(closed)return;closed=true;fail('Codex client closed.');rl.close();child.stdin.end();
    setTimeout(()=>{
      if(child.exitCode===null && child.pid){
        if(win) execFile(path.join(process.env.SystemRoot||'C:\\Windows','System32','taskkill.exe'),['/PID',String(child.pid),'/T','/F'],{windowsHide:true},()=>{});
        else child.kill();
      }
    },2500).unref();
    if(active===child)active=null;
  }
  return {request,notify,close};
}
async function refresh(){
  if(busy || closing)return;
  // Hide previous data before revalidating the current account. No account IDs or
  // authentication material are stored; failed reads cannot resurrect old data.
  busy=true;status='loading';snapshot=null;lastError=null;
  let client;
  try {
    client=rpcClient();
    await client.request('initialize',{clientInfo:{name:'ai_usage_monitor',version:'1.0.0'}});
    client.notify('initialized',{});
    const acct=await client.request('account/read',{refreshToken:false});
    if(acct?.account?.type!=='chatgpt'){
      status='error';lastError='Sign in with ChatGPT using codex login (codex.cmd login on Windows).';
      return;
    }
    const [limits,usage]=await Promise.allSettled([client.request('account/rateLimits/read'),client.request('account/usage/read')]);
    const next={version:1,limits:[],usage:{days:[],lifetime:null,peak:null},limitsAt:null,usageAt:null};
    if(limits.status==='fulfilled'){
      next.limits=normalizeLimits(limits.value);
      if(next.limits.length)next.limitsAt=Date.now();
    }
    if(usage.status==='fulfilled'){
      next.usage=normalizeUsage(usage.value);
      if(next.usage.days.length||next.usage.lifetime!==null||next.usage.peak!==null)next.usageAt=Date.now();
    }
    if(next.limitsAt===null&&next.usageAt===null){
      status='error';lastError='No supported usage data returned by Codex.';return;
    }
    snapshot=next;
    const complete=next.limits.length===2&&next.usageAt!==null&&next.usage.days.length>0&&next.usage.lifetime!==null&&next.usage.peak!==null;
    status=complete?'ok':'partial';
    lastError=complete?null:'Some supported usage data is unavailable.';
    console.log('Updated: '+new Date().toLocaleString()+' | '+status);
  } catch(e) {
    snapshot=null;status='error';lastError='Could not refresh Codex usage. Check CLI installation and ChatGPT login.';
    console.warn('Update failed: '+lastError);
  } finally{client?.close();busy=false;}
}

const HTML = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer"><title>AI Usage Monitor</title>
<style>
:root{color-scheme:light;--bg:#f3f5f7;--panel:rgba(255,255,255,.77);--line:rgba(89,99,115,.16);--muted:#636b76;--fg:#222730;--lime:#26774f;--blue:#5a8bc9;--warn:#a66b14;--red:#c24148;--rail:#e2e7ed;--shadow:0 8px 28px rgba(36,46,63,.045)}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(ellipse at 11% 0%,rgba(212,225,236,.58),transparent 47%),radial-gradient(ellipse at 93% 20%,rgba(235,226,245,.38),transparent 48%),var(--bg);background-attachment:fixed;color:var(--fg);font:15px system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1320px;margin:auto;padding:clamp(16px,3vw,38px)}
header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:24px}h1{font-size:clamp(23px,3vw,33px);letter-spacing:-.045em;margin:0;line-height:1.2;font-weight:650}h2{font-size:17px;margin:0;font-weight:600;letter-spacing:-.015em}.header-right{display:flex;gap:10px;align-items:center;flex-wrap:wrap;justify-content:flex-end}.status{color:var(--muted);font-size:12px;text-align:right}.status.bad{color:var(--warn)}
button,select,input{background:rgba(255,255,255,.72);color:var(--fg);border:1px solid var(--line);border-radius:9px;padding:8px 11px;font:inherit;font-size:12px;outline-offset:2px}button{cursor:pointer}button:hover,select:hover{border-color:#a7b4c3}#lang{font-weight:600;cursor:pointer}
.limits,.stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin-bottom:14px}
.panel,details{background:var(--panel);border:1px solid var(--line);border-radius:17px;box-shadow:var(--shadow);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px)}.panel{padding:clamp(16px,2.2vw,26px);min-width:0}
.cap{display:flex;align-items:center;justify-content:space-between;gap:10px}.big{font-size:clamp(48px,6vw,76px);font-weight:650;line-height:1.05;letter-spacing:-.06em;font-variant-numeric:tabular-nums;color:var(--lime);margin:11px 0 5px}.big.warn{color:var(--warn)}.big.red{color:var(--red)}
.timeline{margin-top:22px}.lane-label{display:flex;justify-content:space-between;align-items:baseline;gap:8px;font-size:13px;margin:0 0 7px}.lane-label strong{font-size:14px;text-align:right;font-variant-numeric:tabular-nums;font-weight:600}.lane-label span{color:var(--muted)}
.rail{position:relative;height:12px;background:var(--rail);border-radius:5px;overflow:hidden;display:flex;align-items:stretch}.rail+.lane-label{margin-top:16px}.fill{position:absolute;inset:0 auto 0 0;width:0;border-radius:4px;background:var(--blue)}.fill.budget{background:#70ac8c}.fill.warn{background:#e3b363}.fill.red{background:#d76e75}.mark{height:100%;position:absolute;width:1px;background:#ffffff8a;z-index:2;top:0}.reset-pin{height:100%;position:absolute;width:2px;background:#58616e;top:0;z-index:3}
.axis{position:relative;height:23px;margin-top:7px;color:var(--muted);font-size:11px;font-variant-numeric:tabular-nums}.tick{position:absolute;top:0;transform:translateX(-50%);white-space:nowrap}.tick.first{transform:none}.tick.last{transform:translateX(-100%)}.reset-date{font-size:12px;color:var(--muted);margin-top:2px}
.allocation{height:28px}.allocation-segment{position:absolute;top:0;height:100%;border-right:1px solid #fff9;background:#d3e0ed;color:#2e4965;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:620;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden}.allocation-segment:last-child{border-right:0}
.section-title{font-size:19px;margin:26px 0 12px;font-weight:620}.stat{font-size:clamp(25px,3vw,38px);font-weight:650;letter-spacing:-.045em;font-variant-numeric:tabular-nums;margin:8px 0 3px}.cost{font-size:18px;font-weight:550;color:#426e9e;font-variant-numeric:tabular-nums}.stat-label{color:var(--muted);font-size:13px}
details{border-radius:13px;margin-bottom:10px}summary{padding:15px 18px;cursor:pointer;font-weight:570;font-size:14px;list-style:none;display:flex;align-items:center;justify-content:space-between;gap:12px}summary::-webkit-details-marker{display:none}summary::after{content:'+';font-size:20px;color:var(--muted);line-height:1}details[open]>summary::after{content:'−'}details[open]>summary{border-bottom:1px solid var(--line)}.details-body{padding:18px}.detailstats{display:grid;grid-template-columns:1fr 1fr;gap:16px}.detailstats>div{border-bottom:1px solid var(--line);padding-bottom:14px}.rate-controls{display:flex;align-items:center;flex-wrap:wrap;gap:9px;margin-top:15px}.rate-controls input{width:92px}.controls{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:12px}.controls label{color:var(--muted);font-size:12px}.table-wrap,.chart-wrap{overflow-x:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums;font-size:14px}th,td{text-align:right;padding:9px 6px;border-bottom:1px solid var(--line);white-space:nowrap}th:first-child,td:first-child{text-align:left}th{color:var(--muted);font-weight:500}td:last-child{color:#426e9e}tr.missing td{color:var(--muted)}
.chart{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(43px,1fr);gap:8px;min-width:max-content;min-height:212px;padding-bottom:5px}.col{display:grid;grid-template-rows:24px 160px 25px;min-width:43px;align-items:end;text-align:center}.value{font-size:11px;color:var(--muted);font-variant-numeric:tabular-nums;white-space:nowrap}.bararea{height:160px;display:flex;align-items:flex-end;justify-content:center;border-bottom:1px solid #b3bfca}.stick{width:65%;max-width:50px;background:var(--blue);border-radius:4px 4px 0 0;min-height:2px}.stick.missing{height:3px!important;background:#bac4cd}.date{color:var(--muted);font-size:11px;align-self:center;white-space:nowrap}.foot{color:var(--muted);font-size:12px;line-height:1.5;margin:10px 0 0}.quota-alert{margin:0 0 14px;padding:12px 17px;border:1px solid #dfb2b3;background:#fdf0ef;border-radius:10px;color:#9b343c;line-height:1.5;font-size:14px}[hidden]{display:none!important}
@media(max-width:780px){header{align-items:flex-start}.header-right{gap:7px}.limits{grid-template-columns:1fr}.big{font-size:57px}.status{font-size:12px}.stats{gap:10px}.panel{padding:18px}.lane-label strong{font-size:14px}.timeline{margin-top:18px}}
@media(max-width:410px){main{padding:12px}header{flex-wrap:wrap;align-items:center}.header-right{justify-content:flex-start}.stat{font-size:22px}.cost{font-size:16px}.panel{padding:14px}.stat-label{font-size:12px}.details-body{padding:12px}.tick{font-size:10px}.lane-label{font-size:12px}.allocation-segment{font-size:10px}}
</style></head><body><main>
<header><h1 data-i="app">AI Usage Monitor</h1><div class="header-right"><div class="status" id="status">Loading…</div><select id="lang" aria-label="Language"><option value="en">EN</option><option value="uk">UA</option></select><button id="enableAlerts" hidden data-i="enableAlerts">Enable notifications</button><button id="full" aria-label="Full screen" data-aria="full" data-i="full">Full screen</button></div></header>
<div id="quotaAlert" class="quota-alert" role="alert" hidden></div>
<section class="limits">
<div class="panel"><div class="cap"><h2 data-i="limit5">5-hour limit</h2></div><div class="big" id="left5">—</div>
<div class="timeline"><div class="lane-label"><span data-i="untilReset">Time until reset</span><strong id="time5">—</strong></div><div class="rail" id="railT5"><div class="fill" id="timeBar5"></div></div><div class="lane-label"><span data-i="estimated">Estimated time left ≈</span><strong id="budget5">—</strong></div><div class="rail" id="railB5"><div class="fill budget" id="budgetBar5"></div></div><div class="lane-label"><span data-i="allocation">Budget until reset</span><strong id="allocationLabel5">—</strong></div><div class="rail allocation" id="allocation5" aria-label="Even allocation of remaining quota" data-aria="allocationAria"></div><div class="axis" id="axis5"></div><div class="reset-date" id="reset5">Reset: —</div></div></div>
<div class="panel"><div class="cap"><h2 data-i="limit7">Weekly limit</h2></div><div class="big" id="left7">—</div>
<div class="timeline"><div class="lane-label"><span data-i="untilReset">Time until reset</span><strong id="time7">—</strong></div><div class="rail" id="railT7"><div class="fill" id="timeBar7"></div></div><div class="lane-label"><span data-i="estimated">Estimated time left ≈</span><strong id="budget7">—</strong></div><div class="rail" id="railB7"><div class="fill budget" id="budgetBar7"></div></div><div class="lane-label"><span data-i="allocation">Budget until reset</span><strong id="allocationLabel7">—</strong></div><div class="rail allocation" id="allocation7" aria-label="Even allocation of remaining quota" data-aria="allocationAria"></div><div class="axis" id="axis7"></div><div class="reset-date" id="reset7">Reset: —</div></div></div>
</section>
<h2 class="section-title" data-i="tokenUsage">Token Usage</h2><section class="stats">
<div class="panel"><div class="stat-label" data-i="today">Today</div><div class="stat" id="today">—</div><div class="cost" id="todayCost">—</div></div>
<div class="panel"><div class="stat-label" data-i="week">Last 7 days</div><div class="stat" id="week">—</div><div class="cost" id="weekCost">—</div><p id="weekNote" class="foot" hidden></p></div></section>

<details id="extra"><summary data-i="extra">Additional statistics & cost</summary><div class="details-body"><div class="detailstats">
<div><div class="stat-label" data-i="peak">Daily record</div><div class="stat" id="peak">—</div><div class="cost" id="peakCost">—</div></div>
<div><div class="stat-label" data-i="total">Total reported by OpenAI</div><div class="stat" id="total">—</div><div class="cost" id="totalCost">—</div></div>
</div><div class="rate-controls"><label for="rate" data-i="rate">Reference rate ($ per 1M tokens)</label><input type="number" id="rate" min="0" max="10000" step="0.01" value="2" inputmode="decimal"><button id="resetRate" data-i="resetRate">Reset to $2</button></div></div></details>
<details id="history"><summary data-i="history">Usage history</summary><div class="details-body"><div class="controls"><label for="range" data-i="period">Period</label><select id="range"><option value="7" data-i="days7">7 days</option><option value="14" data-i="days14">14 days</option><option value="30" selected data-i="days30">30 days</option><option value="all" data-i="all">All available days</option></select><label for="view" data-i="view">View</label><select id="view"><option value="table" selected data-i="table">Table</option><option value="graph" data-i="graph">Chart</option></select></div><div class="table-wrap" id="tableWrap"><table><thead><tr><th data-i="date">Date</th><th data-i="tokens">Tokens</th><th data-i="equiv">Est. value ($)</th></tr></thead><tbody id="rows"></tbody></table></div><div class="chart-wrap" id="chartWrap" hidden><div class="chart" id="chart"></div></div><p class="foot" data-i="historyNote">Missing records do not mean zero usage. Today’s data may be incomplete.</p></div></details>

</main><script>
const el=id=>document.getElementById(id);let data=null;
const UK={app:'Монітор використання ШІ',tokenUsage:'Використання токенів',limit5:'5-годинний ліміт',limit7:'Тижневий ліміт',untilReset:'До скидання',estimated:'Запасу вистачить на ≈',allocation:'Бюджет до скидання',today:'Сьогодні',week:'За останні 7 днів',extra:'Додаткова статистика та вартість',peak:'Рекорд за день',total:'Усього за даними OpenAI',rate:'Умовний тариф ($ за 1 млн токенів)',history:'Історія використання',period:'Період',view:'Вигляд',days7:'7 днів',days14:'14 днів',days30:'30 днів',all:'Усі доступні дні',table:'Таблиця',graph:'Графік',date:'Дата',tokens:'Токени',equiv:'Орієнтовна вартість ($)',historyNote:'Відсутність запису не означає нульове використання. Дані за сьогодні можуть бути неповними.',enableAlerts:'Увімкнути сповіщення',full:'На весь екран',resetRate:'Скинути до $2',allocationAria:'Рівномірний розподіл залишку ліміту'};
let lang='en';try{if(localStorage.getItem('usage-language')==='uk')lang='uk'}catch{}
const tr=(en,uk)=>lang==='uk'?uk:en;
const locale=()=>tr('en-US','uk-UA');
const staticText=[];
function applyLanguage(){
 document.documentElement.lang=lang;document.title=tr('AI Usage Monitor',UK.app);el('lang').value=lang;el('lang').setAttribute('aria-label',tr('Language','Мова'));
 if(!staticText.length){for(const e of document.querySelectorAll('[data-i]'))staticText.push({e,key:e.dataset.i,en:e.textContent});}
 for(const {e,key,en} of staticText)e.textContent=lang==='uk'?(UK[key]||en):en;
 for(const e of document.querySelectorAll('[data-aria]'))e.setAttribute('aria-label',lang==='uk'?UK[e.dataset.aria]:(e.dataset.aria==='full'?'Full screen':'Even allocation of remaining quota'));
 if(!data)el('status').textContent=tr('Loading…','Завантаження…');
 if(data)render();else{renderWindow(300,'5');renderWindow(10080,'7');renderStats();}
}

const fmt={format:x=>new Intl.NumberFormat(locale(),{notation:'compact',maximumFractionDigits:2}).format(x)},exact={format:x=>new Intl.NumberFormat(locale()).format(x)}, money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:2});
const n=x=>typeof x==='number'&&Number.isFinite(x), clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const dateKey=d=>d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
const dateLabel=d=>lang==='uk'?d.slice(8,10)+'.'+d.slice(5,7)+'.'+d.slice(0,4):d;
function dates(count){const date=new Date();date.setHours(12,0,0,0);const out=[];for(let i=count-1;i>=0;i--){const d=new Date(date);d.setDate(d.getDate()-i);out.push(dateKey(d));}return out}
function duration(s){if(!n(s))return '—';if(s<=0)return tr('0 min','0 хв');if(s<60)return tr('< 1 min','< 1 хв');const q=Math.floor(s/60),d=Math.floor(q/1440),h=Math.floor(q%1440/60),m=q%60;if(d>0)return d+tr('d',' д')+(h?' '+h+tr('h',' год'):'');if(h>0)return h+tr('h',' год')+(m?' '+m+tr('m',' хв'):'');return m+tr('m',' хв')}
function dateTime(t){return new Date(t).toLocaleString(locale(),{hour:'2-digit',minute:'2-digit',hour12:false,day:'2-digit',month:'short',year:'numeric'})}
function stampTime(t){const d=new Date(t);return d.toLocaleTimeString(locale(),{hour:'2-digit',minute:'2-digit',hour12:false})+', '+d.toLocaleDateString(locale(),{day:'2-digit',month:'short',year:'numeric'})}
let rate=2;try{const v=localStorage.getItem('usage-rate-v2');if(v!==null&&n(Number(v))&&Number(v)>=0&&Number(v)<=10000)rate=Number(v)}catch{}el('rate').value=String(rate);
function price(x){return n(x)?'≈ '+money.format(x*rate/1e6):'—'}
function setRate(){const v=el('rate').value.trim();if(v===''||!n(Number(v))||Number(v)<0||Number(v)>10000){el('rate').value=String(rate);return}rate=Number(v);el('rate').value=String(rate);try{localStorage.setItem('usage-rate-v2',String(rate))}catch{}renderStats();if(el('history').open)renderHistory()}
function forecast(w,at,now){
 const reset=n(w?.reset)?w.reset:null,used=n(w?.used)?clamp(w.used,0,100):null,window=n(w?.minutes)?w.minutes*60:null;
 if(reset===null||used===null||window===null||!n(at)||reset<=now||now-at/1000>900)return {seconds:null,reason:tr('Not enough data for projection','Недостатньо даних для прогнозу')};
 const elapsed=at/1000-(reset-window);
 if(elapsed<Math.min(window/40,300)||elapsed>window+60)return {seconds:null,reason:tr('Too early for a projection','Зарано для прогнозу')};
 if(used===0)return {seconds:Math.max(0,reset-now),reason:tr('No usage recorded in this window; sufficient at this pace','У цьому періоді використання ще не зафіксовано; за цього темпу запасу вистачить')};
 return {seconds:Math.max(0,(100-used)/used*elapsed-Math.max(0,now-at/1000)),reason:''};
}
function stepFor(rem,minutes){if(minutes===10080&&rem>=86400)return 86400;if(rem>3600)return rem>21600?21600:3600;if(rem>1800)return 900;if(rem>300)return 300;return 60}
function tickLabel(s){if(s===0)return tr('Now','Зараз');if(s%86400===0)return '+'+s/86400+tr('d',' д');if(s%3600===0)return '+'+s/3600+tr('h',' год');return '+'+Math.round(s/60)+tr('m',' хв')}
const percentFormat={format:x=>new Intl.NumberFormat(locale(),{maximumFractionDigits:2}).format(x)};
function percent(v){return percentFormat.format(v)+'%'}
function allocationPlan(left,remaining,step){
 if(!n(left)||!n(remaining)||remaining<=0||!n(step)||step<=0)return [];
 const parts=[];
 for(let start=0;start<remaining;start+=step){
   const seconds=Math.min(step,remaining-start);
   parts.push({start,seconds,share:left*seconds/remaining});
 }
 return parts;
}
function drawScale(id,remaining,estimate,minutes,level,left){
 const t=el('railT'+id),b=el('railB'+id),axis=el('axis'+id);t.querySelectorAll('.mark,.reset-pin').forEach(x=>x.remove());b.querySelectorAll('.mark,.reset-pin').forEach(x=>x.remove());axis.replaceChildren();const allocation=el('allocation'+id);allocation.replaceChildren();el('allocationLabel'+id).textContent='—';
 const valid=n(remaining)&&remaining>0;
 const step=valid?stepFor(remaining,minutes):1, domain=valid?Math.max(step,Math.ceil(remaining/step)*step):1;
 const pct=x=>100*clamp(x/domain,0,1)+'%';
 el('timeBar'+id).style.width=valid?pct(remaining):'0%';el('budgetBar'+id).style.width=valid&&n(estimate)?pct(Math.min(estimate,remaining)):'0%';el('budgetBar'+id).className='fill budget '+level;
 if(!valid)return;
 if(n(left)){
   const unit=minutes===10080?86400:3600;
   el('allocationLabel'+id).textContent='≈ '+percent(left*Math.min(unit,remaining)/remaining)+(remaining>=unit?(unit===86400?tr(' / day',' / добу'):tr(' / hour',' / год')):tr(' until reset',' до скидання'));
   for(const part of allocationPlan(left,remaining,step)){
     const seg=document.createElement('div');seg.className='allocation-segment';seg.style.left=pct(part.start);seg.style.width=pct(part.seconds);
     seg.title=duration(part.seconds)+': '+percent(part.share)+tr(' of total quota',' від повного ліміту');seg.textContent=part.seconds/domain>=0.075?percent(part.share):'';allocation.append(seg);
   }
 }
 for(let i=0;i<=Math.round(domain/step);i++){const pos=i*step/domain*100;const lab=document.createElement('span');lab.className='tick'+(i===0?' first':i===Math.round(domain/step)?' last':'');lab.style.left=pos+'%';lab.textContent=tickLabel(i*step);axis.append(lab);if(i>0&&i*step<domain){for(const rail of [t,b]){const line=document.createElement('i');line.className='mark';line.style.left=pos+'%';rail.append(line)}}}
 for(const rail of [t,b,allocation]){const pin=document.createElement('i');pin.className='reset-pin';pin.style.left='calc('+pct(remaining)+' - 1px)';pin.title=tr('Reset time','Час скидання');rail.append(pin)}
}
function renderWindow(minutes,id){
 const s=data?.snapshot,w=s?.limits?.find(v=>v.minutes===minutes),now=Date.now()/1000;
 const remaining=n(w?.reset)?w.reset-now:null;
 const freshLimit=n(w?.used)&&n(s?.limitsAt)&&now-s.limitsAt/1000<=900&&n(remaining)&&remaining>0;
 const left=freshLimit?clamp(100-w.used,0,100):null;
 const f=freshLimit?forecast(w,s.limitsAt,now):{seconds:null,reason:tr('Projection unavailable until data refreshes','Прогноз недоступний до оновлення даних')};
 const sufficient=n(f.seconds)&&n(remaining)&&f.seconds>=remaining;
 const level=n(f.seconds)&&!sufficient?(f.seconds<remaining/2?'red':'warn'):'';
 el('left'+id).textContent=freshLimit?percent(Math.round(left*10)/10):'—';
 el('left'+id).className='big '+(freshLimit&&left<=10?'red':freshLimit&&left<25?'warn':'');
 el('time'+id).textContent=freshLimit?duration(remaining):'—';
 el('budget'+id).textContent=sufficient?tr('Enough until reset','Вистачить до скидання'):n(f.seconds)?duration(f.seconds):'—';
 el('reset'+id).textContent=tr('Reset: ','Скидання: ')+(freshLimit?dateTime(w.reset*1000):n(remaining)&&remaining<=0?tr('Awaiting refresh','Очікування оновлення'):'—');
 el('left'+id).title=tr('Quota remaining as last reported','Залишок ліміту за останніми даними');
 el('budget'+id).title=f.reason||tr('Estimate based on average usage since the start of the quota window','Оцінка за середнім темпом використання з початку періоду');
 drawScale(id,freshLimit?remaining:null,f.seconds,minutes,level,left);
}
// In-page alerts always work; OS notifications require browser permission and a secure context.
const ALERT_KEY='usage-alerts-v1';
let notified={};
try{const old=JSON.parse(localStorage.getItem(ALERT_KEY)||'{}');if(old&&typeof old==='object')notified=old}catch{}
function nativeAvailable(){return typeof Notification!=='undefined'&&typeof isSecureContext!=='undefined'&&isSecureContext}
function alertButton(){el('enableAlerts').hidden=!(nativeAvailable()&&Notification.permission==='default')}
function saveAlerts(){try{localStorage.setItem(ALERT_KEY,JSON.stringify(notified))}catch{}}
function criticalWindows(s,now){
 if(!n(s?.limitsAt)||now-s.limitsAt/1000>900)return [];
 return (s.limits||[]).filter(w=>(w.minutes===300||w.minutes===10080)&&n(w.used)&&n(w.reset)&&w.reset>now&&w.used>=90)
   .map(w=>({key:String(w.minutes),reset:w.reset,left:clamp(100-w.used,0,100),label:w.minutes===300?tr('5-hour limit','5-годинний ліміт'):tr('Weekly limit','Тижневий ліміт')}));
}
function renderAlerts(){
 const s=data?.snapshot,now=Date.now()/1000,box=el('quotaAlert'),low=criticalWindows(s,now);
 const message=low.map(x=>x.label+': '+percent(x.left)+tr(' remaining',' залишилося')).join(' · ');
 if(box.textContent!==message)box.textContent=message;
 box.hidden=!low.length;
 alertButton();
 // Never reset the deduplication state on a missing or stale response.
 if(data?.status!=='ok'&&data?.status!=='partial')return;
 if(!n(s?.limitsAt)||now-s.limitsAt/1000>900)return;
 for(const w of s.limits||[])if(n(w.used)&&w.used<90&&notified[String(w.minutes)]){delete notified[String(w.minutes)];saveAlerts()}
 if(!nativeAvailable()||Notification.permission!=='granted')return;
 for(const x of low){
   if(notified[x.key]===x.reset)continue;
   try{new Notification(tr('AI Usage Monitor — quota running low','Монітор використання ШІ — ліміт майже вичерпано'),{body:x.label+': '+percent(x.left)+tr(' remaining',' залишилося')+tr('. Reset: ','. Скидання: ')+dateTime(x.reset*1000),tag:'ai-usage-'+x.key});notified[x.key]=x.reset;saveAlerts()}catch{}
 }
}
el('enableAlerts').onclick=async()=>{if(!nativeAvailable())return;try{await Notification.requestPermission()}catch{}alertButton();renderAlerts()};
alertButton();
function renderStats(){const u=data?.snapshot?.usage||{},map=new Map((u.days||[]).map(x=>[x.date,x.tokens])),d=dates(7),recent=d.filter(x=>map.has(x)),sum=recent.reduce((a,x)=>a+map.get(x),0);const show=(id,x)=>{el(id).textContent=n(x)?fmt.format(x):'—';el(id).title=n(x)?exact.format(x)+tr(' tokens',' токенів'):'';el(id+'Cost').textContent=price(x);el(id+'Cost').title=tr('Estimated API-equivalent value at the reference rate; not actual charges','Орієнтовна вартість за умовним тарифом API; не фактичне списання')};show('today',map.get(dateKey(new Date())));show('week',recent.length?sum:null);show('peak',u.peak);show('total',u.lifetime);el('weekNote').hidden=!data?.snapshot||!n(data.snapshot.usageAt)||recent.length===7;el('weekNote').textContent=tr('Data available for ','Дані доступні за ')+recent.length+tr(' of 7 days',' із 7 днів')}
function clearHistory(){el('rows').replaceChildren();el('chart').replaceChildren()}
function renderHistory(){
 clearHistory();
 const graph=el('view').value==='graph';el('tableWrap').hidden=graph;el('chartWrap').hidden=!graph;
 if(!data?.snapshot||!n(data.snapshot.usageAt))return;
 const map=new Map((data?.snapshot?.usage?.days||[]).map(x=>[x.date,x.tokens]));let ds=el('range').value==='all'?[...map.keys()].sort():dates(Number(el('range').value));
 if(!graph){const body=el('rows');body.replaceChildren();for(const d of [...ds].reverse()){const row=document.createElement('tr'),v=map.get(d);if(!n(v))row.className='missing';for(const x of [dateLabel(d),n(v)?exact.format(v):tr('No data','Немає даних'),price(v)]){const td=document.createElement('td');td.textContent=x;row.append(td)}body.append(row)}return}
 const max=Math.max(1,...ds.map(d=>map.get(d)||0)), chart=el('chart');chart.replaceChildren();chart.style.gridTemplateColumns='repeat('+Math.max(1,ds.length)+',minmax(43px,1fr))';
 for(const d of ds){const v=map.get(d),col=document.createElement('div');col.className='col';col.title=dateLabel(d)+': '+(n(v)?exact.format(v)+tr(' tokens · ',' токенів · ')+price(v):tr('No data','Немає даних'));const val=document.createElement('span');val.className='value';val.textContent=n(v)?fmt.format(v):'—';const area=document.createElement('div');area.className='bararea';const bar=document.createElement('div');bar.className='stick'+(n(v)?'':' missing');bar.style.height=n(v)?Math.max(2,v/max*100)+'%':'3px';const date=document.createElement('span');date.className='date';date.textContent=lang==='uk'?d.slice(8)+'.'+d.slice(5,7):d.slice(5,7)+'/'+d.slice(8);area.append(bar);col.append(val,area,date);chart.append(col)}}
function renderStatus(){
 const s=data?.snapshot,both=n(s?.limitsAt)&&n(s?.usageAt);
 const stamp=both?Math.min(s.limitsAt,s.usageAt):s?.limitsAt||s?.usageAt;
 const stale=stamp&&Date.now()-stamp>15*60000;
 const expired=(s?.limits||[]).some(w=>w.reset<=Date.now()/1000);
 const current=data?.status==='ok'&&both&&!stale&&!expired;
 const unavailable=data?.status==='unavailable';
 el('status').className='status'+(current?'':' bad');
 el('status').textContent=unavailable?tr('Local server unavailable','Локальний сервер недоступний'):
   current?tr('Updated: ','Оновлено: ')+stampTime(stamp):
   expired?tr('Awaiting refresh','Очікування оновлення'):
   data?.status==='loading'?tr('Updating…','Оновлення…'):
   tr('Data incomplete or unavailable','Дані неповні або недоступні')+(stamp?' · '+dateTime(stamp):'');
 el('status').title=unavailable?tr('Start the local monitor again.','Запустіть локальний монітор знову.'):
   data?.error?tr('Check Codex login and CLI compatibility; retry in 5 minutes','Перевірте вхід у Codex та сумісність CLI; повтор через 5 хвилин'):'';
}
function render(){
 renderStatus();renderWindow(300,'5');renderWindow(10080,'7');renderAlerts();renderStats();
 // Clear the inactive view too, including when a fast account switch skips the loading state.
 if(el('history').open)renderHistory();else clearHistory();
}
let polling=false;
async function poll(){
 if(polling)return;polling=true;
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);
 try{
   const res=await fetch('data',{cache:'no-store',signal:controller.signal});
   if(!res.ok)throw Error();
   data=await res.json();
   render();
 }catch{
   // Do not leave previous account statistics on-screen after a failed connection.
   data={snapshot:null,status:'unavailable',error:null};render();
 }finally{clearTimeout(timer);polling=false;}
}
el('rate').onchange=setRate;el('resetRate').onclick=()=>{el('rate').value=2;setRate()};el('range').onchange=renderHistory;el('view').onchange=renderHistory;el('history').ontoggle=()=>{if(el('history').open)renderHistory();else clearHistory()};el('full').onclick=()=>{if(document.fullscreenElement)document.exitFullscreen?.();else document.documentElement.requestFullscreen?.().catch(()=>{})};
el('lang').onchange=()=>{lang=el('lang').value==='uk'?'uk':'en';try{localStorage.setItem('usage-language',lang)}catch{}applyLanguage()};applyLanguage();poll();setInterval(poll,15000);setInterval(()=>{renderStatus();renderWindow(300,'5');renderWindow(10080,'7');renderAlerts()},30000);
</script></body></html>`;
const server=http.createServer((req,res)=>{
  const headers={'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"};
  if(req.method!=='GET'){res.writeHead(405,headers);res.end();return;}
  if(req.url===BASE){res.writeHead(200,{...headers,'Content-Type':'text/html; charset=utf-8'});res.end(HTML);}
  else if(req.url===BASE+'data'){res.writeHead(200,{...headers,'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify({snapshot,status,error:lastError}));}
  else{res.writeHead(404,headers);res.end('Not found');}
});
server.on('error',e=>{console.error('Cannot start dashboard:',e.code||'unknown');process.exitCode=1;});
server.listen(PORT,LAN?'0.0.0.0':'127.0.0.1',()=>{
  const local='http://127.0.0.1:'+PORT+BASE;
  const tablet=[];
  if(LAN)for(const addresses of Object.values(os.networkInterfaces()))for(const a of addresses||[])if(a.family==='IPv4'&&!a.internal)tablet.push('http://'+a.address+':'+PORT+BASE);
  try{
    const links=path.join(HISTORY,'dashboard-links.json');
    const temp=links+'.'+process.pid+'.tmp';
    fs.writeFileSync(temp,JSON.stringify({pid:process.pid,startedAt:Date.now(),local,tablet:[...new Set(tablet)]}),{mode:0o600});
    fs.renameSync(temp,links);
  }catch{console.warn('Could not save dashboard links.');}
  console.log('\nAI Usage Monitor\nLocal: '+local);
  for(const url of tablet)console.log('Tablet: '+url);
  console.log('Private network only; do not share the dashboard URL. Ctrl+C to stop a manual launch.\n');
  refresh();
  const interval=setInterval(refresh,REFRESH_MS);interval.unref();
});
function shutdown(){closing=true;server.close();if(active?.pid){active.stdin.end();if(process.platform==='win32')execFile(path.join(process.env.SystemRoot||'C:\\Windows','System32','taskkill.exe'),['/PID',String(active.pid),'/T','/F'],{windowsHide:true},()=>{});else active.kill();}setTimeout(()=>process.exit(0),500).unref();}
process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown);
