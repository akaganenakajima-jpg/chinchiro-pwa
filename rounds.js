// The calculator keeps its own data format. Linked play owns the round and only
// writes the role of a participant whose selected throw has actually changed.
(() => {
  'use strict';
  const accountKey = 'chinchiro';
  const roundKey = 'chinchiro-rounds-v1';
  const modes = ['free', 'stop'];
  let database;
  let workingCopy;
  let committedCopy;
  let channel;
  const subscribers = new Set();
  const keys = [accountKey, roundKey];
  try {
    if (window.BroadcastChannel) {
      channel = new window.BroadcastChannel(roundKey);
      channel.onmessage = () => { for (const callback of subscribers) callback(); };
    }
  } catch { /* Storage events and foreground recovery also refresh other pages. */ }
  function revisionOf(raw) {
    if (!raw) return 0;
    try { return JSON.parse(raw).roundsStorageRevision ?? 0; }
    catch { return -1; }
  }
  function mirrorValue(key) {
    try { return window.localStorage.getItem(key); }
    catch { return null; }
  }
  function latestValue(key, mirror, committed) {
    if (committed == null) return mirror;
    const localRevision = revisionOf(mirror), committedRevision = revisionOf(committed);
    // The preceding calculator version edits the bill in place without bumping its revision.
    if (mirror != null && (localRevision > committedRevision || (key === accountKey && localRevision === committedRevision))) return mirror;
    return committed;
  }
  const readRaw = key => workingCopy ? workingCopy[key] : latestValue(key,mirrorValue(key),committedCopy?.[key]);
  function writeRaw(key,value) {
    if (workingCopy) workingCopy[key]=value;
    else window.localStorage.setItem(key,value);
  }
  const freshId = () => window.crypto?.randomUUID?.() || Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  const spillRole = 11;
  const isRole = value => Number.isInteger(value) && value >= 0 && value <= spillRole;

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
    if (!round || ![1,2].includes(round.version) || !modes.includes(round.mode) || !Array.isArray(round.turns) || round.turns.length !== 20) {
      throw Error('投球履歴を読み込めませんでした。');
    }
    if (round.version === 1) {
      round.version = 2;
      round.configured = round.turns.some(turn => turn.history.length > 0);
      round.limit = null;
      if (!round.configured) round.active = null;
      for (const turn of round.turns) {
        for (const entry of turn.history) {
          entry.counted = entry.kind === 'valid';
          entry.candidate = entry.counted && turn.choices.includes(entry.id);
        }
      }
    }
    return round;
  }
  function validMode(mode) {
    if (!modes.includes(mode)) throw Error('投球ルールを選んでください。');
    return mode;
  }
  function validLimit(limit) {
    if (limit !== null && (!Number.isSafeInteger(limit) || limit < 1)) throw Error('振り直し回数は0以上の整数で指定してください。');
  }
  function rulesOf(bill) {
    const {mode, limit} = bill?.rules ?? {};
    try { validMode(mode); validLimit(limit ?? null); return {mode, limit:limit ?? null}; }
    catch { return {mode:'free', limit:null}; }
  }
  function saveRules(bill, rules) {
    bill.rules = {mode:rules.mode, limit:rules.limit};
    writeRaw(accountKey,JSON.stringify(bill));
  }
  const started = round => !!round?.turns.some(turn => turn.history.length > 0);
  function describeRules({mode, limit}) {
    const stop = mode === 'stop';
    const reroll = limit === null ? '振り直し無制限' : limit === 1 ? '振り直しなし' : `振り直し${limit - 1}回まで`;
    let hint;
    if (limit === 1) hint = '1投だけ振ります。その出目で確定します。';
    else if (stop) hint = limit === null ? '目なしのあいだは振り直します。通常の目か役が出たら、その出目で確定します。'
      : `目なしなら振り直せます（最大${limit}投）。通常の目か役が出たら、その出目で確定します。最後まで目なしなら目なしです。`;
    else hint = limit === null ? '好きなだけ振り直せます。採用する出目は「この出目で確定」で決めます。'
      : `最大${limit}投まで振れます。最後の出目で確定します。途中で「この出目で確定」も押せます。`;
    return {label:`${stop ? '出目ストあり' : '出目ストなし'} · ${reroll}`, hint};
  }
  function checkSlot(bill, slot) {
    if (!Number.isInteger(slot) || slot < 0 || slot >= bill.n) throw Error('この参加者は現在の割り勘に含まれていません。');
  }
  function createRound(bill, mode) {
    return {
      version:2, id:freshId(), configured:false, mode:validMode(mode), limit:null, active:null, removed:[],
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
  function setBase(turn, role) {
    turn.base = role;
    turn.choices = [];
    turn.automaticId = null;
    for (const entry of turn.history) entry.candidate = false;
    edited(turn);
  }
  function reconcile(round, bill) {
    if (round.active !== null && round.active >= bill.n) round.active = null;
    for (const [i, turn] of round.turns.entries()) {
      if (selectedRole(turn) !== bill.p[i].r) {
        setBase(turn,bill.p[i].r);
      }
    }
  }
  const validCount = turn => turn.history.reduce((count, entry) => count + Number(entry.counted), 0);
  const provisional = turn => turn.history.findLast(entry => entry.candidate);
  const atLimit = (round,turn) => round.limit !== null && validCount(turn) >= round.limit;
  const locked = (round,turn) => selectedId(turn) !== null || atLimit(round,turn);
  function snapshot(round, bill) {
    if (!round) return null;
    return {
      id:round.id, active:round.active, mode:round.mode, configured:round.configured, limit:round.limit, rules:rulesOf(bill),
      players:bill.p.slice(0,bill.n).map((person, slot) => {
        const turn = round.turns[slot];
        const latest = provisional(turn), confirmedId = selectedId(turn);
        return {
          slot, name:person.name, roleIndex:person.r, selectedId:confirmedId, confirmedId, editRevision:editRevision(turn),
          validCount:validCount(turn), provisionalId:latest?.id ?? null, provisionalRoleIndex:latest?.roleIndex ?? null,
          locked:locked(round,turn), history:turn.history.map(entry => {
            if (entry.roleIndex === 1 && entry.label === 'ゾロ目') return {...entry, label:'アラシ'};
            if (entry.kind === 'shonben' && entry.roleIndex === null) return {...entry, label:'ションベン'};
            return entry;
          }),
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
      let result, failure, data, local, changedRevision;
      tx.oncomplete = () => {
        committedCopy = data;
        for (const key of keys) {
          if (data[key] == null || data[key] === local[key]) continue;
          try {
            // Preserve an edit that a different renderer published after our read.
            if (mirrorValue(key) === local[key]) window.localStorage.setItem(key,data[key]);
          } catch { /* IndexedDB is authoritative; another sync can repair this mirror. */ }
        }
        if (changedRevision !== undefined) {
          try { channel?.postMessage(changedRevision); } catch { /* The commit remains durable. */ }
        }
        resolve(result);
      };
      tx.onabort = () => reject(failure || tx.error || Error('保存を中断しました。'));
      const storage = tx.objectStore('writes');
      const request = storage.get(0);
      request.onsuccess = () => {
        try {
          // Other renderers may still have an old localStorage snapshot after
          // the mutex is acquired. Always read the committed IndexedDB revision.
          const saved = request.result ?? {revision:0,data:{}};
          local = Object.fromEntries(keys.map(k=>[k,mirrorValue(k)]));
          data = {};
          for (const key of keys) {
            data[key] = latestValue(key,local[key],saved.data[key]);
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
            changedRevision = saved.revision;
            storage.put({revision:changedRevision,data},0);
          }
        }
        catch (error) { failure = error; tx.abort(); }
      };
    });
  }
  function serialize(run) {
    // All supported tabs share the same authoritative, transactional data.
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
    if (!isRole(entry.roleIndex)) throw Error('この投球には精算に使える役がありません。');
    turn.choices = turn.choices.filter(id => id !== entry.id);
    turn.choices.push(entry.id);
    if (turn.automaticId === entry.id) turn.automaticId = null;
    person.r = entry.roleIndex;
  }
  function autoConfirm(round,turn,person) {
    const entry = provisional(turn);
    const qualifies = entry && (atLimit(round,turn) || (round.mode === 'stop' && entry.roleIndex !== 9));
    if (turn.automaticId && (!qualifies || entry.id !== turn.automaticId)) {
      turn.choices = turn.choices.filter(id => id !== turn.automaticId);
      turn.automaticId = null;
      person.r = selectedRole(turn);
    }
    if (qualifies && selectedId(turn) === null) {
      pick(turn,entry,person);
      turn.automaticId = entry.id;
      edited(turn);
    }
  }
  function append(round,turn,entry,person,eligible) {
    entry.counted = eligible && isRole(entry.roleIndex);
    entry.candidate = entry.counted;
    turn.history.push(entry);
    if (entry.candidate) autoConfirm(round,turn,person);
  }
  function remove(round,turn,id,person) {
    const pos = turn.history.findIndex(entry => entry.id === id);
    if (pos < 0) throw Error('この投球は履歴にありません。');
    const [entry] = turn.history.splice(pos,1);
    turn.choices = turn.choices.filter(choice => choice !== id);
    person.r = selectedRole(turn);
    autoConfirm(round,turn,person);
    return entry;
  }
  function entryFor(id, result) {
    const {kind, values, label, roleIndex} = result || {};
    const ordinary = kind === 'valid' && isRole(roleIndex) && roleIndex !== spillRole;
    const spill = kind === 'shonben' && (roleIndex === spillRole || roleIndex === null);
    const unreadable = kind === 'cocked' && roleIndex === null;
    if (typeof id !== 'string' || !id || !(ordinary || spill || unreadable) ||
      !Array.isArray(values) || values.length !== 3 || !values.every(n => (kind !== 'valid' && n === null) || (Number.isInteger(n) && n >= 1 && n <= 6)) ||
      typeof label !== 'string') {
      throw Error('この投球結果を保存できませんでした。');
    }
    // Only newly recorded spills score. Older entries with a null role keep their original ruling.
    return {id, kind, values:[...values], label:spill ? 'ションベン' : label, roleIndex:spill ? spillRole : roleIndex};
  }
  window.ChinchiroRounds = Object.freeze({
    readBill: account,
    describeRules,
    ruleState() {
      const round = readRound();
      if (started(round)) return {mode:round.mode, limit:round.limit, locked:true};
      return {...rulesOf(account()), locked:false};
    },
    setRules({mode,limit}) {
      return transact((round,bill) => {
        validMode(mode); validLimit(limit);
        if (started(round)) throw Error('この回はもう始まっています。ルールを変えるには、サイコロ画面の「新しい回を始める」を使ってください。');
        saveRules(bill,{mode,limit});
        if (round) Object.assign(round,{mode,limit});
        return round;
      });
    },
    subscribe(callback) {
      subscribers.add(callback);
      return () => subscribers.delete(callback);
    },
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
    configure({mode,limit},sessionId) {
      return edit(round => {
        checkSession(round,sessionId);
        validMode(mode);
        validLimit(limit);
        if (round.configured && (round.limit !== limit || round.mode !== mode)) throw Error('ルールを変更するには新しい回を始めてください。');
        round.mode = mode;
        round.limit = limit;
        round.configured = true;
      });
    },
    changeRules({mode,limit},sessionId,slot) {
      return edit((round,bill) => {
        checkSession(round,sessionId); validMode(mode); validLimit(limit); checkSlot(bill,slot);
        if (started(round)) throw Error('もう投球が始まっています。ルールを変えるには新しい回を始めてください。');
        saveRules(bill,{mode,limit});
        Object.assign(round, {mode, limit, configured:true, active:slot});
      });
    },
    restart({mode,limit},sessionId,slot) {
      return transact((round,bill) => {
        checkSession(round,sessionId); validLimit(limit); checkSlot(bill,slot);
        const fresh = Object.assign(createRound(bill,mode), {limit, configured:true, active:slot});
        saveRules(bill,{mode,limit});
        return fresh;
      });
    },
    setPlayer(slot,sessionId) {
      return edit((round,bill) => {
        checkSession(round,sessionId); checkSlot(bill,slot);
        if (!round.configured) throw Error('先に投球ルールを決めてください。');
        round.active = slot;
      });
    },
    manualRole(slot,roleIndex) {
      return transact((round,bill) => {
        checkSlot(bill,slot);
        if (!isRole(roleIndex)) throw Error('この役は精算表にありません。');
        bill.p[slot].r = roleIndex;
        if (round) setBase(round.turns[slot],roleIndex);
        return round;
      });
    },
    clearRoles() {
      return transact((round,bill) => {
        for (const [slot,p] of bill.p.entries()) {
          p.r = 5;
          if (round) setBase(round.turns[slot],5);
        }
        return round;
      });
    },
    record(slot,result,id=freshId(),sessionId,expectedRevision) {
      return edit((round,bill) => {
        checkSession(round,sessionId);
        checkSlot(bill,slot);
        if (round.removed.includes(id) || round.turns.some(t => t.history.some(entry => entry.id === id))) return;
        if (!round.configured || round.active === null) throw Error('ルールと投げる人を選んでください。');
        if (round.active !== slot && expectedRevision === undefined) throw Error('投げる人を選び直してください。');
        const turn = round.turns[slot];
        const manuallyChanged = expectedRevision !== undefined && expectedRevision !== editRevision(turn);
        if (!manuallyChanged && locked(round,turn)) throw Error('出目が決まりました。次の人に交代してください。');
        const entry = entryFor(id,result);
        append(round,turn,entry,bill.p[slot],!manuallyChanged);
      });
    },
    confirm(slot,expectedId,sessionId) {
      return edit((round,bill) => {
        checkSession(round,sessionId);
        checkSlot(bill,slot);
        const turn = round.turns[slot];
        if (expectedId && selectedId(turn) === expectedId) return;
        const entry = provisional(turn);
        if (selectedId(turn) !== null || !entry || entry.id !== expectedId) throw Error('仮の出目が変わりました。履歴を確認してください。');
        pick(turn,entry,bill.p[slot]);
        edited(turn);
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
        if (entry) { remove(round,turn,entry.id,bill.p[slot]); round.removed.push(entry.id); edited(turn); }
      });
    },
    move(from,id,to,sessionId) {
      return edit((round,bill) => {
        checkSession(round,sessionId);
        checkSlot(bill,from);checkSlot(bill,to);
        if (from === to) return;
        const entry = remove(round,round.turns[from],id,bill.p[from]);
        edited(round.turns[from]);
        const target = round.turns[to];
        append(round,target,entry,bill.p[to],!locked(round,target));
        if (isRole(entry.roleIndex)) edited(target);
      });
    },
  });
})();
