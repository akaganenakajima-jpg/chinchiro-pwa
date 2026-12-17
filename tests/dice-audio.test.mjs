import test from 'node:test';
import assert from 'node:assert/strict';
import { createSimulation } from '../src/physics.js';
import { TIME_SCALE, simulationToDisplayTime } from '../src/timing.js';
import { METRES_PER_UNIT } from '../src/dimensions.js';
import { observeCollisions, synthesizeImpact, mixImpactEvents, encodeWav, createDiceAudio } from '../src/dice-audio.js';
import { spectrumMetrics, envelopeMetrics, normalizedCorrelation } from '../scripts/audio-metrics.mjs';

function seeded(seed = 12345) { return () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296); }

test('the bundled foley is one short, normalized contact with silence beyond its tail', async () => {
  const { recordedContactAt } = await import('../src/recorded-contact.js');
  const values = Array.from({ length: 842 }, (_, index) => recordedContactAt(index / 24000));
  assert.ok(values.every(value => Number.isFinite(value) && Math.abs(value) <= 1));
  assert.ok(Math.max(...values.map(Math.abs)) > 0.85);
  assert.equal(recordedContactAt(0.04), 0);
  assert.equal(recordedContactAt(-0.001), 0);
  assert.ok(Math.abs(recordedContactAt(10.5 / 24000) - (values[10] + values[11]) / 2) < 1e-5);
});

test('collision observer merges duplicate notifications and ignores quiet contacts', () => {
  const simulation = createSimulation();
  const observer = observeCollisions(simulation);
  observer.start();
  const [a, b] = simulation.dice;
  const contact = { getImpactVelocityAlongNormal: () => 2 };
  a.dispatchEvent({ type: 'collide', body: b, contact });
  b.dispatchEvent({ type: 'collide', body: a, contact });
  simulation.world.dispatchEvent({ type: 'postStep' });
  a.dispatchEvent({ type: 'collide', body: b, contact });
  simulation.world.dispatchEvent({ type: 'postStep' });
  const quiet = { getImpactVelocityAlongNormal: () => 0.001 };
  a.dispatchEvent({ type: 'collide', body: simulation.world.bodies[0], contact: quiet });
  simulation.world.dispatchEvent({ type: 'postStep' });
  const events = observer.stop();
  assert.equal(events.length, 1);
  assert.equal(events[0].material, 'dice');
  assert.equal(events[0].speed, 2 * METRES_PER_UNIT * TIME_SCALE);
  observer.dispose();
  simulation.dispose();
});

test('observer records real impacts without changing the physical outcome', () => {
  const run = (withAudio) => {
    const simulation = createSimulation({ random: seeded() });
    const observer = withAudio ? observeCollisions(simulation, { onImpact() { throw new Error('audio unavailable'); } }) : null;
    observer?.start();
    simulation.roll({ strength: 0.35 });
    while (!simulation.getResult()) simulation.step(1 / 120);
    const snapshot = { result: simulation.getResult(), poses: simulation.dice.map(body => [...body.position.toArray(), ...body.quaternion.toArray()]) };
    const events = observer?.stop() || [];
    if (withAudio) {
      assert.ok(events.length >= 3, 'actual bowl contacts create sounds');
      assert.ok(events.every(event => event.time >= 0 && Number.isFinite(event.speed)));
      assert.ok(events.some(event => event.material === 'ceramic'));
      const {firstBowlContactTime:firstContact,flightRate} = simulation.getDiagnostics();
      assert.ok(flightRate > 0 && flightRate < TIME_SCALE);
      assert.ok(Math.abs(events.find(event => event.material === 'ceramic').time - simulationToDisplayTime(firstContact, firstContact,flightRate)) < 1e-9,
        'first audible contact matches the visual contact time');
    }
    observer?.dispose(); simulation.dispose();
    return snapshot;
  };
  assert.deepEqual(run(true), run(false));
});

test('a long paced throw keeps late impacts in the saved audio', () => {
  const rate = 12000;
  const samples = mixImpactEvents([{time:11.7, material:'ceramic', speed:1, variant:1}], {sampleRate:rate,duration:12.0});
  assert.equal(samples.length,12*rate);
  assert.ok(samples.subarray(Math.floor(11.7*rate)).some(n=>Math.abs(n)>0.001));
});

