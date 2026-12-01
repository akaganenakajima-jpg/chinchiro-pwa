import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { memoryRoundDatabase } from './round-database.mjs';
import { createRoundUi } from '../src/round-ui.js';

const rounds = readFileSync(new URL('../rounds.js', import.meta.url), 'utf8');
const point = { kind: 'valid', values: [2, 2, 4], label: '4の目', roleIndex: 5 };
const miss = { kind: 'valid', values: [2, 4, 6], label: '目なし', roleIndex: 9 };
const spill = { kind: 'shonben', values: [null, 4, 6], label: 'ションベン', roleIndex: 11 };
const cocked = { kind: 'cocked', values: [null, 4, 6], label: '判定できません', roleIndex: null };

async function fixture({data = new Map(), database = memoryRoundDatabase()} = {}) {
  const nodes = new Map(), writes = [];
  const window = { indexedDB:database, localStorage: { getItem: k => data.get(k) ?? null, setItem: (k,v) => data.set(k,v) },
    navigator: {locks: {request: (_key, action) => Promise.resolve().then(action)}} };
  runInNewContext(rounds, { window });
  const store = { ...window.ChinchiroRounds };
  const state = { fail: false, confirm: false };
  store.record = (...args) => { writes.push(args); if (state.fail) return Promise.reject(Error('端末がいっぱいです')); return window.ChinchiroRounds.record(...args); };
  const element = () => ({ value:'', hidden:false, disabled:false, children:[], textContent:'', handlers:{},
    addEventListener(event, handler) { this.handlers[event] = handler; },
    replaceChildren(...children) { this.children = children; this.value = children[0]?.value ?? ''; },
    setAttribute(key, value) { this[key] = value; },
    fire(event='click', detail={}) { return this.handlers[event]({currentTarget:this,...detail}); } });
  const get = id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); };
  let seq = 0;
  const ui = createRoundUi({store, document:{getElementById:get,createElement:element},
    uniqueId:() => `ui-${++seq}`, confirm:() => state.confirm, onChange() {} });
  await ui.start();
  return {ui, store, state, get, writes, data, database};
}

async function configure(f, mode='free', limit='unlimited', custom='') {
  f.get('round-mode').value=mode; f.get('round-limit').value=limit; f.get('round-limit-custom').value=custom;
  await f.get('round-start').fire();
}
async function choose(f,slot=0) {
  f.get('round-player').value=String(slot); await f.get('round-player').fire('change');
  await f.get('round-choose').fire();
}
async function roll(f,result) { assert.equal(f.ui.reserveThrow(),true); await f.ui.finishThrow(result); }

test('setup then explicit player selection; invalid custom limits do not start play', async () => {
  const f=await fixture();
  assert.equal(f.get('round-setup').hidden,false); assert.equal(f.ui.reserveThrow(),false);
  await configure(f,'free','custom','0'); assert.equal(f.get('round-setup').hidden,false);
  await configure(f,'free','custom','2.3'); assert.equal(f.get('round-setup').hidden,false);
  await configure(f,'free','custom','4'); assert.equal(f.store.read().limit,4);
  assert.equal(f.get('round-picker').hidden,false); assert.equal(f.ui.reserveThrow(),false);
  await choose(f); assert.equal(f.ui.canThrow(),true); assert.equal(f.get('round-game').hidden,false);
});

test('unlimited play records a candidate, applies only upon confirmation, and waits for handover', async () => {
  const f=await fixture(); await configure(f); await choose(f);
  await roll(f,miss); assert.equal(f.store.read().players[0].roleIndex,5);
  assert.equal(f.get('round-confirm').hidden,false); await f.get('round-confirm').fire();
  assert.equal(f.store.read().players[0].roleIndex,9); assert.equal(f.ui.canThrow(),false);
  assert.equal(f.store.read().active,0); await f.get('round-next').fire();
  assert.equal(f.ui.reserveThrow(),false); assert.equal(f.get('round-player').value,'1');
  await choose(f,1); assert.equal(f.store.read().active,1);
});

test('finite play counts only valid rolls and stop can finalize early', async () => {
  for (const mode of ['free','stop']) {
    const f=await fixture(); await configure(f,mode,'3'); await choose(f);
    await roll(f,cocked); assert.equal(f.store.read().players[0].validCount,0);
    await roll(f,miss); await roll(f,point);
    if (mode==='free') {
      assert.equal(f.store.read().players[0].confirmedId,null); await roll(f,miss);
      assert.equal(f.store.read().players[0].roleIndex,9);
    } else assert.equal(f.store.read().players[0].roleIndex,5);
    assert.equal(f.ui.reserveThrow(),false); assert.equal(f.store.read().active,0);
  }
});

test('a spill visibly stops play or can be chosen later in free play',async()=>{
  const f=await fixture(); await configure(f,'stop'); await choose(f);
  await roll(f,spill);
  assert.match(f.get('round-status').textContent,/ションベン.*確定/);
  assert.equal(f.get('round-count').textContent,'有効 1投');
  assert.equal(f.ui.canThrow(),false);
  const reopened=await fixture(f);
  assert.equal(reopened.get('round-stored-faces').textContent,'ションベン');
  const g=await fixture(); await configure(g); await choose(g);
  await roll(g,spill); await roll(g,miss);
  g.get('round-history').value='ui-1'; await g.get('round-history').fire('change');
  assert.equal(g.get('round-adopt').disabled,false);
  await g.get('round-adopt').fire();
  assert.equal(g.store.read().players[0].roleIndex,11);
});

