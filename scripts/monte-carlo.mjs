import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOWL, createSimulation } from '../src/physics.js';
import { releaseVelocity, throwVelocity, releaseSpin } from '../src/gesture.js';
import { TIME_SCALE } from '../src/timing.js';
import { launchForPower } from '../src/launch.js';

// This harness samples real trajectories. It never modifies bodies after release.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(process.argv.slice(2).map(arg => {
  const [key, ...value] = arg.replace(/^--/, '').split('=');
  return [key, value.join('=') || 'true'];
}));
const positiveInteger = (name, fallback) => {
  const value = Number(args[name] ?? fallback);
  assert.ok(Number.isSafeInteger(value) && value > 0, `${name} must be a positive integer`);
  return value;
};
const count = positiveInteger('count', 200);
const scenarioCounts = Object.fromEntries((args.counts || '').split(',').filter(Boolean).map(value => {
  const [scenario, number] = value.split(':');
  assert.ok(Number.isSafeInteger(Number(number)) && Number(number) > 0, 'scenario counts must be positive integers');
  return [scenario, Number(number)];
}));
const seedBase = positiveInteger('seed', 10000);
const progressEvery = positiveInteger('progress', 100);
const scenarios = (args.scenarios || 'safe,aggressive').split(',');
const scenariosAvailable = {
  quiet: { speed: [0, 0], description: 'Release without a swipe; finger position uniformly sampled in scene-plane square +/-2.5.' },
  safe: { speed: [0, 3], description: 'Slow movement: raw finger-plane speed uniform 0–3 scene units/s.' },
  aggressive: { speed: [12, 20], description: 'Deliberate fast swipe: raw finger-plane speed uniform 12–20 scene units/s (power approximately .86–1).' },
  stress: { speed: [20, 20], edge: true, description: 'Maximum mapped power, constant raw speed20 and midpoint at rectangular edge; direction uniform.' },
  'button-default': { speed: [0, 0], buttonStrength: 0.35, description: 'Actual alternative button at default strength 0.35 and default direction 0.' },
  'button-max': { speed: [0, 0], buttonStrength: 1, description: 'Actual alternative button at maximum strength 1 and default direction 0.' },
  'button-max-left': { speed: [0, 0], buttonStrength: 1, buttonDirection: -Math.PI / 3, description: 'Actual alternative button at maximum strength1 and direction -60 degrees.' },
  'button-max-right': { speed: [0, 0], buttonStrength: 1, buttonDirection: Math.PI / 3, description: 'Actual alternative button at maximum strength1 and direction +60 degrees.' },
};
for (const scenario of scenarios) assert.ok(scenariosAvailable[scenario], `unknown scenario ${scenario}`);
const candidates = args.configs
  ? JSON.parse(await readFile(resolve(root, args.configs), 'utf8'))
  : [{ name: 'current', config: {} }];
assert.ok(Array.isArray(candidates) && candidates.length, 'configs must be a nonempty array');
const output = resolve(root, args.output || `experiments/mc-${seedBase}-${count}.json`);
const started = Date.now();

