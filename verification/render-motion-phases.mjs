import fs from 'node:fs';
const data=JSON.parse(fs.readFileSync(new URL('./motion-comparison-final.json',import.meta.url),'utf8'));
const names={quiet:'静止離し',weak:'弱投 0.15',default:'標準ボタン 0.35',strong:'強投 1.0'};
const fixed=x=>Number.isFinite(x)?x.toFixed(3):'未検出';
const span=s=>`${fixed(s.mean)} [${fixed(s.p10)}–${fixed(s.p90)}]`;
const lines=['# 標準15cm：時間・回転の3区間比較','','## 条件と読み方','',
  `高さ150mm、中心から方向0、seed ${data.seeds[0]}–${data.seeds[1]}。各条件${data.seeds[1]-data.seeds[0]+1}投、各投3個。`,
  `旧版相当は反発0.55・初回転追加0。現版の開き回転は${data.comparisons[0].variants[1].openingSpin} scene rad/s。高さ・入力・初期姿勢をそろえ、各版の表示時計で集計した。`,
  '表の値は平均 [10–90百分位]。回転は先に各投の3個平均を計算してから投ごとに集計した。個別例も末尾に併記する。',
  '時間はアプリの表示秒。現版は最初の器接触後約41msまで自由落下と同じ速度を保ち、その後は転がりが追える速度へ滑らかに移る。',
  '見た目静止は安定窓開始時刻の近似。微振動の残る場合がある。役のUI確定は別の時刻。',
  '回転は毎stepの正規化quaternion間の相対角を積算した実際の姿勢経路。開始・終了姿勢の差ではない。各die自身の初器接触で前後を分ける。',
  '接触時刻は1/120 simulation秒のstep末。衝突の起きたstepの姿勢変化は接触後側に含め、衝突による回転を落下中へ混入しない。その刻み幅の境界誤差がある。器に接触しなかったdieは欠測で、0回転と扱わない。',
  '素材の表記は窯で焼く鉱物系。これはアプリのシミュレーション計測であり、参考動画の3D角速度や音響を測定した数値ではない。',
  '', '## 時間：離手→初器接触→見た目静止、UI確定は別記','',
  '|入力/版|反発|①離手→初器接触 秒|②初器接触→見た目静止 秒|③離手→見た目静止 秒|離手→UI確定 秒|',
  '|---|---:|---:|---:|---:|---:|'];
for(const c of data.comparisons)for(const [i,v] of c.variants.entries()){
  const p=v.summary.phases;
  lines.push(`|${names[c.name]} / ${i?'現':'旧'}|${v.trials[0].physicalConfig.restitution}|${span(p.releaseToFirstContactDisplaySeconds)}|${span(p.firstContactToVisibleStopDisplaySeconds)}|${span(p.releaseToVisibleStopDisplaySeconds)}|${span(p.releaseToResultDisplaySeconds)}|`);
}
lines.push('','## 回転：各die自身の初器接触を境界とする3区間','','|入力/版|①離手→自身の初器接触 回/個|②自身の初器接触→見た目静止 回/個|③離手→見た目静止 回/個|UI確定まで 回/個|','|---|---:|---:|---:|---:|');
for(const c of data.comparisons)for(const [i,v] of c.variants.entries()){
  const p=v.summary.phases;
  lines.push(`|${names[c.name]} / ${i?'現':'旧'}|${span(p.turnsBeforeOwnContact)}|${span(p.turnsAfterOwnContactToVisibleStop)}|${span(p.turnsToVisibleStop)}|${span(p.turnsToResult)}|`);
}
lines.push('','## 事前指定代表seedの個別値（現版）','',`seed ${data.seeds[0]}。映像の同じ3個を追跡できた場合に対比する表。`, '',
  '|入力|die|自身の初器接触 表示秒|接触前 回|接触後〜見た目静止 回|見た目静止まで合計 回|','|---|---:|---:|---:|---:|---:|');
for(const c of data.comparisons)for(const p of c.variants[1].trials[0].phases.perDie){
  lines.push(`|${names[c.name]}|${p.die}|${fixed(p.ownFirstContactDisplaySeconds)}|${fixed(p.turnsBeforeOwnContact)}|${fixed(p.turnsAfterOwnContactToVisibleStop)}|${fixed(p.turnsToVisibleStop)}|`);
}
lines.push('','## 比較の限界','',
  '- 固定中心・固定方向の比較用標本。しょんべん確率の合否判定には別の独立MC試験を用いる。',
  '- 横からの映像は2D投影なので、奥行き方向の経路、重心高さ、3軸角速度、隠れた接触の次数を単独では復元できない。',
  '- 動画の離手・接触・見た目静止の観測時刻が得られたら同じ3区間で比較する。個々のdieの追跡が不可能なら3個平均を断定しない。',
  '- 接触後の表示速度の変更は運動軌道を変えず、反発/摩擦/初回転の変更は軌道自体を変える。どちらを調整するか分けて判断する。',
  '', '## 再現と生データ','',
  '`node verification/measure-motion.mjs` → `node verification/render-motion-phases.mjs`。`motion-comparison-final.json`に全trial・代表角速度trace・source hashを保存。');
fs.writeFileSync(new URL('./physics-motion-final.md',import.meta.url),lines.join('\n')+'\n');
console.log('physics-motion-final.md generated');
