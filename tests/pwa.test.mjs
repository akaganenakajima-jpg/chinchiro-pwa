import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function worker() {
  const handlers = {}, entries = new Map(), removed = [];
  const cache = {
    async addAll(requests) { for (const r of requests) entries.set(new URL(r.url || r, 'https://example.com/chinchiro-pwa/').pathname, true); },
    async match(request, options) {
      const url = new URL(request.url || request, 'https://example.com/chinchiro-pwa/');
      return entries.has(url.pathname) && (!url.search || options?.ignoreSearch) ? new Response('cached') : undefined;
    }
  };
  const context = vm.createContext({URL, Request, Response, console,
    self: {location:{origin:'https://example.com'},registration:{scope:'https://example.com/chinchiro-pwa/'},addEventListener:(name, fn)=>handlers[name]=fn,skipWaiting:async()=>{},clients:{claim:async()=>{}}},
    caches: {open:async()=>cache,keys:async()=>['chinchiro-v3','other-app-v1'],delete:async key=>removed.push(key)},
    fetch:async()=>{throw new Error('offline');}
  });
  vm.runInContext(fs.readFileSync('sw.js','utf8'), context);
  return {handlers, entries, removed};
}

test('offline cache includes both pages and locally bundled 3D dependencies', async()=>{
  const {handlers,entries}=worker(); let pending;
  handlers.install({waitUntil:p=>pending=p}); await pending;
  for (const file of ['index.html','dice.html','dice.css','rounds.js','assets/dice.bundle.js','pwa.js','manifest.json','icon.png']) {
    assert(entries.has('/chinchiro-pwa/'+file), `missing precache ${file}`);
    assert(fs.existsSync(file), `missing build file ${file}`);
  }
});

test('an initially uncontrolled visit reloads on the next version even if it stayed open after installation',()=>{
  for (const name of ['pwa.js','preview/pwa.js']){
    let listener, reloads=0;
    const serviceWorker={controller:null,addEventListener:(_,fn)=>{listener=fn;},register:()=>new Promise(()=>{})};
    vm.runInNewContext(fs.readFileSync(name,'utf8'),{document:{addEventListener(){}},navigator:{serviceWorker},location:{reload:()=>reloads++}});
    serviceWorker.controller={};listener();assert.equal(reloads,0);
    serviceWorker.controller={};listener();assert.equal(reloads,1);
    listener();assert.equal(reloads,1);
  }
});

test('offline navigation with a query still opens the game',async()=>{
  const {handlers}=worker(); let pending;
  handlers.install({waitUntil:p=>pending=p});await pending;
  handlers.fetch({request:{method:'GET',mode:'navigate',url:'https://example.com/chinchiro-pwa/dice.html?from=home'},respondWith:p=>pending=p});
  assert.equal(await (await pending).text(),'cached');
});

test('update removes own v3 cache, preserving unrelated apps',async()=>{
  const {handlers,removed}=worker();let pending;
  handlers.activate({waitUntil:p=>pending=p});await pending;
  assert.deepEqual(removed,['chinchiro-v3']);
});

test('settlement page links to dice and retains original role weights',()=>{
  const html=fs.readFileSync('index.html','utf8');
  assert.match(html,/href="\.\/dice\.html\?mode=split"/);
  const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const ctx=vm.createContext({document:{getElementById(){}},localStorage:{getItem:()=>null}});
  vm.runInContext(script.slice(0,script.indexOf('function render()')),ctx);
  assert.equal(vm.runInContext('JSON.stringify(roles.map(r=>r[1]))',ctx),'[0,10,15,18,24,30,36,42,48,54,60]');
  for (let n=2;n<=20;n++) for(const unit of [1,10,100,1000]) {
    const a=vm.runInContext(`state.total=20003;state.n=${n};state.unit=${unit};state.p.forEach((p,i)=>p.r=i%11);calc()`,ctx);
    assert.equal(a.reduce((sum,x)=>sum+x,0),20003);
    assert.equal(a[0],0);
  }
});
test('standard mobile metadata and the tab icon use the same local assets as the installed app',()=>{
  for(const name of ['index.html','dice.html','preview/index.html','preview/dice.html']){
    const html=fs.readFileSync(name,'utf8');
    assert.match(html,/<meta name="mobile-web-app-capable" content="yes"/);
    assert.match(html,/<link rel="icon" href="\.\/icon\.png" type="image\/png"/);
  }
});
