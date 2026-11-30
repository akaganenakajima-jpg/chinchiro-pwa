import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createRoundUi } from '../src/round-ui.js';

const rounds = readFileSync(new URL('../rounds.js', import.meta.url), 'utf8');
const point = { kind: 'valid', values: [2, 2, 4], label: '4の目', roleIndex: 5 };
const miss = { kind: 'valid', values: [2, 4, 6], label: '目なし', roleIndex: 9 };
const spill = { kind: 'shonben', values: [2, 4, 6], label: 'しょんべん', roleIndex: null };

async function fixture() {
  const data = new Map(), nodes = new Map(), writes = [];
  const window = { localStorage: { getItem: k => data.get(k) ?? null, setItem: (k,v) => data.set(k,v) },
    navigator: {locks: {request: (_key, action) => Promise.resolve().then(action)}} };
  runInNewContext(rounds, { window });
  const store = { ...window.ChinchiroRounds };
  const state = { fail: false, confirm: false };
  store.record = (...args) => { writes.push(args); if (state.fail) return Promise.reject(Error('端末がいっぱいです')); return window.ChinchiroRounds.record(...args); };
  const element = () => ({ value:'', hidden:false, disabled:false, children:[], textContent:'', handlers:{},
    addEventListener(event, handler) { this.handlers[event] = handler; },
    replaceChildren(...children) { this.children = children; this.value = children[0]?.value ?? ''; },
    setAttribute(key, value) { this[key] = value; },
    fire(event='click') { return this.handlers[event]({currentTarget:this}); } });
  const get = id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); };
  let seq = 0;
  const ui = createRoundUi({store, document:{getElementById:get,createElement:element},
    uniqueId:() => `ui-${++seq}`, confirm:() => state.confirm, onChange() {} });
  await ui.start();
  return {ui, store, state, get, writes,data};
}

test('an in-flight throw belongs to the player and session at pickup; failed save retries the same ID', async () => {
  const { ui, store, state, get, writes } = await fixture();
  const session = store.read().id;
  assert.equal(ui.reserveThrow(), true); assert.equal(ui.reserveThrow(), false);
  assert.equal(get('round-next').disabled, true); await get('round-next').fire();
  assert.equal(store.read().active, 0);
  await store.setPlayer(1); ui.refresh();
  state.fail = true; await ui.finishThrow(point); assert.equal(ui.canThrow(), false);
  assert.equal(get('round-retry').hidden, false);
  state.fail = false; await get('round-retry').fire(); await ui.finishThrow(point);
  assert.equal(writes.length, 2); assert.equal(writes[0][0], 0);
  assert.equal(writes[0][2], writes[1][2]); assert.equal(writes[0][3], session);
  assert.equal(writes[0][4], 0, 'freeze manual edit revision at pickup');
  assert.equal(store.read().players[0].history.length, 1); assert.equal(store.read().players[1].history.length, 0);
  assert.equal(ui.canThrow(), true);
});

test('duplicate names can be distinguished at pickup, reassignment and confirmation', async () => {
  const {ui,store,get,data} = await fixture();
  const people = Array.from({length:20},(_,n) => ({ name:n < 2 ? 'さくら' : String(n),r:5 }));
  data.set('chinchiro',JSON.stringify({p:people,n:4,total:20000,unit:500}));
  ui.refresh();
  const players = get('round-player').children.map(option => option.textContent);
  assert.notEqual(players[0], players[1]);
  assert.match(players[0],/1/); assert.match(players[1],/2/);
  assert.equal(players[2],'2');
  assert.match(get('round-target').children[0].textContent,/2/);
  ui.reserveThrow(); await ui.finishThrow(point);
  assert.match(get('round-result-owner').textContent,/1/);
  const calls = [];
  for (const key of ['undo','move','setPlayer','adopt','reset','setMode']) {
    const original = store[key];
    store[key] = (...args) => { calls.push([key,...args]); return original(...args); };
  }
  await get('round-next').fire();
  assert.deepEqual(calls[0],['setPlayer',1,store.read().id]);
});

test('stop mode allows misses and spills, blocks a point, and requires explicit handover', async () => {
  const { ui,store,get } = await fixture();
  get('round-mode').value = 'stop'; await get('round-mode').fire('change');
  for (const result of [spill,miss,point]) { assert.equal(ui.reserveThrow(),true); await ui.finishThrow(result); }
  assert.equal(store.read().active,0); assert.equal(ui.reserveThrow(),false);
  assert.match(get('round-status').textContent,/交代/);
  await get('round-next').fire(); assert.equal(store.read().active,1);
  assert.equal(ui.reserveThrow(),true); ui.cancelThrow(); assert.equal(ui.canThrow(),true);
  assert.equal(get('round-prev').disabled,false);
});

test('clearing saved data in another tab offers recovery and cannot attach a previous throw to the new session', async () => {
  const {ui,store,get,data,state} = await fixture();
  const originalId = store.read().id;
  data.clear(); ui.refresh();
  assert.equal(ui.canThrow(), false); assert.equal(get('round-retry').hidden,false);
  await get('round-retry').fire(); assert.notEqual(store.read().id,originalId);
  ui.reserveThrow(); await store.reset(); await ui.finishThrow(point);
  assert.equal(ui.canThrow(),false); assert.equal(get('round-discard').hidden,false);
  assert.equal(store.read().players[0].history.length,0);
  await get('round-discard').fire(); assert.equal(ui.canThrow(),false);
  state.confirm=true; await get('round-discard').fire(); assert.equal(ui.canThrow(),true);
});

test('history lets players adopt a previous roll, transfer a throw, undo and reset with confirmation', async () => {
  const {ui,store,get,state} = await fixture();
  for (const result of [miss,point]) { ui.reserveThrow(); await ui.finishThrow(result); }
  get('round-history').value = 'ui-1'; await get('round-history').fire('change'); await get('round-adopt').fire();
  assert.equal(store.read().players[0].roleIndex,9);
  get('round-history').value = 'ui-2'; await get('round-history').fire('change');
  get('round-target').value = '1'; state.confirm = true; await get('round-move').fire();
  assert.equal(store.read().players[1].selectedId,'ui-2'); assert.equal(store.read().active,0);
  await get('round-undo').fire(); assert.equal(store.read().players[0].history.length,0);
  state.confirm = false; await get('round-reset').fire(); assert.equal(store.read().players[1].history.length,1);
  state.confirm = true; await get('round-reset').fire(); assert.equal(store.read().players[1].history.length,0);
});

test('both game pages offer standalone and linked paths and correction controls', () => {
  for (const path of ['../dice.html','../preview/dice.html']) {
    const html = readFileSync(new URL(path,import.meta.url),'utf8');
    for (const id of ['round-link','round-panel','round-prev','round-next','round-player','round-mode','round-manage','round-history','round-finish']) assert.ok(html.includes(`id="${id}"`), id);
    assert.match(html,/href="(?:\.\/dice\.html)?\?mode=split"/);
  }
});
