import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

// Run from a checkout containing the v4.3.0 commit, or pass its index.html
// as the first argument when verifying an extracted release ZIP.
const root = new URL('../../', import.meta.url);
const oldId = 'a8a9940';
const html = readFileSync(new URL('index.html', root), 'utf8');
const oldHtml = process.argv[2] ? readFileSync(process.argv[2], 'utf8') :
  execFileSync('git', ['show', oldId + ':index.html'], { cwd: fileURLToPath(root), encoding: 'utf8', windowsHide: true });
function extract(page) {
  const script = page.match(/<script>([\s\S]*?)<\/script>/)[1];
  return script.slice(0, script.indexOf('function render()')).replaceAll('\r\n', '\n');
}
function load(page, current) {
  const extra = current ? `, finer: amounts=>finerOption(amounts), rotate: role=>rotateShare(role)` : '';
  return runInNewContext(extract(page) + `\n({
    set(total,unit,roles) { state={total,unit,n:roles.length,p:roles.map((r,i)=>({r,name:String(i+1)}))}; },
    pay:()=>calc() ${extra}
  })`, { localStorage: { getItem: () => null }, document: { getElementById() {} } });
}
const current = load(html, true), old = load(oldHtml, false);
const units = [1, 10, 100, 500, 1000];
const totals = [0, 1, 2, 3, 7, 8, 9, 10, 11, 99, 100, 101, 499, 500, 501, 997, 998, 999, 1000, 1001, 1999, 7500, 19999, 20000, 20001, 20500, 21000, 100000000];
function rolePatterns(n) {
  const range = fn => Array.from({ length: n }, (_, i) => fn(i));
  const patterns = [
    range(() => 5), range(i => i ? 5 : 0), range(i => i < Math.floor(n/2) ? 1 : 10),
    range(i => [1,5,10,10][i%4]), range(i => [0,5,5,10,10][i%5]),
    range(i => i%11), range(() => 0),
  ];
  return [...new Map(patterns.map(p => [p.join(','),p])).values()];
}
const count = () => ({ cases:0, allFree:0, equalWithinRoles:0, split:0, finerEqual:0,
  finerReduced:0, noFinerImprovement:0, smallerGapThanBefore:0, largerGapThanBefore:0 });
