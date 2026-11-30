// The calculator keeps its own data format. Linked play owns the round and only
// writes the role of a participant whose selected throw has actually changed.
(() => {
  'use strict';
  const accountKey = 'chinchiro';
  const roundKey = 'chinchiro-rounds-v1';
  const modes = ['free', 'stop'];
  let database;
  let workingCopy;
  const keys = [accountKey, roundKey];
  function revisionOf(raw) {
    if (!raw) return 0;
    try { return JSON.parse(raw).roundsStorageRevision ?? 0; }
    catch { return -1; }
  }
  const readRaw = key => workingCopy ? workingCopy[key] : window.localStorage.getItem(key);
  function writeRaw(key,value) {
    if (workingCopy) workingCopy[key]=value;
    else window.localStorage.setItem(key,value);
  }
  const freshId = () => window.crypto?.randomUUID?.() || Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  const isRole = value => Number.isInteger(value) && value >= 0 && value <= 10;

  function account() {
    const raw = readRaw(accountKey);
    if (raw === null) {
      return { total:20000, unit:1, n:4, p:Array.from({length:20}, (_, i) => ({name:String.fromCharCode(65+i), r:5})) };
    }
    const bill = JSON.parse(raw);
    if (!Number.isInteger(bill?.n) || bill.n < 2 || bill.n > 20 || !Array.isArray(bill.p) || bill.p.length !== 20 ||
      !bill.p.every(p => p && typeof p.name === 'string' && isRole(p.r))) {
      throw Error('参加者の設定を読み込めません。割り勘画面で設定を確認してください。');
    }
    return bill;
  }
  function readRound() {
    const raw = readRaw(roundKey);
    if (raw === null) return null;
    const round = JSON.parse(raw);
    if (!round || round.version !== 1 || !modes.includes(round.mode) || !Array.isArray(round.turns) || round.turns.length !== 20) {
      throw Error('投球履歴を読み込めませんでした。');
    }
    return round;
  }
  function validMode(mode) {
    if (!modes.includes(mode)) throw Error('投球ルールを選んでください。');
    return mode;
  }
  function checkSlot(bill, slot) {
    if (!Number.isInteger(slot) || slot < 0 || slot >= bill.n) throw Error('この参加者は現在の割り勘に含まれていません。');
  }
  function createRound(bill, mode) {
    return {
      version:1, id:freshId(), mode:validMode(mode), active:0, removed:[],
      turns:bill.p.map(p => ({ base:p.r, choices:[], history:[] })),
    };
  }
  const selectedId = turn => turn.choices.at(-1) ?? null;
  const editRevision = turn => turn.editRevision ?? 0;
  function edited(turn) { turn.editRevision = editRevision(turn) + 1; }
  function selectedRole(turn) {
    const id = selectedId(turn);
    return id === null ? turn.base : turn.history.find(entry => entry.id === id).roleIndex;
  }
  function reconcile(round, bill) {
    round.active = Math.min(round.active, bill.n - 1);
    for (const [i, turn] of round.turns.entries()) {
      if (selectedRole(turn) !== bill.p[i].r) {
        turn.choices = [];
        turn.base = bill.p[i].r;
        edited(turn);
      }
    }
  }
  function locked(round, turn) {
    return round.mode === 'stop' && selectedId(turn) !== null && selectedRole(turn) !== 9;
  }
  function snapshot(round, bill) {
    if (!round) return null;
    return {
      id:round.id, active:round.active, mode:round.mode,
      players:bill.p.slice(0,bill.n).map((person, slot) => {
        const turn = round.turns[slot];
        return {
          slot, name:person.name, roleIndex:person.r, selectedId:selectedId(turn), editRevision:editRevision(turn),
          locked:locked(round,turn), history:turn.history.map(entry =>
            entry.roleIndex === 1 && entry.label === 'ゾロ目' ? {...entry, label:'アラシ'} : entry),
        };
      }),
    };
  }
  const writeRound = round => writeRaw(roundKey,JSON.stringify(round));

  function openDatabase() {
    if (!database) {
      database = new Promise((resolve,reject) => {
        const request = window.indexedDB.open('chinchiro-write-lock',1);
        request.onupgradeneeded = () => request.result.createObjectStore('writes');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => { db.close(); database = undefined; };
          db.onclose = () => { database = undefined; };
          resolve(db);
        };
      }).catch(error => { database = undefined; throw error; });
    }
    return database;
  }
  async function withDatabaseLock(run) {
    const db = await openDatabase();
    return new Promise((resolve,reject) => {
      // A readwrite transaction exclusively owns this store across all tabs.
      // Its first request runs only after the previous writer has committed.
      const tx = db.transaction('writes','readwrite');
      let result, failure, mirrorError;
      tx.oncomplete = () => mirrorError ? reject(mirrorError) : resolve(result);
      tx.onabort = () => reject(failure || tx.error || Error('保存を中断しました。'));
      const storage = tx.objectStore('writes');
      const request = storage.get(0);
      request.onsuccess = () => {
        try {
          // Other renderers may still have an old localStorage snapshot after
          // the mutex is acquired. Always read the committed IndexedDB revision.
          const saved = request.result ?? {revision:0,data:{}};
          const local = Object.fromEntries(keys.map(k=>[k,window.localStorage.getItem(k)]));
          const data = {};
          for (const key of keys) {
            const canonical = saved.data[key];
            // A manual edit made by an older calculator preserves the last
            // revision it read. Accept it only when it is still current.
            const nativeRevision = revisionOf(local[key]), storedRevision = revisionOf(canonical);
            const currentManualBill = key===accountKey && local[key] && nativeRevision === storedRevision;
            data[key] = canonical == null || nativeRevision>storedRevision || currentManualBill ? local[key] : canonical;
          }
          workingCopy = data;
          try { result = run(); }
          finally { workingCopy = undefined; }
          const changed = keys.filter(key=>data[key] != null && data[key] !== saved.data[key]);
          if (changed.length) {
            saved.revision = 1 + Math.max(saved.revision,...keys.map(key=>revisionOf(data[key])));
            for (const key of changed) {
              const value = JSON.parse(data[key]);
              value.roundsStorageRevision = saved.revision;
              data[key] = JSON.stringify(value);
            }
            storage.put({revision:saved.revision,data},0).onsuccess = mirror;
          } else mirror();
          function mirror() {
            // Both pages can still read synchronously. If storage is full, the
            // durable transaction survives and a later sync repairs the mirror.
            try {
              for (const key of keys) if (data[key] != null && data[key] !== local[key]) {
                window.localStorage.setItem(key,data[key]);
              }
            } catch (error) { mirrorError = error; }
          }
        }
        catch (error) { failure = error; tx.abort(); }
      };
    });
  }
  function serialize(run) {
    const locks = window.navigator?.locks;
    // Use the same IndexedDB gate as other tabs even if this tab has Web Locks.
    if (locks?.request) return locks.request(roundKey,window.indexedDB ? () => withDatabaseLock(run) : run);
    if (window.indexedDB) return withDatabaseLock(run);
    return Promise.reject(Error('このブラウザで共有データを安全に保存できません。'));
  }
  function checkSession(round,sessionId) {
    if (sessionId !== undefined && sessionId !== round?.id) throw Error('新しい回が始まりました。現在の履歴を確認してください。');
  }

  // Write-ahead record for the two localStorage keys. A tab may close or run out
  // of space between writes. A retry completes the change exactly once, while
  // preserving newer manual edits and every unrelated calculator setting.
  function finishWrite(round) {
    const { id, changes } = round.pending;
    const bill = account();
    if (bill.roundsWriteId !== id) {
      for (const {slot, from, to} of changes) {
        if (bill.p[slot].r === from) bill.p[slot].r = to;
      }
      bill.roundsWriteId = id;
      writeRaw(accountKey,JSON.stringify(bill));
    }
    delete round.pending;
    reconcile(round, bill);
    writeRound(round);
    return bill;
  }

  function transact(update) {
    function run() {
      const saved = readRound();
      const bill = saved?.pending ? finishWrite(saved) : account();
      if (saved) reconcile(saved,bill);
      const original = bill.p.map(person => person.r);
      const round = update(saved,bill);
      const changes = [];
      bill.p.forEach((p,i) => { if (p.r !== original[i]) changes.push({slot:i, from:original[i], to:p.r}); });
      if (!round) {
        if (changes.length) writeRaw(accountKey,JSON.stringify(bill));
        return null;
      }
      if (changes.length) {
        round.pending = {id:freshId(), changes};
        writeRound(round);
        return snapshot(round,finishWrite(round));
      }
      writeRound(round);
      return snapshot(round,bill);
    }
    return serialize(run);
  }
  function edit(update) {
    return transact((round,bill) => {
      if (!round) throw Error('割り勘との連携を開始してください。');
      update(round,bill);
      return round;
    });
  }
  function pick(turn, entry, person) {
    if (entry.kind !== 'valid') throw Error('この投球には精算に使える役がありません。');
    turn.choices = turn.choices.filter(id => id !== entry.id);
    turn.choices.push(entry.id);
    person.r = entry.roleIndex;
  }
  function remove(turn, id, person) {
    const pos = turn.history.findIndex(entry => entry.id === id);
    if (pos < 0) throw Error('この投球は履歴にありません。');
    const [entry] = turn.history.splice(pos,1);
    turn.choices = turn.choices.filter(choice => choice !== id);
    person.r = selectedRole(turn);
    return entry;
  }
  function entryFor(id, result) {
    const {kind, values, label, roleIndex} = result || {};
    if (typeof id !== 'string' || !id || !['valid','cocked','shonben'].includes(kind) ||
      !Array.isArray(values) || values.length !== 3 || !values.every(n => (kind !== 'valid' && n === null) || (Number.isInteger(n) && n >= 1 && n <= 6)) ||
      typeof label !== 'string' || (kind === 'valid' ? !isRole(roleIndex) : roleIndex !== null)) {
      throw Error('この投球結果を保存できませんでした。');
    }
    return {id, kind, values:[...values], label, roleIndex};
  }
  window.ChinchiroRounds = Object.freeze({
    read() {
      const round = readRound();
      if (!round) return null;
      if (round.pending) throw Error('投球の保存は未完了です。連携を再試行してください。');
      const bill = account();
      reconcile(round,bill);
      return snapshot(round,bill);
    },
    start(mode='free') { return transact((round,bill) => round || createRound(bill,mode)); },
    reset(mode='free',sessionId) { return transact((round,bill) => { checkSession(round,sessionId); return createRound(bill,mode); }); },
    syncRoster() { return transact(round => round); },
    patchBill(patch={}) {
      return serialize(() => {
        const round = readRound();
        const bill = round?.pending ? finishWrite(round) : account();
        if ('total' in patch) {
          if (!Number.isInteger(patch.total) || patch.total<0 || patch.total>100000000) throw Error('会計総額が不正です。');
          bill.total = patch.total;
        }
        if ('unit' in patch) {
          if (![1,10,100,500,1000].includes(patch.unit)) throw Error('精算単位が不正です。');
          bill.unit = patch.unit;
        }
        if ('n' in patch) {
          if (!Number.isInteger(patch.n)||patch.n<2||patch.n>20) throw Error('人数が不正です。');
          bill.n = patch.n;
        }
        if (patch.name) {
          checkSlot(bill,patch.name.slot);
          if (typeof patch.name.value !== 'string') throw Error('名前が不正です。');
          bill.p[patch.name.slot].name = patch.name.value;
        }
        if ('rotateRole' in patch) {
          const role = patch.rotateRole;
          if (!isRole(role) || role===0) throw Error('端数の役が不正です。');
          const count = bill.p.slice(0,bill.n).filter(p=>p.r===role).length;
          if (count>1) {
            const previous = bill.roundingTurns?.[role];
            const offset = Number.isSafeInteger(previous)&&previous>=0 ? previous%count : 0;
            bill.roundingTurns = {...bill.roundingTurns,[role]:(offset+1)%count};
          }
        }
        writeRaw(accountKey,JSON.stringify(bill));
        if (round && round.active>=bill.n) { reconcile(round,bill); writeRound(round); }
        return bill;
      });
    },
    setMode(mode,sessionId) { return edit(round => { checkSession(round,sessionId); round.mode = validMode(mode); }); },
    setPlayer(slot,sessionId) { return edit((round,bill) => { checkSession(round,sessionId); checkSlot(bill,slot); round.active = slot; }); },
    manualRole(slot,roleIndex) {
      return transact((round,bill) => {
        checkSlot(bill,slot);
        if (!isRole(roleIndex)) throw Error('この役は精算表にありません。');
        bill.p[slot].r = roleIndex;
        if (round) { const turn=round.turns[slot]; turn.choices=[]; turn.base=roleIndex; edited(turn); }
        return round;
      });
    },
    clearRoles() {
      return transact((round,bill) => {
        for (const [slot,p] of bill.p.entries()) {
          p.r = 5;
          if (round) { const turn=round.turns[slot]; turn.choices=[]; turn.base=5; edited(turn); }
        }
        return round;
      });
    },
    record(slot,result,id=freshId(),sessionId,expectedRevision) {
      return edit((round,bill) => {
        checkSession(round,sessionId);
        checkSlot(bill,slot);
        if (round.removed.includes(id) || round.turns.some(t => t.history.some(entry => entry.id === id))) return;
        const turn = round.turns[slot];
        const manuallyChanged = expectedRevision !== undefined && expectedRevision !== editRevision(turn);
        if (!manuallyChanged && locked(round,turn)) throw Error('出目が決まりました。次の人に交代してください。');
        const entry = entryFor(id,result);
        turn.history.push(entry);
        if (entry.kind === 'valid' && !manuallyChanged) {
          turn.choices.push(id);
          bill.p[slot].r = entry.roleIndex;
        }
      });
    },
    adopt(slot,id,sessionId) {
      return edit((round,bill) => {
        checkSession(round,sessionId);
        checkSlot(bill,slot);
        const turn = round.turns[slot], entry = turn.history.find(item => item.id === id);
        if (!entry) throw Error('この投球は履歴にありません。');
        pick(turn,entry,bill.p[slot]);
        edited(turn);
      });
    },
    undo(slot,expectedId,sessionId) {
      return edit((round,bill) => {
        checkSession(round,sessionId);
        checkSlot(bill,slot);
        const turn = round.turns[slot], entry = turn.history.at(-1);
        if (expectedId !== undefined && expectedId !== entry?.id) throw Error('直近の投球が変わりました。履歴を確認してください。');
        if (entry) { remove(turn,entry.id,bill.p[slot]); round.removed.push(entry.id); edited(turn); }
      });
    },
    move(from,id,to,sessionId) {
      return edit((round,bill) => {
        checkSession(round,sessionId);
        checkSlot(bill,from);checkSlot(bill,to);
        if (from === to) return;
        const entry = remove(round.turns[from],id,bill.p[from]);
        edited(round.turns[from]);
        const target = round.turns[to];
        target.history.push(entry);
        if (entry.kind === 'valid') { pick(target,entry,bill.p[to]); edited(target); }
      });
    },
  });
})();
