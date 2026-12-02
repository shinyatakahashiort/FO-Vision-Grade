/**
 * 障害年金の眼の障害：入力値による参考照合（令和4年1月1日以後）。
 * 日本年金機構の現行公開資料を2026-11-27に確認。
 * 眼の障害: https://www.nenkin.go.jp/service/jukyu/seido/shougainenkin/ninteikijun/20140604.files/3-1-1.pdf
 * 併合認定: https://www.nenkin.go.jp/service/jukyu/seido/shougainenkin/ninteikijun/20140604.files/3-2-1.pdf
 * 治癒の扱い: https://www.nenkin.go.jp/service/jukyu/seido/shougainenkin/ninteikijun/20140604.files/2.pdf
 * 手帳の等級・指数・視力0.15の換算は流用しない。
 * 初診日、保険料納付、認定日、治癒までの期間等の受給要件は判定しない。
 */
import {weighted} from './calc.js';

const ACUITY_REFERENCES = [1, 2, 5, 6, 8, 9, 10, 13, null];
const AUTO_REFERENCES = [1, 2, 6, 9, null];
const GP_REFERENCES = [1, 2, 4, 6, 9, null];
const ACUITY_CANDIDATES = ['NLP', 'LP', 'HM', 'CF', '0.01', '0.02', '0.03', '0.04', '0.05', '0.06', '0.07', '0.08', '0.09', '0.1', '0.15', '0.2', '0.3', '0.4', '0.5', '0.6', '0.7plus'];
const HEALING_STATUSES = ['unknown', 'healed', 'unhealed'];
// 別表2（印刷126頁）。行・列は2号から13号。数値は等級ではなく併合番号。
const COMBINATION_TABLE = Object.freeze([
  [1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2],
  [1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2],
  [1, 1, 1, 1, 2, 2, 4, 4, 4, 4, 4, 4],
  [1, 1, 1, 3, 4, 4, 5, 5, 5, 5, 5, 5],
  [2, 2, 2, 4, 4, 4, 6, 6, 6, 6, 6, 6],
  [2, 2, 2, 4, 4, 6, 7, 7, 7, 7, 7, 7],
  [2, 2, 4, 5, 6, 7, 7, 7, 7, 8, 8, 8],
  [2, 2, 4, 5, 6, 7, 7, 7, 8, 9, 9, 9],
  [2, 2, 4, 5, 6, 7, 7, 8, 9, 10, 10, 10],
  [2, 2, 4, 5, 6, 7, 8, 9, 10, 10, 10, 10],
  [2, 2, 4, 5, 6, 7, 8, 9, 10, 10, 11, 12],
  [2, 2, 4, 5, 6, 7, 8, 9, 10, 10, 12, 12],
].map(row => Object.freeze(row)));

const missing = value => value === null || value === undefined;
const sortReference = (a, b) => (a ?? 99) - (b ?? 99);
const uniqueReferences = values => [...new Set(values)].sort(sortReference);
const gradeOrder = grade => grade === null ? 99 : grade === 'allowance' ? 4 : grade;
const uniqueGrades = values => [...new Set(values)].sort((a, b) => gradeOrder(a) - gradeOrder(b));
const gradeLabel = grade => grade === 'allowance' ? '障害手当金相当' : grade === null ? '入力値の基準に該当しません' : `${grade}級相当`;

function inputNumber(value, label, max, integer, errors) {
  if (missing(value)) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max || (integer && !Number.isInteger(value))) {
    errors.push(`${label}は0〜${max}の${integer ? '整数' : '数値'}で入力してください。`);
    return null;
  }
  return value;
}

function inputBoolean(value, label, errors, defaultValue = null) {
  if (missing(value)) return defaultValue;
  if (typeof value !== 'boolean') {
    errors.push(`${label}の指定を確認してください。`);
    return defaultValue;
  }
  return value;
}

