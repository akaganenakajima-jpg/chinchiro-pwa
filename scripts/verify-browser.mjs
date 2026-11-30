import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { dirname, resolve, join, sep, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DIMENSIONS_MM } from '../src/dimensions.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = process.argv[2] || 'http://127.0.0.1:8766/dice.html';
const outputs = resolve(process.argv[3] || resolve(root, '../../outputs'));
const workRoot = resolve(root, '..');
const profile = join(workRoot, `browser-check-${Date.now()}`);
const chromePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (check, message, seconds = 20) => {
  const end = Date.now() + seconds * 1000;
  let lastError;
  while (Date.now() < end) {
    try { const value = await check(); if (value) return value; } catch (error) { lastError = error; }
    await delay(100);
  }
  throw new Error(`${message}${lastError ? `: ${lastError.message}` : ''}`);
};
await mkdir(profile, { recursive: true });
await mkdir(outputs, { recursive: true });
const chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking',
  '--window-size=402,874', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
let socket, session, sequence = 0;
const pending = new Map(), errors = [], network = [];
const report = { target, viewport: { width: 402, height: 874 }, browser: 'Installed Google Chrome, isolated headless profile', checks: {}, screenshots: [] };
let phase = 'online';
const send = (method, params = {}, browser = false) => new Promise((resolve, reject) => {
  const id = ++sequence;
  const timeout = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 15000);
  pending.set(id, { resolve, reject, timeout });
  socket.send(JSON.stringify({ id, method, params, ...(!browser && session ? { sessionId: session } : {}) }));
});
const evaluate = async expression => {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
};
const box = async selector => evaluate(`(() => { const e=document.querySelector(${JSON.stringify(selector)}); if(!e)throw Error('Missing target'); e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,width:r.width,height:r.height}; })()`);
const touch = (type, x, y) => send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1, radiusX: 6, radiusY: 6, force: 1 }] });
const tap = async selector => { const p = await box(selector); await touch('touchStart', p.x, p.y); await delay(35); await touch('touchEnd'); };
const settled = () => until(() => evaluate(`!document.body.classList.contains('rolling') && !!document.querySelector('.result-card')?.dataset.kind`), 'Throw did not settle', 15);
const screenshot = async filename => {
  await evaluate('window.scrollTo(0,0)');
  await delay(100);
  const { data } = await send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false,
    clip: { x: 0, y: 0, width: 402, height: 874, scale: 1 } });
  const bytes = Buffer.from(data, 'base64');
  assert.equal(bytes.readUInt32BE(16), 402, 'Screenshot pixel width');
  assert.equal(bytes.readUInt32BE(20), 874, 'Screenshot pixel height');
  await writeFile(join(outputs, filename), bytes);
  report.screenshots.push(filename);
};
const checkPageZoom = async () => {
  // Pinch over the header rather than the canvas: the canvas already consumes gestures.
  const header = await box('.game-header h1');
  const points = radius => [-1,1].map((direction,i)=>({x:header.x+direction*radius,y:header.y,id:i+1,radiusX:5,radiusY:5,force:1}));
  await evaluate("window.__pageScales=[visualViewport.scale]; visualViewport.addEventListener('resize',()=>window.__pageScales.push(visualViewport.scale))");
  await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:points(15)});
  for (const radius of [20,32,48,66,82]) {
    await send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:points(radius)});
    await delay(20);
  }
  await touch('touchEnd');
  for (let tapNumber=0;tapNumber<2;tapNumber++) {
    await touch('touchStart',header.x,header.y); await delay(30); await touch('touchEnd'); await delay(65);
  }
  await delay(180);
  const scales=await evaluate('[...window.__pageScales,visualViewport.scale]');
  assert.ok(scales.every(v=>Math.abs(v-1)<0.001),`Pinch or double tap magnified the full page: ${scales}`);
  report.checks.pageZoom={pinchAndDoubleTapDuringRoll:true,minimumScale:Math.min(...scales),maximumScale:Math.max(...scales)};
};
const rollWithTouch = async (verifyZoom=false) => {
  const p = await box('#scene');
  await touch('touchStart', p.x, p.y);
  await until(() => evaluate('document.body.classList.contains("holding") && document.getElementById("throw").disabled'), 'Long press did not pick up the dice', 3);
  const markerBefore = await evaluate('document.getElementById("hand-marker").style.cssText');
  await touch('touchMove', p.x + 24, p.y + 8);
  assert.notEqual(await evaluate('document.getElementById("hand-marker").style.cssText'), markerBefore, 'Holding follows the finger');
  await delay(150);
  await touch('touchEnd');
  await until(() => evaluate('document.body.classList.contains("rolling")'), 'Touch release did not start a throw', 3);
  if (verifyZoom) await checkPageZoom();
  await settled();
};

