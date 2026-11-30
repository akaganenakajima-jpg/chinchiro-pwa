import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';

const roundSource = new URL('../rounds.js', import.meta.url);
const account = () => ({
  total: 20000, unit: 500, n: 4, roundingTurns: { 5: 1 }, sentinel: 'keep',
  p: Array.from({ length: 20 }, (_, i) => ({ name: ['同名','同名','C','D'][i] || '控え', r: 5 })),
});
function setup() {
  const data = new Map([['chinchiro', JSON.stringify(account())]]);
  let failBillOnce = false, failCleanupOnce = false;
  const storage = {
    getItem: key => data.get(key) ?? null,
    setItem(key, value) {
      if (failBillOnce && key === 'chinchiro') { failBillOnce=false; throw Error('保存領域不足'); }
      if (failCleanupOnce && key === 'chinchiro-rounds-v1' && JSON.parse(data.get(key)??'{}').pending && !JSON.parse(value).pending) {
        failCleanupOnce=false; throw Error('画面の中断');
      }
      data.set(key,String(value));
    },
  };
  function open() {
    const win = { localStorage:storage, crypto:{ randomUUID }, navigator:{ locks:{ request:(_name,action)=>Promise.resolve().then(action) } } };
    vm.runInNewContext(fs.readFileSync(roundSource,'utf8'),{ window:win });
    return win.ChinchiroRounds;
  }
  const bill = () => JSON.parse(data.get('chinchiro'));
  const patchBill = change => {const b=bill();change(b);data.set('chinchiro',JSON.stringify(b));};
  return { open,bill,patchBill,failBill:() => {failBillOnce=true;}, failCleanup:()=>{failCleanupOnce=true;} };
}
const pips = {kind:'valid',values:[4,2,2],label:'4の目',roleIndex:5};
const triple = {kind:'valid',values:[2,2,2],label:'アラシ',roleIndex:1};

test('an older triple in saved history displays as アラシ', async () => {
  const h=setup(), api=h.open(), s=await api.start('free');
  await api.record(0,{...triple,label:'ゾロ目'},'previous-triple',s.id);
  const player=h.open().read().players[0];
  assert.equal(player.history[0].label,'アラシ');
  assert.equal(player.selectedId,'previous-triple');
  assert.equal(h.bill().p[0].r,1);
});
const miss = {kind:'valid',values:[2,4,6],label:'目なし',roleIndex:9};
const spill = {kind:'shonben',values:[3,1,5],label:'しょんべん',roleIndex:null};
const cocked = {kind:'cocked',values:[null,3,5],label:'判定できません',roleIndex:null};

test('linked throws update only the designated slot, keep exact settings, and always wait for manual handoff',async()=>{
  const h=setup(),api=h.open();
  assert.equal(api.read(),null);
  const s=await api.start('free');
  assert.equal(s.active,0); assert.equal(s.players[0].name,s.players[1].name);
  let r=await api.record(0,triple,'a',s.id);
  assert.equal(r.active,0);assert.equal(r.players[0].selectedId,'a');
  const {roundsWriteId,...saved}=h.bill();
  assert.equal(typeof roundsWriteId,'string');
  assert.deepEqual(saved,{...account(),p:account().p.map((p,i)=>i===0?{...p,r:1}:p)});
  await api.record(0,miss,'b',s.id);await api.record(0,spill,'c',s.id);await api.record(0,cocked,'d',s.id);
  r=await api.record(0,cocked,'d',s.id);
  assert.equal(r.players[0].history.length,4);assert.equal(r.players[0].selectedId,'b');assert.equal(h.bill().p[0].r,9);
  await api.setPlayer(1);r=await h.open().start('stop');
  assert.equal(r.mode,'free');assert.equal(r.active,1);assert.equal(r.players[1].history.length,0);
});

test('stop permits repeated misses and illegible throws, then blocks an extra roll until a correction or free mode',async()=>{
  const h=setup(),api=h.open(),s=await api.start('stop');
  for(let i=0;i<12;i++)await api.record(0,miss,'miss'+i,s.id);
  await api.record(0,spill,'spill',s.id);
  const final=await api.record(0,pips,'point',s.id);
  assert.equal(final.players[0].locked,true);
  assert.equal((await api.record(0,pips,'point',s.id)).players[0].history.length,14);
  await assert.rejects(api.record(0,triple,'extra',s.id));
  assert.equal((await api.adopt(0,'miss0')).players[0].locked,false);
  await api.record(0,triple,'next',s.id);
  assert.equal((await api.undo(0)).players[0].selectedId,'miss0');
  assert.equal(h.bill().p[0].r,9);
  await api.adopt(0,'point');assert.equal((await api.setMode('free')).players[0].locked,false);
});

