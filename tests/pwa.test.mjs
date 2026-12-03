import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const origin = 'https://example.com';

function worker({script='sw.js', scope=origin+'/chinchiro-pwa/', redirects=false, missing='', fallback=false}={}) {
  const handlers = {}, entries = new Map(), removed = [];
  const legacy = ['chinchiro-v3','chinchiro-pwa-v4.5.0-final-icons','chinchiro-preview-v4.5.0-final-icons','other-app'];
  let online = true, skipped = false;
  const urlOf = request => new URL(request.url || request, scope);
  const fetch = async request => {
    if (!online) throw Error('offline');
    const url = urlOf(request);
    const name = url.href.slice(scope.length);
    if (name === missing && missing) {
      return fallback ? new Response('settlement', {headers:{'Content-Type':'text/html'}}) : new Response('not found', {status:404});
    }
    const pageBodies = {
      '': 'settlement',
      'index.html': 'settlement',
      'dice.html': 'dice',
      'guide.html': 'guide',
      'feedback': 'feedback',
      'feedback.html': 'feedback',
    };
    const isPage = Object.hasOwn(pageBodies, name);
    const response = new Response(isPage ? pageBodies[name] : 'asset',
      {headers:{'Content-Type':isPage ? 'text/html' : 'application/octet-stream'}});
    const final = redirects && name === 'index.html'
      ? scope
      : redirects && name.endsWith('.html')
        ? scope + name.replace(/\.html$/, '')
        : url.href;
    Object.defineProperties(response,{redirected:{value:final!==url.href},url:{value:final}});
    return response;
  };
  const cache = {
    async addAll(requests) {
      const responses = await Promise.all(requests.map(fetch));
      if (responses.some(r => !r.ok)) throw Error('HTTP failure');
      await Promise.all(requests.map((r,i)=>this.put(r,responses[i])));
    },
    async put(request,response) { entries.set(urlOf(request).pathname,response); },
    async match(request, options) {
      const url = urlOf(request);
      if (!url.search || options?.ignoreSearch) return entries.get(url.pathname);
    }
  };
  const context = vm.createContext({URL, Request, Response, console,
    self: {location:{origin},registration:{scope},addEventListener:(name, fn)=>handlers[name]=fn,skipWaiting:async()=>{skipped=true;},clients:{claim:async()=>{}}},
    caches: {open:async()=>cache,keys:async()=>legacy,delete:async key=>removed.push(key)},
    fetch
  });
  vm.runInContext(fs.readFileSync(script,'utf8'), context);
  const dispatch = (type,detail={}) => {
    let pending;
    if (type === 'fetch' && detail.request && !(detail.request instanceof Request)) {
      const original = detail.request;
      const request = new Request(original.url, { method: original.method });
      Object.defineProperty(request, 'mode', { value: original.mode });
      detail = { ...detail, request };
    }
    handlers[type]({...detail,waitUntil:p=>pending=p,respondWith:p=>pending=p});
    return pending;
  };
  return {handlers,entries,removed,dispatch,goOffline:()=>{online=false;},skipped:()=>skipped,
    navigate:path=>dispatch('fetch',{request:{method:'GET',mode:'navigate',url:new URL(path,scope).href}})};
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
  assert.equal(await (await pending).text(),'dice');
});

test('update removes own v3 cache, preserving unrelated apps',async()=>{
  const {handlers,removed}=worker();let pending;
  handlers.activate({waitUntil:p=>pending=p});await pending;
  assert.deepEqual(removed,['chinchiro-v3','chinchiro-pwa-v4.5.0-final-icons']);
});

for (const [scope,script] of [[origin+'/','sw.js'],[origin+'/chinchiro-pwa/','sw.js'],[origin+'/preview/','preview/sw.js']]) {
  test('both navigation forms work offline with clean URL redirects under '+scope,async()=>{
    for (const redirects of [false,true]) {
      const app=worker({scope,script,redirects});
      await app.dispatch('install');
      app.goOffline();
      for (const [path,expected] of [['','settlement'],['index.html?from=dice','settlement'],['dice?mode=split','dice'],['dice.html?mode=split','dice']]) {
        const response=await app.navigate(path);
        assert.equal(response.status,200);
        assert.equal(response.redirected,false,path);
        assert.equal(await response.clone().text(),expected,path);
        assert.equal(response.headers.get('Content-Type'),'text/html');
      }
      await app.dispatch('activate');
      assert.deepEqual(app.removed,script==='sw.js' ? ['chinchiro-v3','chinchiro-pwa-v4.5.0-final-icons'] : ['chinchiro-preview-v4.5.0-final-icons']);
    }
  });
  test('missing assets leave the previous worker active under '+scope,async()=>{
    for (const fallback of [false,true]) {
      const app=worker({scope,script,redirects:true,missing:'assets/dice.bundle.js',fallback});
      await assert.rejects(app.dispatch('install'));
      assert.equal(app.skipped(),false);
      assert.deepEqual(app.removed,[]);
    }
  });
}

