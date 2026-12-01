import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function load(file = 'index.html', stored = null, countSearch = false) {
  const html = fs.readFileSync(file, 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const ctx = vm.createContext({ document: { getElementById() {} }, localStorage: { getItem: () => stored && JSON.stringify(stored) } });
  let core=script.slice(0, script.indexOf('function render()'));
  if(countSearch)core=core.replace('function share(j,remaining,previous){','function share(j,remaining,previous){globalThis.shareCalls=(globalThis.shareCalls||0)+1;');
  vm.runInContext(core, ctx);
  return { html, ctx, calculate(total, unit, roles) {
    const p = Array.from({ length: 20 }, (_, i) => ({ name: String(i), r: roles[i] ?? 5 }));
    return vm.runInContext(`state=${JSON.stringify({ total, unit, n: roles.length, p })};calc()`, ctx);
  } };
}

test('equal Hifumi payments retain requested units in the reported 20,000 yen case', () => {
  const app = load();
  const expected = { 1: [1250,3750,7500,7500], 10: [1250,3750,7500,7500],
    100: [1200,3800,7500,7500], 500: [1000,4000,7500,7500], 1000: [1000,3000,8000,8000] };
  for (const unit of [1,10,100,500,1000]) {
    assert.deepEqual(Array.from(app.calculate(20000, unit, [1,5,10,10])), expected[unit], `${unit} yen unit`);
  }
});

test('one yen remainder can use another role without breaking equal Hifumi payments', () => {
  const app = load();
  const expected = { 1: [1250,3751,7500,7500], 10: [1250,3751,7500,7500],
    100: [1201,3800,7500,7500], 500: [1001,4000,7500,7500], 1000: [1000,3001,8000,8000] };
  for (const unit of [1,10,100,500,1000]) {
    assert.deepEqual(Array.from(app.calculate(20001, unit, [1,5,10,10])), expected[unit]);
  }
});

test('a sub-unit remainder may be shared between entire roles to preserve equality', () => {
  const app = load();
  assert.deepEqual(Array.from(app.calculate(205,10,[1,1,5,5,5])),[11,11,61,61,61]);
});

test('indivisible yen below one unit are shared among the lowest tied payments',()=>{
  const app=load();
  assert.deepEqual(Array.from(app.calculate(998,1000,[0,5,5,5])),[0,333,333,332]);
  assert.deepEqual(Array.from(app.calculate(19999,1000,[5,5,5])),[7000,6500,6499]);
  assert.deepEqual(Array.from(app.calculate(8,10,[5,5,5])),[3,3,2]);
});

test('20-person remainder searches prune unaffordable later roles without changing payments', t => {
  const cases=[
    {total:3997,counts:[2,2,2,2,2,2,2,3,3],expected:[58,58,58,58,58,58,59,59,59,59,59,59,59,59,59,59,59,1000,1000,1000]},
    {total:9997,counts:[1,2,2,2,2,2,2,2,2,3],expected:[90,90,90,90,90,90,90,91,91,91,91,1000,1000,1000,1000,1000,1000,1001,1001,1001]},
  ];
  for(const file of ['index.html','preview/index.html'])for(const sample of cases){
    const app=load(file,null,true);
    const roles=sample.counts.flatMap((count,index)=>Array(count).fill(index+1));
    const start=performance.now();
    const a=app.calculate(sample.total,1000,roles);
    const elapsed=performance.now()-start;
    assert.deepEqual(Array.from(a),sample.expected);
    // A deterministic work bound avoids flaky wall-clock limits on busy CI.
    assert.ok(app.ctx.shareCalls<1000,`searched ${app.ctx.shareCalls} states`);
    t.diagnostic(`${file} / ${sample.total} yen: ${elapsed.toFixed(2)} ms, ${app.ctx.shareCalls} search calls`);
  }
});

test('indivisible equal roles keep the selected unit with at most one-unit difference and an explanation', () => {
  const app = load();
  for (const unit of [1,10,100,500,1000]) for (const total of [1,19999,20000,20001]) {
    const a = app.calculate(total, unit, [5,5,5]);
    assert.equal(a.reduce((x,y) => x+y, 0), total);
    assert.ok(Math.max(...a)-Math.min(...a) <= unit);
    if (total % 3) assert.ok(vm.runInContext('settlementNotice', app.ctx).includes('同じ役'));
    if (total % unit === 0) a.forEach(x => assert.equal(x % unit, 0));
  }
});

test('500 yen selection, restored settings, explanation and copied explanation are wired in both pages', () => {
  for (const file of ['index.html','preview/index.html']) {
    const { html } = load(file);
    assert.match(html, /value="500">500円単位/);
    assert.match(html, /\[1,10,100,500,1000\]\.includes\(saved.unit\)/);
    assert.match(html, /id="rounding-note"/);
    assert.match(html, /\$\('rounding-note'\)\.textContent=settlementNotice/);
    assert.match(html, /settlementNotice\?'\\n'\+settlementNotice/);
  }
});

test('stored 500 yen settings survive reload and copied results include the selected unit and adjustment', async () => {
  for (const file of ['index.html','preview/index.html']) {
    const p=Array.from({length:20},()=>({name:'A',r:5}));
    for(const unit of [1,10,100,500,1000]) {
      const app=load(file,{total:20000,unit,n:4,p});
      assert.equal(vm.runInContext('state.unit',app.ctx),unit);
    }
    assert.equal(vm.runInContext('state.unit',load(file,{total:20000,unit:3,n:4,p}).ctx),1);
    const app=load(file);
    app.calculate(20001,500,[1,5,10,10]);
    let copied;
    const button={};
    app.ctx.document.getElementById=()=>button;
    app.ctx.navigator={clipboard:{writeText:async text=>{copied=text;}}};
    const handler=app.html.match(/\$\('copy'\)\.onclick=(async\(\)=>\{[\s\S]*?\});\$\('rules'\)/)[1];
    await vm.runInContext(`(${handler})()`,app.ctx);
    assert.match(copied,/精算単位 500円/);
    assert.match(copied,/合計 20,001円/);
    assert.ok(copied.includes(vm.runInContext('settlementNotice',app.ctx)));
    assert.equal(button.textContent,'コピー済み');
  }
});

test('new shonben scores between no point and hifumi and saved hifumi stays hifumi', async () => {
  for (const file of ['index.html','preview/index.html']) {
    const saved={total:17100,unit:100,n:3,p:Array.from({length:20},(_,i)=>({name:'席'+i,r:[10,9,11][i]??5}))};
    const app=load(file,saved);
    assert.deepEqual(Array.from(vm.runInContext('calc()',app.ctx)), [6000,5400,5700]);
    let copied;
    app.ctx.document.getElementById=()=>({});
    app.ctx.navigator={clipboard:{writeText:async text=>{copied=text;}}};
    const handler=app.html.match(/\$\('copy'\)\.onclick=(async\(\)=>\{[\s\S]*?\});\$\('rules'\)/)[1];
    await vm.runInContext(`(${handler})()`,app.ctx);
    assert.match(copied,/席0：ヒフミ 6,000円\n席1：目なし 5,400円\n席2：ションベン 5,700円/);
    const equal=app.calculate(1001,500,[11,11,11]);
    const rotated=vm.runInContext('rotateShare(11);calc()',app.ctx);
    assert.deepEqual(Array.from(rotated), [equal[2],equal[0],equal[1]]);
  }
});

test('all-free and divisible equal roles retain their existing semantics', () => {
  const app=load();
  for(let role=0;role<=11;role++)for(const unit of [1,10,100,500,1000]){
    const a=app.calculate(20000,unit,[role,role,role,role]);
    if(role===0)assert.equal(a,null);
    else assert.deepEqual(Array.from(a),[5000,5000,5000,5000]);
  }
});

test('the adjustment rotates the existing shares only within the selected tied role', () => {
  for (const file of ['index.html','preview/index.html']) {
    const app=load(file);
    const initial=Array.from(app.calculate(20000,10,[0,5,5,5]));
    assert.deepEqual(initial,[0,6670,6670,6660]);
    assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(finerOption(calc()))',app.ctx)),{unit:1,gap:1});
    const cycle=[initial];
    for (let i=0;i<3;i++) {
      cycle.push(Array.from(vm.runInContext('rotateShare(5);calc()',app.ctx)));
    }
    assert.deepEqual(cycle[0],cycle[3]);
    for(let j=1;j<=3;j++)assert.equal(cycle.slice(0,3).reduce((sum,a)=>sum+a[j],0),20000);
    for(const a of cycle)assert.equal(a[0],0);
    assert.ok(vm.runInContext('settlementNotice',app.ctx).includes('10円'));
    const saved=JSON.parse(vm.runInContext('rotateShare(5);JSON.stringify(state)',app.ctx));
    assert.deepEqual(Array.from(vm.runInContext('calc()',load(file,saved).ctx)),cycle[1]);
  }
});

test('finer unit advice selects the coarsest tied best result without changing the current unit', () => {
  const app=load();
  for(const [total,unit,roles,expected] of [
    [21000,1000,[5,5,5,5],{unit:10,gap:0}],
    [21000,1000,[0,5,5,5],null],
    [1001,1,[5,5],null],
    [0,1000,[0,0],null],
    [20000,1000,[1,5,10,10],null],
    [1,1000,[5,5,5],null],
    [20000,500,[0,5,5,5],{unit:1,gap:1}],
  ]){
    app.calculate(total,unit,roles);
    const choice=vm.runInContext('JSON.stringify(finerOption(calc()))',app.ctx);
    assert.deepEqual(JSON.parse(choice),expected,`${total}/${unit}`);
    assert.equal(vm.runInContext('state.unit',app.ctx),unit);
  }
});

test('both pages agree and preserve totals, pinzoro, rank and integer payments over randomized cases', () => {
  const app = load(), preview = load('preview/index.html');
  const weights = [0,10,15,18,24,30,36,42,48,54,60,57];
  let seed = 123456789;
  const random = () => ((seed = (Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  for (let n=2;n<=20;n++) for (const unit of [1,10,100,500,1000]) for (let k=0;k<40;k++) {
    const total = k<6 ? [0,1,9,101,20003,100000000][k] : Math.floor(random()*100000001);
    const roles = Array.from({length:n}, () => Math.floor(random()*weights.length));
    const a = app.calculate(total,unit,roles), b = preview.calculate(total,unit,roles);
    if (roles.every(r=>r===0)) { assert.equal(a,null); assert.equal(b,null); continue; }
    assert.deepEqual(Array.from(a),Array.from(b));
    assert.equal(a.reduce((x,y)=>x+y,0),total);
    a.forEach((x,i)=>{ assert.ok(Number.isSafeInteger(x)&&x>=0); if(roles[i]===0)assert.equal(x,0); });
    for(let i=0;i<n;i++)for(let j=0;j<n;j++)if(weights[roles[i]]<weights[roles[j]]) assert.ok(a[i]<=a[j], 'role payment order must not reverse');
    for(let i=0;i<n;i++)for(let j=0;j<n;j++)if(roles[i]===roles[j]) assert.ok(Math.abs(a[i]-a[j])<=unit,'equal roles differ by at most one selected unit');
    if(total%unit===0)a.forEach(x=>assert.equal(x%unit,0));
  }
});

test('returning to the calculator reads recorded roles without writing stale bill data',()=>{
  for(const file of ['index.html','preview/index.html']){
    const app=load(file);
    assert.match(app.html,/href="\.\/dice\.html\?mode=split"/);
    assert.match(app.html,/src="\.\/rounds\.js"/);
    const p=Array.from({length:20},(_,i)=>({name:'席'+(i+1),r:i===0?0:5}));
    const saved={total:21000,unit:500,n:3,p};
    app.ctx.localStorage={getItem:()=>JSON.stringify(saved),setItem:()=>assert.fail('readback must not rewrite a bill')};
    vm.runInContext('readSavedBill()',app.ctx);
    assert.equal(vm.runInContext('state.p[0].r',app.ctx),0);
    assert.equal(vm.runInContext('state.n',app.ctx),3);
    assert.equal(vm.runInContext('state.total',app.ctx),21000);
  }
});

test('calculator edits submit individual fields through the shared writer before entering the game',()=>{
  for(const file of ['index.html','preview/index.html']) {
    const html=fs.readFileSync(file,'utf8');
    assert.match(html,/ChinchiroRounds\.patchBill\(patch\)/);
    assert.doesNotMatch(html,/localStorage\.setItem\('chinchiro'/);
    assert.match(html,/await pendingWrites/);
  }
});

test('the calculator distinguishes confirmed throw scores from provisional history',()=>{
  for(const file of ['index.html','preview/index.html']){
    const app=load(file);
    assert.match(app.html,/id="score-progress"/);
    assert.match(app.html,/player\.confirmedId!=null/);
  }
});
