export function createRoundUi({ store, document, onChange, uniqueId = () => crypto.randomUUID(), confirm = message => window.confirm(message) }) {
  const el = id => document.getElementById('round-' + id);
  let round = null, throwInHand = null, busy = false;
  let error = '', notice = '', historyId = '', historyOwner = '';
  const player = () => round?.players[round.active];
  const baseName = p => p.name.trim() || `参加者${p.slot + 1}`;
  function name(p) {
    const text = baseName(p);
    const duplicate = round.players.some(other => other.slot !== p.slot && baseName(other) === text);
    return duplicate ? `${p.slot+1}番・${text}` : text;
  }
  const editing = () => !!round && !busy && !throwInHand;
  const canThrow = () => editing() && !player().locked;
  const selection = () => player()?.history.find(item => item.id === historyId);

  function option(value, label) {
    const node = document.createElement('option');
    node.value = String(value);
    node.textContent = label;
    return node;
  }
  function render() {
    const p = player(), blocked = !editing();
    el('panel').hidden = false;
    el('link').hidden = true;
    el('manage').hidden = !round;
    el('controls').hidden = !round;
    el('retry').hidden = !(error && (!round || throwInHand?.result));
    el('discard').hidden = !(error && throwInHand?.result);
    el('retry').disabled = el('discard').disabled = busy;
    el('retry').textContent = throwInHand?.result ? 'この投球の保存を再試行' : '連携を再試行';
    el('finish').hidden = !round || player().slot !== round.players.length - 1 && !round.players.every(p => p.selectedId !== null);
    if (p) {
      const slotKey = round.id + ':' + p.slot;
      if (historyOwner !== slotKey || !selection()) historyId = p.history.at(-1)?.id || '';
      historyOwner = slotKey;
      el('position').textContent = `${p.slot + 1} / ${round.players.length} 人目の番`;
      el('player').replaceChildren(...round.players.map(person => option(person.slot, name(person))));
      el('player').value = String(p.slot);
      el('mode').value = round.mode;
      el('mode').disabled = el('player').disabled = el('reset').disabled = blocked;
      el('prev').disabled = blocked || p.slot === 0;
      el('next').disabled = blocked || p.slot === round.players.length - 1;
      const items = p.history.map((item, i) => {
        const faces = item.values.map(n => n ?? '–').join('・');
        return option(item.id,`${i+1}投目　${item.label}（${faces}）${item.id === p.selectedId ? ' ✓ 採用中' : ''}`);
      }).reverse();
      el('history').replaceChildren(...(items.length ? items : [option('', '投球履歴はまだありません')]));
      el('history').value = historyId;
      el('history').disabled = el('undo').disabled = blocked || !items.length;
      el('adopt').disabled = blocked || selection()?.kind !== 'valid' || historyId === p.selectedId;
      const target = el('target').value;
      const others = round.players.filter(person => person.slot !== p.slot);
      el('target').replaceChildren(...others.map(person => option(person.slot, name(person))));
      if (others.some(person => String(person.slot) === target)) el('target').value = target;
      el('target').disabled = el('move').disabled = blocked || !items.length;
    }
    let status = !round && busy ? '参加者の名簿を読み込んでいます…' : notice;
    if (throwInHand) status = throwInHand.result ? '投球を保存しています…' : `${throwInHand.name}さんの投球中`;
    if (p?.locked && !throwInHand) {
      const chosen = p.history.find(entry => entry.id === p.selectedId);
      const next = p.slot < round.players.length - 1 ? '次の人に交代できます。' : '割り勘の結果を確認できます。';
      status = `「${chosen.label}」を割り勘に反映しました。${next}`;
    }
    if (!status && p) {
      const chosen = p.history.find(entry => entry.id === p.selectedId);
      status = chosen ? `割り勘に反映中：${chosen.label} · 続けて振れます` : (round.mode === 'stop' ? '目なしは続投。目か役が出たら交代できます。' : '好きな回数だけ振って、手動で交代できます。');
    }
    el('status').textContent = error || status;
    onChange();
  }
  function refresh() {
    if (busy) return;
    try {
      const latest = store.read();
      if (latest?.active !== round?.active || latest?.id !== round?.id) notice = '';
      round = latest;
      if (!round && !throwInHand) error = '連携する回がありません。もう一度、連携を開始してください。';
    } catch (cause) { round = null; error = cause.message; }
    render();
  }
  async function update(action, success = '') {
    if (busy || throwInHand) return;
    busy = true; notice = ''; error = ''; render();
    try {
      round = await action();
      notice = success;
    } catch (cause) {
      error = cause.message;
      try { round = store.read(); } catch { round = null; }
    }
    finally { busy = false; render(); }
  }
  const start = () => update(() => store.start());
  function reserveThrow() {
    if (!editing()) return false;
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
      notice = `${owner}さんの履歴に記録しました。`;
      if (round.players[slot]?.selectedId === id) notice = `${owner}さんの「${result.label}」を割り勘に反映しました。`;
      else if (result.kind === 'valid') notice += '割り勘には手入力の役を使います。';
      else notice += '振り直せます。';
      historyId = id;
      throwInHand = null;
    } catch (cause) { error = `${owner}さんの投球は未保存です。${cause.message}`; }
    finally { busy = false; render(); }
  }
  function finishThrow(result) {
    if (!throwInHand || throwInHand.result) return;
    throwInHand.result = result;
    el('result-owner').textContent = `${throwInHand.name}さんの投球`;
    el('result-owner').hidden = false;
    return save();
  }
  function listen(id, event, action) { el(id).addEventListener(event, action); }
  function changePlayer(slot) {
    if (!editing() || !Number.isInteger(slot) || slot < 0 || slot >= round.players.length) return;
    return update(() => store.setPlayer(slot, round.id));
  }
  listen('player','change', () => changePlayer(Number(el('player').value)));
  listen('prev','click', () => changePlayer(round.active - 1));
  listen('next','click', () => changePlayer(round.active + 1));
  listen('mode','change', () => {
    const mode = el('mode').value;
    if (editing()) return update(() => store.setMode(mode, round.id));
  });
  listen('history','change', () => { historyId = el('history').value; render(); });
  listen('adopt','click', () => {
    if (!editing() || selection()?.kind !== 'valid') return;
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
    const effect = item.kind === 'valid' ? '移動先の割り勘にもこの役を反映します。' : '';
    if (confirm(`この「${item.label}」を${name(target)}さんの履歴に移しますか？${effect}`)) return update(() => store.move(active,item.id,to,round.id), `${name(target)}さんの履歴に移しました。`);
  });
  listen('reset','click', () => {
    if (!editing() || !confirm('全員の投球履歴を消して、新しい回を始めますか？ 現在の割り勘の役は引き継ぎます。')) return;
    return update(() => store.reset(round.mode,round.id), '新しい回を始めました。');
  });
  listen('retry','click', () => throwInHand?.result ? save() : start());
  listen('discard','click', () => {
    if (busy || !throwInHand?.result || !confirm('未保存のこの投球を破棄しますか？')) return;
    throwInHand = null; error = ''; notice = '未保存の投球を破棄しました。'; refresh();
  });
  return { start, refresh, canThrow, reserveThrow, cancelThrow, finishThrow };
}