function healingFrom(input, options, errors) {
  const value = options.healingStatus ?? input.healingStatus ?? 'unknown';
  if (!HEALING_STATUSES.includes(value)) {
    errors.push('治癒・症状固定の状況を「未確認」「治癒・症状固定」「未治癒」から選択してください。');
    return 'unknown';
  }
  return value;
}

function gradeFromReference(reference) {
  if (reference === null) return null;
  if (reference === 1) return 1;
  if (reference <= 4) return 2;
  if (reference <= 7) return 3;
  if (reference <= 10) return 'allowance';
  return null;
}

function applyHealing(grade, healingStatus) {
  if (grade !== 'allowance') return [grade];
  if (healingStatus === 'unhealed') return [3];
  if (healingStatus === 'healed') return ['allowance'];
  return [3, 'allowance'];
}

function finish({references, details, reason, errors = [], empty = false, forcePartial = false}) {
  const refs = uniqueReferences(references);
  const basePossibleGrades = uniqueGrades(refs.map(gradeFromReference));
  const possibleGrades = uniqueGrades(basePossibleGrades.flatMap(grade => applyHealing(grade, details.healingStatus)));
  const needsHealingStatus = details.healingStatus === 'unknown' && basePossibleGrades.includes('allowance');
  const measurementStatus = errors.length ? 'invalid' : empty ? 'empty' : refs.length === 1 ? 'complete' : 'partial';
  const status = errors.length ? 'invalid' : empty ? 'empty' : forcePartial || measurementStatus === 'partial' || possibleGrades.length !== 1 ? 'partial' : 'complete';
  const grade = status === 'complete' ? possibleGrades[0] : null;
  const referenceNumber = refs.length === 1 ? refs[0] : null;
  if (basePossibleGrades.includes('allowance')) {
    reason += details.healingStatus === 'unhealed'
      ? '傷病が治らない場合は、障害手当金に該当する程度でも3級相当です。併合用の番号は変えません。'
      : details.healingStatus === 'healed'
        ? '治癒・症状固定を確認した場合の障害手当金相当です。初診日から5年以内の治癒など、支給要件は別途確認が必要です。'
        : '障害手当金に該当する程度では、未治癒なら3級相当、治癒・症状固定なら障害手当金相当となるため、治癒の状況を確認してください。';
  }
  if (details.requiresClinicalReview) reason += '総合的な認定が必要な所見のため、数値だけで確定せず医師に確認してください。';
  return {
    status, grade, possibleGrades,
    label: status === 'complete' ? gradeLabel(grade) : {empty: '未入力', partial: '判定保留', invalid: '入力を確認してください'}[status],
    reason: errors.length ? '入力値を修正すると再計算します。' : reason,
    details: {
      ...details, system: 'pension', referenceNumber, possibleReferenceNumbers: refs,
      baseGrade: basePossibleGrades.length === 1 ? basePossibleGrades[0] : null,
      basePossibleGrades, measurementStatus, needsHealingStatus,
    },
    ...(errors.length ? {errors} : {}),
  };
}

function autoReference(esterman, central) {
  if (esterman <= 70 && central <= 20) return 1;
  if (esterman <= 70 && central <= 40) return 2;
  if (esterman <= 70) return 6;
  if (esterman <= 100 || central <= 40) return 9;
  return null;
}

function centralCandidates(right, left, method) {
  if (right !== null && left !== null) return [weighted(right, left).value];
  if (method === 'auto') {
    const rs = right === null ? Array.from({length: 69}, (_, i) => i) : [right];
    const ls = left === null ? Array.from({length: 69}, (_, i) => i) : [left];
    return [...new Set(rs.flatMap(r => ls.map(l => weighted(r, l).value)))];
  }
  const minimum = weighted(right ?? 0, left ?? 0).value;
  const maximum = weighted(right ?? 720, left ?? 720).value;
  return [...new Set([minimum, maximum, 28, 29, 56, 57].filter(value => value >= minimum && value <= maximum))];
}

