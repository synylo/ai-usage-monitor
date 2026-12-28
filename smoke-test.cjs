// Run: node smoke-test.cjs. No real Codex account or OpenAI connection.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const vm = require('node:vm');
const {spawn} = require('node:child_process');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ai-usage-test-'));
const home=path.join(tmp,'home');
const state=path.join(home,'.ai-usage-monitor');
const modeFile=path.join(tmp,'mode');
const links=path.join(state,'dashboard-links.json');
const original=path.join(__dirname,'AI-Usage-Monitor.cjs');
const source=fs.readFileSync(original,'utf8');
const accelerated=path.join(tmp,'monitor-fast.cjs');
const env={...process.env,HOME:home,USERPROFILE:home,PATH:tmp+path.delimiter+process.env.PATH,AI_USAGE_TEST_MODE:modeFile};
// Windows has case-insensitive environment keys; avoid simultaneously passing Path and PATH.
for(const k of Object.keys(env))if(k!=='PATH'&&k.toUpperCase()==='PATH')delete env[k];
fs.mkdirSync(state,{recursive:true});
const fastSource=source.replace('const REFRESH_MS = 300000;','const REFRESH_MS = 500;');
assert.notEqual(fastSource,source);
fs.writeFileSync(accelerated,fastSource);
const fakeSource=`const readline=require('node:readline'),fs=require('node:fs');
const mode=fs.readFileSync(process.env.AI_USAGE_TEST_MODE,'utf8');
const now=Math.floor(Date.now()/1000), day=d=>new Date(Date.now()-d*86400000).toISOString().slice(0,10);
const quota=(id,used=38)=>({limitId:id,primary:{windowDurationMins:300,usedPercent:used,resetsAt:now+10800},secondary:{windowDurationMins:10080,usedPercent:71,resetsAt:now+259200}});
const usage={summary:{lifetimeTokens:120000000,peakDailyTokens:16000000},dailyUsageBuckets:[4,8,6,12,3,9,11].map((t,i)=>({startDate:day(i),tokens:t*1000000}))};
readline.createInterface({input:process.stdin}).on('line',s=>{
 const m=JSON.parse(s);if(!m.id)return;let result={},error;
 if(mode==='null-frame')console.log('null');
 if(m.method==='account/read')result={account:mode==='logout'?null:{type:'chatgpt',email:'private@example.com',planType:mode==='switch-failed'?'team':'plus'}};
 if(m.method==='account/rateLimits/read'){
  result={rateLimits:quota('codex')};
  if(mode==='fallback')result={rateLimitsByLimitId:{other:quota('other',83)},rateLimits:quota('codex',11)};
  if(mode==='map-key')result={rateLimitsByLimitId:{codex:{...quota('codex',22),limitId:null}},rateLimits:quota('other',83)};
  if(mode==='expired-fallback'){
   const primary=quota('codex',83);primary.primary.resetsAt=now-1;
   const legacy=quota('codex',16);legacy.secondary.usedPercent=99;
   result={rateLimitsByLimitId:{codex:primary},rateLimits:legacy};
  }
  if(mode==='expired-other'){
   const primary=quota('codex',83);primary.primary.resetsAt=now-1;
   result={rateLimitsByLimitId:{codex:primary},rateLimits:quota('other',16)};
  }
  if(mode==='wrong-product')result={rateLimitsByLimitId:{other:quota('other',83)},rateLimits:quota('other',83)};
  if(mode==='malformed')result={rateLimits:{limitId:'codex',primary:{windowDurationMins:300,usedPercent:-1,resetsAt:now+100000000}}};
  if(mode==='empty')result={};
  if(mode==='switch-failed')error={code:-32603,message:'private error'};
 }
 if(m.method==='account/usage/read'){
  result=usage;
  if(['empty','malformed'].includes(mode))result=mode==='empty'?{}:{dailyUsageBuckets:[null,{startDate:'2026-02-31',tokens:8}],summary:{lifetimeTokens:-1}};
  if(mode==='switch-failed')error={code:'private@example.com',message:'private error'};
 }
 console.log(JSON.stringify(error?{id:m.id,error}:{id:m.id,result}));
});`;
if(process.platform==='win32'){
 const dir=path.join(tmp,'node_modules','@openai','codex','bin');
 fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'codex.js'),fakeSource);
}else fs.writeFileSync(path.join(tmp,'codex'),'#!/usr/bin/env node\n'+fakeSource,{mode:0o700});
const delay=ms=>new Promise(r=>setTimeout(r,ms));
function setMode(mode){fs.writeFileSync(modeFile,mode)}
async function freePort(){
 const s=net.createServer();
 await new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve)});
 const port=s.address().port;
 await new Promise(resolve=>s.close(resolve));
 return port;
}
async function start(file,port){
 const child=spawn(process.execPath,[file,'--port='+port],{env,stdio:'ignore'});
 try{
  for(let i=0;i<100;i++){
   if(child.exitCode!==null)throw Error('Monitor exited prematurely');
   try{const x=JSON.parse(fs.readFileSync(links));if(x.pid===child.pid)return {child,url:x.local}}catch{}
   await delay(50);
  }
  throw Error('Dashboard failed to start');
 }catch(e){await stop(child);throw e}
}
async function stop(child){
 if(child.exitCode!==null||child.signalCode)return;
 const done=new Promise(resolve=>child.once('exit',resolve));
 child.kill('SIGTERM');await done;
}
async function waitData(session,predicate){
 for(let i=0;i<150;i++){
  if(session.child.exitCode!==null)throw Error('Monitor exited prematurely');
  try{const x=await (await fetch(session.url+'data',{signal:AbortSignal.timeout(2000)})).json();if(predicate(x))return x}catch{}
  await delay(50);
 }
 throw Error('Expected dashboard state was not observed');
}
const pass=name=>console.log('PASS: '+name);
async function serverTests(){
 const port=await freePort();
 // Old versions wrote this file. It must never be served even when login fails.
 fs.writeFileSync(path.join(state,'usage.json'),JSON.stringify({version:1,plan:'old',limits:[],usage:{days:[],lifetime:1234,peak:99}}));
 setMode('logout');
 let session=await start(original,port);
 const savedUrl=session.url;
 try{
  const x=await waitData(session,x=>x.status==='error');
  assert.equal(x.snapshot,null);
  assert.equal(fs.existsSync(path.join(state,'usage.json')),false);
  pass('legacy cache never exposed and removed');
 }finally{await stop(session.child)}
 setMode('normal');session=await start(original,port);
 try{
  const x=await waitData(session,x=>x.status==='ok');
  assert.equal(session.url,savedUrl);
  assert.equal(x.snapshot.limits[0].used,38);assert.equal(x.snapshot.usage.peak,16000000);
  assert.ok(!JSON.stringify(x).includes('private@example.com'));
  assert.equal((await fetch(session.url)).status,200);
  assert.equal((await fetch('http://127.0.0.1:'+port+'/')).status,404);
  assert.equal((await fetch(session.url+'data',{method:'POST'})).status,405);
  assert.equal(fs.existsSync(path.join(state,'usage.json')),false);
  if(process.platform!=='win32'){
   for(const file of ['access-key','dashboard-links.json'])assert.equal(fs.statSync(path.join(state,file)).mode&0o777,0o600);
  }
  pass('manual launch, protected routes, stable key, no persisted account data');
  // Optional full browser test; Playwright and a Chromium binary are only
  // needed for this test, not for the monitor.
  if(process.env.DASHBOARD_SCREENSHOT){
   const {chromium}=require('playwright');
   const browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),headless:true});
   try{
    const page=await browser.newPage({viewport:{width:1440,height:1000},deviceScaleFactor:1});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(session.url);
    await page.waitForFunction(()=>document.querySelector('#left5').textContent==='62%');
    assert.equal(await page.locator('#left7').innerText(),'29%');
    await page.screenshot({path:process.env.DASHBOARD_SCREENSHOT,fullPage:true});
    await page.locator('#lang').selectOption('uk');
    assert.equal(await page.locator('html').getAttribute('lang'),'uk');
    await page.locator('#history summary').click();
    assert.ok(await page.locator('#rows tr').count()>0);
    await page.setViewportSize({width:768,height:1024});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
    assert.deepEqual(errors,[]);
   }finally{await browser.close()}
   pass('full browser UI');
  }
 }finally{await stop(session.child)}
 setMode('normal');session=await start(accelerated,port);
 try{
  await waitData(session,x=>x.status==='ok');
  setMode('logout');assert.equal((await waitData(session,x=>x.status==='error')).snapshot,null);
  setMode('normal');await waitData(session,x=>x.status==='ok');
  setMode('switch-failed');const switched=await waitData(session,x=>x.status==='error');
  assert.equal(switched.snapshot,null);assert.ok(!JSON.stringify(switched).includes('private@example.com'));
  pass('logout and account change with failed RPC clear previous data');
  setMode('normal');await waitData(session,x=>x.status==='ok');
  setMode('empty');await waitData(session,x=>x.status==='error'&&x.snapshot===null);
  setMode('null-frame');await waitData(session,x=>x.status==='ok');
  pass('empty RPC and null messages handled without crashing');
  setMode('fallback');await waitData(session,x=>x.status==='ok'&&x.snapshot.limits[0].used===11);
  setMode('map-key');await waitData(session,x=>x.status==='ok'&&x.snapshot.limits[0].used===22);
  setMode('expired-fallback');const fresh=await waitData(session,x=>x.status==='ok'&&x.snapshot.limits.find(w=>w.minutes===300)?.used===16);
  assert.equal(fresh.snapshot.limits.find(w=>w.minutes===10080).used,71);
  setMode('expired-other');const expired=await waitData(session,x=>x.status==='ok'&&x.snapshot.limits.find(w=>w.minutes===300)?.used===83);
  assert.ok(expired.snapshot.limits.find(w=>w.minutes===300).reset<=Date.now()/1000);
  pass('fresh legacy quota replaces expired explicit window, fresh explicit and product isolation preserved');
  setMode('wrong-product');await waitData(session,x=>x.status==='partial'&&x.snapshot.limits.length===0&&x.snapshot.limitsAt===null);
  setMode('malformed');await waitData(session,x=>x.status==='error'&&x.snapshot===null);
  pass('explicit Codex group, legacy fallback, unrelated and malformed data');
 }finally{await stop(session.child)}
}
function domStub(){
 const all=new Map();
 function element(){
  let value='';
  return {textContent:'',title:'',className:'',get value(){return value},set value(v){value=String(v)},hidden:false,open:false,style:{},dataset:{},children:[],
   append(...x){this.children.push(...x)},replaceChildren(...x){this.children=x},querySelectorAll(){return []},setAttribute(){},remove(){}};
 }
 return {document:{getElementById(id){if(!all.has(id))all.set(id,element());return all.get(id)},createElement:element,querySelectorAll(){return []},documentElement:element()},all};
}
async function frontendTests(){
 const {document,all}=domStub();
 const at=Date.parse('2026-12-28T12:00:00Z'),now=at/1000;
 let clock=at;
 class Clock extends Date{constructor(...args){super(...(args.length?args:[clock]))}static now(){return clock}}
 let answer={status:'ok',error:null,snapshot:{limitsAt:at,usageAt:at,limits:[{minutes:300,used:40,reset:now+10800},{minutes:10080,used:30,reset:now+345600}],usage:{days:[{date:[new Clock().getFullYear(),String(new Clock().getMonth()+1).padStart(2,'0'),String(new Clock().getDate()).padStart(2,'0')].join('-'),tokens:4200000}],peak:8400000,lifetime:126000000}}};
 let failure=false,calls=0,block=null,timeout=false;
 const context=vm.createContext({document,Date:Clock,Intl,localStorage:{getItem(){return null},setItem(){}},AbortController,
  setTimeout:(fn,ms)=>setTimeout(fn,ms===10000?50:ms),clearTimeout,setInterval(){},fetch:async(_url,opts)=>{calls++;if(timeout)await new Promise((_,reject)=>opts.signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true}));if(block)await block;if(failure)throw Error('offline');return {ok:true,json:async()=>answer}}});
 const script=source.split('<main>')[1].split('<script>')[1].split('</script>')[0];
 vm.runInContext(script,context);await delay(0);
 const evaluate=x=>vm.runInContext(x,context);
 assert.equal(all.get('left5').textContent,'60%');
 assert.equal(all.get('weekNote').hidden,false);
 assert.equal(all.get('weekNote').textContent,'Data available for 1 of 7 days');
 assert.equal(all.get('todayCost').textContent,'≈ $8.40');
 // Reject invalid values without retaining misleading input.
 for(const value of ['10001','-1','','invalid']){
  all.get('rate').value=value;evaluate('setRate()');
  assert.equal(all.get('rate').value,'2');assert.equal(all.get('todayCost').textContent,'≈ $8.40');
 }
 all.get('rate').value='3.5';evaluate('setRate()');assert.equal(all.get('todayCost').textContent,'≈ $14.70');
 all.get('resetRate').onclick();assert.equal(all.get('rate').value,'2');
 pass('invalid reference rate restored and valid rates still apply');
 // Open each view, then close and simulate logout, failed requests, and fast account switches.
 all.get('history').open=true;all.get('range').value='7';all.get('view').value='table';evaluate('renderHistory()');
 assert.ok(all.get('rows').children.length>0);
 all.get('view').value='graph';evaluate('renderHistory()');assert.ok(all.get('chart').children.length>0);
 assert.equal(all.get('rows').children.length,0);
 // A collapsed view might have been rendered before a refresh arrives.
 all.get('history').open=false;const validAnswer=answer;
 answer={status:'error',snapshot:null,error:'signed out'};await evaluate('poll()');
 assert.equal(all.get('rows').children.length,0);assert.equal(all.get('chart').children.length,0);
 answer=validAnswer;await evaluate('poll()');all.get('history').open=true;evaluate('renderHistory()');
 assert.ok(all.get('chart').children.length>0);
 answer={status:'partial',snapshot:{...validAnswer.snapshot,usageAt:null,usage:{days:[],peak:null,lifetime:null}}};await evaluate('poll()');
 assert.equal(all.get('chart').children.length,0);assert.equal(all.get('rows').children.length,0);
 answer=validAnswer;await evaluate('poll()');all.get('history').open=false;all.get('history').ontoggle();
 assert.equal(all.get('chart').children.length,0);
 pass('both history views cleared on collapse, logout or invalid usage');
 assert.equal(evaluate('forecast(data.snapshot.limits[0],data.snapshot.limitsAt,Date.now()/1000).seconds'),10800);
 clock+=240000;
 assert.equal(evaluate('forecast(data.snapshot.limits[0],data.snapshot.limitsAt,Date.now()/1000).seconds'),10560);
 evaluate('render()');assert.equal(all.get('budget7').textContent,'Enough until reset');
 clock=at+10800000;evaluate('render()');assert.equal(all.get('left5').textContent,'—');assert.equal(all.get('status').textContent,'Awaiting refresh');
 pass('forecast countdown, after-reset UI, seven-day completeness, cost');
 clock=at;let unblock;block=new Promise(r=>{unblock=r});const before=calls;
 const p=evaluate('poll()');await evaluate('poll()');assert.equal(calls,before+1);
 unblock();await p;block=null;
 failure=true;await evaluate('poll()');assert.equal(all.get('left5').textContent,'—');assert.equal(all.get('today').textContent,'—');
 failure=false;timeout=true;await evaluate('poll()');assert.equal(all.get('status').textContent,'Local server unavailable');
 timeout=false;await evaluate('poll()');assert.equal(all.get('left5').textContent,'60%');
 pass('poll timeout, non-overlapping polling and clearing disconnected UI');
}
(async()=>{try{await serverTests();await frontendTests();console.log('All smoke and regression tests passed.')}finally{fs.rmSync(tmp,{recursive:true,force:true})}})().catch(e=>{console.error(e);process.exitCode=1});
