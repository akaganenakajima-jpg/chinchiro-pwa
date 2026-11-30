import { METRES_PER_UNIT } from './dimensions.js';
import { TIME_SCALE, simulationToDisplayTime } from './timing.js';
import { recordedContactAt } from './recorded-contact.js';

const MAX_EVENTS = 256;
// The 14-scene-second safety timeout can play beyond ten seconds.
const MAX_SECONDS = 16;

// Read-only observers: audio never applies a force or changes the simulation clock.
export function observeCollisions(simulation, { onImpact = () => {}, minimumSpeed = 0.06 } = {}) {
  const { world, dice } = simulation;
  const pending = new Map(), lastContact = new Map();
  let active = false, startedAt = 0, events = [];
  const toDisplayTime = seconds => {
    const { firstBowlContactTime, flightRate } = simulation.getDiagnostics();
    return simulationToDisplayTime(seconds, firstBowlContactTime, flightRate);
  };
  const elapsed = () => toDisplayTime(Math.max(0, world.time - startedAt));
  const listeners = dice.map(die => {
    const listener = ({ body: other, contact }) => {
      if (!active || !other || !contact || events.length >= MAX_EVENTS) return;
      const speed = Math.abs(contact.getImpactVelocityAlongNormal()) * METRES_PER_UNIT * TIME_SCALE;
      if (!Number.isFinite(speed) || speed < minimumSpeed) return;
      const material = { ceramic: 'ceramic', dice: 'dice', table: 'cloth' }[other.material?.name];
      if (!material) return;
      const pair = [die.id, other.id].sort((a, b) => a - b).join(':');
      // Cannon dispatches postStep before incrementing world.time. Contacts are
      // stamped at this fixed step's end, matching the renderer's time mapping.
      const time = toDisplayTime(Math.max(0, world.time - startedAt + Math.max(0, world.dt || 0)));
      if (time - (lastContact.get(pair) ?? -Infinity) < 0.025) return;
      const previous = pending.get(pair);
      if (!previous || speed > previous.speed) pending.set(pair, { time, material, speed });
    };
    die.addEventListener('collide', listener);
    return [die, listener];
  });
  const flush = () => {
    if (!active) return;
    for (const [pair, impact] of pending) {
      if (events.length >= MAX_EVENTS) break;
      const event = Object.freeze({ ...impact, variant: events.length + 1 });
      lastContact.set(pair, event.time);
      events.push(event);
      // A browser audio failure must not interrupt the physics step.
      try { onImpact(event); } catch { /* Playback is optional. */ }
    }
    pending.clear();
  };
  world.addEventListener('postStep', flush);
  return {
    start() { events = []; pending.clear(); lastContact.clear(); startedAt = world.time; active = true; },
    stop() { flush(); active = false; return events.map(event => ({ ...event })); },
    elapsed,
    dispose() {
      active = false; pending.clear(); lastContact.clear();
      world.removeEventListener('postStep', flush);
      for (const [die, listener] of listeners) die.removeEventListener('collide', listener);
    },
  };
}

const PROFILES = {
  ceramic: { length: 0.10, frequencies: [2100, 3450, 4900, 6500], weights: [0.38, 0.3, 0.2, 0.12],
    decays: [0.02, 0.015, 0.011, 0.007], noise: 0.3, noiseDecay: 0.0035, recordedMix: 0 },
  dice: { length: 0.04, frequencies: [2800, 4400, 6600], weights: [0.4, 0.35, 0.25],
    decays: [0.006, 0.004, 0.0025], noise: 0.5, noiseDecay: 0.0018, recordedMix: 0 },
  cloth: { length: 0.08, frequencies: [160, 330, 570], weights: [0.6, 0.27, 0.13],
    decays: [0.014, 0.009, 0.006], noise: 0.8, noiseDecay: 0.008, recordedMix: 0.1 },
};