export function evaluatePensionAuto(input = {}, options = {}) {
  const errors = [];
  const healingStatus = healingFrom(input, options, errors);
  const esterman = inputNumber(input.esterman, 'エスターマン視認点数', 120, true, errors);
  const right = inputNumber(input.right, '右眼10-2視認点数', 68, true, errors);
  const left = inputNumber(input.left, '左眼10-2視認点数', 68, true, errors);
  const central = weighted(right, left);
  const empty = esterman === null && right === null && left === null;
  const references = empty ? AUTO_REFERENCES : (esterman === null ? [70, 100, 120] : [esterman])
    .flatMap(e => centralCandidates(right, left, 'auto').map(c => autoReference(e, c)));
  return finish({references, errors, empty,
    details: {method: 'auto', healingStatus, esterman, unseen: esterman === null ? null : 120 - esterman, right, left, central: central.value, centralRaw: central.raw, weighted: central},
    reason: empty ? 'エスターマンと左右10-2の点数を入力してください。'
      : '自動視野計は、70点以下かつ中心20点以下で1級、70点以下かつ中心40点以下で2級、70点以下で3級の条件を照合します。100点以下または中心40点以下は障害手当金に該当する程度です。',
  });
}

function gpReference(peripheral, central, halfLoss, centralFiveDegreeEquivalent) {
  if (peripheral && central <= 28) return 1;
  if (peripheral && central <= 56) return 2;
  // 眼の障害2(2)キ → 併合判定参考表4号7。通常の数値2級（2号）と区別。
  if (centralFiveDegreeEquivalent) return 4;
  if (peripheral) return 6;
  if (halfLoss || central <= 56) return 9;
  return null;
}

export function evaluatePensionGP(input = {}, options = {}) {
  const errors = [];
  const healingStatus = healingFrom(input, options, errors);
  const peripheralRight = inputNumber(input.peripheralRight, '右眼Ⅰ/4の合計角度', 720, false, errors);
  const peripheralLeft = inputNumber(input.peripheralLeft, '左眼Ⅰ/4の合計角度', 720, false, errors);
  const centralRightInput = inputNumber(input.centralRight, '右眼Ⅰ/2の合計角度', 720, false, errors);
  const centralLeftInput = inputNumber(input.centralLeft, '左眼Ⅰ/2の合計角度', 720, false, errors);
  const peripheralRightAbsent = inputBoolean(input.peripheralRightAbsent, '右眼Ⅰ/4の中心視野なし', errors, false);
  const peripheralLeftAbsent = inputBoolean(input.peripheralLeftAbsent, '左眼Ⅰ/4の中心視野なし', errors, false);
  const centralRightAbsent = inputBoolean(input.centralRightAbsent, '右眼Ⅰ/2の中心視野なし', errors, false);
  const centralLeftAbsent = inputBoolean(input.centralLeftAbsent, '左眼Ⅰ/2の中心視野なし', errors, false);
  const halfLoss = inputBoolean(input.halfLoss, '両眼視野の2分の1以上欠損', errors);
  const centralFiveDegreeEquivalent = inputBoolean(input.centralFiveDegreeEquivalent, '求心性視野狭窄・輪状暗点の5度以内相当面積', errors);
  const requiresClinicalReview = inputBoolean(input.requiresClinicalReview, '総合認定を要する所見', errors, false);
  const centralRight = centralRightAbsent ? 0 : centralRightInput;
  const centralLeft = centralLeftAbsent ? 0 : centralLeftInput;
  const central = weighted(centralRight, centralLeft);
  const rightCondition = peripheralRightAbsent ? true : peripheralRight === null ? null : peripheralRight <= 80;
  const leftCondition = peripheralLeftAbsent ? true : peripheralLeft === null ? null : peripheralLeft <= 80;
  const peripheralCondition = rightCondition === false || leftCondition === false ? false : rightCondition === true && leftCondition === true ? true : null;
  const empty = peripheralRight === null && peripheralLeft === null && centralRight === null && centralLeft === null
    && !peripheralRightAbsent && !peripheralLeftAbsent && halfLoss === null && centralFiveDegreeEquivalent === null && !requiresClinicalReview;
  const references = empty ? GP_REFERENCES : (peripheralCondition === null ? [true, false] : [peripheralCondition]).flatMap(p =>
    centralCandidates(centralRight, centralLeft, 'gp').flatMap(c => (halfLoss === null ? [true, false] : [halfLoss]).flatMap(h =>
      (centralFiveDegreeEquivalent === null ? [true, false] : [centralFiveDegreeEquivalent]).map(f => gpReference(p, c, h, f)))));
  return finish({references, errors, empty, forcePartial: requiresClinicalReview,
    details: {method: 'gp', healingStatus, peripheralRight, peripheralLeft, peripheralRightAbsent, peripheralLeftAbsent, peripheralCondition,
      peripheralRightCondition: rightCondition, peripheralLeftCondition: leftCondition, centralRightInput, centralLeftInput, centralRight, centralLeft,
      centralRightAbsent, centralLeftAbsent, halfLoss, centralFiveDegreeEquivalent, requiresClinicalReview, central: central.value, centralRaw: central.raw, weighted: central},
    reason: empty ? 'Ⅰ/4・Ⅰ/2の角度と、GPの面積所見を入力してください。'
      : 'Ⅰ/4の左右それぞれ80度以下を前提に、中心28度以下で1級、56度以下で2級、それ以外で3級の条件を照合します。求心性視野狭窄・輪状暗点で両眼のⅠ/2視野が各々中心5度以内相当の面積なら、独立した2級条件（4号）です。',
  });
}

