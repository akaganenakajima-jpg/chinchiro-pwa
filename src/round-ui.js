export function createRoundUi({ store, document, onChange, uniqueId = () => crypto.randomUUID(), confirm = message => window.confirm(message) }) {
  const el = id => document.getElementById('round-' + id);
  let round = null, throwInHand = null, busy = false;
  let error = '', notice = '', historyId = '', historyOwner = '';
  let choosing = false, candidate = 0, lastSceneId = null;
  const player = () => round?.players[round.active];
  const picking = () => !!round?.configured && (choosing || !player());
  const baseName = p => p.name.trim() || `参加者${p.slot + 1}`;
  function name(p) {
    const text = baseName(p);
    const duplicate = round.players.some(other => other.slot !== p.slot && baseName(other) === text);
    return duplicate ? `${p.slot+1}番・${text}` : text;
  }
  const editing = () => !!round && !busy && !throwInHand;
  const canThrow = () => editing() && !!round.configured && !picking() && !!player() && !player().locked;
  const selection = () => player()?.history.find(item => item.id === historyId);

  function option(value, label) {
    const node = document.createElement('option');
    node.value = String(value);
    node.textContent = label;
    return node;
  }
  function showRuleHint() {
    const value = el('limit').value;
    el('custom-field').hidden = value !== 'custom';
    const stop = el('mode').value === 'stop';
    let hint = value === 'unlimited' ? '好きな回数だけ振って、採用する出目を自分で確定します。' : '設定した投数に達すると、最後の有効な出目で確定します。';
    if (stop) hint = value === 'unlimited' ? '目なしは続投。通常の目か役が出ると、その出目で確定します。' : '目なしは上限まで続投。通常の目か役が出たとき、または上限に達したときに確定します。';
    el('rule-hint').textContent = hint;
  }
  function render() {
    const p = player(), blocked = !editing();
    const setup = !!round && !round.configured, picker = picking(), playing = !!round?.configured && !!p && !picker;
    const allDone = !!round?.configured && round.players.every(person => !!person.confirmedId);
    el('panel').hidden = false;
    el('link').hidden = true;
    el('setup').hidden = !setup;
    el('picker').hidden = !picker;
    el('controls').hidden = el('play-actions').hidden = el('guide').hidden = !playing;
    const resting = playing && p.locked && !throwInHand;
    const restored = resting && (!p.confirmedId || lastSceneId !== p.confirmedId);
    el('game').hidden = !playing || restored;
    const savedFaces = restored && p.history.find(entry => entry.id === p.confirmedId);
    el('stored-faces').hidden = !savedFaces;
    el('stored-faces').textContent = savedFaces ? (savedFaces.kind === 'shonben' ? savedFaces.label : savedFaces.values.join('・')) : '';
    el('gesture-steps').hidden = resting;
    el('gesture-note').textContent = resting ? '次の投者を選ぶか、履歴から結果を修正できます。' : '手を止めて離すと落下。スワイプして離すと投げられます。';
    el('manage').hidden = !round?.configured;
    el('history-tools').hidden = !playing;
    el('back').setAttribute('aria-disabled',String(!!throwInHand || busy));
    el('retry').hidden = !(error && (!round || throwInHand?.result));
    el('discard').hidden = !(error && throwInHand?.result);
    el('retry').disabled = el('discard').disabled = busy;
    el('retry').textContent = throwInHand?.result ? 'この投球の保存を再試行' : '連携を再試行';
    el('finish').hidden = blocked || !allDone;
    el('start').disabled = el('choose').disabled = el('reset').disabled = el('prev').disabled = el('next').disabled = blocked;
    if (setup) showRuleHint();
    if (picker) {
      candidate = Math.min(candidate, round.players.length - 1);
      el('player').replaceChildren(...round.players.map(person => option(person.slot,name(person) + (person.confirmedId ? '（確定済み）' : ''))));
      el('player').value = String(candidate);
      el('player').disabled = blocked;
    }
    if (playing) {
      const slotKey = round.id + ':' + p.slot;
      if (historyOwner !== slotKey || !selection()) historyId = p.history.at(-1)?.id || '';
      historyOwner = slotKey;
      el('position').textContent = `${p.slot+1} / ${round.players.length}人目の番`;
      el('rules').textContent = `${round.mode === 'stop' ? '出目ストあり' : '出目ストなし'} · ${round.limit === null ? '無制限' : round.limit+'投まで'}`;
      el('name').textContent = name(p) + 'さん';
      el('count').textContent = `有効 ${p.validCount}投`;
      el('confirm').hidden = !p.provisionalId || p.locked;
      el('confirm').disabled = blocked;
      el('prev').disabled = blocked || p.slot === 0;
      el('next').textContent = p.slot < round.players.length-1 ? '次の投者を選ぶ' : '投者を選び直す';
      const items = p.history.map((item, i) => {
        const detail = item.kind === 'shonben' && item.roleIndex === null ? '旧ルール・振り直し' : item.values.map(n => n ?? '–').join('・');
        return option(item.id,`${i+1}投目　${item.label}（${detail}）${item.id === p.selectedId ? ' ✓ 採用中' : ''}`);
      }).reverse();
      el('history').replaceChildren(...(items.length ? items : [option('', '投球履歴はまだありません')]));
      el('history').value = historyId;
      el('history').disabled = el('undo').disabled = blocked || !items.length;
      el('adopt').disabled = blocked || selection()?.roleIndex == null || historyId === p.selectedId;
      const target = el('target').value;
      const others = round.players.filter(person => person.slot !== p.slot);
      el('target').replaceChildren(...others.map(person => option(person.slot, name(person))));
      if (others.some(person => String(person.slot) === target)) el('target').value = target;
      el('target').disabled = el('move').disabled = blocked || !items.length;
    }
    let status = notice;
    if (!round && busy) status = '参加者の名簿を読み込んでいます…';
    if (playing && !status) {
      const current = p.history.find(item => item.id === (p.confirmedId || p.provisionalId));
      if (p.confirmedId) status = `「${current.label}」で確定。割り勘に反映しました。`;
      else if (p.locked) status = '投数の上限に達しました。割り勘には手入力の役を使います。履歴から役を選び直せます。';
      else if (current) status = `現在の出目は「${current.label}」。続けて振るか、この出目で確定できます。`;
      else status = '器を長押しして、最初の一投をどうぞ。';
    }
    if (throwInHand) status = throwInHand.result ? '投球を保存しています…' : `${throwInHand.name}さんの投球中`;
    el('status').textContent = error || status;
    el('status').hidden = !el('status').textContent;
    onChange();
  }
  function refresh() {
    if (busy || throwInHand) return;
    try {
      const latest = store.read();
      if (latest?.active !== round?.active || latest?.id !== round?.id) { notice = ''; choosing = false; candidate = 0; }
      round = latest;
      if (!round && !throwInHand) error = '連携する回がありません。もう一度、連携を開始してください。';
    } catch (cause) { round = null; error = cause.message; }
    render();
  }
  async function sync(){
    if (busy || throwInHand) return;
    try {
      await store.syncRoster();
      refresh();
    } catch (cause) {
      if (!busy && !throwInHand) { error = cause.message; render(); }
    }
  }
  async function update(action, success = '', after) {
    if (busy || throwInHand) return;
    busy = true; notice = ''; error = ''; render();
    try {
      round = await action();
      notice = success;
      after?.();
    } catch (cause) {
      error = cause.message;
      try { round = store.read(); } catch { round = null; }
    }
    finally { busy = false; render(); }
  }
  const start = () => update(() => store.start());
  function reserveThrow() {
    if (!canThrow()) return false;
    const {id,active} = round;
    refresh();
    if (!canThrow() || round.id !== id || round.active !== active) return false;
    const p = player();
    throwInHand = {slot:p.slot, name:name(p), session:round.id, editRevision:p.editRevision ?? 0, id:uniqueId(), result:null};
    notice = error = ''; render();
    return true;
  }
  function cancelThrow() {
    if (!throwInHand || throwInHand.result) return;
    throwInHand = null; refresh();
  }
  async function save() {
    if (busy || !throwInHand?.result) return;
    const {slot, session, editRevision, id, result, name:owner} = throwInHand;
    busy = true; error = ''; render();
    try {
      round = await store.record(slot, result, id, session, editRevision);
      const p = round.players[slot];
      notice = '';
      if (result.kind === 'cocked') notice = `${result.label}。投数に含めず振り直せます。`;
      else if (p?.confirmedId !== id && p?.provisionalId !== id) notice = `${owner}さんの投球履歴に残しました。割り勘の変更を優先します。`;
      historyId = id;
      throwInHand = null;
    } catch (cause) { error = `${owner}さんの投球は未保存です。${cause.message}`; }
    finally { busy = false; render(); }
  }
  function finishThrow(result) {
    if (!throwInHand || throwInHand.result) return;
    lastSceneId = throwInHand.id;
    throwInHand.result = result;
    el('result-owner').textContent = `${throwInHand.name}さんの投球`;
    el('result-owner').hidden = false;
    return save();
  }
  function listen(id, event, action) { el(id).addEventListener(event, action); }
  function openPicker(slot) {
    if (!editing() || !round.configured) return;
    candidate = Math.max(0, Math.min(slot,round.players.length-1));
    choosing = true; notice = error = ''; render();
    el('player').focus?.();
  }
  listen('back','click', event => { if (busy || throwInHand) event.preventDefault(); });
  listen('finish','click', event => { if (el('finish').hidden) event.preventDefault(); });
  for (const key of ['mode','limit']) listen(key,'change',showRuleHint);
  listen('start','click', () => {
    if (!editing() || round.configured) return;
    const preset = el('limit').value;
    const raw = (preset === 'custom' ? el('limit-custom').value.trim().normalize('NFKC') : preset);
    const limit = preset === 'unlimited' ? null : Number(raw);
    if (limit !== null && (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(limit))) {
      error = '投数は1以上の整数で入力してください。'; render(); el('limit-custom').focus?.(); return;
    }
    const rules = {mode:el('mode').value,limit};
    return update(() => store.configure(rules,round.id),'',() => { candidate=0; choosing=false; });
  });
  listen('player','change', () => { candidate = Number(el('player').value); });
  listen('choose','click', () => {
    if (!editing() || !picking() || !round.players[candidate]) return;
    const slot=candidate;
    return update(() => store.setPlayer(slot,round.id),'',() => { choosing=false; });
  });
  listen('prev','click', () => { if (player()) openPicker(player().slot-1); });
  listen('next','click', () => {
    if (!player()) return;
    const other=round.players.find(person => !person.confirmedId && person.slot !== player().slot);
    openPicker(player().slot < round.players.length-1 ? player().slot+1 : other?.slot ?? 0);
  });
  listen('confirm','click', () => {
    const p=player();
    if (!editing() || picking() || !p?.provisionalId || p.locked) return;
    return update(() => store.confirm(p.slot,p.provisionalId,round.id));
  });
  listen('history','change', () => { historyId = el('history').value; render(); });
  listen('adopt','click', () => {
    if (!editing() || selection()?.roleIndex == null) return;
    const {active} = round, id = historyId;
    return update(() => store.adopt(active,id,round.id), '選んだ役を割り勘に反映しました。');
  });
  listen('undo','click', () => {
    if (!editing() || !player().history.length) return;
    const p = player();
    const latest = p.history.at(-1);
    if (confirm(`${name(p)}さんの直近の投球「${latest.label}」を取り消しますか？`)) return update(() => store.undo(p.slot,latest.id,round.id), '直近の投球を取り消しました。');
  });
  listen('move','click', () => {
    const item = selection();
    if (!editing() || !item) return;
    const {active} = round, to = Number(el('target').value), target = round.players[to];
    if (!target || to === active) return;
    const effect = item.roleIndex != null ? '確定した役は割り勘に反映されます。' : '';
    if (confirm(`この「${item.label}」を${name(target)}さんの履歴に移しますか？${effect}`)) return update(() => store.move(active,item.id,to,round.id), `${name(target)}さんの履歴に移しました。`);
  });
  listen('reset','click', () => {
    if (!editing() || !confirm('全員の投球履歴を消して、新しい回を始めますか？ 現在の割り勘の役は引き継ぎます。')) return;
    return update(() => store.reset(round.mode,round.id),'',() => {
      choosing=false; candidate=0; historyId=''; el('result-owner').hidden=true;
    });
  });
  listen('retry','click', () => throwInHand?.result ? save() : start());
  listen('discard','click', () => {
    if (busy || !throwInHand?.result || !confirm('未保存のこの投球を破棄しますか？')) return;
    throwInHand = null; error = ''; notice = '未保存の投球を破棄しました。'; refresh();
  });
  return { start, refresh, sync, canThrow, reserveThrow, cancelThrow, finishThrow };
}
