import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';

import { memoryRoundDatabase } from './round-database.mjs';

const roundSource = new URL('../rounds.js', import.meta.url);
const account = () => ({
  total: 20000, unit: 500, n: 4, roundingTurns: { 5: 1 }, sentinel: 'keep',
  p: Array.from({ length: 20 }, (_, i) => ({ name: ['同名','同名','C','D'][i] || '控え', r: 5 })),
});
function setup() {
  const data = new Map([['chinchiro', JSON.stringify(account())]]);
  let failBillOnce = false;
  let blockMirrors = false;
  let indexedDB = memoryRoundDatabase();
  const storage = {
    getItem: key => data.get(key) ?? null,
    setItem(key, value) {
      if (blockMirrors) throw Error('保存領域不足');
      if (failBillOnce && key === 'chinchiro') { failBillOnce=false; throw Error('保存領域不足'); }
      data.set(key,String(value));
    },
  };
  function open(options={}) {
    const win = { localStorage:storage, crypto:{ randomUUID }, indexedDB, ...options };
    vm.runInNewContext(fs.readFileSync(roundSource,'utf8'),{ window:win });
    return win.ChinchiroRounds;
  }
  const bill = () => JSON.parse(data.get('chinchiro'));
  const patchBill = change => {const b=bill();change(b);data.set('chinchiro',JSON.stringify(b));};
  function legacyJournal(applied){
    const key='chinchiro-rounds-v1',round=JSON.parse(data.get(key)),b=bill();
    round.pending={id:b.roundsWriteId,changes:[{slot:0,from:5,to:1}]};
    data.set(key,JSON.stringify(round));
    if(!applied)patchBill(x=>{x.p[0].r=5;delete x.roundsWriteId;});
    indexedDB=memoryRoundDatabase();
  }
  function seedLegacy(withThrow,spillVersion){
    const turns=bill().p.map(p=>({base:p.r,choices:[],history:[]}));
    if(withThrow){
      turns[1].choices=['old'];
      turns[1].history=[{...triple,id:'old',label:'ゾロ目'}];
      patchBill(b=>{b.p[1].r=1;});
    }
    if (spillVersion) {
      turns[1].history.push({...oldSpill,id:'old-spill',counted:false,candidate:false});
      turns[1].history[0].counted=true;
      turns[1].history[0].candidate=true;
    }
    data.set('chinchiro-rounds-v1',JSON.stringify({version:spillVersion ?? 1,id:'legacy',active:1,mode:'free',limit:null,configured:true,removed:[],turns}));
  }
  return {open,bill,patchBill,failBill:()=>{failBillOnce=true;},legacyJournal,seedLegacy,
    blockMirrors(value){blockMirrors=value;},failCommit(){indexedDB.failNextCommit();}};
}
const pips = {kind:'valid',values:[4,2,2],label:'4の目',roleIndex:5};
const triple = {kind:'valid',values:[2,2,2],label:'アラシ',roleIndex:1};

test('an older triple in saved history displays as アラシ', async () => {
  const h=setup(), api=h.open(), s=await begin(api,'stop');
  await api.record(0,{...triple,label:'ゾロ目'},'previous-triple',s.id);
  const player=h.open().read().players[0];
  assert.equal(player.history[0].label,'アラシ');
  assert.equal(player.selectedId,'previous-triple');
  assert.equal(h.bill().p[0].r,1);
});
const miss = {kind:'valid',values:[2,4,6],label:'目なし',roleIndex:9};
const spill = {kind:'shonben',values:[null,1,5],label:'ションベン',roleIndex:11};
const oldSpill = {...spill,label:'しょんべん',roleIndex:null};
const cocked = {kind:'cocked',values:[null,3,5],label:'判定できません',roleIndex:null};

test('migration keeps a legacy score and explicit turn, while an empty legacy game starts in setup',async()=>{
  for(const played of [false,true]){
    const h=setup();h.seedLegacy(played);
    const api=h.open(), s=await api.start();
    assert.deepEqual([s.id,s.configured,s.active,s.limit],['legacy',played,played?1:null,null]);
    const p=s.players[1];
    assert.deepEqual([p.validCount,p.confirmedId,h.bill().p[1].r],[played?1:0,played?'old':null,played?1:5]);
    assert.equal(h.open().read().players[1].history.length,played?1:0);
  }
});