test('material impacts differ, scale with speed, and are deterministic', () => {
  const sampleRate = 44100;
  const impact = { material: 'ceramic', speed: 1, variant: 12 };
  const peak = values => Math.max(...values.map(Math.abs));
  const ceramic = synthesizeImpact(impact, sampleRate);
  assert.deepEqual(ceramic, synthesizeImpact(impact, sampleRate));
  assert.notDeepEqual(ceramic, synthesizeImpact({ ...impact, material: 'dice' }, sampleRate));
  assert.notDeepEqual(ceramic, synthesizeImpact({ ...impact, material: 'cloth' }, sampleRate));
  assert.ok(peak(ceramic) > peak(synthesizeImpact({ ...impact, speed: 0.1 }, sampleRate)));
  assert.ok(peak(ceramic) > 0.03 && peak(ceramic) < 0.95);
});

test('fired-mineral bowl impacts have a short broad attack without a dominant narrow wooden tone', () => {
  for (let variant=1; variant<=8; variant++) {
    const ceramic=synthesizeImpact({material:'ceramic',speed:1,variant},48000);
    const dice=synthesizeImpact({material:'dice',speed:1,variant},48000);
    const spectrum=spectrumMetrics(ceramic,48000);
    assert.ok(spectrum.band1500to3000<0.65, 'bowl attack should not be dominated by one narrow mid-band');
    assert.ok(spectrum.band3000to8000>0.25, 'a broad hard-contact component should remain');
    assert.ok(spectrum.above10000<0.06, 'ultra-high edge should be restrained');
    const bowlEnvelope=envelopeMetrics(ceramic,48000), diceEnvelope=envelopeMetrics(dice,48000);
    assert.ok(bowlEnvelope.energy95>0.015 && bowlEnvelope.energy95<0.045);
    assert.ok(diceEnvelope.energy95<0.012 && diceEnvelope.energy95<bowlEnvelope.energy95*0.65);
    assert.ok(Math.abs(normalizedCorrelation(ceramic,dice,1440))<0.2, 'bowl and dice should have distinct attacks');
  }
});

test('WAV preserves collision timing and encodes playable mono PCM', () => {
  const rate = 44100;
  const samples = mixImpactEvents([{ time: 0.2, material: 'ceramic', speed: 1, variant: 1 }], { sampleRate: rate, duration: 0.6 });
  assert.equal(samples.length, rate * 0.6);
  assert.ok(samples.slice(0, Math.floor(rate * 0.2)).every(value => value === 0));
  assert.ok(samples.slice(Math.ceil(rate * 0.2)).some(value => Math.abs(value) > 0.01));
  const wav = encodeWav(samples, rate);
  const view = new DataView(wav.buffer);
  assert.equal(new TextDecoder().decode(wav.slice(0, 4)), 'RIFF');
  assert.equal(new TextDecoder().decode(wav.slice(8, 12)), 'WAVE');
  assert.equal(view.getUint32(24, true), rate);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(view.getUint32(40, true), samples.length * 2);
});

test('muted playback still saves an actual throw without microphone or AudioContext', () => {
  const simulation = createSimulation({ random: seeded(6789) });
  const audio = createDiceAudio(simulation, { AudioContextClass: null });
  audio.setMuted(true);
  assert.equal(audio.isMuted(), true);
  audio.begin(); simulation.roll({ strength: 0.35 });
  while (!simulation.getResult()) simulation.step(1 / 120);
  audio.end();
  assert.ok(audio.canExport());
  assert.ok(audio.exportWav().length > 44);
  audio.dispose(); simulation.dispose();
});

test('audio resume is invoked synchronously by the user-gesture unlock call', () => {
  const simulation = createSimulation();
  const calls = [];
  class AudioContextMock {
    state = 'suspended'; currentTime = 0; destination = {};
    createGain() { return { gain: { value: 1, setValueAtTime() {} }, connect() {} }; }
    resume() { calls.push('resume'); return Promise.resolve(); }
    close() { return Promise.resolve(); }
  }
  const audio = createDiceAudio(simulation, { AudioContextClass: AudioContextMock });
  audio.unlock();
  assert.deepEqual(calls, ['resume']);
  audio.dispose(); simulation.dispose();
});

