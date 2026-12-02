/**
 * 身体障害者手帳・視覚障害の入力値照合。
 * 根拠：厚生労働省 身体障害認定基準・認定要領（2018年視覚障害改正後）。
 * https://www.mhlw.go.jp/content/000615256.pdf
 * https://www.mhlw.go.jp/content/0000172197.pdf
 * https://www.mhlw.go.jp/file/06-Seisakujouhou-12200000-Shakaiengokyokushougaihokenfukushibu/youryou_all.pdf
 * https://www.pref.saitama.lg.jp/documents/228612/02shikaku.pdf
 * 確認日：2026-11-25。障害年金・労災の等級を計算するものではない。
 */

const ALL_FIELD_GRADES = [2, 3, 4, 5, null];
const ALL_ACUITY_GRADES = [1, 2, 3, 4, 5, 6, null];
const GRADE_INDEX = Object.freeze({1: 18, 2: 11, 3: 7, 4: 4, 5: 2, 6: 1});
const ACUITY_CODES = Object.freeze([
  'NLP', 'LP', 'HM', 'CF', '0.01', '0.02', '0.03', '0.04',
  '0.05', '0.06', '0.07', '0.08', '0.09', '0.1', '0.15', '0.2',
  '0.3', '0.4', '0.5', '0.6', '0.7plus',
]);
const isMissing = value => value === null || value === undefined;
const gradeSort = (a, b) => (a === null ? 99 : a) - (b === null ? 99 : b);
const uniqueGrades = grades => [...new Set(grades)].sort(gradeSort);

function inputNumber(value, label, max, integer, errors) {
  if (isMissing(value)) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)
      || value < 0 || value > max || (integer && !Number.isInteger(value))) {
    errors.push(`${label}は0〜${max}の${integer ? '整数' : '数値'}で入力してください。`);
    return null;
  }
  return value;
}

function inputFlag(value, label, errors) {
  if (isMissing(value)) return false;
  if (typeof value !== 'boolean') {
    errors.push(`${label}の指定を確認してください。`);
    return false;
  }
  return value;
}

function result(status, possibleGrades, reason, details = {}, errors) {
  const possible = uniqueGrades(possibleGrades);
  const grade = status === 'complete' ? possible[0] : null;
  const label = status === 'complete'
    ? (grade === null ? '基準に該当しません' : `${grade}級`)
    : ({empty: '未入力', partial: '追加の入力が必要です', invalid: '入力を確認してください'})[status];
  return {
    status, grade, possibleGrades: possible, label, reason, details,
    ...(errors?.length ? {errors} : {}),
  };
}

function invalid(errors, details) {
  return result('invalid', [], '入力値を修正すると再計算します。', details, errors);
}

/** 多い方の眼を3倍する。未入力を0として計算しない。 */
export function weighted(right, left) {
  for (const value of [right, left]) {
    if (!isMissing(value) && (typeof value !== 'number' || !Number.isFinite(value) || value < 0)) {
      throw new TypeError('加重計算には0以上の有限の数値を入力してください。');
    }
  }
  if (isMissing(right) || isMissing(left)) return {raw: null, value: null};
  const raw = (3 * Math.max(right, left) + Math.min(right, left)) / 4;
  // 小数角度の加算で生じる数ULPの誤差だけを補正し、0.5は切り上げる。
  const value = Math.round(raw + Number.EPSILON * Math.max(1, raw) * 4);
  return {raw, value};
}

function classifyAuto(esterman, central) {
  if (esterman <= 70) {
    if (central <= 20) return 2;
    if (central <= 40) return 3;
    return 4;
  }
  if (esterman <= 100 || central <= 40) return 5;
  return null;
}

function autoCentralCandidates(right, left) {
  if (right !== null && left !== null) return [weighted(right, left).value];
  const rightValues = right === null ? Array.from({length: 69}, (_, i) => i) : [right];
  const leftValues = left === null ? Array.from({length: 69}, (_, i) => i) : [left];
  const values = new Set();
  for (const r of rightValues) for (const l of leftValues) values.add(weighted(r, l).value);
  return [...values];
}