test('reopening resumes unfinished and finished turns; unlimited stop finalizes on a point', async () => {
  const f=await fixture(); await configure(f,'stop'); await choose(f,2); await roll(f,miss);
  const resumed=await fixture(f);
  assert.equal(resumed.get('round-game').hidden,false); assert.match(resumed.get('round-count').textContent,/1投/);
  assert.equal(resumed.ui.canThrow(),true); assert.equal(resumed.store.read().active,2);
  // IDs are per browser gesture; use the original page for the second throw.
  await roll(f,point);
  const finished=await fixture(f); assert.equal(finished.ui.canThrow(),false);
  assert.match(finished.get('round-status').textContent,/確定/);
  await finished.get('round-next').fire(); assert.equal(finished.get('round-player').value,'3');
});

test('discarding a failed throw requires confirmation and cannot leak the old throw into a reset round', async () => {
  const f=await fixture(); await configure(f); await choose(f); f.ui.reserveThrow();
  await f.store.reset('free',f.store.read().id); await f.ui.finishThrow(miss);
  assert.equal(f.get('round-discard').hidden,false); assert.equal(f.ui.canThrow(),false);
  await f.get('round-discard').fire(); assert.equal(f.get('round-discard').hidden,false);
  f.state.confirm=true; await f.get('round-discard').fire();
  assert.equal(f.get('round-setup').hidden,false); assert.equal(f.store.read().players[0].history.length,0);
});

test('a failed result binds to the original player and session, locks navigation and retries exactly once', async () => {
  const f=await fixture(); await configure(f,'free','1'); await choose(f);
  const session=f.store.read().id;
  assert.equal(f.ui.reserveThrow(),true); assert.equal(f.ui.reserveThrow(),false);
  assert.equal(f.get('round-next').disabled,true); await f.get('round-next').fire();
  let prevented=false; await f.get('round-back').fire('click',{preventDefault(){prevented=true;}}); assert.equal(prevented,true);
  await f.store.setPlayer(1); f.ui.refresh();
  f.state.fail=true; await f.ui.finishThrow(miss); assert.equal(f.ui.canThrow(),false);
  assert.equal(f.get('round-retry').hidden,false);
  f.state.fail=false; await f.get('round-retry').fire(); await f.ui.finishThrow(miss);
  assert.equal(f.writes.length,2); assert.equal(f.writes[0][2],f.writes[1][2]); assert.equal(f.writes[0][3],session);
  assert.equal(f.writes[0][4],0); assert.equal(f.store.read().players[0].history.length,1); assert.equal(f.store.read().players[1].history.length,0);
  assert.equal(f.get('round-back')['aria-disabled'],'false');
});

test('the settlement result link appears only after all four players are confirmed', async () => {
  const f=await fixture(); await configure(f,'free','1');
  for(let i=0;i<4;i++) {
    if(i) await f.get('round-next').fire();
    await choose(f,i); assert.equal(f.get('round-finish').hidden,true);
    if(i===3) f.state.fail=true;
    await roll(f,miss);
  }
  assert.equal(f.get('round-finish').hidden,true);
  f.state.fail=false; await f.get('round-retry').fire(); assert.equal(f.get('round-finish').hidden,false);
});

test('history correction, explicit reset and duplicate-name player identities survive the new sequence', async () => {
  const f=await fixture(); const people=Array.from({length:20},(_,i)=>({name:i<2?'さくら':String(i),r:5}));
  f.data.set('chinchiro',JSON.stringify({p:people,n:4,total:25000,unit:500})); f.ui.refresh();
  await configure(f);
  assert.match(f.get('round-player').children[0].textContent,/1/); assert.match(f.get('round-player').children[1].textContent,/2/);
  await choose(f); await roll(f,miss); await roll(f,point);
  f.get('round-history').value='ui-1'; await f.get('round-history').fire('change'); await f.get('round-adopt').fire();
  assert.equal(f.store.read().players[0].roleIndex,9); assert.equal(f.ui.canThrow(),false);
  f.get('round-history').value='ui-2'; await f.get('round-history').fire('change'); f.get('round-target').value='1';
  f.state.confirm=true; await f.get('round-move').fire(); assert.equal(f.store.read().players[1].history[0].id,'ui-2');
  await f.get('round-undo').fire(); assert.equal(f.store.read().players[0].history.length,0);
  f.state.confirm=false; await f.get('round-reset').fire(); assert.equal(f.store.read().configured,true);
  f.state.confirm=true; await f.get('round-reset').fire(); assert.equal(f.store.read().configured,false); assert.equal(f.get('round-setup').hidden,false);
});

test('both pages offer standalone play and linked setup, play, confirmation and fixes', () => {
  for (const path of ['../dice.html','../preview/dice.html']) {
    const html=readFileSync(new URL(path,import.meta.url),'utf8');
    for (const id of ['round-link','round-setup','round-start','round-player','round-choose','round-confirm','round-next','round-manage','round-finish','round-back']) assert.ok(html.includes('id="'+id+'"'),id);
    assert.match(html,/href="(?:\.\/dice\.html)?\?mode=split"/);
  }
});
test('a reopened confirmed score shows saved faces and never invites a locked participant to throw',async()=>{
  const f=await fixture(); await configure(f,'free','1'); await choose(f); await roll(f,point);
  assert.equal(f.get('round-game').hidden,false,'keep the live result camera after the actual roll');
  const reopened=await fixture(f);
  assert.equal(reopened.get('round-game').hidden,true);
  assert.equal(reopened.get('round-stored-faces').textContent,'2・2・4');
  assert.equal(reopened.get('round-gesture-steps').hidden,true);
  await reopened.store.manualRole(0,10); reopened.ui.refresh();
  assert.equal(reopened.get('round-game').hidden,true);
  assert.match(reopened.get('round-status').textContent,/手入力/);
});