function seeded(seed) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
}
function mixedSeed(seed, salt) {
  let n = (seed ^ salt) >>> 0;
  n = Math.imul(n ^ (n >>> 16), 0x21f0aaad);
  n = Math.imul(n ^ (n >>> 15), 0x735a2d97);
  return (n ^ (n >>> 15)) >>> 0;
}
export function wilson95(successes, total) {
  if (!total) return [null, null];
  const z = 1.959963984540054;
  const p = successes / total, d = 1 + z * z / total;
  const center = (p + z * z / (2 * total)) / d;
  const margin = z * Math.sqrt((p * (1 - p) + z * z / (4 * total)) / total) / d;
  return [successes === 0 ? 0 : Math.max(0, center - margin), successes === total ? 1 : Math.min(1, center + margin)];
}
const average = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
function quantile(values, fraction) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(fraction * (sorted.length - 1)))];
}
function summarize(trials) {
  const kinds = { valid: 0, shonben: 0, cocked: 0 };
  const faces = [0, 0, 0, 0, 0, 0];
  const directions = Array.from({ length: 8 }, () => ({ count: 0, shonben: 0 }));
  const speedBins = [{ range: [0, 3], count: 0, shonben: 0 }, { range: [12, 14], count: 0, shonben: 0 }, { range: [14, 17], count: 0, shonben: 0 }, { range: [17, 21], count: 0, shonben: 0 }];
  const rotations = trials.flatMap(t => t.rotationTurns);
  const horizontalRetained = trials.filter(t => Math.hypot(t.input.velocity.x, t.input.velocity.z) > 1e-9)
    .map(t => Math.hypot(t.input.releaseApplied.x, t.input.releaseApplied.z) / Math.hypot(t.input.velocity.x, t.input.velocity.z));
  for (const t of trials) {
    kinds[t.kind]++;
    if (t.kind === 'valid') t.values.forEach(value => faces[value - 1]++);
    const normalizedDirection = (t.input.direction % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    const bin = directions[Math.min(7, Math.floor(normalizedDirection / (Math.PI / 4)))];
    bin.count++; if (t.kind === 'shonben') bin.shonben++;
    const speedBin = speedBins.find(b => t.input.rawSpeed >= b.range[0] && t.input.rawSpeed < b.range[1]);
    if (speedBin) { speedBin.count++; if (t.kind === 'shonben') speedBin.shonben++; }
  }
  return {
    count: trials.length, kinds,
    shonbenRate: kinds.shonben / trials.length,
    shonbenWilson95: wilson95(kinds.shonben, trials.length),
    cockedRate: kinds.cocked / trials.length,
    cockedWilson95: wilson95(kinds.cocked, trials.length),
    allThreeEntered: trials.filter(t => t.entered.every(Boolean)).length,
    contactBeforeAllEntered: trials.filter(t => t.contactBeforeAllEntered).length,
    escapedBeforeEntry: trials.filter(t => t.escapedBeforeEntry).length,
    escapedBeforeAllEntered: trials.filter(t => t.escapedBeforeAllEntered).length,
    escapedWithoutContact: trials.filter(t => t.escapedWithoutContact).length,
    shonbenWithDiceContacts: trials.filter(t => t.kind === 'shonben' && t.contactsDice > 0).length,
    shonbenWithBowlContacts: trials.filter(t => t.kind === 'shonben' && t.contactsBowl > 0).length,
    seconds: { mean: average(trials.map(t => t.elapsed)), median: quantile(trials.map(t => t.elapsed), 0.5), p95: quantile(trials.map(t => t.elapsed), 0.95) },
    estimatedRealSecondsAtTimeScale: { timeScale: TIME_SCALE, mean: average(trials.map(t => t.elapsed / TIME_SCALE)), p95: quantile(trials.map(t => t.elapsed / TIME_SCALE), 0.95) },
    turns: { mean: average(rotations), median: quantile(rotations, 0.5), belowHalf: rotations.filter(n => n < 0.5).length, diceCount: rotations.length },
    contactsDiceMean: average(trials.map(t => t.contactsDice)),
    contactsBowlMean: average(trials.map(t => t.contactsBowl)),
    reboundsMean: average(trials.map(t => t.rebounds)),
    horizontalLaunchRetained: { mean: average(horizontalRetained), min: horizontalRetained.length ? Math.min(...horizontalRetained) : null, zeroCount: horizontalRetained.filter(value => value < 1e-9).length, sampleCount: horizontalRetained.length },
    faceCountsOnValid: faces,
    directionBins: directions,
    rawSpeedBins: speedBins,
  };
}

async function sourceHash(path) {
  return createHash('sha256').update(await readFile(resolve(root, path))).digest('hex');
}
if (args['self-test'] === 'true') {
  assert.deepEqual(wilson95(0, 0), [null, null]);
  assert.ok(Math.abs(wilson95(0, 1000)[1] - 0.0038267584855551234) < 1e-12);
  assert.ok(Math.abs(wilson95(20, 1000)[0] - 0.012983682916415138) < 1e-12);
  assert.ok(Math.abs(wilson95(20, 1000)[1] - 0.03069000522971708) < 1e-12);
  assert.ok(Math.abs(wilson95(1000, 1000)[0] - (1 - wilson95(0, 1000)[1])) < 1e-12);
  const a = seeded(mixedSeed(123, 456)), b = seeded(mixedSeed(123, 456));
  assert.deepEqual(Array.from({length: 20}, a), Array.from({length: 20}, b));
  console.log('Monte Carlo statistical utility checks passed');
  process.exit(0);
}
const hashes = Object.fromEntries(await Promise.all(['src/physics.js', 'src/gesture.js', 'src/launch.js', 'src/timing.js'].map(async path => [path, await sourceHash(path)])));
const report = {
  status: 'running', createdAt: new Date().toISOString(), node: process.version,
  sourceSha256: hashes, commandArguments: args,
  method: {
    engine: 'cannon-es, actual application createSimulation and gesture mappings; fixed step 1/120 s',
    input: 'Independent seeded RNG for input and initial orientation. Direction uniform [0,2π). Last100ms is a constant-speed swipe with6 samples20ms apart. Finger endpoints stay within scene-plane square x/z +/-2.5: midpoint uniform in rectangle eroded by half swipe distance on each axis. Physical hand clamps to bowl-safe disk, but releaseVelocity uses unclamped finger samples, exactly as actual UI. Quiet uses full finger square; stress midpoint lies on its eroded rectangle edge. Same seed/input quantiles for every candidate.',
    scenarios: Object.fromEntries(scenarios.map(s => [s, scenariosAvailable[s]])),
    confidence: 'Wilson score 95% interval per throw (at least one escaped die). Zero observed is not proof of impossibility. Face counts are descriptive only; spill-rate tuning does not establish face fairness.',
    safeguards: 'No runtime probability check, no post-release body manipulation; physical config is fixed for every trial in a candidate.',
  },
  results: [],
};

for (const candidate of candidates) {
  assert.ok(typeof candidate.name === 'string' && candidate.config && typeof candidate.config === 'object');
  for (const scenario of scenarios) {
    const distribution = scenariosAvailable[scenario];
    const scenarioCount = scenarioCounts[scenario] ?? count;
    const trials = [], batches = [];
    let bowl;
    for (let i = 0; i < scenarioCount; i++) {
      const seed = seedBase + i;
      const inputRandom = seeded(mixedSeed(seed, 0xa341316c));
      const random = seeded(mixedSeed(seed, 0xc8013ea4));
      const sim = createSimulation({ random, config: candidate.config });
      assert.equal(typeof sim.getDiagnostics, 'function', 'physics diagnostics API required');
      bowl = sim.bowl || BOWL;
      const sampledDirection = inputRandom() * Math.PI * 2;
      const direction = distribution.buttonStrength === undefined ? sampledDirection : (distribution.buttonDirection ?? 0);
      let midpointXFraction = inputRandom() * 2 - 1;
      const midpointZFraction = inputRandom() * 2 - 1;
      if (distribution.edge) midpointXFraction = midpointXFraction < 0 ? -1 : 1;
      const speed = distribution.speed[0] + inputRandom() * (distribution.speed[1] - distribution.speed[0]);
      const swipeSeconds = 0.1;
      const halfPath = speed * swipeSeconds / 2;
      const halfX = Math.cos(direction) * halfPath, halfZ = Math.sin(direction) * halfPath;
      assert.ok(Math.abs(halfX) <= 2.5 && Math.abs(halfZ) <= 2.5, 'requested swipe exceeds finger plane square');
      const midpoint = { x: midpointXFraction * (2.5 - Math.abs(halfX)), z: midpointZFraction * (2.5 - Math.abs(halfZ)) };
      const position = { x: midpoint.x + halfX, y: bowl.holdHeight, z: midpoint.z + halfZ };
      const samples = Array.from({ length: 6 }, (_, sample) => ({ time: 900 + sample * 20, x: midpoint.x + halfX * (sample / 2.5 - 1), z: midpoint.z + halfZ * (sample / 2.5 - 1) }));
      const raw = releaseVelocity(samples, 1000);
      assert.ok(samples.every(sample => Math.abs(sample.x) <= 2.5 + 1e-12 && Math.abs(sample.z) <= 2.5 + 1e-12), 'finger samples must stay in the modeled plane area');
      assert.ok(speed < 0.08 || Math.abs(Math.hypot(raw.x, raw.z) - speed) < 1e-9, 'UI releaseVelocity must reproduce the sampled finger speed');
      const gestureVelocity = throwVelocity(raw);
      const { velocity, angularVelocity } = distribution.buttonStrength === undefined
        ? { velocity: gestureVelocity, angularVelocity: releaseSpin(gestureVelocity) }
        : launchForPower({ strength: distribution.buttonStrength, direction });
      let heldPosition;
      if (distribution.buttonStrength === undefined) {
        assert.ok(sim.grab({ position }));
        heldPosition = { ...sim.dice[1].position };
        assert.ok(Math.hypot(heldPosition.x, heldPosition.z) <= bowl.safeHandRadius + 1e-9, 'actual held hand must be clamped to safe area');
        assert.ok(sim.release({ velocity, angularVelocity }));
      } else {
        assert.ok(sim.roll({ strength: distribution.buttonStrength, direction }));
      }
      const releaseApplied = { ...sim.dice[1].velocity };
      let steps = 0;
      while (!sim.getResult() && steps < 2400) { sim.step(1 / 120); steps++; }
      assert.ok(sim.getResult(), `${candidate.name}/${scenario}/${seed} did not terminate`);
      const result = sim.getResult(), d = sim.getDiagnostics();
      const exitEvents = d.exitEvents || [];
      trials.push({
        seed, input: { rawSpeed: speed, direction, midpointXFraction, midpointZFraction, samples, position, heldPosition, velocity, angularVelocity, releaseApplied, ...(distribution.buttonStrength === undefined ? {} : {buttonStrength: distribution.buttonStrength}) },
        kind: result.kind, values: result.values,
        entered: d.entered, escapedBeforeEntry: d.escapedBeforeEntry,
        contactBeforeAllEntered: d.contactBeforeAllEntered,
        escapedBeforeAllEntered: exitEvents.some(event => !event.allEntered) || d.escapedBeforeEntry,
        escapedWithoutContact: exitEvents.some(event => event.dieContactsDice + event.dieContactsBowl === 0),
        contactsDice: d.contactsDice, contactsBowl: d.contactsBowl, rebounds: d.rebounds,
        elapsed: d.elapsed, rotationTurns: d.rotationTotal.map(r => r / (2 * Math.PI)),
        ...(result.kind !== 'valid' ? { finalPoses: sim.dice.map(body => ({ position: { ...body.position }, quaternion: { ...body.quaternion } })) } : {}),
        ...(exitEvents.length ? { exitEvents } : {}),
      });
      sim.dispose();
      if ((i + 1) % progressEvery === 0 || i + 1 === scenarioCount) {
        const summary = summarize(trials);
        batches.push({ through: i + 1, shonben: summary.kinds.shonben, rate: summary.shonbenRate, wilson95: summary.shonbenWilson95, cocked: summary.kinds.cocked });
        console.log(JSON.stringify({ candidate: candidate.name, scenario, done: i + 1, total: scenarioCount, shonben: summary.kinds.shonben, cocked: summary.kinds.cocked, entryViolations: summary.escapedBeforeEntry, meanSeconds: summary.seconds.mean, wallSeconds: (Date.now() - started) / 1000 }));
        report.inProgress = { candidate: candidate.name, config: candidate.config, bowl, scenario, seedRange: [seedBase, seed], summary, batches, trials };
        await mkdir(dirname(output), { recursive: true });
        await writeFile(output, JSON.stringify(report, null, 2) + '\n');
      }
    }
    report.results.push({ candidate: candidate.name, config: candidate.config, bowl, scenario, seedRange: [seedBase, seedBase + scenarioCount - 1], summary: summarize(trials), batches, trials });
    delete report.inProgress;
    await mkdir(dirname(output), { recursive: true });
    report.wallSeconds = (Date.now() - started) / 1000;
    await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  }
}
for (const [path, hash] of Object.entries(hashes)) {
  assert.equal(await sourceHash(path), hash, `${path} changed during experiment; rerun before using results`);
}
report.status = 'complete';
await writeFile(output, JSON.stringify(report, null, 2) + '\n');
const percent = n => `${(100 * n).toFixed(2)}%`;
const lines = [
  '# Physical dice Monte Carlo results', '',
  `Created: ${report.createdAt}`, `Physics SHA-256: ${hashes['src/physics.js']}`, `Gesture SHA-256: ${hashes['src/gesture.js']}`, '',
  report.method.input, '', report.method.confidence, '',
  '| Candidate | Scenario | Throws | Shonben | Wilson 95% | Cocked | Mean settle s | Mean turns/die | Entry violations |',
  '|---|---|---:|---:|---|---:|---:|---:|---:|',
];
for (const r of report.results) {
  const s = r.summary;
  lines.push(`| ${r.candidate} | ${r.scenario} | ${s.count} | ${s.kinds.shonben} (${percent(s.shonbenRate)}) | ${s.shonbenWilson95.map(percent).join('–')} | ${s.kinds.cocked} (${percent(s.cockedRate)}) | ${s.seconds.mean.toFixed(2)} | ${s.turns.mean.toFixed(2)} | ${s.escapedBeforeEntry} |`);
}
await writeFile(output.replace(/\.json$/, '.md'), lines.join('\n') + '\n');
console.log(`Report: ${output}`);