test('moving mistakes restores source choices and reassigns one throw to a specific duplicate name',async()=>{
  const h=setup(),api=h.open(),s=await api.start();
  await api.record(0,triple,'a',s.id);await api.record(0,miss,'b',s.id);await api.adopt(0,'a');
  await api.record(1,pips,'c',s.id);
  const r=await api.move(0,'a',1);
  assert.equal(r.players[0].selectedId,'b');assert.equal(h.bill().p[0].r,9);
  assert.equal(r.players[1].selectedId,'a');assert.equal(h.bill().p[1].r,1);
  assert.equal(r.players[0].history.length,1);assert.equal(r.players[1].history.length,2);
  await api.undo(1);
  assert.equal(h.bill().p[1].r,5);
  await assert.rejects(api.adopt(0,'a'));
});

test('manual roles win on navigation and reload; undo restores the explicit role',async()=>{
  const h=setup(),api=h.open(),s=await api.start('stop');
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
  const h=setup(),api=h.open(),s=await api.start();
  await api.setPlayer(3);await api.record(3,triple,'old',s.id);
  h.patchBill(b=>{b.n=2;});const narrowed=await api.syncRoster();
  assert.equal(narrowed.players.length,2);assert.equal(narrowed.active,1);
  await assert.rejects(api.record(3,pips,'hidden',s.id));
  h.patchBill(b=>{b.n=4;});
  assert.equal(api.read().players[3].selectedId,'old');
  const fresh=await api.reset('stop');
  assert.notEqual(fresh.id,s.id);assert.equal(fresh.players[3].history.length,0);assert.equal(h.bill().p[3].r,1);
  await assert.rejects(api.record(0,triple,'delayed',s.id));
});

test('a partially saved throw can be safely recovered without duplicating it',async()=>{
  const h=setup(),api=h.open(),s=await api.start();h.failBill();
  await assert.rejects(api.record(0,triple,'once',s.id));
  const r=await h.open().record(0,triple,'once',s.id);
  assert.equal(r.players[0].history.length,1);assert.equal(h.bill().p[0].r,1);
});

test('the calculator can clear all 20 roles in one action and keep history, including inactive seats',async()=>{
  const h=setup(),api=h.open();
  await api.manualRole(0,0);assert.equal(api.read(),null);
  assert.equal(await api.clearRoles(),null);assert.equal(h.bill().p[0].r,5);
  const s=await api.start('stop');
  await api.record(0,pips,'a',s.id);await api.record(3,triple,'d',s.id);
  h.patchBill(b=>{b.n=2;b.p[19].r=10;});
  const cleared=await api.clearRoles();
  assert.equal(cleared.players[0].history[0].id,'a');assert.equal(cleared.players[0].selectedId,null);
  assert.equal(cleared.players[0].locked,false);assert.ok(h.bill().p.every(p=>p.r===5));
  h.patchBill(b=>{b.n=4;});
  assert.equal(api.read().players[3].history.length,1);assert.equal(api.read().players[3].selectedId,null);
  await api.record(0,triple,'new',s.id);await api.undo(0);assert.equal(h.bill().p[0].r,5);
});

test('journal acknowledgement preserves a newer manual edit after an interrupted cleanup',async()=>{
  const h=setup(),api=h.open(),s=await api.start('stop');
  h.failCleanup();await assert.rejects(api.record(0,triple,'once',s.id));
  assert.equal(h.bill().p[0].r,1);
  h.patchBill(b=>{b.total=23456;b.p[0].r=5;});
  const r=await h.open().syncRoster();
  assert.equal(r.players[0].selectedId,null);assert.equal(r.players[0].locked,false);
  assert.equal(r.players[0].history.length,1);assert.equal(h.bill().p[0].r,5);assert.equal(h.bill().total,23456);
});