async function begin(api,mode='free',limit=null){
  const s=await api.start();
  await api.configure({mode,limit},s.id);
  return api.setPlayer(0,s.id);
}

test('a new session requires rules and a separate explicit player choice',async()=>{
  const h=setup(),api=h.open(),s=await api.start();
  assert.equal(s.configured,false);assert.equal(s.active,null);
  await assert.rejects(api.setPlayer(1,s.id));
  for(const limit of [0,-1,1.25,'3',4294967296.5])await assert.rejects(api.configure({mode:'free',limit},s.id));
  const configured=await api.configure({mode:'free',limit:3},s.id);
  assert.equal(configured.active,null);assert.equal(configured.configured,true);
  await assert.rejects(api.record(0,triple,'pre',s.id));
  await api.setPlayer(2,s.id);
  await assert.rejects(api.configure({mode:'stop',limit:2},s.id));
  const restored=await h.open().start();assert.equal(restored.active,2);assert.equal(restored.limit,3);
});

test('finite non-stop play counts a spill and rerolls unreadable dice without advancing player',async()=>{
  const h=setup(),api=h.open(),s=await begin(api,'free',2);
  await api.record(0,triple,'one',s.id);await api.record(0,cocked,'c',s.id);
  let p=api.read().players[0];
  assert.deepEqual([p.validCount,p.provisionalId,p.confirmedId,h.bill().p[0].r],[1,'one',null,5]);
  const r=await api.record(0,spill,'two',s.id);p=r.players[0];
  assert.deepEqual([p.validCount,p.confirmedId,p.locked,h.bill().p[0].r,r.active],[2,'two',true,11,0]);
  await assert.rejects(api.record(0,pips,'extra',s.id));
  await api.undo(0,'two',s.id);p=api.read().players[0];
  assert.deepEqual([p.validCount,p.provisionalId,p.confirmedId,p.locked,h.bill().p[0].r],[1,'one',null,false,5]);
});

test('a new spill stops the chosen player, survives reload, and can be corrected, moved or undone',async()=>{
  for(const result of [spill,oldSpill]){
    const h=setup(),api=h.open(),s=await begin(api,'stop');
    await api.record(0,miss,'miss',s.id);
    await api.record(0,result,'spill',s.id);
    const p=h.open().read().players[0];
    assert.deepEqual([p.validCount,p.locked,p.confirmedId,p.history[1].kind,p.history[1].label,p.history[1].roleIndex,h.bill().p[0].r],
      [2,true,'spill','shonben','ションベン',11,11]);
    await assert.rejects(api.record(0,triple,'extra',s.id));
    await api.adopt(0,'miss',s.id);
    await api.adopt(0,'spill',s.id);
    const moved=await api.move(0,'spill',1,s.id);
    assert.deepEqual([moved.players[0].roleIndex,moved.players[1].confirmedId,h.bill().p[1].r],[9,'spill',11]);
    await api.undo(1,'spill',s.id);
    assert.equal(h.bill().p[1].r,5);
    await api.manualRole(2,11); assert.equal(h.open().read().players[2].roleIndex,11);
  }
});

test('stored v1 and v2 unscored spills keep their original score and remain uncounted after moving',async()=>{
  for(const version of [1,2]){
    const h=setup(); h.seedLegacy(true,version);
    const api=h.open(),s=await api.start();
    const prev=s.players[1];
    assert.deepEqual([prev.validCount,prev.confirmedId,h.bill().p[1].r],[1,'old',1]);
    await assert.rejects(api.adopt(1,'old-spill',s.id));
    const moved=await api.move(1,'old-spill',0,s.id);
    assert.deepEqual([moved.players[0].validCount,moved.players[0].provisionalId,h.bill().p[0].r,h.bill().p[1].r],[0,null,5,1]);
  }
});

test('a spill cannot carry another role and normal dice or cocked throws cannot masquerade as a spill',async()=>{
  const h=setup(),api=h.open(),s=await begin(api,'stop');
  for (const result of [{...spill,roleIndex:10},{...pips,roleIndex:11},{...cocked,roleIndex:11}]) {
    await assert.rejects(api.record(0,result,'bad',s.id));
  }
  assert.equal(api.read().players[0].history.length,0);
});