function playbackHarness() {
  const simulation = createSimulation();
  const contexts = [], sources = [], routes = [], states = [];
  const audioSession = {
    current: 'auto',
    get type() { return this.current; },
    set type(value) { this.current = value; routes.push(value); },
  };
  class TestContext {
    state = 'suspended'; currentTime = 1; sampleRate = 24000; destination = {};
    constructor() { contexts.push(this); }
    change(state) { this.state = state; this.onstatechange?.(); }
    resume() { this.change('running'); return Promise.resolve(); }
    suspend() { this.change('suspended'); return Promise.resolve(); }
    close() { this.change('closed'); return Promise.resolve(); }
    createGain() { return { gain: { value: 1, setValueAtTime(value) { this.value = value; } }, connect() {} }; }
    createBuffer(_channels, length, rate) {
      return { length, sampleRate: rate, copyToChannel(data) { this.samples = data; } };
    }
    createBufferSource() {
      const source = { connect() {}, disconnect(){}, stop() { this.stopped = true; },
        start(when) { this.when = when; sources.push(this); } };
      return source;
    }
  }
  const audio = createDiceAudio(simulation, {
    AudioContextClass: TestContext, navigatorObject: { audioSession }, onStateChange: state => states.push(state),
  });
  return { simulation, contexts, sources, routes, states, audioSession, audio,
    dispose() { audio.dispose(); simulation.dispose(); } };
}

test('unlocking on a short tap or enabling sound stays on the default route until a roll begins', async () => {
  const h = playbackHarness();
  assert.equal(h.audio.getPlaybackState(), 'waiting');
  assert.deepEqual(h.routes, []);
  assert.equal(await h.audio.unlock(), true);
  assert.equal(h.audio.getPlaybackState(), 'ready');
  assert.deepEqual(h.routes, []);
  h.audio.setMuted(true); h.audio.setMuted(false);
  const unlocked = h.audio.unlock();
  assert.equal(h.contexts.length,2,'the unmute gesture opens a fresh output graph synchronously');
  assert.equal(h.contexts[0].state,'closed','drop the stale graph even if it previously reported running');
  await unlocked;
  assert.deepEqual(h.routes, []);
  h.audio.begin();
  assert.equal(h.audioSession.type, 'playback');
  h.audio.pause();
  assert.equal(h.audioSession.type, 'auto');
  assert.equal(h.contexts[1].state, 'suspended');
  await h.audio.syncClock();
  assert.equal(h.audio.getPlaybackState(), 'ready');
  assert.deepEqual(h.routes, ['playback','auto','playback']);
  h.contexts[1].change('interrupted');
  assert.equal(h.states.at(-1), 'waiting');
  assert.equal(await h.audio.unlock(), true);
  h.audio.setMuted(true);
  assert.equal(h.audio.getPlaybackState(), 'muted');
  assert.equal(h.audioSession.type, 'auto');
  assert.equal(await h.audio.unlock(), false);
  h.dispose();
});

test('sounds are scheduled exclusively by real throw collisions', async () => {
  const h = playbackHarness();
  assert.equal(h.audio.preview,undefined);
  await h.audio.unlock();
  assert.equal(h.sources.length,0);
  h.audio.begin();
  const [die,other] = h.simulation.dice;
  die.dispatchEvent({type:'collide',body:other,contact:{getImpactVelocityAlongNormal:()=>3}});
  h.simulation.world.dispatchEvent({type:'postStep'});
  assert.equal(h.sources.length,1);
  assert.ok(h.sources[0].buffer.samples.some(x=>Math.abs(x)>0));
  h.audio.end(); h.dispose();
});