// Original synthesized attacks and short resonances model fired-mineral contact;
// the old wooden recording is retained only for the outside padded-table sound.
// Browser playback and WAV export share this renderer and physical event times.
export function synthesizeImpact(event, sampleRate = 44100) {
  const profile = PROFILES[event.material] || PROFILES.ceramic;
  const output = new Float32Array(Math.ceil(sampleRate * profile.length));
  const speed = Number.isFinite(event.speed) ? Math.max(0, event.speed) : 0;
  const amplitude = Math.min(0.28, 0.18 * (speed / 1.5) ** 0.7) * (event.material === 'cloth' ? 0.6 : 1);
  let state = ((event.variant || 1) * 2654435761) >>> 0;
  const pitch = 0.97 + (state % 61) / 1000;
  const contactMix = profile.recordedMix;
  const lowCoefficient = 1 - Math.exp(-2 * Math.PI * 1500 / sampleRate);
  const highCoefficient = 1 - Math.exp(-2 * Math.PI * 7000 / sampleRate);
  let filteredNoise = 0, lowNoise = 0, softenedNoise = 0, bandNoise = 0;
  for (let i = 0; i < output.length; i++) {
    const time = i / sampleRate;
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const noise = state / 2147483648 - 1;
    filteredNoise += (noise - filteredNoise) * 0.12;
    lowNoise += (noise - lowNoise) * lowCoefficient;
    softenedNoise += (noise - lowNoise - softenedNoise) * highCoefficient;
    bandNoise += (softenedNoise - bandNoise) * highCoefficient;
    const transient = event.material === 'cloth' ? filteredNoise : bandNoise;
    let resonant = 0;
    for (let mode = 0; mode < profile.frequencies.length; mode++) {
      resonant += profile.weights[mode] * Math.sin(2 * Math.PI * profile.frequencies[mode] * pitch * time) * Math.exp(-time / profile.decays[mode]);
    }
    const attack = Math.min(1, time / 0.00035);
    const materialTone = resonant * (1 - profile.noise) + transient * profile.noise * Math.exp(-time / profile.noiseDecay);
    output[i] = amplitude * (contactMix * recordedContactAt(time * pitch) + (1 - contactMix) * attack * materialTone);
  }
  return output;
}

export function mixImpactEvents(events, { sampleRate = 44100, duration } = {}) {
  const lastTime = Math.max(0, ...events.map(event => event.time));
  const seconds = Math.min(MAX_SECONDS, Math.max(0.2, duration ?? lastTime + 0.25));
  const samples = new Float32Array(Math.ceil(seconds * sampleRate));
  for (const event of events.slice(0, MAX_EVENTS)) {
    if (!Number.isFinite(event.time) || event.time < 0) continue;
    const offset = Math.round(event.time * sampleRate);
    const impact = synthesizeImpact(event, sampleRate);
    for (let i = 0; i < impact.length && offset + i < samples.length; i++) samples[offset + i] += impact[i];
  }
  return samples;
}

export function encodeWav(samples, sampleRate = 44100) {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (offset, value) => [...value].forEach((letter, i) => view.setUint8(offset + i, letter.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); text(8, 'WAVE');
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data'); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  return bytes;
}

export function createDiceAudio(simulation, { AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext } = {}) {
  let context = null, master = null, muted = false, origin = 0;
  let lastEvents = [], lastDuration = 0;
  const sources = new Set();
  const stopSources = () => { for (const source of sources) { try { source.stop(); } catch { /* Already ended. */ } } sources.clear(); };
  const observer = observeCollisions(simulation, { onImpact(event) {
    if (!context || context.state !== 'running' || muted || sources.size >= 24) return;
    const samples = synthesizeImpact(event, context.sampleRate);
    const buffer = context.createBuffer(1, samples.length, context.sampleRate);
    buffer.copyToChannel(samples, 0);
    const source = context.createBufferSource();
    source.buffer = buffer; source.connect(master); sources.add(source);
    source.onended = () => { sources.delete(source); source.disconnect(); };
    source.start(Math.max(context.currentTime + 0.002, origin + event.time));
  } });
  return {
    // Call synchronously inside pointerdown/click so Safari preserves user activation.
    unlock() {
      if (!AudioContextClass) return;
      try {
        if (!context) {
          context = new AudioContextClass(); master = context.createGain();
          master.gain.value = muted ? 0 : 1; master.connect(context.destination);
        }
        if (context.state !== 'running') context.resume().catch(() => {});
      } catch { /* Devices without audio can still play and export a WAV. */ }
    },
    begin() { stopSources(); observer.start(); origin = context ? context.currentTime + 0.025 : 0; },
    end() { lastEvents = observer.stop(); lastDuration = Math.max(observer.elapsed(), (lastEvents.at(-1)?.time || 0) + 0.2); },
    pause: stopSources,
    syncClock() { if (context) origin = context.currentTime + 0.025 - observer.elapsed(); },
    setMuted(value) { muted = Boolean(value); if (master) master.gain.setValueAtTime(muted ? 0 : 1, context.currentTime); },
    isMuted: () => muted,
    canExport: () => lastEvents.length > 0,
    exportWav() {
      const sampleRate = context?.sampleRate || 44100;
      return encodeWav(mixImpactEvents(lastEvents, { sampleRate, duration: lastDuration }), sampleRate);
    },
    dispose() { stopSources(); observer.dispose(); context?.close().catch(() => {}); },
  };
}
