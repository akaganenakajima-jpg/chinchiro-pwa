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
  const state = { fail: false, confirm: false }, visits = [], turns = [];
  store.record = (...args) => { writes.push(args); if (state.fail) return Promise.reject(Error('端末がいっぱいです')); return window.ChinchiroRounds.record(...args); };
  const element = () => ({ value:'', hidden:false, disabled:false, children:[], textContent:'', handlers:{},
    addEventListener(event, handler) { this.handlers[event] = handler; },
    replaceChildren(...children) { this.children = children; this.value = children[0]?.value ?? ''; },
    setAttribute(key, value) { this[key] = value; },
    fire(event='click', detail={}) { return this.handlers[event]({currentTarget:this,...detail}); } });
  const get = id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); };
  let seq = 0;
  const ui = createRoundUi({store, document:{getElementById:get,createElement:element},
    uniqueId:() => `ui-${++seq}`, confirm:() => state.confirm, navigate:href => visits.push(href), onTurn:slot => turns.push(slot), onChange() {} });
  await ui.start();
  return {ui, store, state, get, writes, data, database, visits, turns};
}

async function configure(f, mode='free', limit='unlimited', custom='') {
  if (f.get('round-setup').hidden) await f.get('round-rules-edit').fire();
  f.get('round-mode').value=mode; f.get('round-limit').value=limit; f.get('round-limit-custom').value=custom;
  await f.get('round-start').fire();
}
const chips = f => f.get('round-roster').children;
async function choose(f,slot=0) { await chips(f)[slot].fire(); }
async function roll(f,result) { assert.equal(f.ui.reserveThrow(),true); await f.ui.finishThrow(result); }

test('opens straight on the first participant with the default rules and no picker', async () => {
  const f=await fixture(); const round=f.store.read();
  assert.equal(round.configured,true); assert.equal(round.mode,'free'); assert.equal(round.limit,null); assert.equal(round.active,0);
  assert.equal(f.get('round-setup').hidden,true); assert.equal(f.get('round-game').hidden,false); assert.equal(f.ui.canThrow(),true);
  assert.equal(chips(f).length,4); assert.equal(chips(f)[0]['aria-current'],'true'); assert.equal(chips(f)[1]['aria-current'],'false');
  assert.match(f.get('round-rules').textContent,/出目ストなし.*無制限/);
});

test('rules change only before the first throw; invalid custom limits keep the old rules', async () => {
  const f=await fixture(); assert.equal(f.get('round-rules-edit').hidden,false);
  await f.get('round-rules-edit').fire(); assert.equal(f.get('round-setup').hidden,false); assert.equal(f.ui.canThrow(),false);
  await configure(f,'free','custom','0'); assert.equal(f.get('round-setup').hidden,false); assert.equal(f.store.read().limit,null);
  await configure(f,'free','custom','2.3'); assert.equal(f.get('round-setup').hidden,false);
  await configure(f,'stop','custom','4'); const round=f.store.read();
  assert.equal(round.limit,4); assert.equal(round.mode,'stop'); assert.equal(round.active,0);
  assert.equal(f.get('round-setup').hidden,true); assert.equal(f.ui.canThrow(),true);
  await roll(f,miss); assert.equal(f.get('round-rules-edit').hidden,true);
});

test('one tap confirms the throw and hands the turn to the next open participant', async () => {
  const f=await fixture();
  await roll(f,miss); assert.equal(f.store.read().players[0].roleIndex,5);
  assert.equal(f.get('round-confirm').hidden,false); assert.match(f.get('round-confirm').textContent,/確定して Bさんへ/);
  await f.get('round-confirm').fire();
  const round=f.store.read(); assert.equal(round.players[0].roleIndex,9); assert.equal(round.active,1);
  assert.equal(f.ui.canThrow(),true); assert.equal(chips(f)[0]['aria-label'],'Aさん・目なし');
  await choose(f,3); assert.equal(f.store.read().active,3);
  await roll(f,point); assert.match(f.get('round-confirm').textContent,/Bさんへ/);
});

test('the last confirmation returns to the bill without another tap', async () => {
  const f=await fixture();
  for (let i=0;i<4;i++) {
    await roll(f,i===3?point:miss);
    if (i===3) assert.match(f.get('round-confirm').textContent,/割り勘/);
    await f.get('round-confirm').fire();
  }
  assert.deepEqual(f.visits,['./index.html']); assert.equal(f.get('round-finish').hidden,false);
  assert.equal(JSON.stringify(f.store.read().players.map(p=>p.roleIndex)),'[9,9,9,5]');
});

test('finite rules finish a turn on their own and offer the next participant directly', async () => {
  const f=await fixture(); await configure(f,'free','1');
  await roll(f,miss); assert.equal(f.get('round-confirm').hidden,true);
  assert.equal(f.get('round-next').hidden,false); assert.match(f.get('round-next').textContent,/Bさんの番へ/);
  await f.get('round-next').fire(); assert.equal(f.store.read().active,1); assert.equal(f.ui.canThrow(),true);
});

