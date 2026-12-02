/**
 * GPの計算過程の共通表示。画面・記録・印刷は同じ行を使う。
 * 公式判定値は evaluateGP の四捨五入結果を使用する。
 * 手帳 https://www.mhlw.go.jp/content/000615256.pdf （本文5頁）
 * 年金 https://www.nenkin.go.jp/service/jukyu/seido/shougainenkin/ninteikijun/20140604.files/3-1-1.pdf （本文8頁）
 */
import {evaluateGP} from './calc.js';

const SIDES = [['right', 'Right', '右眼'], ['left', 'Left', '左眼']];
const KINDS = [['peripheral', 'Ⅰ／4'], ['central', 'Ⅰ／2']];
const isNumber = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const isAngle = value => isNumber(value) && value <= 720;
const isDirection = value => isNumber(value) && value <= 100;
const isMissing = value => value === null || value === undefined;

// 表示時にのみ二進浮動小数点の桁ぶれを除く。計算や公式判定には戻さない。
function formatAngle(value) {
  return isNumber(value) ? String(Number(value.toPrecision(15))) : '—';
}

function row(id, label, value, kind, numericValue = null) {
  return {id, label, value, kind, numericValue};
}

function eyeLine(kind, mark, side, key, sideLabel, input, details, directions) {
  const name = kind + key;
  const label = `${mark} ${sideLabel}の8方向合計`;
  const absent = details[name + 'Absent'] === true;
  if (absent) {
    return row(`${kind}-${side}`, label,
      kind === 'central'
        ? '中心10°以内に視野なし → 0°として計算'
        : '中心10°以内に視野なし → 80°以下の条件として扱う',
      'input', kind === 'central' ? 0 : null);
  }

  const value = details[name];
  const entered = input[name];
  const values = directions?.[kind]?.[side];
  const condition = kind === 'peripheral' && isAngle(value)
    ? (value <= 80 ? '（80°以下）' : '（80°を超える）') : '';

  if (Array.isArray(values)) {
    const count = values.filter(isDirection).length;
    const invalid = values.length !== 8 || values.some(v => !isMissing(v) && !isDirection(v));
    const formula = values.map(v => isMissing(v) ? '—' : isDirection(v) ? formatAngle(v) : '要修正').join(' ＋ ');
    if (invalid || (!isMissing(entered) && !isAngle(entered))) {
      return row(`${kind}-${side}`, label, `${formula || '—'} ＝ 入力を確認`, 'error');
    }
    if (count !== 8 || !isAngle(value)) {
      return row(`${kind}-${side}`, label, `${formula} ＝ 未計算（${count}/8方向入力済み）`, 'input');
    }
    // 計算に使用した方向別の値を表示し、総和との一致を確認する。
    const sum = Number(values.reduce((total, angle) => total + angle, 0).toFixed(8));
    if (Math.abs(sum - value) > Number.EPSILON * Math.max(1, sum, value) * 8) {
      return row(`${kind}-${side}`, label,
        `${formatAngle(value)}°（計算に使った総和。8方向の入力との一致を確認してください）`, 'error', value);
    }
    return row(`${kind}-${side}`, label, `${formula} ＝ ${formatAngle(value)}°${condition}`, 'input', value);
  }

  if (!isMissing(entered) && !isAngle(entered)) {
    return row(`${kind}-${side}`, label, '入力を確認', 'error');
  }
  return row(`${kind}-${side}`, label,
    isAngle(value) ? `${formatAngle(value)}°（総和入力）${condition}` : '未入力',
    'input', isAngle(value) ? value : null);
}

/**
 * @param {{input?: object, result?: object, directions?: object|null}} options
 * directions は {peripheral:{right:[8値],left:[8値]},central:{right:[8値],left:[8値]}}。
 * 方向入力は四捨五入後の値を渡す。総和入力モードでは null。
 * 未入力の方向は null、不正な入力は NaN を渡す。
 * @returns {{id:string,label:string,value:string,kind:string,numericValue:number|null}[]}
 * kind: input / formula / raw / official / note / error
 */