export function evaluateAuto(input = {}) {
  const errors = [];
  const esterman = inputNumber(input.esterman, 'エスターマン視認点数', 120, true, errors);
  const right = inputNumber(input.right, '右眼10-2視認点数', 68, true, errors);
  const left = inputNumber(input.left, '左眼10-2視認点数', 68, true, errors);
  const centralWeighted = weighted(right, left);
  const details = {
    method: 'auto', esterman, unseen: esterman === null ? null : 120 - esterman,
    right, left, central: centralWeighted.value, centralRaw: centralWeighted.raw,
    weighted: centralWeighted,
  };
  if (errors.length) return invalid(errors, details);
  if (esterman === null && right === null && left === null) {
    return result('empty', ALL_FIELD_GRADES, 'エスターマンの視認点数、または左右10-2の視認点数を入力してください。', details);
  }

  const estermanCandidates = esterman === null ? [70, 100, 120] : [esterman];
  const centralCandidates = autoCentralCandidates(right, left);
  const possible = uniqueGrades(estermanCandidates.flatMap(e => centralCandidates.map(c => classifyAuto(e, c))));
  if (possible.length === 1) {
    const grade = possible[0];
    let reason;
    if (grade === 2) reason = '両眼開放視認点数が70点以下、両眼中心視野視認点数が20点以下です。';
    else if (grade === 3) reason = '両眼開放視認点数が70点以下、両眼中心視野視認点数が21〜40点です。';
    else if (grade === 4) reason = '両眼開放視認点数が70点以下で、中心視野は2・3級の条件に該当しません。';
    else if (grade === 5 && esterman !== null && esterman > 70 && esterman <= 100) {
      reason = '両眼開放視認点数が71〜100点のため、視野5級の基準に該当します。';
    } else if (grade === 5) reason = '両眼中心視野視認点数が40点以下のため、視野5級の基準に該当します。';
    else reason = '両眼開放視認点数が101点以上、両眼中心視野視認点数が41点以上で、自動視野計による視野障害の基準には該当しません。';
    if (centralWeighted.value === null && !(grade === 5 && esterman > 70 && esterman <= 100)) {
      reason += '未入力の10-2点数が取り得る範囲を考慮しても、この結果は変わりません。';
    }
    return result('complete', possible, reason, details);
  }
  let reason;
  if (esterman !== null && esterman <= 70) {
    reason = '4級の基準に該当しています。2・3級を区別するため、左右の10-2視認点数（26dB以上）を入力してください。';
  } else if (esterman !== null && esterman > 100) {
    reason = 'エスターマンの5級基準には該当しません。中心視野による5級の確認には、左右の10-2視認点数が必要です。';
  } else {
    reason = 'エスターマンの視認点数を入力してください。未入力の10-2点数がある場合は、あわせて入力してください。';
  }
  return result('partial', possible, reason, details);
}

function classifyGP(peripheralCondition, central, halfLoss) {
  if (peripheralCondition) {
    if (central <= 28) return 2;
    if (central <= 56) return 3;
    return 4;
  }
  if (central <= 56 || halfLoss) return 5;
  return null;
}

function gpCentralCandidates(right, left) {
  if (right !== null && left !== null) return [weighted(right, left).value];
  const min = weighted(right ?? 0, left ?? 0).value;
  const max = weighted(right ?? 720, left ?? 720).value;
  // 関数は連続かつ単調。各等級境界の両側を含む代表点で全候補を得られる。
  return [...new Set([min, max, 28, 29, 56, 57].filter(value => value >= min && value <= max))];
}

