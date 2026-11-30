import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSimulation } from '../src/physics.js';
import { observeCollisions, mixImpactEvents, encodeWav } from '../src/dice-audio.js';
import { toSceneUnits } from '../src/dimensions.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = process.argv[2] ? resolve(process.argv[2]) : resolve(root, '../../outputs/サイコロの音.wav');
let seed = 20261130;
const random = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296);
const simulation = createSimulation({ random });
const observer = observeCollisions(simulation);
observer.start();
simulation.roll({ strength: 0.5, direction: 0.15, height: toSceneUnits(125) });
while (!simulation.getResult()) simulation.step(1 / 120);
const events = observer.stop();
const duration = Math.max(observer.elapsed(), (events.at(-1)?.time || 0) + 0.25);
const sampleRate = 44100;
const samples = mixImpactEvents(events, { sampleRate, duration });
let peak = 0;
for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
if (!events.length || peak <= 0) throw new Error('The actual throw did not create an audible collision');
if (peak >= 1) throw new Error('The rendered throw clips; reduce source gain');
await mkdir(dirname(output), { recursive: true });
await writeFile(output, encodeWav(samples, sampleRate));
console.log(JSON.stringify({ output, seconds: samples.length / sampleRate, impacts: events.length,
  materials: [...new Set(events.map(event => event.material))], peak, result: simulation.getResult(),
  source: 'Actual simulated throw, same recorded attack, material resonance and collision timing as the app' }, null, 2));
observer.dispose(); simulation.dispose();