export function gpCalculationLines({input = {}, result, directions = null} = {}) {
  const evaluation = result ?? evaluateGP(input);
  const details = evaluation.details ?? {};
  const rows = [];
  for (const [kind, mark] of KINDS) {
    for (const [side, key, sideLabel] of SIDES) {
      rows.push(eyeLine(kind, mark, side, key, sideLabel, input, details, directions));
    }
  }

  const right = details.centralRight;
  const left = details.centralLeft;
  const raw = details.centralRaw;
  const official = details.central;
  const invalid = evaluation.status === 'invalid' || rows.some(item => item.kind === 'error');
  const complete = !invalid && isAngle(right) && isAngle(left) && isNumber(raw) && isNumber(official);
  const unavailable = invalid ? '入力を確認' : '未計算';
  let formula;
  if (complete) {
    const rightIsLarger = right >= left;
    const larger = rightIsLarger ? right : left;
    const smaller = rightIsLarger ? left : right;
    formula = `（${rightIsLarger ? '右眼' : '左眼'} ${formatAngle(larger)}° × 3 ＋ ${rightIsLarger ? '左眼' : '右眼'} ${formatAngle(smaller)}°）÷ 4 ＝ ${formatAngle(raw)}°`;
  } else if (invalid) {
    formula = '入力値を修正すると計算過程を表示します。';
  } else {
    const missing = [];
    if (!isAngle(right)) missing.push('右眼');
    if (!isAngle(left)) missing.push('左眼');
    formula = `${missing.join('・') || '左右眼'}のⅠ／2が未入力です。（大きい方の総和 × 3 ＋ 小さい方の総和）÷ 4で計算します。`;
  }
  rows.push(row('weighted-formula', '両眼中心視野角度の式', formula, 'formula'));
  const inputRounding = directions
    ? '各方向は、暗点などを差し引いた後の角度を1°単位で四捨五入して合計します。'
    : '総和を直接入力した場合は、各方向の内訳がないため入力値の小数を保持します。';
  rows.push(
    row('central-raw', '両眼中心視野角度（四捨五入前）', complete ? `${formatAngle(raw)}°` : unavailable, 'raw', complete ? raw : null),
    row('central-official', '等級判定に使う値（四捨五入）', complete ? `${formatAngle(official)}°` : unavailable, 'official', complete ? official : null),
    row('rounding-rule', '端数の扱い', `${inputRounding} 両眼中心視野角度は左右のⅠ／2の総和から求め、公式基準に従って四捨五入した値を手帳・障害年金の等級判定に使います。Ⅰ／4は各眼の総和が80°以下かを確認します。`, 'note'),
  );
  return rows;
}

/** 同じ行データで画面を描画し、記録・印刷にも渡せるよう返す。 */
export function renderGpCalculation(container, options = {}) {
  const rows = gpCalculationLines(options);
  if (!container?.replaceChildren) return rows;
  const document = container.ownerDocument;
  const make = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  container.classList.add('gp-calculation');
  container.setAttribute('role', 'region');
  container.setAttribute('aria-label', 'GPの計算過程');
  const title = make('h3', 'gp-calculation__title', 'GPの計算過程');
  const intro = make('p', 'gp-calculation__intro', options.directions
    ? '各方向の四捨五入後の総和から、両眼中心視野角度を求めます。'
    : '直接入力した左右の総和から、両眼中心視野角度を求めます。');
  const inputs = make('dl', 'gp-calculation__inputs');
  const metrics = make('dl', 'gp-calculation__metrics');
  const remaining = [];
  for (const item of rows) {
    const group = make('div', `gp-calculation__row gp-calculation__row--${item.kind}`);
    group.dataset.gpCalculation = item.id;
    group.append(make('dt', '', item.label), make('dd', '', item.value));
    if (['input', 'error'].includes(item.kind)) inputs.append(group);
    else if (['raw', 'official'].includes(item.kind)) metrics.append(group);
    else remaining.push(group);
  }
  const calculation = make('dl', 'gp-calculation__formula');
  const notes = make('dl', 'gp-calculation__notes');
  for (const group of remaining) {
    if (group.dataset.gpCalculation === 'weighted-formula') calculation.append(group);
    else notes.append(group);
  }
  container.replaceChildren(title, intro, inputs, calculation, metrics, notes);
  return rows;
}
