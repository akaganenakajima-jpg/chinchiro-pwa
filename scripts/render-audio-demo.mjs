import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSimulation } from '../src/physics.js';
import { observeCollisions, mixImpactEvents, encodeWav } from '../src/dice-audio.js';
import { DIMENSIONS_MM, MM_PER_UNIT } from '../src/dimensions.js';
import { TIME_SCALE, POST_IMPACT_TIME_SCALE } from '../src/timing.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
const output = process.argv[2] ? resolve(process.argv[2]) : resolve(root, `../../outputs/v${version}/audio-v${version}-${DIMENSIONS_MM.holdHeight / 10}cm-throw.wav`);
let seed = 20261130;
const random = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296);
const simulation = createSimulation({ random });
const observer = observeCollisions(simulation);
observer.start();
simulation.roll({ strength: 0.35, direction: 0 });
while (!simulation.getResult()) simulation.step(1 / 120);
const events = observer.stop();
const duration = Math.max(observer.elapsed(), (events.at(-1)?.time || 0) + 0.25);
const sampleRate = 48000;
const samples = mixImpactEvents(events, { sampleRate, duration });
let peak = 0;
for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
if (!events.length || peak <= 0) throw new Error('The actual throw did not create an audible collision');
if (peak >= 1) throw new Error('The rendered throw clips; reduce source gain');
await mkdir(dirname(output), { recursive: true });
await writeFile(output, encodeWav(samples, sampleRate));
for (const material of ['ceramic', 'dice']) {
  const isolated = mixImpactEvents([1, 2, 3].map((variant, index) => ({
    time: 0.15 + index * 0.45, material, speed: 1, variant,
  })), { sampleRate, duration: 1.4 });
  await writeFile(resolve(dirname(output), `audio-v${version}-${material}.wav`), encodeWav(isolated, sampleRate));
}
const report = { output: basename(output), flightRate: simulation.getDiagnostics().flightRate, seconds: samples.length / sampleRate, impacts: events.length,
  heightMm: simulation.bowl.holdHeight * MM_PER_UNIT, strength: 0.35, seed: 20261130,
  timeScale: TIME_SCALE, postImpactTimeScale: POST_IMPACT_TIME_SCALE,
  materials: [...new Set(events.map(event => event.material))], peak, result: simulation.getResult(),
  source: 'Actual simulated throw; original synthesized bowl/dice attacks and app collision timing; no reference-video audio', events };
await writeFile(output.replace(/\.wav$/i, '') + '.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify({ ...report, events: undefined }, null, 2));
observer.dispose(); simulation.dispose();
