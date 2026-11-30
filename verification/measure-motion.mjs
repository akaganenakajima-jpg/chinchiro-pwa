if (JSON.parse((await import('node:fs')).readFileSync(new URL('../package.json',import.meta.url))).version !== '4.3.0') throw new Error('Historical v4.3.0 suite: run at revision a8a9940.');
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { BOWL, createSimulation, FIXED_STEP } from '../src/physics.js';
import { launchForPower } from '../src/launch.js';
import { MM_PER_UNIT } from '../src/dimensions.js';
import { TIME_SCALE, POST_IMPACT_TIME_SCALE, simulationToDisplayTime } from '../src/timing.js';

const hash = () => Object.fromEntries(['physics','launch','dimensions','timing'].map(name =>
  [name, createHash('sha256').update(fs.readFileSync(new URL(`../src/${name}.js`, import.meta.url))).digest('hex')]));
const sourceHashes = hash();
const outputName = process.argv.find(arg => arg.startsWith('--out='))?.slice(6) || 'motion-comparison-final';
if (!/^[a-z0-9-]+$/.test(outputName)) throw new Error('Invalid output name');
const trialCount=Number(process.argv.find(arg=>arg.startsWith('--count='))?.slice(8)||48);
if(!Number.isInteger(trialCount)||trialCount<1||trialCount>2000)throw new Error('Invalid trial count');
const seeded = seed => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
const summarize = values => {
  const sorted = values.filter(Number.isFinite).sort((a,b) => a-b);
  const percentile = p => sorted.length ? sorted[Math.round((sorted.length-1)*p)] : null;
  return { n: sorted.length, mean: sorted.length ? sorted.reduce((a,b)=>a+b,0)/sorted.length : null,
    p10: percentile(.1), median: percentile(.5), p90: percentile(.9), min: sorted[0] ?? null, max: sorted.at(-1) ?? null };
};