test('non-misses stop early, all misses stop at limit, and unlimited free play needs manual confirmation',async()=>{
  for(const limit of [null,3]){
    const h=setup(),api=h.open(),s=await begin(api,'stop',limit);
    await api.record(0,miss,'m',s.id);
    assert.equal(api.read().players[0].confirmedId,null);
    await api.record(0,triple,'p',s.id);
    assert.equal(api.read().players[0].confirmedId,'p');assert.equal(h.bill().p[0].r,1);
  }
  const h=setup(),api=h.open(),s=await begin(api,'stop',2);
  await api.record(0,miss,'m1',s.id);await api.record(0,miss,'m2',s.id);
  assert.equal(api.read().players[0].confirmedId,'m2');assert.equal(h.bill().p[0].r,9);
  for(const limit of [null,5]){
    const h=setup(),api=h.open(),s=await begin(api,'free',limit);
    await api.record(0,miss,'m',s.id);await api.record(0,triple,'p',s.id);
    assert.equal(api.read().players[0].confirmedId,null);assert.equal(h.bill().p[0].r,5);
    await assert.rejects(api.confirm(0,'m',s.id));await api.confirm(0,'p',s.id);
    assert.equal(api.read().players[0].locked,true);assert.equal(h.bill().p[0].r,1);
  }
});

test('removing a counted throw reopens a limit-based automatic score but preserves a hand-picked score',async()=>{
  for(const handPicked of [false,true]){
    const h=setup(),api=h.open(),s=await begin(api,'free',2);
    await api.record(0,pips,'first',s.id);await api.record(0,triple,'last',s.id);
    if(handPicked) await api.adopt(0,'last',s.id);
    const moved=await api.move(0,'first',1,s.id);
    assert.deepEqual([moved.players[0].validCount,moved.players[0].confirmedId,h.bill().p[0].r],[1,handPicked?'last':null,handPicked?1:5]);
    assert.deepEqual([moved.players[1].validCount,moved.players[1].provisionalId,moved.players[1].confirmedId],[1,'first',null]);
  }
});

test('concurrent throws reserved before the final roll cannot exceed the limit or replace the score',async()=>{
  const h=setup(),api=h.open(),s=await begin(api,'free',1),stamp=s.players[0].editRevision;
  await api.record(0,triple,'winner',s.id,stamp);
  const late=await api.record(0,miss,'late',s.id,stamp),p=late.players[0];
  assert.deepEqual([p.history.length,p.validCount,p.confirmedId,h.bill().p[0].r],[2,1,'winner',1]);
  await api.setPlayer(1,s.id);await api.record(1,miss,'other',s.id);
  const moved=await api.move(0,'winner',1,s.id);
  assert.deepEqual([moved.players[0].validCount,moved.players[0].confirmedId,h.bill().p[0].r],[0,null,5]);
  assert.deepEqual([moved.players[1].validCount,moved.players[1].confirmedId,moved.players[1].history.length],[1,'other',2]);
});

test('linked throws update only the designated slot, keep exact settings, and always wait for manual handoff',async()=>{
  const h=setup(),api=h.open();
  assert.equal(api.read(),null);
  const s=await begin(api);
  assert.equal(s.active,0); assert.equal(s.players[0].name,s.players[1].name);
  let r=await api.record(0,triple,'a',s.id);
  assert.equal(r.active,0);assert.equal(r.players[0].provisionalId,'a');
  await api.record(0,miss,'b',s.id);await api.record(0,spill,'c',s.id);await api.record(0,cocked,'d',s.id);
  await api.adopt(0,'a',s.id);
  const {roundsWriteId,roundsStorageRevision,...saved}=h.bill();
  assert.equal(typeof roundsWriteId,'string');
  assert.deepEqual(saved,{...account(),p:account().p.map((p,i)=>i===0?{...p,r:1}:p)});
  r=await api.record(0,cocked,'d',s.id);
  assert.equal(r.players[0].history.length,4);assert.equal(r.players[0].selectedId,'a');assert.equal(h.bill().p[0].r,1);
  await api.setPlayer(1);r=await h.open().start('stop');
  assert.equal(r.mode,'free');assert.equal(r.active,1);assert.equal(r.players[1].history.length,0);
});