test('late duplicate callbacks after an undo never reinsert the removed throw',async()=>{
  const h=setup(),api=h.open(),s=await api.start();
  await api.record(1,triple,'x',s.id);await api.undo(1);
  const r=await h.open().record(1,triple,'x',s.id);
  assert.equal(r.players[1].history.length,0);assert.equal(h.bill().p[1].r,5);
});

test('a delayed automatic result is history-only after a manual edit, even to the same role',async()=>{
  const h=setup(),api=h.open(),s=await api.start('stop');
  for(const edit of ['manual','clear']){
    const saved=api.read().players[0].editRevision;
    if(edit==='manual')await api.manualRole(0,5);else await api.clearRoles();
    const after=await api.record(0,triple,edit,s.id,saved);
    assert.equal(after.players[0].selectedId,null);
    assert.equal(after.players[0].locked,false);
    assert.equal(h.bill().p[0].r,5);
    assert.equal(after.players[0].history.at(-1).id,edit);
  }
});

test('stale confirmations cannot delete a different throw or act on a new round',async()=>{
  const h=setup(),api=h.open(),s=await api.start();
  await api.record(0,pips,'first',s.id);
  await api.record(0,miss,'second',s.id);
  await assert.rejects(api.undo(0,'first',s.id));
  assert.equal(api.read().players[0].history.length,2);
  const next=await api.reset('stop',s.id);
  await api.record(0,pips,'third',next.id);
  for(const op of [()=>api.undo(0,'third',s.id),()=>api.reset('free',s.id),()=>api.setPlayer(1,s.id),()=>api.setMode('free',s.id)])await assert.rejects(op());
  assert.equal(api.read().players[0].selectedId,'third');
  await api.undo(0,'third',next.id);
  assert.equal(api.read().players[0].history.length,0);
});

test('calculator field patches preserve newer throws, unknown legacy settings and independent edits',async()=>{
  const h=setup(),a=h.open(),b=h.open(),s=await a.start();
  await b.record(0,triple,'w',s.id);
  await a.patchBill({total:12345,unit:1000,name:{slot:0,value:'新しい名前'}});
  await a.patchBill({n:3,rotateRole:5});
  const bill=h.bill();
  assert.deepEqual([bill.p[0].r,bill.p[0].name,bill.total,bill.unit,bill.n,bill.sentinel],[1,'新しい名前',12345,1000,3,'keep']);
  assert.equal(bill.roundingTurns[5],0);
  assert.equal(b.read().players[0].selectedId,'w');
});

test('a pending two-key write is never presented to a reader as an intentional manual override',async()=>{
  const h=setup(),api=h.open(),s=await api.start();
  h.failBill();
  await assert.rejects(api.record(0,triple,'pending',s.id));
  const newTab=h.open();
  assert.throws(()=>newTab.read(),/未完了/);
  const recovered=await newTab.syncRoster();
  assert.equal(recovered.players[0].selectedId,'pending');
  assert.equal(h.bill().p[0].r,1);
});

test('independent renderers with stale localStorage keep every committed IndexedDB edit',async()=>{
  let committed, queue=Promise.resolve();
  const db={createObjectStore(){},transaction(){
    let finish;
    const done=new Promise(resolve=>{finish=resolve;});
    const active=queue;queue=done;
    const tx={abort(){tx.onabort();finish();},objectStore(){return {
      get(){
        const request={};
        active.then(()=>{
          request.result=structuredClone(committed); request.onsuccess();
          queueMicrotask(()=>{tx.oncomplete();finish();});
        });
        return request;
      },
      put(value){
        committed=structuredClone(value);const request={};
        queueMicrotask(()=>request.onsuccess());return request;
      }
    };}};
    return tx;
  }};
  const indexedDB={open(){const request={result:db};queueMicrotask(()=>request.onsuccess());return request;}};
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
  const a=createTab(),b=createTab(),s=await a.start();
  await Promise.all([a.record(0,triple,'one',s.id),b.record(1,triple,'two',s.id),
    a.patchBill({total:1234}),b.patchBill({unit:1000})]);
  const all=await createTab().syncRoster(),bill=await a.patchBill({});
  assert.deepEqual([...all.players.slice(0,2)].map(p=>p.selectedId),['one','two']);
  assert.equal(bill.total,1234);assert.equal(bill.unit,1000);
});