// Observe only this page's signal on the final edge to its audio destination.
// Keep the native output connected. The analysis branch has no speaker output.
function installOutputProbe() {
  const probe = window.__audioProbe = { contexts: [], resumeCalls: 0, starts: [], frames: [] };
  const Native = window.AudioContext || window.webkitAudioContext;
  if (!Native) return;
  const outputs = new WeakMap(), nativeConnect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function(destination, ...args) {
    const result = nativeConnect.call(this, destination, ...args);
    if (destination === this.context.destination) {
      let analyser = outputs.get(this.context);
      if (!analyser) {
        analyser = this.context.createAnalyser();
        analyser.fftSize = 2048;
        outputs.set(this.context, analyser);
        const samples = new Float32Array(analyser.fftSize);
        const timer=setInterval(() => {
          if(this.context.state==='closed'){clearInterval(timer);return;}
          if(this.context.state==='running')analyser.getFloatTimeDomainData(samples);
          else samples.fill(0);
          let peak=0, square=0;
          for (const v of samples) { peak=Math.max(peak,Math.abs(v)); square+=v*v; }
          probe.frames.push({time:performance.now(),peak,rms:Math.sqrt(square/samples.length)});
        },12);
      }
      nativeConnect.call(this,analyser,args[0]||0);
    }
    return result;
  };
  const Observed = class extends Native {
    constructor(...args){super(...args);probe.contexts.push(this);}
    resume(){probe.resumeCalls++;return super.resume();}
    createBufferSource(){
      const source=super.createBufferSource(),start=source.start.bind(source);
      source.start=(when,...args)=>{
        const samples=source.buffer?.getChannelData(0);let peak=0;
        if(samples) for(const v of samples)peak=Math.max(peak,Math.abs(v));
        probe.starts.push({when,peak,duration:source.buffer?.duration,state:this.state});
        return start(when,...args);
      };
      return source;
    }
  };
  if(window.AudioContext)window.AudioContext=Observed;
  else window.webkitAudioContext=Observed;
}

function outputMeasurement(since=0) {
  const frames=window.__audioProbe.frames.filter(f=>f.time>=since);
  const bursts=[];
  let lastAudible=-Infinity;
  for (const f of frames) {
    if (f.peak<0.001) continue;
    if(f.time-lastAudible>100)bursts.push({startMs:f.time-since,peak:f.peak});
    else bursts.at(-1).peak=Math.max(bursts.at(-1).peak,f.peak);
    lastAudible=f.time;
  }
  return {frames:frames.length, peak:Math.max(0,...frames.map(f=>f.peak)),
    maxWindowRms:Math.max(0,...frames.map(f=>f.rms)),bursts};
}
const measure = since => evaluate(`(${outputMeasurement.toString()})(${since})`);