test('stop permits repeated misses and illegible throws, then respects explicit historical corrections',async()=>{
  const h=setup(),api=h.open(),s=await begin(api,'stop');
  for(let i=0;i<12;i++)await api.record(0,miss,'miss'+i,s.id);
  await api.record(0,cocked,'illegible',s.id);
  const final=await api.record(0,pips,'point',s.id);
  assert.equal(final.players[0].locked,true);
  assert.equal((await api.record(0,pips,'point',s.id)).players[0].history.length,14);
  await assert.rejects(api.record(0,triple,'extra',s.id));
  assert.equal((await api.adopt(0,'miss0')).players[0].locked,true);
  assert.equal((await api.undo(0)).players[0].selectedId,'miss0');
  assert.equal(h.bill().p[0].r,9);
  await assert.rejects(api.adopt(0,'point',s.id));
});

test('moving mistakes restores source choices and reassigns one throw to a specific duplicate name',async()=>{
  const h=setup(),api=h.open(),s=await begin(api);
  await api.record(0,triple,'a',s.id);await api.record(0,miss,'b',s.id);await api.adopt(0,'b');await api.adopt(0,'a');
  await api.setPlayer(1,s.id);await api.record(1,pips,'c',s.id);
  const r=await api.move(0,'a',1);
  assert.equal(r.players[0].selectedId,'b');assert.equal(h.bill().p[0].r,9);
  assert.equal(r.players[1].provisionalId,'a');assert.equal(r.players[1].selectedId,null);assert.equal(h.bill().p[1].r,5);
  await api.confirm(1,'a',s.id);assert.equal(h.bill().p[1].r,1);
  assert.equal(r.players[0].history.length,1);assert.equal(r.players[1].history.length,2);
  await api.undo(1);
  assert.equal(h.bill().p[1].r,5);
  await assert.rejects(api.adopt(0,'a'));
});

test('manual roles win on navigation and reload; undo restores the explicit role',async()=>{
  const h=setup(),api=h.open(),s=await begin(api,'stop');
  await api.record(0,triple,'a',s.id);await api.manualRole(0,1);
  assert.equal(api.read().players[0].locked,false);
  h.patchBill(b=>{b.p[0].r=10;b.p[0].name='新しい名前';b.total=24000;});
  await h.open().syncRoster();assert.equal(h.bill().p[0].r,10);
  await api.record(0,pips,'b',s.id);await api.undo(0);
  assert.equal(h.bill().p[0].r,10);assert.equal(h.bill().p[0].name,'新しい名前');assert.equal(h.bill().total,24000);
  await api.adopt(0,'a');
  h.patchBill(b=>{b.p[0].r=3;});
  assert.equal(api.read().players[0].selectedId,null);assert.equal(api.read().players[0].roleIndex,3);
  await h.open().syncRoster();assert.equal(h.bill().p[0].r,3);
});

test('resizing and resetting keep slot identity and reject delayed throws from old sessions',async()=>{
  const h=setup(),api=h.open(),s=await begin(api,'stop');
  await api.setPlayer(3);await api.record(3,triple,'old',s.id);
  h.patchBill(b=>{b.n=2;});const narrowed=await api.syncRoster();
  assert.equal(narrowed.players.length,2);assert.equal(narrowed.active,null);
  await assert.rejects(api.record(3,pips,'hidden',s.id));
  h.patchBill(b=>{b.n=4;});
  assert.equal(api.read().players[3].selectedId,'old');
  const fresh=await api.reset('stop');
  assert.equal(fresh.configured,false);assert.equal(fresh.active,null);
  assert.notEqual(fresh.id,s.id);assert.equal(fresh.players[3].history.length,0);assert.equal(h.bill().p[3].r,1);
  await assert.rejects(api.record(0,triple,'delayed',s.id));
});

test('an IndexedDB commit succeeds even when the bill mirror cannot be written',async()=>{
  const h=setup(),api=h.open(),s=await begin(api,'stop');h.failBill();
  const recorded=await api.record(0,triple,'once',s.id);
  assert.equal(recorded.players[0].selectedId,'once');
  assert.equal(api.read().players[0].roleIndex,1);
  assert.equal(api.readBill().p[0].r,1);
  assert.equal(h.bill().p[0].r,5);
  const r=await h.open().record(0,triple,'once',s.id);
  assert.equal(r.players[0].history.length,1);assert.equal(h.bill().p[0].r,1);
});

