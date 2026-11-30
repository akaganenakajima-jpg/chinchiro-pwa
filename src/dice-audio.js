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

export function createDiceAudio(simulation, {
  AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext,
  navigatorObject = globalThis.navigator, onStateChange = () => {},
} = {}) {
  let context = null, master = null, muted = false, paused = false, disposed = false;
  let rolling = false, origin = 0, previousState, previewId = 0, wakeId = 0;
  let resumeOnActivation = false, tailTimer = null;
  let lastEvents = [], lastDuration = 0, recordingRate = 44100, pending = [];
  const sources = new Set();
  let audioSession, previousType;
  try { audioSession = navigatorObject?.audioSession; } catch { /* Optional API. */ }

  function routePlayback(enable) {
    if (!audioSession) return;
    try {
      if (enable) {
        previousType ??= audioSession.type;
        if (audioSession.type !== 'playback') audioSession.type = 'playback';
      } else if (previousType !== undefined) {
        if (audioSession.type === 'playback') audioSession.type = previousType;
        previousType = undefined;
      }
    } catch { /* Web Audio also works without a selectable output category. */ }
  }
  function getPlaybackState() {
    if (muted) return 'muted';
    if (!AudioContextClass || disposed) return 'unavailable';
    return !paused && !resumeOnActivation && context?.state === 'running' ? 'ready' : 'waiting';
  }
  function notify() {
    const state = getPlaybackState();
    if (state !== previousState) { previousState = state; onStateChange(state); }
  }
  function stopSources() {
    clearTimeout(tailTimer); tailTimer = null;
    previewId++;
    pending = [];
    for (const source of sources) { try { source.stop(); } catch { /* Already ended. */ } }
    sources.clear();
  }
  function play(event, when, onEnded) {
    if (getPlaybackState() !== 'ready' || sources.size >= 24) return false;
    const samples = synthesizeImpact(event, context.sampleRate);
    const buffer = context.createBuffer(1, samples.length, context.sampleRate);
    buffer.copyToChannel(samples, 0);
    const source = context.createBufferSource();
    source.buffer = buffer; source.connect(master); sources.add(source);
    source.onended = () => {
      sources.delete(source); source.disconnect(); onEnded?.();
      if (tailTimer !== null && !sources.size) {
        clearTimeout(tailTimer); tailTimer = null; routePlayback(false);
      }
    };
    source.start(Math.max(context.currentTime + 0.002, when));
    return true;
  }
  const observer = observeCollisions(simulation, { onImpact(event) {
    if (muted || paused || !context) return;
    if (context.state !== 'running') {
      // Never replay a burst of old impacts after an interruption.
      pending = pending.filter(impact => event.time - impact.time <= 0.09).slice(-23);
      pending.push(event);
    } else play(event, origin + event.time);
  } });
  function syncRunningClock() {
    if (getPlaybackState() !== 'ready') return;
    const now = observer.elapsed();
    origin = context.currentTime + 0.025 - now;
    const recent = pending;
    pending = [];
    if (!rolling) return;
    for (const impact of recent) {
      if (now - impact.time <= 0.09) play(impact, origin + impact.time);
    }
  }
  function closeContext() {
    if (!context) return;
    context.onstatechange = null;
    context.close().catch(() => {});
    context = null; master = null;
  }
  function openContext() {
    context = new AudioContextClass();
    resumeOnActivation = false;
    master = context.createGain(); master.gain.value = 1; master.connect(context.destination);
    context.onstatechange = () => {
      if (tailTimer !== null && context.state !== 'running') {
        stopSources(); routePlayback(false);
      }
      syncRunningClock(); notify();
    };
  }
  function suspendOutput() {
    if (context && context.state !== 'closed') {
      resumeOnActivation = true;
      context.suspend().catch(() => {});
    }
  }
  async function wake() {
    const current = context, attempt = ++wakeId;
    if (current.state !== 'running' || resumeOnActivation) {
      resumeOnActivation = false;
      // Start within the triggering gesture. A pending pointerdown resume must
      // not prevent a fresh attempt on pointerup, where iOS grants activation.
      let resumed;
      try { resumed = await limit(current.resume().then(() => true), 1500); }
      catch { resumed = false; }
      if (current !== context) return false;
      if (!resumed || current.state !== 'running') {
        // Avoid leaving a stalled context holding media focus. A newer touch
        // may already have recovered it while the earlier request was pending.
        if (attempt === wakeId && !muted && !paused) { closeContext(); routePlayback(false); }
        notify(); return false;
      }
      syncRunningClock();
    }
    notify();
    return getPlaybackState() === 'ready';
  }
  function unlock() {
    if (disposed || muted || !AudioContextClass) return Promise.resolve(false);
    paused = false;
    try {
      // Permission can be granted on pointerdown even if the user never
      // performs the long press. Take media focus only for actual sound.
      if (rolling) routePlayback(true);
      if (!context || context.state === 'closed') openContext();
      return wake();
    } catch { routePlayback(false); notify(); return Promise.resolve(false); }
  }
  function limit(promise, milliseconds) {
    let timer;
    return Promise.race([promise, new Promise(resolve => {
      timer = setTimeout(() => resolve(false), milliseconds);
    })]).finally(() => clearTimeout(timer));
  }
  async function preview() {
    if (disposed || muted || rolling || !AudioContextClass) return false;
    stopSources();
    const id = previewId;
    // Standalone Safari can show 'running' after a lock with a silent output.
    // An explicit test reopens the graph and gives route changes distinct tasks.
    const hadContext = Boolean(context);
    if (hadContext) { routePlayback(false); closeContext(); }
    paused = false;
    try {
      if (!hadContext) routePlayback(true);
      openContext();
      const ready = wake();
      if (hadContext) await new Promise(resolve => setTimeout(resolve, 0));
      if (id !== previewId || disposed) return false;
      routePlayback(true);
      if (!await ready || id !== previewId) return false;
      const start = context.currentTime + 0.025;
      const played = new Promise(resolve => {
        const bowl = play({ material: 'ceramic', speed: 1.5, variant: 1 }, start);
        const die = play({ material: 'dice', speed: 1.5, variant: 2 }, start + 0.3, () => resolve(true));
        if (!bowl || !die) resolve(false);
      });
      const finished = await limit(played, 1600);
      if (!finished && id === previewId) closeContext();
      return finished && id === previewId && getPlaybackState() === 'ready';
    } catch { return false; }
    finally { if (id === previewId) routePlayback(false); notify(); }
  }
  return {
    unlock, preview, getPlaybackState,
    begin() {
      stopSources(); observer.start(); rolling = true;
      if (context && !muted && !paused) routePlayback(true);
      origin = context ? context.currentTime + 0.025 : 0;
    },
    end() {
      rolling = false; pending = []; lastEvents = observer.stop();
      recordingRate = context?.sampleRate || 44100;
      lastDuration = Math.max(observer.elapsed(), (lastEvents.at(-1)?.time || 0) + 0.2);
      if (!sources.size || getPlaybackState() !== 'ready') {
        stopSources(); routePlayback(false);
      } else {
        // Let an audible tail finish. A locked or stalled context can keep
        // scheduled sources alive forever without delivering their ended events.
        tailTimer = setTimeout(() => { stopSources(); routePlayback(false); }, 250);
      }
    },
    pause() {
      if (paused) return;
      paused = true; stopSources(); routePlayback(false);
      suspendOutput();
      notify();
    },
    syncClock() {
      paused = false;
      if (!context || muted || disposed) return Promise.resolve(false);
      if (rolling) routePlayback(true);
      syncRunningClock();
      return wake();
    },
    setMuted(value) {
      muted = Boolean(value);
      if (master) master.gain.setValueAtTime(muted ? 0 : 1, context.currentTime);
      if (muted) { stopSources(); routePlayback(false); suspendOutput(); }
      notify();
    },
    isMuted: () => muted,
    canExport: () => lastEvents.length > 0,
    exportWav() {
      return encodeWav(mixImpactEvents(lastEvents, { sampleRate: recordingRate, duration: lastDuration }), recordingRate);
    },
    dispose() { disposed = true; stopSources(); observer.dispose(); closeContext(); routePlayback(false); },
  };
}