export function evaluateGP(input = {}) {
  const errors = [];
  const peripheralRight = inputNumber(input.peripheralRight, '右眼Ⅰ/4の合計角度', 720, false, errors);
  const peripheralLeft = inputNumber(input.peripheralLeft, '左眼Ⅰ/4の合計角度', 720, false, errors);
  const centralRightInput = inputNumber(input.centralRight, '右眼Ⅰ/2の合計角度', 720, false, errors);
  const centralLeftInput = inputNumber(input.centralLeft, '左眼Ⅰ/2の合計角度', 720, false, errors);
  const peripheralRightAbsent = inputFlag(input.peripheralRightAbsent, '右眼Ⅰ/4の中心視野なし', errors);
  const peripheralLeftAbsent = inputFlag(input.peripheralLeftAbsent, '左眼Ⅰ/4の中心視野なし', errors);
  const centralRightAbsent = inputFlag(input.centralRightAbsent, '右眼Ⅰ/2の中心視野なし', errors);
  const centralLeftAbsent = inputFlag(input.centralLeftAbsent, '左眼Ⅰ/2の中心視野なし', errors);
  let halfLoss = isMissing(input.halfLoss) ? null : input.halfLoss;
  if (halfLoss !== null && typeof halfLoss !== 'boolean') {
    errors.push('両眼による視野の2分の1以上の欠損は「あり」「なし」「未確認」から選択してください。');
    halfLoss = null;
  }
  const centralRight = centralRightAbsent ? 0 : centralRightInput;
  const centralLeft = centralLeftAbsent ? 0 : centralLeftInput;
  const centralWeighted = weighted(centralRight, centralLeft);
  const peripheralRightCondition = peripheralRightAbsent ? true : (peripheralRight === null ? null : peripheralRight <= 80);
  const peripheralLeftCondition = peripheralLeftAbsent ? true : (peripheralLeft === null ? null : peripheralLeft <= 80);
  const peripheralCondition = peripheralRightCondition === false || peripheralLeftCondition === false
    ? false : (peripheralRightCondition === true && peripheralLeftCondition === true ? true : null);
  const details = {
    method: 'gp', peripheralRight, peripheralLeft, peripheralRightAbsent, peripheralLeftAbsent,
    peripheralRightCondition, peripheralLeftCondition, peripheralCondition,
    centralRight, centralLeft, centralRightInput, centralLeftInput, centralRightAbsent, centralLeftAbsent,
    central: centralWeighted.value, centralRaw: centralWeighted.raw, weighted: centralWeighted, halfLoss,
  };
  if (errors.length) return invalid(errors, details);
  if (peripheralRight === null && peripheralLeft === null && centralRight === null && centralLeft === null
      && !peripheralRightAbsent && !peripheralLeftAbsent && halfLoss === null) {
    return result('empty', ALL_FIELD_GRADES, 'Ⅰ/4・Ⅰ/2の8方向の合計角度、または両眼視野の2分の1以上の欠損を入力してください。', details);
  }
  const peripheralCandidates = peripheralCondition === null ? [true, false] : [peripheralCondition];
  const centralCandidates = gpCentralCandidates(centralRight, centralLeft);
  const halfCandidates = halfLoss === null ? [true, false] : [halfLoss];
  const possible = uniqueGrades(peripheralCandidates.flatMap(p => centralCandidates.flatMap(c => halfCandidates.map(h => classifyGP(p, c, h)))));

  if (possible.length === 1) {
    const grade = possible[0];
    let reason;
    if (grade === 2) reason = 'Ⅰ/4の両眼それぞれの合計が80度以下の条件を満たし、両眼中心視野角度が28度以下です。';
    else if (grade === 3) reason = 'Ⅰ/4の両眼それぞれの合計が80度以下の条件を満たし、両眼中心視野角度が29〜56度です。';
    else if (grade === 4) reason = 'Ⅰ/4の両眼それぞれの合計が80度以下の条件を満たし、中心視野は2・3級の条件に該当しません。';
    else if (grade === 5 && centralWeighted.value !== null && centralWeighted.value <= 56) {
      reason = '両眼中心視野角度が56度以下のため、視野5級の基準に該当します。';
    } else if (grade === 5 && halfLoss === true) {
      reason = '両眼による視野が2分の1以上欠損しているため、視野5級の基準に該当します。';
    } else if (grade === 5) {
      reason = '入力済みの値と未入力値が取り得る範囲から、中心視野による5級の基準に該当します。';
    } else {
      reason = 'Ⅰ/4の周辺視野、Ⅰ/2の中心視野、両眼による2分の1以上の欠損のいずれの視野等級基準にも該当しません。';
    }
    return result('complete', possible, reason, details);
  }

  let reason;
  if (peripheralCondition === true) {
    reason = '4級の基準に該当しています。2・3級を区別するため、左右Ⅰ/2の合計角度を入力してください。';
  } else if (peripheralCondition === null) {
    reason = '2〜4級の条件を確認するため、未入力のⅠ/4の合計角度を入力してください。Ⅰ/2や両眼視野の欠損も判定に用います。';
  } else if (centralWeighted.value !== null && centralWeighted.value > 56 && halfLoss === null) {
    reason = 'Ⅰ/4・Ⅰ/2の条件には該当しません。5級の確認には、両眼による視野の2分の1以上の欠損の有無が必要です。';
  } else {
    reason = '5級の確認には、左右Ⅰ/2の合計角度と、両眼による視野の2分の1以上の欠損の有無を入力してください。';
  }
  return result('partial', possible, reason, details);
}

