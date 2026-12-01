import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const require = createRequire(import.meta.url);
let playwright;
try {
  playwright = require('playwright-core');
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
  const bundled = execFileSync(process.env.PYTHON || 'python', ['-c',
    "from pathlib import Path; import playwright; print(Path(playwright.__file__).parent / 'driver' / 'package')"], {encoding:'utf8'}).trim();
  playwright = require(bundled);
}
const [target, directory] = process.argv.slice(2);
if (!target || !directory) throw Error('Usage: node scripts/verify-rounds.mjs <index URL> <evidence directory>');
const index = new URL('index.html',target).href;
const scene = new URL('dice.html',index).href;
const out = resolve(directory);
await mkdir(out,{recursive:true});
const browser = await playwright.chromium.launch({
  channel: 'chrome', headless:true,
  ...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {}),
  args:['--enable-unsafe-swiftshader','--disable-background-timer-throttling']
});
const context = await browser.newContext({viewport:{width:402,height:874},deviceScaleFactor:1,isMobile:true,hasTouch:true,locale:'ja-JP',colorScheme:'light'});
await context.addInitScript(()=>{
  window.__roundAudio={sounding:0,peak:0};
  const original=AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start=function(...args){
    const started=original.apply(this,args);
    if(this.context.state==='running' && this.buffer){
      const samples=this.buffer.getChannelData(0);
      let peak=0;
      for(const sample of samples)peak=Math.max(peak,Math.abs(sample));
      if(peak>0){
        window.__roundAudio.sounding++;
        window.__roundAudio.peak=Math.max(window.__roundAudio.peak,peak);
      }
    }
    return started;
  };
});
const game = await context.newPage();
game.setDefaultTimeout(15000);
const errors = [], external = new Set(), writes = [], sharedBillValues = [];
context.on('page', page => page.on('pageerror', err=>errors.push(err.message)));
game.on('pageerror', err=>errors.push(err.message));
context.on('request', request=>{
  if(!/^https?:/.test(request.url()))return;
  const url=new URL(request.url());
  if(url.origin!==new URL(index).origin)external.add(url.origin);
  if(!['GET','HEAD'].includes(request.method()))writes.push(request.method());
  if(/ナカ|ミカ|20000/.test(decodeURIComponent(url.pathname+url.search)))sharedBillValues.push(url.pathname);
});
const report = {target:index,browser:'Google Chrome '+browser.version(),viewport:'402×874 CSS px',started:new Date().toISOString(),checks:[],realThrows:[],fixtures:[],screenshots:[]};
let step = '起動';
const start = label => { step=label; console.log(label); };
const pass = () => report.checks.push(step);
const state = (page=game) => page.evaluate(()=>window.ChinchiroRounds.read());
const selected = (selector,value,page=game) => page.waitForFunction(([s,v])=>document.querySelector(s)?.value===String(v),[selector,value]);
const ready = () => game.locator('#scene canvas').waitFor({state:'attached'});
const editable = () => game.waitForFunction(()=>!document.body.classList.contains('rolling') && !document.body.classList.contains('holding'));
async function details(selector,open=true) {
  if (await game.locator(selector).evaluate(e=>e.open)!==open) await game.locator(selector+' > summary').tap();
}
async function capture(filename,page=game,selector) {
  if(selector){
    await page.locator(selector).evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}));
  } else {
    await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
  }
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await page.screenshot({path:join(out,filename), animations:'allow'});
  report.screenshots.push(filename);
}
async function waitHistory(slot,n) {
  await game.waitForFunction(([s,size]) => window.ChinchiroRounds.read().players[s].history.length===size,[slot,n],{timeout:45000});
  await editable();
}
const bill = page => page.evaluate(()=>JSON.parse(localStorage.getItem('chinchiro')));
async function realThrow(method,linked,offline=false,editWhileHolding=null) {
  const snapshot=linked ? await state() : null;
  const old=linked ? snapshot.players[snapshot.active].history.length : 0;
  const beforeAudio=await game.evaluate(()=>window.__roundAudio.sounding);
  if(method==='button'){
    await details('.button-mode');
    await game.locator('#throw').tap();
  } else {
    await details('.button-mode',false);
    const canvas=game.locator('#scene');
    await canvas.scrollIntoViewIfNeeded();
    const rect=await canvas.boundingBox(),x=rect.x+rect.width/2,y=rect.y+rect.height/2;
    const cdp=await context.newCDPSession(game);
    try {
      const send=(type,dx=0,dy=0)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'?[]:[{x:x+dx,y:y+dy,id:1}]});
      await send('touchStart');
      await game.waitForFunction(()=>document.body.classList.contains('holding'));
      if(editWhileHolding)await editWhileHolding();
      await send('touchMove',16,8);
      await new Promise(resolve=>setTimeout(resolve,100));
      await send('touchEnd');
    } finally {await cdp.detach();}
  }
  if(linked){
    await waitHistory(snapshot.active,old+1);
    const after=await state(),person=after.players[after.active],item=person.history.at(-1);
    assert.equal(after.active,snapshot.active);
    assert.equal(await game.locator('.result-card').getAttribute('data-kind'),item.kind);
    assert.match(await game.locator('#round-result-owner').innerText(),new RegExp(person.name));
    if(person.confirmedId===item.id){
      assert.equal((await bill(game)).p[person.slot].r,item.roleIndex);
    } else if(!editWhileHolding){
      assert.equal(person.roleIndex,snapshot.players[after.active].roleIndex,'An unconfirmed roll does not alter the bill');
    }
    report.realThrows.push({method,offline,slot:after.active,kind:item.kind,values:item.values,role:item.label});
  } else {
    await game.waitForFunction(()=>!document.body.classList.contains('rolling') && !!document.querySelector('.result-card').dataset.kind,null,{timeout:45000});
    report.realThrows.push({method,linked:false,offline,kind:await game.locator('.result-card').getAttribute('data-kind')});
  }
  const audio=await game.evaluate(()=>window.__roundAudio);
  assert.ok(audio.sounding>beforeAudio,'This physical roll started non-silent Web Audio buffers');
  report.realThrows.at(-1).audioBufferCount=audio.sounding-beforeAudio;
  report.realThrows.at(-1).nonSilentPeak=audio.peak;
}
async function seed(page,kind,values,label,roleIndex) {
  const id=await page.evaluate(async data=>{
    const store=window.ChinchiroRounds,round=store.read(),id=crypto.randomUUID();
    await store.record(round.active,data,id,round.id);
    return id;
  },{kind,values,label,roleIndex});
  // A separate writer lets both the game and the calculator receive real cross-tab notifications.
  await game.waitForFunction(id=>Array.from(document.querySelector('#round-history')?.options||[]).some(option=>option.value===id),id);
  report.fixtures.push({kind,values,label,roleIndex});
  return id;
}
async function clickConfirm(selector,accept=true){
  const prompt=game.waitForEvent('dialog').then(async dialog=>{
    assert.equal(dialog.type(),'confirm');
    if(accept)await dialog.accept();else await dialog.dismiss();
  });
  await Promise.all([prompt,game.locator(selector).tap()]);
  await editable();
}
async function role(page,slot,value) {
  await page.locator('#rows .person select').nth(slot).selectOption(String(value));
  await page.waitForFunction(([i,v])=>window.ChinchiroRounds.read()?.players[i]?.roleIndex===v,[slot,value]);
}
async function snapshotIs(test,argument=null){
  await game.waitForFunction(test,argument,{timeout:15000});
}
async function choose(slot){
  const picker=game.locator('#round-player');
  if(!await picker.isVisible())await game.locator('#round-next').tap();
  await picker.selectOption(String(slot));
  await game.locator('#round-choose').tap();
  await snapshotIs(s=>window.ChinchiroRounds.read().active===s,slot);
  await game.locator('#round-game').waitFor();
}
async function configure(mode,limit){
  await game.locator('#round-setup').waitFor();
  assert.equal(await game.locator('#throw').isDisabled(),true);
  await game.locator('#round-mode').selectOption(mode);
  if(typeof limit==='number' && limit>3){
    await game.locator('#round-limit').selectOption('custom');
    await game.locator('#round-limit-custom').fill(String(limit));
  }else await game.locator('#round-limit').selectOption(String(limit));
  await game.locator('#round-start').tap();
  await snapshotIs(()=>window.ChinchiroRounds.read().configured);
  const round=await state();
  assert.equal(round.active,null,'No automatic assignment before explicit selection');
  assert.equal(round.limit,limit==='unlimited'?null:Number(limit));
  assert.equal(round.mode,mode);
  assert.equal(await game.locator('#throw').isDisabled(),true);
}
async function reset(){
  const old=(await state()).id;
  await details('#round-manage');
  await clickConfirm('#round-reset');
  await snapshotIs(id=>{const r=window.ChinchiroRounds.read();return r.id!==id && !r.configured;},old);
}
async function confirmCurrent(slot){
  const p=(await state()).players[slot];
  assert.ok(p.provisionalId);
  await game.locator('#round-confirm').tap();
  await snapshotIs(([i,id])=>window.ChinchiroRounds.read().players[i].confirmedId===id,[slot,p.provisionalId]);
  return p.provisionalId;
}
async function verifyHistoryLayout(){
  await capture('round-history-402x874.png',game,'#round-move');
  const bounds=await game.evaluate(()=>{
    const rect=selector=>{const r=document.querySelector(selector).getBoundingClientRect();return {top:r.top,bottom:r.bottom};};
    return {header:rect('.game-header'),footer:rect('.game-footer'),viewport:innerHeight,
      history:rect('#round-history'),move:rect('#round-move'),reset:rect('#round-reset')};
  });
  assert.equal(Math.round(bounds.header.top),0);
  assert.equal(Math.round(bounds.footer.bottom),bounds.viewport);
  assert.ok(bounds.history.top>=bounds.header.bottom,'History selector clears sticky header');
  assert.ok(bounds.move.bottom<=bounds.footer.top,'Move button clears sticky footer');
  assert.ok(bounds.reset.bottom<=bounds.footer.top,'Last history button clears sticky footer');
  report.historyBounds=bounds;
}
try {
  start('同名の参加者を登録。ルール決定と投者の明示選択まで投球を禁止');
  await game.goto(index);
  await game.locator('#count').selectOption('3');
  await game.locator('#unit').selectOption('500');
  const names=['ナカ','ナカ','ミカ'];
  for(const [i,name] of names.entries())await game.locator('#rows input').nth(i).fill(name);
  const linked=game.locator('a[href="./dice.html?mode=split"]');
  await linked.tap();
  await ready();
  await game.locator('#round-setup').waitFor();
  assert.equal(new URL(game.url()).search,'?mode=split');
  assert.equal((await state()).configured,false);
  await capture('round-setup-402x874.png');
  await game.locator('#round-limit').selectOption('custom');
  await game.locator('#round-limit-custom').fill('0');
  await game.locator('#round-start').tap();
  assert.equal((await state()).configured,false);
  assert.match(await game.locator('#round-status').innerText(),/1以上/);
  await configure('free','unlimited');
  const options=await game.locator('#round-player option').allTextContents();
  assert.deepEqual((await state()).players.map(person=>person.name),names);
  const duplicates=options.filter(label=>label.includes('ナカ'));
  assert.equal(duplicates.length,2);
  assert.notEqual(duplicates[0],duplicates[1],'Duplicate names have distinguishable seat labels');
  await capture('round-picker-402x874.png');
  await choose(0);
  pass();
  start('402×874表示・固定高さ16.5cm・右上の音切替・音声保存と試聴UIの不在');
  assert.deepEqual(await game.evaluate(()=>[innerWidth,innerHeight,document.documentElement.scrollWidth]),[402,874,402]);
  assert.match(await game.locator('#release-height').innerText(),/16\.5\s*cm/);
  await details('.how-to');
  assert.equal(await game.locator('#save-audio,#sound-test').count(),0);
  assert.equal(await game.getByRole('button',{name:/音.*保存|WAV|音.*テスト/}).count(),0);
  assert.doesNotMatch(await game.locator('.how-to').innerText(),/音の保存|投球音を保存|WAV/);
  assert.equal(await game.locator('#sound-toggle').isVisible(),true);
  await details('.how-to',false);
  await capture('round-turn-402x874.png');
  pass();
  start('無制限の自由続投で長押しとボタンの実投。途中確定して初めて精算に反映');
  const ledger=await context.newPage();
  await ledger.goto(index);
  const fixtureWriter=await context.newPage();
  await fixtureWriter.goto(index);
  await game.bringToFront();
  const base=(await state()).players[0].roleIndex;
  await realThrow('touch',true);
  await realThrow('button',true);
  for(let i=0;i<4 && !(await state()).players[0].provisionalId;i++)await realThrow('button',true);
  const pending=(await state()).players[0];
  assert.ok(pending.provisionalId);
  assert.deepEqual([pending.confirmedId,pending.roleIndex],[null,base]);
  await selected('#rows .person:first-child select',base,ledger);
  await details('.button-mode',false);
  await capture('round-provisional-402x874.png');
  await confirmCurrent(0);
  const first=(await state()).players[0];
  assert.equal(first.locked,true);
  assert.equal(await game.locator('#throw').isDisabled(),true);
  await selected('#rows .person:first-child select',first.roleIndex,ledger);
  await capture('round-result-402x874.png');
  const scored=first.history.find(item=>item.id===first.confirmedId);
  await game.reload();
  const storedFaces=game.locator('#round-stored-faces');
  await storedFaces.waitFor({state:'visible'});
  assert.equal(await storedFaces.textContent(),scored.kind==='shonben' ? scored.label : scored.values.join('・'));
  assert.equal(await game.locator('#round-game').isVisible(),false);
  assert.equal(await game.locator('#round-gesture-steps').isVisible(),false);
  assert.match(await game.locator('#round-status').innerText(),/確定/);
  report.restoredScore={values:scored.values,label:scored.label,throwGuideHidden:true};
  await capture('round-restored-score-402x874.png');
  pass();
  start('手動で次の席へ。長押し中に別タブで手修正しても実投は履歴だけに記録');
  await game.locator('#round-next').tap();
  if((await state()).active!==1)await choose(1);
  await snapshotIs(()=>window.ChinchiroRounds.read().active===1);
  const manual=10;
  await realThrow('touch',true,false,()=>role(ledger,1,manual));
  let protectedThrow=(await state()).players[1];
  for(let i=0;i<3 && protectedThrow.history.at(-1).roleIndex===null;i++){
    await realThrow('touch',true,false,()=>role(ledger,1,manual));
    protectedThrow=(await state()).players[1];
  }
  assert.notEqual(protectedThrow.history.at(-1).roleIndex,null);
  assert.deepEqual([protectedThrow.roleIndex,protectedThrow.confirmedId,protectedThrow.provisionalId],[manual,null,null]);
  await details('#round-manage');
  await clickConfirm('#round-undo',false);
  assert.equal((await state()).players[1].history.length,protectedThrow.history.length);
  await clickConfirm('#round-undo');
  await waitHistory(1,protectedThrow.history.length-1);
  pass();
  start('3投制で判定不能は回数外、ションベンは1投に数え、上限で精算に反映');
  await reset();
  await configure('free',3);
  await choose(0);
  const baseA=(await state()).players[0].roleIndex;
  await details('#round-manage');
  const cockedId=await seed(fixtureWriter,'cocked',[null,3,4],'判定できません',null);
  await game.locator('#round-history').selectOption(cockedId);
  assert.equal(await game.locator('#round-adopt').isDisabled(),true);
  const retry=(await state()).players[0];
  assert.deepEqual([retry.roleIndex,retry.provisionalId,retry.validCount,retry.locked],[baseA,null,0,false]);
  const pin=await seed(fixtureWriter,'valid',[1,1,1],'ピンゾロ',0);
  const four=await seed(fixtureWriter,'valid',[2,2,4],'4の目',5);
  const beforeLast=(await state()).players[0];
  assert.deepEqual([beforeLast.roleIndex,beforeLast.confirmedId,beforeLast.validCount],[baseA,null,2]);
  const third=await seed(fixtureWriter,'shonben',[null,3,4],'ションベン',11);
  const limited=(await state()).players[0];
  assert.deepEqual([limited.roleIndex,limited.confirmedId,limited.validCount,limited.locked],[11,third,3,true]);
  await selected('#rows .person:first-child select',11,ledger);
  assert.equal(await game.locator('#round-next').isVisible(),true);
  pass();
  start('過去を採用し、同名の別席へ振替。移動先は確定操作まで仮役');
  await game.locator('#round-history').selectOption(pin);
  await game.locator('#round-adopt').tap();
  await snapshotIs(id=>window.ChinchiroRounds.read().players[0].confirmedId===id,pin);
  await game.locator('#round-target').selectOption('1');
  await clickConfirm('#round-move');
  await snapshotIs(id=>window.ChinchiroRounds.read().players[1].history.some(item=>item.id===id),pin);
  const moved=(await state()).players;
  assert.equal(moved[0].history.some(item=>item.id===pin),false);
  assert.deepEqual([moved[1].provisionalId,moved[1].confirmedId,moved[1].roleIndex],[pin,null,manual]);
  await choose(1);
  await confirmCurrent(1);
  await details('#round-manage');
  await verifyHistoryLayout();
  pass();
  start('無制限の出目ストで目なしは続投、ションベンでその場で確定して割り勘に反映');
  await reset();
  await configure('free',12);
  await choose(0);
  await reset();
  await configure('stop','unlimited');
  await choose(0);
  await seed(fixtureWriter,'valid',[1,3,5],'目なし',9);
  assert.equal((await state()).players[0].confirmedId,null);
  const spill=await seed(fixtureWriter,'shonben',[1,6,5],'ションベン',11);
  const stopped=(await state()).players[0];
  assert.deepEqual([stopped.confirmedId,stopped.roleIndex,stopped.validCount,stopped.locked],[spill,11,2,true]);
  await selected('#rows .person:first-child select',11,ledger);
  assert.match(await game.locator('#round-status').innerText(),/ションベン/);
  assert.equal(await game.locator('#throw').isDisabled(),true);
  await capture('round-shonben-stop-402x874.png');
  pass();
  start('2投制・出目ストで、全投が目なしなら上限で確定。通常役は1投で確定');
  await reset();
  await configure('stop',2);
  await choose(0);
  const baseAfterMove=(await state()).players[0].roleIndex;
  await seed(fixtureWriter,'valid',[1,3,5],'目なし',9);
  const miss=(await state()).players[0];
  assert.deepEqual([miss.locked,miss.confirmedId,miss.roleIndex],[false,null,baseAfterMove]);
  await seed(fixtureWriter,'valid',[2,4,6],'目なし',9);
  assert.equal((await state()).players[0].roleIndex,9);
  assert.equal((await state()).players[0].locked,true);
  await choose(1);
  const finalPin=await seed(fixtureWriter,'valid',[1,1,1],'ピンゾロ',0);
  assert.deepEqual([(await state()).players[1].confirmedId,(await state()).players[1].locked],[finalPin,true]);
  await choose(2);
  const finalFour=await seed(fixtureWriter,'valid',[2,2,4],'4の目',5);
  assert.equal((await state()).players[2].confirmedId,finalFour);
  pass();
  start('別タブの手修正、最終席から精算表に戻り合計20,000円と500円単位を確認');
  await game.locator('#round-finish').tap();
  await game.locator('#rows .person').first().waitFor();
  await role(ledger,0,5);
  await selected('#rows .person:first-child select',5);
  await game.reload();
  assert.equal((await state()).players[0].confirmedId,null);
  assert.deepEqual(await game.locator('#rows .person select').evaluateAll(elements=>elements.map(e=>e.value)),['5','0','5']);
  assert.deepEqual(await game.locator('#rows .money').evaluateAll(elements=>elements.map(e=>e.firstChild.textContent)),['10,000円','無料','10,000円']);
  assert.match(await game.locator('#sum').innerText(),/20,000円/);
  assert.equal(await game.locator('#unit').inputValue(),'500');
  await capture('round-settlement-402x874.png');
  pass();
  start('オフラインで連携再開。ルール・投者・履歴の保持と新しい回の実投');
  await game.waitForFunction(()=>!!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await game.reload();
  await linked.tap();
  await ready();
  await snapshotIs(()=>window.ChinchiroRounds.read()?.active===2);
  const restored=await state();
  assert.deepEqual([restored.limit,restored.mode,restored.players[1].confirmedId,restored.players[2].confirmedId],[2,'stop',finalPin,finalFour]);
  await reset();
  await configure('free',1);
  await choose(1);
  await realThrow('touch',true,true);
  pass();
  start('単独モードは割り勘・履歴から独立。オフラインでも実投');
  const unchanged=await state(),beforeBill=await bill(game);
  await game.goto(scene);
  await ready();
  assert.equal(await game.locator('#round-controls').isVisible(),false);
  assert.equal(await game.locator('#round-link').isVisible(),true);
  await realThrow('button',false,true);
  assert.deepEqual(await bill(game),beforeBill);
  await game.goto(index);
  assert.deepEqual(await state(),unchanged);
  assert.deepEqual(errors,[]);
  assert.deepEqual([...external],[]);
  assert.deepEqual(writes,[],'No participant/settlement write requests');
  assert.deepEqual(sharedBillValues,[],'No participant names or total in request URLs');
  pass();
  report.ok=true;
} catch(error) {
  report.ok=false;
  report.failedStep=step;
  report.message=String(error?.stack||error);
  try {await capture('round-failure-402x874.png');} catch {}
  process.exitCode=1;
  console.error(report.message);
} finally {
  report.errors=errors;
  report.externalRequests=[...external];
  report.nonReadRequests=writes;
  report.requestUrlsWithFixtureData=sharedBillValues;
  report.finished=new Date().toISOString();
  await writeFile(join(out,'round-e2e.json'),JSON.stringify(report,null,2)+'\n');
  await browser.close();
}