const byUnit = Object.fromEntries(units.map(u => [u, count()]));
const verified = { rotatedGroups:0, rotatedAllocations:0, casesWithMultipleSplitRoles:0 };
let multipleSplitExample;
function groups(roles) {
  const map = new Map();
  roles.forEach((role, i) => {
    if (!map.has(role)) map.set(role, []);
    map.get(role).push(i);
  });
  return map;
}
const sum = a => a.reduce((s, x) => s+x, 0);
const spread = a => Math.max(...a)-Math.min(...a);
function gap(amounts, grouped) {
  return Math.max(0, ...[...grouped.values()].map(ids => spread(ids.map(i => amounts[i]))));
}
function check(total, unit, roles, amounts) {
  assert.equal(sum(amounts), total);
  assert.equal(sum(amounts.map(v => v%unit)), total%unit);
  for(let i=0;i<roles.length;i++){
    assert(Number.isSafeInteger(amounts[i]) && amounts[i]>=0);
    if(roles[i]===0) assert.equal(amounts[i],0);
    for(let j=i+1;j<roles.length;j++) {
      if(roles[i] === roles[j]) assert(Math.abs(amounts[i]-amounts[j])<=unit);
      else assert((roles[i]-roles[j])*(amounts[i]-amounts[j])>=0);
    }
  }
}
function checkCycle(total,unit,roles,base,role,members){
  const accumulate=members.map(()=>0), original=members.map(i=>base[i]).sort((a,b)=>a-b);
  for(let turn=0;turn<members.length;turn++){
    current.rotate(role);
    const amounts=Array.from(current.pay());
    check(total,unit,roles,amounts);
    assert.deepEqual(members.map(i=>amounts[i]).sort((a,b)=>a-b),original);
    for(let i=0;i<roles.length;i++)if(roles[i]!==role)assert.equal(amounts[i],base[i]);
    members.forEach((i,k)=>{accumulate[k]+=amounts[i];});
    if(turn===members.length-1)assert.deepEqual(amounts,base);
    verified.rotatedAllocations++;
  }
  assert.equal(spread(accumulate),0);
  verified.rotatedGroups++;
}
for(let n=2;n<=20;n++)for(const roles of rolePatterns(n))for(const total of totals){
  const grouped=groups(roles),results=new Map();
  for(const unit of units){
    current.set(total,unit,roles);
    old.set(total,unit,roles);
    const now=current.pay(),before=old.pay(),t=byUnit[unit];
    t.cases++;
    if(roles.every(role=>role===0)){
      assert.equal(now,null);assert.equal(before,null);t.allFree++;continue;
    }
    const amounts=Array.from(now);
    check(total,unit,roles,amounts);
    const diff=gap(amounts,grouped),previous=gap(before,grouped);
    results.set(unit,diff);
    if(diff<previous)t.smallerGapThanBefore++;
    if(diff>previous)t.largerGapThanBefore++;
    const suggestion=current.finer(now);
    const choices=[...results].filter(([u,g])=>u<unit && g<diff)
      .sort(([u,g],[v,h])=>g-h || v-u);
    const expected=choices[0];
    assert.deepEqual(suggestion && [suggestion.unit,suggestion.gap],expected??null);
    if(!diff){t.equalWithinRoles++;continue;}
    t.split++;
    if(!suggestion)t.noFinerImprovement++;
    else if(suggestion.gap===0)t.finerEqual++;
    else t.finerReduced++;
    const splitGroups=[...grouped].filter(([,ids])=>spread(ids.map(i=>amounts[i]))>0);
    if(splitGroups.length>1){
      verified.casesWithMultipleSplitRoles++;
      if(!multipleSplitExample && n<=10 && total>=19999 && total<=21000 && unit>=100)
        multipleSplitExample={total,unit,roles:[...roles]};
    }
    for(const [role,members] of splitGroups)checkCycle(total,unit,roles,amounts,role,members);
  }
}
const examples=[
  {total:20000,unit:10,roles:[0,5,5,5]},
  {total:21000,unit:1000,roles:[5,5,5,5]},
  {total:20000,unit:1000,roles:[1,5,10,10]},
  {total:998,unit:1000,roles:[0,5,5,5]},
  {total:19999,unit:1000,roles:[5,5,5]},
  {total:1001,unit:1,roles:[5,5]},
  {total:20000,unit:500,roles:[0,0,0,0]},
  multipleSplitExample,
].map(({total,unit,roles})=>{
  current.set(total,unit,roles);old.set(total,unit,roles);
  const amounts=current.pay(),before=old.pay(),suggestion=current.finer(amounts);
  let afterOneTurn=null;
  if(amounts){
    const first=[...groups(roles)].find(([,ids])=>spread(ids.map(i=>amounts[i]))>0);
    if(first){current.rotate(first[0]);afterOneTurn=current.pay();}
  }
  return {total,unit,roles,amounts,before,suggestion,afterOneTurn};
});
assert.deepEqual(Array.from(examples[3].before),[0,998,0,0]);
assert.deepEqual(Array.from(examples[3].amounts),[0,333,333,332]);
const overall=Object.fromEntries(Object.keys(count()).map(k=>[k,sum(Object.values(byUnit).map(c=>c[k]))]));
assert.equal(overall.equalWithinRoles+overall.split+overall.allFree,overall.cases);
assert.equal(overall.split,overall.finerEqual+overall.finerReduced+overall.noFinerImprovement);
const hash=page=>createHash('sha256').update(extract(page)).digest('hex');
const report={version:'4.4.0',comparedTo:oldId,coreSha256:hash(html),baselineCoreSha256:hash(oldHtml),
  design:{players:[2,20],units,totals,patterns:'Equal 4; pinzoro + equal 4; zoro/hifumi; repeated [zoro,4,hifumi,hifumi]; [pinzoro,4,4,hifumi,hifumi]; all 11 ranks in order; all pinzoro. Duplicate vectors removed.'},
  overall,byUnit,verified,examples};
writeFileSync(new URL('settlement-survey.json',import.meta.url),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({overall,verified,examples}));