function acuityValue(code) {
  if (['NLP', 'LP', 'HM'].includes(code)) return 0;
  if (code === 'CF') return 0.01;
  // 厚労省2019-03-18 Q&A問1：0.1以上0.2未満は0.1として扱う。
  // 画面・結果には選択された原値を保持し、照合時だけ換算する。
  if (code === '0.15') return 0.1;
  if (code === '0.7plus') return 0.7;
  return Number(code);
}

function classifyAcuity(right, left) {
  const rightValue = acuityValue(right);
  const leftValue = acuityValue(left);
  const better = Math.max(rightValue, leftValue);
  const worse = Math.min(rightValue, leftValue);
  const worseCode = rightValue <= leftValue ? right : left;
  const worseHandMotionOrLess = ['NLP', 'LP', 'HM'].includes(worseCode);
  if (better <= 0.01) return 1;
  if (better >= 0.02 && better <= 0.03) return 2;
  if (better === 0.04 && worseHandMotionOrLess) return 2;
  if (better >= 0.04 && better <= 0.07) return 3;
  if (better === 0.08 && worseHandMotionOrLess) return 3;
  if (better >= 0.08 && better <= 0.1) return 4;
  if (better === 0.2 && worse <= 0.02) return 5;
  if (better >= 0.3 && better <= 0.6 && worse <= 0.02) return 6;
  return null;
}

export function evaluateAcuity(input = {}) {
  const right = input.right ?? '';
  const left = input.left ?? '';
  const errors = [];
  for (const [value, side] of [[right, '右眼'], [left, '左眼']]) {
    if (value !== '' && !ACUITY_CODES.includes(value)) errors.push(`${side}の矯正視力を選択肢から選んでください。`);
  }
  const bothPresent = right !== '' && left !== '';
  const normalizationNote = [right, left].includes('0.15')
    ? '入力された0.15は、国のQ&Aに従い0.1として取り扱います。' : '';
  const details = {
    method: 'acuity', right, left,
    better: bothPresent && !errors.length ? Math.max(acuityValue(right), acuityValue(left)) : null,
    worse: bothPresent && !errors.length ? Math.min(acuityValue(right), acuityValue(left)) : null,
    rightValue: right !== '' && !errors.length ? acuityValue(right) : null,
    leftValue: left !== '' && !errors.length ? acuityValue(left) : null,
  };
  if (errors.length) return invalid(errors, details);
  if (right === '' && left === '') return result('empty', ALL_ACUITY_GRADES, '左右の最良矯正視力を選択してください。', details);
  const rightCandidates = right === '' ? ACUITY_CODES : [right];
  const leftCandidates = left === '' ? ACUITY_CODES : [left];
  const possible = uniqueGrades(rightCandidates.flatMap(r => leftCandidates.map(l => classifyAcuity(r, l))));
  if (!bothPresent) {
    return result('partial', possible, `未入力の${right === '' ? '右' : '左'}眼の最良矯正視力を選択してください。${normalizationNote}`, details);
  }
  const grade = possible[0];
  let reason;
  if (grade === 1) reason = '視力の良い方の眼が0.01以下です。';
  else if (grade === 2 && details.better === 0.04) reason = '視力の良い方の眼が0.04、他方の眼が手動弁以下です。';
  else if (grade === 2) reason = '視力の良い方の眼が0.02〜0.03です。';
  else if (grade === 3 && details.better === 0.08) reason = '視力の良い方の眼が0.08、他方の眼が手動弁以下です。';
  else if (grade === 3) reason = '視力の良い方の眼が0.04〜0.07です。';
  else if (grade === 4) reason = '視力の良い方の眼が0.08〜0.1です。';
  else if (grade === 5) reason = '視力の良い方の眼が0.2、他方の眼が0.02以下です。';
  else if (grade === 6) reason = '視力の良い方の眼が0.3〜0.6、他方の眼が0.02以下です。';
  else reason = '入力された左右の矯正視力は、視力障害の1〜6級の基準には該当しません。';
  return result('complete', possible, reason + normalizationNote, details);
}