try {
  const endpoint = await until(async () => {
    const lines = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
    return `ws://127.0.0.1:${lines[0]}${lines[1]}`;
  }, 'Isolated Chrome did not start');
  socket = new WebSocket(endpoint);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  socket.addEventListener('message', ({ data }) => {
    const event = JSON.parse(data);
    if (event.id) {
      const callback = pending.get(event.id); if (!callback) return;
      clearTimeout(callback.timeout); pending.delete(event.id);
      if (event.error) callback.reject(new Error(event.error.message)); else callback.resolve(event.result);
    } else {
      if (event.method === 'Runtime.exceptionThrown') errors.push({ phase, message: event.params.exceptionDetails.exception?.description || event.params.exceptionDetails.text });
      if (event.method === 'Network.requestWillBeSent') network.push({ phase, url: event.params.request.url });
    }
  });
  report.chromeVersion = (await send('Browser.getVersion', {}, true)).product;
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' }, true);
  session = (await send('Target.attachToTarget', { targetId, flatten: true }, true)).sessionId;
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 402, height: 874, deviceScaleFactor: 1, mobile: true,
    screenWidth: 402, screenHeight: 874, screenOrientation: { type: 'portraitPrimary', angle: 0 } });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__documentId=crypto.randomUUID();
    // Read the main canvas projection as submitted to WebGL. Shadow-map passes use another framebuffer.
    const matrices=new WeakMap(),gl=WebGL2RenderingContext.prototype;
    window.__resultViews=[];
    const nativeLocation=gl.getUniformLocation, nativeMatrix=gl.uniformMatrix4fv;
    gl.getUniformLocation=function(program,name){
      const location=nativeLocation.call(this,program,name);
      if(location && (name==='projectionMatrix'||name==='viewMatrix'))matrices.set(location,name);
      return location;
    };
    gl.uniformMatrix4fv=function(location,transpose,values,...rest){
      if(matrices.has(location) && !this.getParameter(this.FRAMEBUFFER_BINDING) && values[15]===1){
        if(matrices.get(location)==='projectionMatrix')window.__cameraScale=values[5];
        else if(document.querySelector('#scene')?.dataset.cameraView==='result' && window.__resultViews.length<200)
          window.__resultViews.push(Array.from(values));
      }
      return nativeMatrix.call(this,location,transpose,values,...rest);
    };
    (${installOutputProbe.toString()})();` });
  await send('Page.navigate', { url: target });
  if (process.env.VERIFY_LOCAL_UPGRADE === '1') {
    assert.equal(new URL(target).hostname,'127.0.0.1');
    await until(()=>evaluate('!!navigator.serviceWorker.controller'),'Legacy worker did not take control');
    const previousCaches=await evaluate('caches.keys()');
    assert.ok(previousCaches.some(name=>/v4\.4\.[123]-final/.test(name)));
    const installingDocument=await evaluate('__documentId');
    await send('Page.reload',{ignoreCache:false});
    await until(()=>evaluate(`window.__documentId && window.__documentId!==${JSON.stringify(installingDocument)} && document.readyState==='complete' && !!navigator.serviceWorker.controller`),'A returning visit did not open under the legacy worker');
    await evaluate('localStorage.setItem("chinchiro",JSON.stringify({total:20000,unit:1000,n:4,p:Array.from({length:20},(_,i)=>({name:i===2?"保存確認":String.fromCharCode(65+i),r:[1,5,10,10][i]??5}))}))');
    const legacyDocument=await evaluate('__documentId');
    const response=await fetch(new URL('/__activate_test_release',target),{method:'POST'});
    assert.equal(response.status,204);
    await evaluate('navigator.serviceWorker.ready.then(r=>r.update()).then(()=>true)').catch(()=>{});
    await until(()=>evaluate(`window.__documentId && window.__documentId!==${JSON.stringify(legacyDocument)} && document.readyState==='complete' && !!window.ChinchiroRounds && !!document.getElementById('round-link') && !!document.getElementById('sound-toggle') && !document.getElementById('sound-test') && !document.getElementById('save-audio')`),'The legacy client did not update to the sound controls');
    const nextCaches=await evaluate('caches.keys()');
    assert.ok(nextCaches.some(name=>name.includes('v4.5.0-final')));
    assert.ok(!nextCaches.some(name=>previousCaches.includes(name)));
    assert.equal(await evaluate('JSON.parse(localStorage.getItem("chinchiro")).p[2].name'),'保存確認');
    report.checks.cacheUpgrade={previousCaches,nextCaches,persistedName:true,automaticReload:true};
  }
  await until(() => evaluate('document.readyState==="complete" && !!document.querySelector("#scene canvas") && !document.getElementById("throw").disabled'), '3D app did not become ready');
  const layout = await evaluate(`({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,overflow:document.documentElement.scrollWidth>innerWidth,
    fixedHeightLabel:document.querySelector('#release-height')?.textContent,
    sliders:[...document.querySelectorAll('input[type="range"]')].map(e=>e.id),
    scene:{width:document.getElementById('scene').clientWidth,height:document.getElementById('scene').clientHeight},
    header:document.querySelector('.game-header').getBoundingClientRect().bottom,
    footer:document.querySelector('.game-footer').getBoundingClientRect().top,
    controlsBottom:document.querySelector('.how-to').getBoundingClientRect().bottom})`);
  assert.equal(layout.width, 402); assert.equal(layout.height, 874); assert.equal(layout.dpr, 1); assert.equal(layout.overflow, false);
  assert.equal(layout.fixedHeightLabel,`${DIMENSIONS_MM.holdHeight / 10} cm`);
  assert.deepEqual(layout.sliders,['strength','direction']);
  assert.ok(layout.controlsBottom <= layout.footer, 'Footer does not cover controls');
  report.checks.layout = layout;
  const fullViewScale = await evaluate('window.__cameraScale');
  assert.ok(fullViewScale > 0, 'A rendered orthographic projection was observed');
  await screenshot('chrome-monochrome-402x874.png');
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await screenshot('chrome-monochrome-dark-402x874.png');
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  const soundPressed=()=>evaluate("document.querySelector('#sound-toggle').getAttribute('aria-pressed')");
  assert.equal(await soundPressed(),'false','The page must not claim working audio before the first gesture');
  const firstSoundStart=await evaluate('performance.now()');
  await rollWithTouch(true);
  const firstOutput=await measure(firstSoundStart);
  assert.ok(firstOutput.peak>0.001 && firstOutput.maxWindowRms>0,'First throw must reach the final audio output');
  assert.equal(await soundPressed(),'true');
  for(let retry=0; retry<4 && await evaluate("document.querySelector('.result-card').dataset.kind!=='valid'"); retry++) await rollWithTouch();
  assert.equal(await evaluate("document.querySelector('.result-card').dataset.kind"),'valid');
  await until(() => evaluate(`window.__cameraScale > ${fullViewScale * 1.13}`),'Valid result did not enlarge in WebGL',4);
  await until(() => evaluate("document.querySelector('#scene').dataset.cameraMoving==='false'"),'Result zoom did not settle',7);
  const resultScale=await evaluate('window.__cameraScale');
  const resultViews=await evaluate('window.__resultViews');
  const topView=[1,0,0,0, 0,0,1,0, 0,-1,0,0, 0,0,-12,1];
  assert.ok(resultViews.length>0,'No result view matrix was captured');
  for (const view of resultViews) assert.ok(view.every((v,i)=>Math.abs(v-topView[i])<0.0001),'Result camera must stay directly above the centre throughout zoom');
  report.checks.resultZoom={ratioToInitial:resultScale/fullViewScale,straightDown:true,observedViewMatrices:resultViews.length};
  const sound = await evaluate(`({contexts:__audioProbe.contexts.map(c=>c.state),resumeCalls:__audioProbe.resumeCalls,impacts:__audioProbe.starts.length,peak:Math.max(0,...__audioProbe.starts.map(s=>s.peak)),result:document.getElementById('result-title').textContent})`);
  assert.ok(sound.impacts > 0 && sound.peak > 0, 'Real audio buffers must be scheduled');
  assert.ok(sound.contexts.includes('running'), 'AudioContext must run following actual touch');
  report.checks.touchAndAudio = {...sound,firstOutput};
  await screenshot('chrome-touch-result-402x874.png');
  const surface=await box('#scene');
  await touch('touchStart',surface.x,surface.y);
  await until(() => evaluate("document.body.classList.contains('holding')"),'A new hold after the close-up did not start');
  assert.ok(await evaluate('window.__cameraScale') < resultScale, 'A new hold restores an overview');
  await touch('touchEnd'); await settled();
  await tap('.button-mode > summary'); await tap('#throw'); await settled();
  assert.equal(await evaluate("document.querySelector('#release-height').textContent"),layout.fixedHeightLabel);
  report.checks.buttonAndHeight = { fixedHeightMm: DIMENSIONS_MM.holdHeight, result: await evaluate('document.getElementById("result-title").textContent') };
  await tap('.button-mode > summary');
  await evaluate('__audioProbe.contexts.at(-1).suspend().then(()=>true)');
  await until(async()=>await soundPressed()==='false','A suspended audio context was still shown as working');
  const suspendedLabel=await evaluate("document.querySelector('#sound-toggle').textContent");
  await tap('#sound-toggle');
  await until(async()=>await soundPressed()==='true','Tap failed to resume a suspended audio context');
  const recoveryStart=await evaluate('performance.now()');
  await rollWithTouch();
  const recoveredThrow=await measure(recoveryStart);
  assert.ok(recoveredThrow.peak>0.001 && recoveredThrow.maxWindowRms>0,'Recovered throw did not reach the final output');
  report.checks.audioRecovery={suspendedLabel,recoveredThrow,audioSessionType:await evaluate('navigator.audioSession?.type??null')};
  await tap('.how-to > summary');
  assert.equal(await evaluate("document.querySelector('#sound-test,#audio-status,#save-audio')===null && !/音をテスト|投球音を保存|WAV/.test(document.querySelector('.how-to').textContent)"),true);
  report.checks.liveSoundToggleOnly=true;
  await screenshot('game-help-402x874.png');
  await tap('.how-to > summary');
  const priorContexts=await evaluate('__audioProbe.contexts.length');
  await tap('#sound-toggle');
  assert.equal(await soundPressed(),'false');
  await delay(180);
  const muteStart=await evaluate('performance.now()');
  await rollWithTouch();
  const muted=await measure(muteStart);
  assert.equal(muted.peak,0,'Muted throw leaked sound at the output');
  await tap('#sound-toggle');
  const resumedStart=await evaluate('performance.now()');
  await rollWithTouch();
  const resumed=await measure(resumedStart);
  assert.ok(resumed.peak>0.001,'Re-enabled throw did not reach the final output');
  const graphStates=await evaluate('__audioProbe.contexts.map(c=>c.state)');
  assert.equal(graphStates.length,priorContexts+1,'Explicitly unmuting must create a fresh output graph');
  assert.equal(graphStates[priorContexts-1],'closed');
  assert.equal(graphStates.at(-1),'running');
  report.checks.audioRecovery.graphStatesAfterUnmute=graphStates;
  report.checks.audioRecovery.mutedThrow=muted;
  report.checks.audioRecovery.reenabledThrow=resumed;
  await evaluate('navigator.serviceWorker.ready.then(()=>true)');
  await until(() => evaluate('!!navigator.serviceWorker.controller'), 'Service worker did not control the app');
  report.checks.cacheNames = await evaluate('caches.keys()');
  phase = 'offline';
  await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  const beforeReload = await evaluate('__documentId');
  await send('Page.reload', { ignoreCache: false });
  await until(() => evaluate(`window.__documentId!==${JSON.stringify(beforeReload)} && document.readyState==="complete" && !!document.querySelector("#scene canvas") && !document.getElementById("throw").disabled`), 'Offline 3D page did not load');
  assert.equal(await evaluate('navigator.onLine'), false);
  await rollWithTouch();
  report.checks.offline = { canvas: true, throw: true, ...await evaluate(`({audioImpacts:__audioProbe.starts.length,contexts:__audioProbe.contexts.map(c=>({state:c.state,time:c.currentTime})),resumeCalls:__audioProbe.resumeCalls,soundLabel:document.getElementById('sound-toggle').textContent,result:document.getElementById('result-title').textContent})`) };
  report.checks.offline.output=await measure(0);
  assert.ok(report.checks.offline.audioImpacts > 0 && report.checks.offline.output.peak>0.001);
  await screenshot('chrome-offline-402x874.png');
  await tap('.back-link');
  await until(() => evaluate('location.pathname.endsWith("index.html") && document.body.innerText.includes("会計")'), 'Offline settlement page did not open');
  report.checks.offline.settlement = true;
  const settleInput=async(selector,value)=>evaluate(`(async()=>{const e=document.querySelector(${JSON.stringify(selector)});e.value=${JSON.stringify(String(value))};e.dispatchEvent(new Event('change',{bubbles:true}));await pendingWrites;return e.value})()`);
  await settleInput('#total',18400);
  assert.equal(await evaluate('document.querySelector("#sum").textContent'),'合計 18,400円');
  await settleInput('#total',20000);
  await settleInput('#count',4);
  for(const [i,role] of [1,5,10,10].entries()) await settleInput(`#rows .person:nth-child(${i+1}) select`,role);
  const payments=()=>evaluate("Array.from(document.querySelectorAll('#rows .money'),e=>Number(e.firstChild.textContent.replace(/[^0-9]/g,'')))");
  for(const [unit,expected] of [[1,[1250,3750,7500,7500]],[10,[1250,3750,7500,7500]],[100,[1200,3800,7500,7500]],[500,[1000,4000,7500,7500]],[1000,[1000,3000,8000,8000]]]){
    await settleInput('#unit',unit);
    assert.deepEqual(await payments(),expected,`Actual settlement UI at ${unit} yen`);
    if(unit===500||unit===1000)await screenshot(`settlement-${unit}-402x874.png`);
  }
  await settleInput('#unit',500);
  const previousDocument=await evaluate('__documentId');
  await send('Page.reload',{ignoreCache:false});
  await until(()=>evaluate(`window.__documentId!==${JSON.stringify(previousDocument)} && document.querySelector('#unit')?.value==='500'`),'500 yen selection did not persist offline');
  assert.deepEqual(await payments(),[1000,4000,7500,7500]);
  report.checks.settlement={bill:20000,allFiveUnits:true,tiedHifumi:true,offlinePersistence500:true};
  await settleInput('#unit',10);
  for(const [i,role] of [0,5,5,5].entries())await settleInput(`#rows .person:nth-child(${i+1}) select`,role);
  const turn='#adjustments button[data-role="5"]';
  assert.deepEqual(await payments(),[0,6670,6670,6660]);
  await screenshot('settlement-remainder-402x874.png');
  await tap(turn); await evaluate("pendingWrites.then(()=>true)");
  const rotated=await payments();
  assert.deepEqual(rotated,[0,6660,6670,6670]);
  const beforeRotationReload=await evaluate('__documentId');
  await send('Page.reload',{ignoreCache:false});
  await until(()=>evaluate(`window.__documentId && window.__documentId!==${JSON.stringify(beforeRotationReload)} && !!document.querySelector('#adjustments button')`),'Offline rotation did not reload');
  assert.deepEqual(await payments(),rotated);
  await tap('#adjustments button:last-child'); await evaluate('pendingWrites.then(()=>true)');
  assert.equal(await evaluate("document.querySelector('#unit').value"),'1');
  const finer=await payments();
  assert.equal(Math.max(...finer.slice(1))-Math.min(...finer.slice(1)),1);
  assert.equal(finer.reduce((a,b)=>a+b),20000);
  report.checks.settlement.remainder={rotated,persistedOffline:true,finer};
  assert.equal(errors.length, 0, 'No uncaught browser errors');
  const origin = new URL(target).origin;
  report.checks.externalRequests = network.filter(request => /^https?:/.test(request.url) && new URL(request.url).origin !== origin);
  assert.equal(report.checks.externalRequests.length, 0, 'The app does not request external services');
  report.errors = errors;
  report.completedAt = new Date().toISOString();
  await writeFile(join(outputs, 'browser-verification.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  report.failure = error.message; report.errors = errors;
  await writeFile(join(outputs, 'browser-verification.json'), JSON.stringify(report, null, 2));
  throw error;
} finally {
  if (socket?.readyState === WebSocket.OPEN) { try { await send('Browser.close', {}, true); } catch {} socket.close(); }
  chrome.kill();
  for (const callback of pending.values()) clearTimeout(callback.timeout);
  await delay(300);
  // This profile was created exclusively for this run; never touch a user's profile.
  if (resolve(profile).startsWith(workRoot + sep) && basename(profile).startsWith('browser-check-')) {
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}