function run(seed, strength, openingSpin, trace) {
  const sim = createSimulation({ random: seeded(seed), config: openingSpin === 0 ? { openingSpin, restitution: 0.55 } : { openingSpin } });
  const displayTime = openingSpin === 0 ? (t, first) => first == null || t <= first
    ? t / TIME_SCALE : first / TIME_SCALE + (t - first) / POST_IMPACT_TIME_SCALE : simulationToDisplayTime;
  sim.grab({position:{x:0,y:150/MM_PER_UNIT,z:0}});
  sim.release(launchForPower({strength,direction:0}));
  const perDie = sim.dice.map(body => ({ pathMm:0, floorPathMm:0, firstContact:null, peaks:[], riseStart:null,
    start:{x:body.position.x,z:body.position.z}, maxDisplacementMm:0, peakAngularSI:body.angularVelocity.length()*TIME_SCALE }));
  sim.dice.forEach((body,i) => body.addEventListener('collide', ({body:other}) => {
    if (other.material?.name === 'ceramic' && perDie[i].firstContact === null) perDie[i].firstContact = sim.getDiagnostics().elapsed + FIXED_STEP;
  }));
  const timeline=[];
  const angularPath = [[0,0,0]];
  let nextTrace=0, preImpactTurns=0, maxSpreadMm=0;
  for (let step=0;step<2400 && !sim.getResult();step++) {
    const prior = sim.dice.map(body=>({x:body.position.x,y:body.position.y,z:body.position.z,vy:body.velocity.y,q:{...body.quaternion}}));
    if (sim.getDiagnostics().firstBowlContactTime === null) preImpactTurns += sim.dice.reduce((sum,b)=>sum+b.angularVelocity.length(),0)*FIXED_STEP/(6*Math.PI);
    sim.step(FIXED_STEP);
    const diagnostic=sim.getDiagnostics();
    const display=displayTime(diagnostic.elapsed,diagnostic.firstBowlContactTime);
    angularPath.push(sim.dice.map((body,i)=>{
      const a=prior[i].q,b=body.quaternion;
      const norms=Math.hypot(a.x,a.y,a.z,a.w)*Math.hypot(b.x,b.y,b.z,b.w);
      const dot=Math.min(1,Math.abs((a.x*b.x+a.y*b.y+a.z*b.z+a.w*b.w)/norms));
      return angularPath.at(-1)[i]+2*Math.acos(dot);
    }));
    sim.dice.forEach((body,i)=>{
      const m=perDie[i], previous=prior[i], p=body.position;
      const distance=Math.hypot(p.x-previous.x,p.z-previous.z)*MM_PER_UNIT;
      m.pathMm+=distance;
      if(p.y <= sim.bowl.diceSize*1.5) m.floorPathMm+=distance;
      m.maxDisplacementMm=Math.max(m.maxDisplacementMm,Math.hypot(p.x-m.start.x,p.z-m.start.z)*MM_PER_UNIT);
      m.peakAngularSI=Math.max(m.peakAngularSI,body.angularVelocity.length()*TIME_SCALE);
      if(m.firstContact!==null && previous.vy<=0 && body.velocity.y>0.15) m.riseStart=previous.y;
      if(m.riseStart!==null && previous.vy>0 && body.velocity.y<=0) {
        const contact=sim.world.contacts.some(c=>c.bi===body||c.bj===body);
        const apex=Math.max(previous.y,p.y);
        if(!contact && (apex-m.riseStart)*MM_PER_UNIT>=0.5) m.peaks.push({simulationSeconds:diagnostic.elapsed,
          displaySeconds:display,heightMm:apex*MM_PER_UNIT,riseMm:(apex-m.riseStart)*MM_PER_UNIT});
        m.riseStart=null;
      }
    });
    for(let a=0;a<3;a++)for(let b=a+1;b<3;b++)maxSpreadMm=Math.max(maxSpreadMm,
      Math.hypot(sim.dice[a].position.x-sim.dice[b].position.x,sim.dice[a].position.z-sim.dice[b].position.z)*MM_PER_UNIT);
    if(trace && display+1e-10>=nextTrace) {
      const rate=FIXED_STEP/(displayTime(diagnostic.elapsed+FIXED_STEP,diagnostic.firstBowlContactTime)-display);
      timeline.push({displaySeconds:display,simulationSeconds:diagnostic.elapsed,
        angularRadPerPhysicalSecond:sim.dice.map(b=>b.angularVelocity.length()*TIME_SCALE),
        angularRadPerDisplaySecond:sim.dice.map(b=>b.angularVelocity.length()*rate),
        heightMm:sim.dice.map(b=>b.position.y*MM_PER_UNIT)});
      nextTrace+=0.05;
    }
  }
  const d=sim.getDiagnostics(), first=d.firstBowlContactTime;
  const visibleStopSimulation=Math.max(0,d.elapsed-d.stableSeconds);
  const pathAt=time=>angularPath[Math.max(0,Math.min(angularPath.length-1,Math.round(time/FIXED_STEP)))];
  const visibleStopDisplay=displayTime(visibleStopSimulation,first);
  const firstDisplay=displayTime(first,first);
  const phases=perDie.map((m,i)=>{
    // The collision impulse acts during the reported contact step. Assign that
    // step's orientation change to the post-contact interval, never to free fall.
    const beforeOwnContact=m.firstContact===null?null:pathAt(Math.max(0,m.firstContact-FIXED_STEP))[i]/(2*Math.PI);
    const total=pathAt(visibleStopSimulation)[i]/(2*Math.PI);
    const ownContactDisplay=m.firstContact===null?null:displayTime(m.firstContact,first);
    return {die:i+1, ownFirstContactSimulationSeconds:m.firstContact, ownFirstContactDisplaySeconds:ownContactDisplay,
      contactToVisibleStopDisplaySeconds:ownContactDisplay===null?null:Math.max(0,visibleStopDisplay-ownContactDisplay),
      turnsBeforeOwnContact:beforeOwnContact,turnsAfterOwnContactToVisibleStop:beforeOwnContact===null?null:Math.max(0,total-beforeOwnContact),
      turnsToVisibleStop:total,turnsToResult:angularPath.at(-1)[i]/(2*Math.PI)};
  });
  for(const p of phases) {
    if(p.turnsBeforeOwnContact!==null && Math.abs(p.turnsBeforeOwnContact+p.turnsAfterOwnContactToVisibleStop-p.turnsToVisibleStop)>1e-8) {
      throw new Error('Phase rotation totals do not match');
    }
    if(p.ownFirstContactDisplaySeconds!==null && p.ownFirstContactDisplaySeconds>visibleStopDisplay) throw new Error('Visible stop precedes first contact');
  }
  const result={seed,strength,openingSpin,kind:sim.getResult()?.kind,preImpactTurnsPerDie:preImpactTurns,
    physicalConfig:{restitution:sim.bowl.restitution,openingSpin:sim.bowl.openingSpin},
    phases:{releaseToFirstContactDisplaySeconds:firstDisplay,firstContactToVisibleStopDisplaySeconds:Math.max(0,visibleStopDisplay-firstDisplay),
      releaseToVisibleStopDisplaySeconds:visibleStopDisplay,releaseToResultDisplaySeconds:displayTime(d.elapsed,first),
      visibleStopToResultDisplaySeconds:displayTime(d.elapsed,first)-visibleStopDisplay,perDie:phases},
    totalTurnsPerDie:d.rotationTotal.reduce((a,b)=>a+b,0)/(6*Math.PI),
    firstImpactDisplaySeconds:displayTime(first,first),
    resolutionDisplaySeconds:displayTime(d.elapsed,first),
    stableWindowStartDisplaySeconds:displayTime(Math.max(0,d.elapsed-d.stableSeconds),first),
    maxSpreadMm,perDie:perDie.map(m=>({...m,secondApexAfterFirstImpactDisplaySeconds:m.peaks[1]?
      m.peaks[1].displaySeconds-displayTime(first,first):null})),timeline};
  sim.dispose(); return result;
}