test('finite play counts only valid rolls and stop can finalize early', async () => {
  for (const mode of ['free','stop']) {
    const f=await fixture(); await configure(f,mode,'3');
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
  const f=await fixture(); await configure(f,'stop');
  await roll(f,spill);
  assert.match(f.get('round-status').textContent,/ションベン.*確定/);
  assert.equal(f.get('round-count').textContent,'有効 1投');
  assert.equal(f.ui.canThrow(),false);
  const reopened=await fixture(f);
  assert.equal(reopened.get('round-stored-faces').textContent,'ションベン');
  const g=await fixture();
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
  await finished.get('round-next').fire(); assert.equal(finished.store.read().active,3);
});

test('discarding a failed throw requires confirmation and cannot leak the old throw into a reset round', async () => {
  const f=await fixture(); f.ui.reserveThrow();
  await f.store.reset('free',f.store.read().id); await f.ui.finishThrow(miss);
  assert.equal(f.get('round-discard').hidden,false); assert.equal(f.ui.canThrow(),false);
  await f.get('round-discard').fire(); assert.equal(f.get('round-discard').hidden,false);
  f.state.confirm=true; await f.get('round-discard').fire();
  assert.equal(f.store.read().configured,true); assert.equal(f.store.read().active,0); assert.equal(f.store.read().players[0].history.length,0);
});

test('a failed result binds to the original player and session, locks navigation and retries exactly once', async () => {
  const f=await fixture(); await configure(f,'free','1');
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
    assert.equal(f.store.read().active,i); assert.equal(f.get('round-finish').hidden,true);
    if(i===3) f.state.fail=true;
    await roll(f,miss);
  }
  assert.equal(f.get('round-finish').hidden,true);
  f.state.fail=false; await f.get('round-retry').fire(); assert.equal(f.get('round-finish').hidden,false);
});

test('history correction, explicit reset and duplicate-name player identities survive the new sequence', async () => {
  const f=await fixture(); const people=Array.from({length:20},(_,i)=>({name:i<2?'さくら':String(i),r:5}));
  f.data.set('chinchiro',JSON.stringify({p:people,n:4,total:25000,unit:500})); f.ui.refresh();
  assert.match(chips(f)[0]['aria-label'],/^1番・さくら/); assert.match(chips(f)[1]['aria-label'],/^2番・さくら/);
  await choose(f); await roll(f,miss); await roll(f,point);
  f.get('round-history').value='ui-1'; await f.get('round-history').fire('change'); await f.get('round-adopt').fire();
  assert.equal(f.store.read().players[0].roleIndex,9); assert.equal(f.ui.canThrow(),false);
  f.get('round-history').value='ui-2'; await f.get('round-history').fire('change'); f.get('round-target').value='1';
  f.state.confirm=true; await f.get('round-move').fire(); assert.equal(f.store.read().players[1].history[0].id,'ui-2');
  await f.get('round-undo').fire(); assert.equal(f.store.read().players[0].history.length,0);
  f.state.confirm=false; await f.get('round-reset').fire(); assert.equal(f.store.read().configured,true);
  f.state.confirm=true; await f.get('round-reset').fire();
  const fresh=f.store.read(); assert.equal(fresh.configured,true); assert.equal(fresh.active,0); assert.equal(fresh.players[0].history.length,0);
});

test('both pages offer standalone play and linked setup, play, confirmation and fixes', () => {
  const ids={'../dice.html':['round-link','round-setup','round-start','round-rules-edit','round-roster','round-confirm','round-next','round-manage','round-finish','round-back'],
    '../preview/dice.html':['round-link','round-setup','round-start','round-player','round-choose','round-confirm','round-next','round-manage','round-finish','round-back']};
  for (const [path,list] of Object.entries(ids)) {
    const html=readFileSync(new URL(path,import.meta.url),'utf8');
    for (const id of list) assert.ok(html.includes('id="'+id+'"'),id);
    assert.match(html,/href="(?:\.\/dice\.html)?\?mode=split"/);
  }
  assert.ok(!readFileSync(new URL('../dice.html',import.meta.url),'utf8').includes('id="round-picker"'));
});
test('a reopened confirmed score shows saved faces and never invites a locked participant to throw',async()=>{
  const f=await fixture(); await configure(f,'free','1'); await roll(f,point);
  assert.equal(f.get('round-game').hidden,false,'keep the live result camera after the actual roll');
  const reopened=await fixture(f);
  assert.equal(reopened.get('round-game').hidden,true);
  assert.equal(reopened.get('round-stored-faces').textContent,'2・2・4');
  assert.equal(reopened.get('round-gesture-steps').hidden,true);
  await reopened.store.manualRole(0,10); reopened.ui.refresh();
  assert.equal(reopened.get('round-game').hidden,true);
  assert.match(reopened.get('round-status').textContent,/手入力/);
});

test('the previous result is cleared whenever the turn moves to someone else', async () => {
  const f=await fixture(); f.turns.length=0;
  await roll(f,miss); await f.get('round-confirm').fire(); assert.deepEqual([...f.turns],[1]);
  await choose(f,3); assert.deepEqual([...f.turns],[1,3]);
  await choose(f,3); assert.deepEqual([...f.turns],[1,3]);
});