function parseAcuity(value, label, errors) {
  if (missing(value) || value === '') return null;
  if (['NLP', 'LP', 'HM'].includes(value)) return {value: 0, handMotionOrLess: true, original: value};
  if (value === 'CF') return {value: 0.01, handMotionOrLess: false, original: value};
  if (value === '0.7plus') return {value: 0.7, handMotionOrLess: false, original: value};
  const number = typeof value === 'number' ? value : typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
  if (!Number.isFinite(number) || number < 0) {
    errors.push(`${label}は視力の数値またはNLP・LP・HM・CFから指定してください。P付き視力などは個別の確認が必要です。`);
    return null;
  }
  // 数値0は視力0として扱う。0より大きい小数値を手動弁以下に読み替えない。
  return {value: number, handMotionOrLess: number === 0, original: value};
}

function acuityReference(right, left) {
  const [better, worse] = right.value >= left.value ? [right, left] : [left, right];
  if (better.value <= 0.03 || (better.value === 0.04 && worse.handMotionOrLess)) return 1;
  if (better.value <= 0.07 || (better.value === 0.08 && worse.handMotionOrLess)) return 2;
  if (worse.value <= 0.02 && better.value <= 0.1) return 5;
  if (better.value <= 0.1) return 6;
  if (worse.value <= 0.02) return 8;
  if (better.value <= 0.6 || worse.value <= 0.06) return 9;
  if (worse.value <= 0.1) return 10;
  // 13号は単独では給付等級に該当しないが、併合参考表上の番号を保持する。
  if (worse.value <= 0.6) return 13;
  return null;
}

export function evaluatePensionAcuity(input = {}, options = {}) {
  const errors = [];
  const healingStatus = healingFrom(input, options, errors);
  const right = parseAcuity(input.right, '右眼の視力', errors);
  const left = parseAcuity(input.left, '左眼の視力', errors);
  const empty = right === null && left === null;
  const candidates = ACUITY_CANDIDATES.map(value => parseAcuity(value, '', []));
  const references = empty ? ACUITY_REFERENCES : (right === null ? candidates : [right]).flatMap(r => (left === null ? candidates : [left]).map(l => acuityReference(r, l)));
  return finish({references, errors, empty,
    details: {method: 'acuity', healingStatus, right: input.right ?? '', left: input.left ?? '', rightValue: right?.value ?? null, leftValue: left?.value ?? null,
      better: right && left ? Math.max(right.value, left.value) : null, worse: right && left ? Math.min(right.value, left.value) : null,
      rightHandMotionOrLess: right?.handMotionOrLess ?? false, leftHandMotionOrLess: left?.handMotionOrLess ?? false},
    reason: empty ? '左右の視力を入力してください。'
      : '良い方の視力と他方の視力を、年金の視力基準と併合判定参考表に照合します。' + ([right?.value, left?.value].includes(0.15) ? '年金では0.15の原値を使用し、手帳用の0.1への換算は行いません。' : ''),
  });
}

