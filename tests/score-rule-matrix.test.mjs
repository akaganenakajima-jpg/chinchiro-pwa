import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
import { classifyDice } from '../src/physics.js';
import { memoryRoundDatabase } from './round-database.mjs';

const storeScript = new vm.Script(fs.readFileSync(new URL('../rounds.js', import.meta.url), 'utf8'));
function game() {
  const data = new Map();
  const window = {
    indexedDB: memoryRoundDatabase(), crypto: { randomUUID },
    localStorage: {getItem: key => data.get(key) ?? null, setItem: (key,value) => data.set(key,value)}
  };
  storeScript.runInNewContext({ window });
  return { api: window.ChinchiroRounds, bill: () => JSON.parse(data.get('chinchiro')) };
}

test('each of the 216 possible casts credits only the chosen participant at the rule boundary', async () => {
  for (let a=1;a<=6;a++) for (let b=1;b<=6;b++) for (let c=1;c<=6;c++) {
    const values=[a,b,c];
    const result={kind:'valid',values,...classifyDice(values)};
    for(const mode of ['free','stop']) {
      const {api,bill}=game();
      const session=await api.start();
      await api.patchBill({total:20000,unit:500});
      const rules=await api.configure({mode,limit:2},session.id);
      assert.equal(rules.active,null);
      await api.setPlayer(2,session.id);
      let turn=await api.record(2,result,'first',session.id);
      const stops = mode==='stop' && result.roleIndex!==9;
      assert.equal(turn.players[2].confirmedId,stops?'first':null);
      assert.equal(bill().p[2].r,stops?result.roleIndex:5);
      if (!stops) {
        turn=await api.record(2,result,'second',session.id);
        assert.equal(turn.players[2].confirmedId,'second');
      }
      assert.equal(bill().p[2].r,result.roleIndex);
      assert.equal(turn.active,2);
      assert.ok(bill().p.every((player,slot)=>slot===2 || player.r===5));
    }
  }
});