test('settlement page links to dice and retains original role weights',()=>{
  const html=fs.readFileSync('index.html','utf8');
  assert.match(html,/href="\.\/dice\.html\?mode=split"/);
  const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const ctx=vm.createContext({document:{getElementById(){}},localStorage:{getItem:()=>null}});
  vm.runInContext(script.slice(0,script.indexOf('function render()')),ctx);
  assert.equal(vm.runInContext('JSON.stringify(roles.map(r=>r[1]))',ctx),'[0,10,15,18,24,30,36,42,48,54,60,57]');
  for (let n=2;n<=20;n++) for(const unit of [1,10,100,500,1000]) {
    const a=vm.runInContext(`state.total=20003;state.n=${n};state.unit=${unit};state.p.forEach((p,i)=>p.r=i%12);calc()`,ctx);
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

test('guide and its stylesheet are available offline after clean URL redirects', async () => {
  for (const scope of [origin + '/', origin + '/chinchiro-pwa/']) {
    for (const redirects of [false, true]) {
      const app = worker({ scope, redirects });
      await app.dispatch('install');
      app.goOffline();

      for (const path of ['guide', 'guide?from=home', 'guide.html', 'guide.html?from=home']) {
        const response = await app.navigate(path);
        assert.equal(response.status, 200);
        assert.equal(response.redirected, false);
        assert.equal(await response.clone().text(), 'guide');
      }

      assert.ok(app.entries.has(new URL('info.css', scope).pathname));
      assert.equal(app.entries.has(new URL('feedback.html', scope).pathname), false);
      assert.equal(app.entries.has(new URL('feedback', scope).pathname), false);
    }
  }
});

test('feedback uses the network and returns a noindex offline explanation without the form link', async () => {
  const app = worker({ scope: origin + '/' });
  await app.dispatch('install');

  const online = await app.navigate('feedback');
  assert.equal(await online.text(), 'feedback');
  assert.equal(app.entries.has('/feedback'), false);
  assert.equal(app.entries.has('/feedback.html'), false);

  app.goOffline();
  for (const path of ['feedback', 'feedback.html', 'feedback?from=guide']) {
    const response = await app.navigate(path);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('Content-Type'), /^text\/html/);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');

    const html = await response.text();
    assert.match(html, /オンラインで開いてください/);
    assert.match(html, /<meta name="robots" content="noindex">/);
    assert.doesNotMatch(html, /forms\.gle|docs\.google|<iframe|localStorage|indexedDB/);
  }
});

test('worker does not intercept or cache Google Forms', async () => {
  const app = worker({ scope: origin + '/' });
  await app.dispatch('install');
  const count = app.entries.size;

  for (const url of [
    'https://forms.gle/eBZCNDi3bk2rQDvJ7',
    'https://docs.google.com/forms/d/e/example/viewform',
  ]) {
    const result = app.dispatch('fetch', {
      request: { method: 'GET', mode: 'navigate', url },
    });
    assert.equal(result, undefined);
  }
  assert.equal(app.entries.size, count);
});

test('missing guide prevents activation of the new cache', async () => {
  const app = worker({
    scope: origin + '/',
    redirects: true,
    missing: 'guide.html',
  });
  await assert.rejects(app.dispatch('install'));
  assert.equal(app.skipped(), false);
  assert.deepEqual(app.removed, []);
});

test('public worker has a new cache version', () => {
  const source = fs.readFileSync('sw.js', 'utf8');
  assert.match(source, /const CACHE = 'chinchiro-pwa-v4\.6\.1-guide-feedback';/);
});

test('public PWA registration uses the root worker, bypasses HTTP cache and preserves reading gestures', async () => {
  const source = fs.readFileSync('pwa.js', 'utf8');
  const registered = [];
  const documentEvents = [];
  let updates = 0;

  vm.runInNewContext(source, {
    document: {
      documentElement: {
        hasAttribute: name => name === 'data-reading-page',
      },
      addEventListener: name => documentEvents.push(name),
      hidden: false,
    },
    navigator: {
      serviceWorker: {
        controller: null,
        addEventListener() {},
        register(url, options) {
          registered.push({ url, options });
          return Promise.resolve({
            update: async () => { updates++; },
          });
        },
      },
    },
    location: { reload() {} },
  });

  await new Promise(resolve => setImmediate(resolve));

  assert.equal(registered.length, 1);
  assert.equal(registered[0].url, '/sw.js');
  assert.equal(registered[0].options.scope, '/');
  assert.equal(registered[0].options.updateViaCache, 'none');
  assert.equal(updates, 1);
  assert.deepEqual(documentEvents, ['visibilitychange']);
});
