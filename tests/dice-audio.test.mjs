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