test('a database commit failure cannot publish a discarded roll to either mirror',async()=>{
  const h=setup(),api=h.open(),s=await begin(api,'stop');
  h.failCommit();
  await assert.rejects(api.record(0,triple,'retry',s.id));
  assert.equal(api.read().players[0].history.length,0);
  assert.equal(h.bill().p[0].r,5);
  assert.equal((await h.open().syncRoster()).players[0].history.length,0);
  assert.equal((await api.record(0,triple,'retry',s.id)).players[0].selectedId,'retry');
});

test('peers can sync committed data with both mirrors full, once per edit',async()=>{
  const peers=new Set(),messages=[];
  class Channel {
    constructor(){peers.add(this);}
    postMessage(value){
      messages.push(value);
      for(const peer of peers)if(peer!==this)peer.onmessage?.({data:value});
    }
    close(){peers.delete(this);}
  }
  const h=setup(),sender=h.open({BroadcastChannel:Channel}),receiver=h.open({BroadcastChannel:Channel});
  const s=await begin(sender,'stop');
  await receiver.syncRoster();
  messages.length=0;
  const updates=[];
  const unsubscribe=receiver.subscribe(()=>updates.push(receiver.syncRoster()));
  h.blockMirrors(true);
  await sender.record(0,triple,'again',s.id);
  await Promise.all(updates);
  assert.equal(updates.length,1);
  assert.equal(messages.length,1);
  assert.equal(typeof messages[0],'number');
  assert.equal(receiver.read().players[0].selectedId,'again');
  assert.equal(receiver.readBill().p[0].r,1);
  const reopened=h.open();
  await reopened.syncRoster();
  assert.equal(reopened.readBill().p[0].r,1);
  h.blockMirrors(false);
  await reopened.syncRoster();
  assert.equal(h.bill().p[0].r,1);
  unsubscribe();
  await sender.patchBill({total:30000});
  assert.equal(updates.length,1);
});

test('the calculator can clear all 20 roles in one action and keep history, including inactive seats',async()=>{
  const h=setup(),api=h.open();
  await api.manualRole(0,0);assert.equal(api.read(),null);
  assert.equal(await api.clearRoles(),null);assert.equal(h.bill().p[0].r,5);
  const s=await begin(api,'stop');
  await api.record(0,pips,'a',s.id);await api.setPlayer(3,s.id);await api.record(3,triple,'d',s.id);
  h.patchBill(b=>{b.n=2;b.p[19].r=10;});
  const cleared=await api.clearRoles();
  assert.equal(cleared.players[0].history[0].id,'a');assert.equal(cleared.players[0].selectedId,null);
  assert.equal(cleared.players[0].locked,false);assert.ok(h.bill().p.every(p=>p.r===5));
  h.patchBill(b=>{b.n=4;});
  assert.equal(api.read().players[3].history.length,1);assert.equal(api.read().players[3].selectedId,null);
  await api.setPlayer(0,s.id);await api.record(0,triple,'new',s.id);await api.undo(0);assert.equal(h.bill().p[0].r,5);
});

test('journal acknowledgement preserves a newer manual edit after an interrupted cleanup',async()=>{
  const h=setup(),api=h.open(),s=await begin(api,'stop');
  await api.record(0,triple,'once',s.id);h.legacyJournal(true);
  assert.equal(h.bill().p[0].r,1);
  h.patchBill(b=>{b.total=23456;b.p[0].r=5;});
  const r=await h.open().syncRoster();
  assert.equal(r.players[0].selectedId,null);assert.equal(r.players[0].locked,false);
  assert.equal(r.players[0].history.length,1);assert.equal(h.bill().p[0].r,5);assert.equal(h.bill().total,23456);
});

test('late duplicate callbacks after an undo never reinsert the removed throw',async()=>{
  const h=setup(),api=h.open(),s=await begin(api,'stop');
  await api.setPlayer(1,s.id);await api.record(1,triple,'x',s.id);await api.undo(1);
  const r=await h.open().record(1,triple,'x',s.id);
  assert.equal(r.players[1].history.length,0);assert.equal(h.bill().p[1].r,5);
});