const comparisons=[];
for(const [name,strength] of [['quiet',0],['weak',.15],['default',.35],['strong',1]]) {
  const variants=[];
  for(const openingSpin of [0,BOWL.openingSpin]) {
    const trials=Array.from({length:trialCount},(_,i)=>run(20264301+i,strength,openingSpin,i===0));
    const summary=Object.fromEntries(['preImpactTurnsPerDie','totalTurnsPerDie','firstImpactDisplaySeconds',
      'resolutionDisplaySeconds','stableWindowStartDisplaySeconds','maxSpreadMm'].map(key=>[key,summarize(trials.map(t=>t[key]))]));
    for(const key of ['pathMm','floorPathMm','maxDisplacementMm','peakAngularSI','secondApexAfterFirstImpactDisplaySeconds']) {
      summary[key]=summarize(trials.flatMap(t=>t.perDie.map(d=>d[key])));
    }
    summary.phases={};
    for(const key of ['releaseToFirstContactDisplaySeconds','firstContactToVisibleStopDisplaySeconds','releaseToVisibleStopDisplaySeconds',
      'releaseToResultDisplaySeconds','visibleStopToResultDisplaySeconds']) summary.phases[key]=summarize(trials.map(t=>t.phases[key]));
    for(const key of ['turnsBeforeOwnContact','turnsAfterOwnContactToVisibleStop','turnsToVisibleStop','turnsToResult']) {
      // Each trial has equal weight. First average its three dice, then summarize trials.
      summary.phases[key]=summarize(trials.map(t=>t.phases.perDie.every(die=>Number.isFinite(die[key]))?
        t.phases.perDie.reduce((sum,die)=>sum+die[key],0)/3:null));
    }
    summary.results=Object.fromEntries(['valid','cocked','shonben'].map(kind=>[kind,trials.filter(t=>t.kind===kind).length]));
    variants.push({openingSpin,summary,trials});
  }
  comparisons.push({name,strength,variants});
  console.log(JSON.stringify({name,variants:variants.map(v=>({openingSpin:v.openingSpin,summary:v.summary}))}));
}
if(JSON.stringify(hash())!==JSON.stringify(sourceHashes))throw new Error('Physical source changed during measurement');
fs.writeFileSync(new URL(`./${outputName}.json`,import.meta.url),JSON.stringify({sourceHashes,heightMm:150,seeds:[20264301,20264300+trialCount],comparisons},null,2));