/** 2つの既知の併合判定参考表番号を、別表2で併合する。nullは確認済みの該当番号なし。 */
export function combinePensionReferences(first, second) {
  for (const reference of [first, second]) {
    if (reference !== null && (!Number.isInteger(reference) || reference < 1 || reference > 13)) throw new RangeError('併合判定参考表の番号は1〜13、または確認済み非該当のnullで指定してください。');
  }
  if (first === 1 || second === 1) return 1;
  if (first === null) return second;
  if (second === null) return first;
  return COMBINATION_TABLE[first - 2][second - 2];
}

export function evaluatePensionCombined(acuityResult, fieldResult, options = {}) {
  const acuity = acuityResult ?? evaluatePensionAcuity({}, options);
  const field = fieldResult ?? evaluatePensionAuto({}, options);
  const errors = [];
  const inheritedHealing = acuity.details?.healingStatus === field.details?.healingStatus ? acuity.details?.healingStatus : 'unknown';
  const healingStatus = healingFrom({healingStatus: inheritedHealing}, options, errors);
  if (acuity.details?.system !== 'pension' || acuity.details?.method !== 'acuity'
      || field.details?.system !== 'pension' || !['auto', 'gp'].includes(field.details?.method)) {
    errors.push('年金用の視力結果と、選択した1種類の視野結果を指定してください。手帳の指数や複数の視野検査は合算できません。');
  }
  if (acuity.status === 'invalid') errors.push(...(acuity.errors ?? ['視力入力を確認してください。']));
  if (field.status === 'invalid') errors.push(...(field.errors ?? ['視野入力を確認してください。']));
  const ar = acuity.details?.system === 'pension' ? acuity.details.possibleReferenceNumbers : [];
  const fr = field.details?.system === 'pension' ? field.details.possibleReferenceNumbers : [];
  const references = errors.length ? [] : ar.flatMap(a => fr.map(f => combinePensionReferences(a, f)));
  const empty = acuity.status === 'empty' && field.status === 'empty';
  const requiresClinicalReview = Boolean(acuity.details?.requiresClinicalReview || field.details?.requiresClinicalReview);
  const forcePartial = requiresClinicalReview || acuity.details?.measurementStatus !== 'complete' || field.details?.measurementStatus !== 'complete';
  const aRef = acuity.details?.referenceNumber ?? null, fRef = field.details?.referenceNumber ?? null;
  const known = !forcePartial && !errors.length;
  const combinedRef = known ? combinePensionReferences(aRef, fRef) : null;
  const reason = empty ? '視力と、選択した視野検査の値を入力すると、年金の併合認定表で参考結果を計算します。'
    : known ? `視力の参考表番号${aRef === null ? 'なし' : `${aRef}号`}と視野の参考表番号${fRef === null ? 'なし' : `${fRef}号`}を照合し、${combinedRef === null ? '今回の入力では該当する併合番号はありません。' : `併合番号${combinedRef}号となります。`}`
      : '視力・視野の未確認項目を確認してください。空欄を非該当として合算せず、併合判定参考表の候補番号を保持しています。';
  return finish({references, errors, empty, forcePartial,
    details: {method: 'combined', healingStatus, requiresClinicalReview, acuityReferenceNumber: aRef, fieldReferenceNumber: fRef,
      acuityPossibleReferenceNumbers: ar, fieldPossibleReferenceNumbers: fr, fieldMethod: field.details?.method, combinationRule: 'nenkin-annex-2'},
    reason,
  });
}
