// No real account or network connection to OpenAI is used.
// Run on Linux/macOS: node smoke-test.cjs
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'ai-usage-test-'));
const port = 18765;
const env = {...process.env, HOME:tmp, PATH:tmp+path.delimiter+process.env.PATH};
const fake = path.join(tmp,'codex');
fs.writeFileSync(fake, '#!/usr/bin/env node\n'+
`const readline=require('node:readline'); const now=Math.floor(Date.now()/1000);
const day=d=>new Date(Date.now()-d*86400000).toISOString().slice(0,10);
const replies={
 initialize:{},
 'account/read':{account:{type:'chatgpt',planType:'plus'}},
 'account/rateLimits/read':{rateLimits:{limitId:'codex',primary:{windowDurationMins:300,usedPercent:38,resetsAt:now+10800},secondary:{windowDurationMins:10080,usedPercent:71,resetsAt:now+259200}}},
 'account/usage/read':{summary:{lifetimeTokens:120000000,peakDailyTokens:16000000},dailyUsageBuckets:[4,8,6,12,3,9,11].map((t,i)=>({startDate:day(i),tokens:t*1000000}))}
};
readline.createInterface({input:process.stdin}).on('line',s=>{const m=JSON.parse(s);if(m.id)console.log(JSON.stringify({id:m.id,result:replies[m.method]}))});`,
{mode:0o700});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const file=path.join(tmp,'.ai-usage-monitor','dashboard-links.json');
async function run(oldUrl){
 const child=spawn(process.execPath,[path.join(__dirname,'AI-Usage-Monitor.cjs'),'--port='+port],{env,stdio:'ignore'});
 try{
  let info=null, data=null;
  for(let i=0;i<100;i++){
   await sleep(100);
   if(child.exitCode!==null)throw Error('Monitor exited prematurely');
   try { info=JSON.parse(fs.readFileSync(file)); if(info.pid!==child.pid)continue; data=await (await fetch(info.local+'data')).json();if(data.status==='ok')break; }catch{}
  }
  assert.equal(data?.status,'ok');
  assert.equal(data.snapshot.limits[0].used,38);
  assert.equal(data.snapshot.usage.peak,16000000);
  assert.equal((await fetch(info.local)).status,200);
  assert.equal((await fetch('http://127.0.0.1:'+port+'/')).status,404);
  assert.equal((await fetch(info.local+'data',{method:'POST'})).status,405);
  if(oldUrl)assert.equal(info.local,oldUrl);
  if(process.env.DASHBOARD_SCREENSHOT){
   const {chromium}=require('playwright');
   const browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),headless:true,args:['--no-sandbox']});
   try{
    const page=await browser.newPage({viewport:{width:1440,height:1000},deviceScaleFactor:1});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(info.local);
    await page.locator('#left5').waitFor();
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
   }finally{await browser.close();}
  }
  return info.local;
 }finally{
  child.kill('SIGTERM');
  await new Promise(r=>{if(child.exitCode!==null||child.signalCode)r();else child.once('exit',r)});
 }
}
(async()=>{try{const url=await run();await run(url);console.log('PASS: mocked RPC, protected endpoints, stable URL, dashboard UI (if enabled).')}finally{fs.rmSync(tmp,{recursive:true,force:true})}})().catch(e=>{console.error(e);process.exitCode=1});