function gradeFromIndex(index) {
  if (index >= 18) return 1;
  if (index >= 11) return 2;
  if (index >= 7) return 3;
  if (index >= 4) return 4;
  if (index >= 2) return 5;
  if (index >= 1) return 6;
  return null;
}

function indexOf(grade) {
  return grade === null ? 0 : GRADE_INDEX[grade];
}

export function combineResults(acuityResult, fieldResult) {
  const acuity = acuityResult ?? evaluateAcuity();
  const field = fieldResult ?? evaluateAuto();
  const details = {
    method: 'combined', acuityGrade: acuity.status === 'complete' ? acuity.grade : null,
    fieldGrade: field.status === 'complete' ? field.grade : null,
    acuityIndex: acuity.status === 'complete' ? indexOf(acuity.grade) : null,
    fieldIndex: field.status === 'complete' ? indexOf(field.grade) : null,
    totalIndex: null,
  };
  if (acuity.status === 'invalid' || field.status === 'invalid') {
    return invalid([...(acuity.errors ?? []), ...(field.errors ?? [])], details);
  }
  const acuityCandidates = acuity.status === 'complete' ? [acuity.grade] : (acuity.possibleGrades ?? ALL_ACUITY_GRADES);
  const fieldCandidates = field.status === 'complete' ? [field.grade] : (field.possibleGrades ?? ALL_FIELD_GRADES);
  const possible = uniqueGrades(acuityCandidates.flatMap(a => fieldCandidates.map(f => gradeFromIndex(indexOf(a) + indexOf(f)))));
  if (acuity.status === 'complete' && field.status === 'complete') {
    details.totalIndex = details.acuityIndex + details.fieldIndex;
    const reason = details.totalIndex === 0
      ? '視力・視野ともに、入力された検査値は今回の身体障害者手帳の基準に該当しません。'
      : `視力の指数${details.acuityIndex}と視野の指数${details.fieldIndex}を合計した指数${details.totalIndex}による参考等級です。`;
    return result('complete', possible, reason, details);
  }
  if (acuity.status === 'empty' && field.status === 'empty') {
    return result('empty', possible, '視力・視野を入力すると、重複を考慮した参考等級を表示します。', details);
  }
  const missing = [];
  if (acuity.status !== 'complete') missing.push('視力');
  if (field.status !== 'complete') missing.push('視野');
  return result('partial', possible, `${missing.join('・')}の判定に必要な入力が不足しています。未入力を非該当として合算しません。`, details);
}

/**
 * 10-2の68個の原感度から26dB以上を数える。値の配列自体は変更しない。
 * <0 / <1 / … / <26 は原表記のまま不算入。<27以上は閾値判定不能。
 * >=26（≥26）は目視による範囲判定として算入し、正確な感度へ置換しない。
 */
export function countThreshold(values) {
  if (!Array.isArray(values) || values.length !== 68) {
    throw new RangeError('10-2の感度は、68点すべてを入力してください。');
  }
  let count = 0;
  for (const [index, original] of values.entries()) {
    let value = original;
    if (typeof value === 'string') {
      const text = value.normalize('NFKC').trim();
      if (/^(?:>=|≥)\s*26$/.test(text)) { count += 1; continue; }
      const lessThan = text.match(/^<\s*(\d+)$/);
      if (lessThan) {
        const bound = Number(lessThan[1]);
        if (bound <= 26) continue;
        throw new RangeError(`${index + 1}点目の「${text}」では26dB以上か判断できません。検査票の値を確認してください。`);
      }
      if (!/^\d+(?:\.\d+)?$/.test(text)) {
        throw new TypeError(`${index + 1}点目の感度を数値または「<0」などの原表記で入力してください。`);
      }
      value = Number(text);
    }
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new TypeError(`${index + 1}点目の感度を確認してください。空欄や負の数値は使用できません。`);
    }
    if (value >= 26) count += 1;
  }
  return count;
}