test('a delayed automatic result is history-only after a manual edit, even to the same role',async()=>{
  const h=setup(),api=h.open(),s=await begin(api,'stop');
  for(const edit of ['manual','clear']){
    const saved=api.read().players[0].editRevision;
    if(edit==='manual')await api.manualRole(0,5);else await api.clearRoles();
    const after=await api.record(0,triple,edit,s.id,saved);
    assert.equal(after.players[0].selectedId,null);
    assert.equal(after.players[0].provisionalId,null);
    assert.equal(after.players[0].validCount,0);
    assert.equal(after.players[0].locked,false);
    assert.equal(h.bill().p[0].r,5);
    assert.equal(after.players[0].history.at(-1).id,edit);
  }
});

test('stale confirmations cannot delete a different throw or act on a new round',async()=>{
  const h=setup(),api=h.open(),s=await begin(api);
  await api.record(0,pips,'first',s.id);
  await api.record(0,miss,'second',s.id);
  await assert.rejects(api.undo(0,'first',s.id));
  assert.equal(api.read().players[0].history.length,2);
  const next=await api.reset('stop',s.id);
  await api.configure({mode:'stop',limit:1},next.id);await api.setPlayer(0,next.id);
  await api.record(0,pips,'third',next.id);
  for(const op of [()=>api.undo(0,'third',s.id),()=>api.reset('free',s.id),()=>api.setPlayer(1,s.id),()=>api.configure({mode:'stop',limit:1},s.id)])await assert.rejects(op());
  assert.equal(api.read().players[0].selectedId,'third');
  await api.undo(0,'third',next.id);
  assert.equal(api.read().players[0].history.length,0);
});

test('calculator field patches preserve newer throws, unknown legacy settings and independent edits',async()=>{
  const h=setup(),a=h.open(),b=h.open(),s=await begin(a,'stop');
  await b.record(0,triple,'w',s.id);
  await a.patchBill({total:12345,unit:1000,name:{slot:0,value:'新しい名前'}});
  await a.patchBill({n:3,rotateRole:5});
  const bill=h.bill();
  assert.deepEqual([bill.p[0].r,bill.p[0].name,bill.total,bill.unit,bill.n,bill.sentinel],[1,'新しい名前',12345,1000,3,'keep']);
  assert.equal(bill.roundingTurns[5],0);
  assert.equal(b.read().players[0].selectedId,'w');
});

test('a pending two-key write is never presented to a reader as an intentional manual override',async()=>{
  const h=setup(),api=h.open(),s=await begin(api,'stop');
  await api.record(0,triple,'pending',s.id);h.legacyJournal(false);
  const newTab=h.open();
  assert.throws(()=>newTab.read(),/未完了/);
  const recovered=await newTab.syncRoster();
  assert.equal(recovered.players[0].selectedId,'pending');
  assert.equal(h.bill().p[0].r,1);
});

test('independent renderers with stale localStorage keep every committed IndexedDB edit',async()=>{
  const indexedDB=memoryRoundDatabase();
  const createTab=()=>{
    // Each simulated renderer sees its own old native cache until explicitly
    // refreshed by the remote browser process. IndexedDB is shared.
    const cache=new Map([['chinchiro',JSON.stringify(account())]]);
    const window={indexedDB,crypto:{randomUUID},localStorage:{
      getItem:key=>cache.get(key)??null,setItem:(key,v)=>cache.set(key,v)
    }};
    vm.runInNewContext(fs.readFileSync(roundSource,'utf8'),{window});
    return window.ChinchiroRounds;
  };
  const a=createTab(),b=createTab(),s=await begin(a,'stop');
  await b.setPlayer(1,s.id);
  await Promise.all([a.record(0,triple,'one',s.id,s.players[0].editRevision),b.record(1,triple,'two',s.id),
    a.patchBill({total:1234}),b.patchBill({unit:1000})]);
  const all=await createTab().syncRoster(),bill=await a.patchBill({});
  assert.deepEqual([...all.players.slice(0,2)].map(p=>p.selectedId),['one','two']);
  assert.equal(bill.total,1234);assert.equal(bill.unit,1000);
});