test('a roll keeps recent impacts while the context is interrupted; stale impacts and stopped rolls stay silent', async () => {
  const h=playbackHarness();
  await h.audio.unlock();
  h.audio.begin();
  const [a,b]=h.simulation.dice;
  const impact=()=>{a.dispatchEvent({type:'collide',body:b,contact:{getImpactVelocityAlongNormal:()=>3}});
    h.simulation.world.dispatchEvent({type:'postStep'});};
  h.contexts[0].change('interrupted');
  impact();
  assert.equal(h.sources.length,0);
  h.contexts[0].change('running');
  assert.equal(h.sources.length,1);
  h.contexts[0].change('interrupted');
  h.simulation.world.time+=2;
  impact();
  h.simulation.world.time+=4;
  h.contexts[0].change('running');
  assert.equal(h.sources.length,1);
  h.contexts[0].change('interrupted');
  impact(); h.audio.end(); h.contexts[0].change('running');
  assert.equal(h.sources.length,1);
  h.dispose();
});

test('a stuck resume times out, releases the system route and permits a fresh tap', async () => {
  const h = playbackHarness();
  await h.audio.unlock();
  h.contexts[0].change('interrupted');
  h.contexts[0].resume = () => new Promise(()=>{});
  let watchdog;
  try {
    const status = await Promise.race([h.audio.unlock(), new Promise(resolve => {
      watchdog = setTimeout(()=>resolve('stuck'), 2200);
    })]);
    assert.equal(status,false);
    assert.equal(h.audioSession.type,'auto');
    assert.equal(h.audio.getPlaybackState(),'waiting');
    assert.equal(await h.audio.unlock(),true);
  } finally { clearTimeout(watchdog); h.dispose(); }
});

test('a pending touch start cannot release the successful touch end output', async () => {
  const h = playbackHarness();
  await h.audio.unlock();
  const ctx=h.contexts[0];
  ctx.change('interrupted');
  let finishFirst;
  ctx.resume=()=>new Promise(resolve=>{finishFirst=resolve;});
  const first=h.audio.unlock();
  h.audio.begin();
  ctx.resume=()=>{ctx.change('running');return Promise.resolve();};
  assert.equal(await h.audio.unlock(),true);
  finishFirst(); await first;
  assert.equal(h.audioSession.type,'playback');
  assert.equal(h.contexts.length,1);
  h.dispose();
});

test('interruptions before or after settlement release focus without replaying queued impacts', async () => {
  for (const timing of ['before','after','running-with-no-ended']) {
    const h=playbackHarness();
    await h.audio.unlock(); h.audio.begin();
    const [a,b,c]=h.simulation.dice;
    for(const [one,other] of [[a,b],[a,c],[b,c]])one.dispatchEvent({type:'collide',body:other,contact:{getImpactVelocityAlongNormal:()=>6}});
    h.simulation.world.dispatchEvent({type:'postStep'});
    assert.equal(h.sources.length,3);
    if(timing==='before')h.contexts[0].change('interrupted');
    h.audio.end();
    if(timing==='after')h.contexts[0].change('interrupted');
    if(timing==='running-with-no-ended')await new Promise(resolve=>setTimeout(resolve,400));
    assert.equal(h.audioSession.type,'auto',timing);
    assert.ok(h.sources.every(s=>s.stopped),timing);
    h.contexts[0].change('running');
    assert.equal(h.sources.length,3);
    h.dispose();
  }
});

test('a fresh output whose clock has not started yet still sounds impacts on time instead of deferring them', async () => {
  const h=playbackHarness();
  await h.audio.unlock();
  h.audio.begin();
  const context=h.contexts[0], [a,b]=h.simulation.dice;
  const impact=()=>{a.dispatchEvent({type:'collide',body:b,contact:{getImpactVelocityAlongNormal:()=>3}});
    h.simulation.world.dispatchEvent({type:'postStep'});};
  h.simulation.world.time+=3;
  impact();
  assert.equal(h.sources.length,1);
  assert.ok(h.sources[0].when-context.currentTime<=0.1,`stalled clock deferred the first impact by ${(h.sources[0].when-context.currentTime).toFixed(3)}s`);
  context.currentTime+=0.1; h.simulation.world.time+=0.6;
  impact();
  assert.ok(h.sources[1].when-context.currentTime<=0.1,'later impacts follow the running clock');
  assert.ok(h.sources[1].when>=h.sources[0].when,'impacts keep their order');
  h.audio.end(); h.dispose();
});
