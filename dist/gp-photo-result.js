// Only reviewed numeric GP measurements cross into the grading form.
// Unreadable directions must stay missing until the user supplies a value.
import {roundGpAngle} from './gp-angle-rounding.js?v=31';

export function prepareGpPhotoResult(data) {
  if (!data || !['right', 'left'].includes(data.eye)) {
    throw new TypeError('反映する眼を確認してください。');
  }
  const review = data.metadata;
  if (!review || review.eye !== data.eye || review.reviewed !== true
      || review.calibrationConfirmed !== true || review.scotomasConfirmed !== true) {
    throw new TypeError('左右・目盛りの位置・8方向の角度・暗点を確認してから反映してください。');
  }
  const result = {eye: data.eye, totals: {}};
  for (const kind of ['peripheral', 'central']) {
    const values = data[kind];
    if (!Array.isArray(values) || values.length !== 8
        || [...values].some(value => typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100)) {
      throw new TypeError(`${kind === 'central' ? 'Ⅰ／2' : 'Ⅰ／4'}の8方向すべてに、0〜100°の確認済み角度を入力してください。`);
    }
    const rawTotal = Number(values.reduce((sum, value) => sum + value, 0).toFixed(8));
    const rounded = values.map(roundGpAngle);
    const total = rounded.reduce((sum, value) => sum + value, 0);
    if (rawTotal > 720 || total > 720) throw new TypeError('8方向の総和が720°を超えています。読取り値を確認してください。');
    result[kind] = rounded;
    result.totals[kind] = total;
  }
  result.metadata = {eye: data.eye, reviewed: true, calibrationConfirmed: true, scotomasConfirmed: true};
  if (review.source === 'gp-manual-trace') {
    if (review.traceConfirmed !== true || !Number.isSafeInteger(review.traceRevision) || review.traceRevision < 0
        || !review.center10Absent || typeof review.center10Absent.central !== 'boolean' || typeof review.center10Absent.peripheral !== 'boolean') {
      throw new TypeError('トレースした輪郭・暗点・中心10°の所見を確認し、角度を計算し直してください。');
    }
    result.metadata.source = 'gp-manual-trace';
    result.metadata.traceRevision = review.traceRevision;
    result.metadata.traceConfirmed = true;
    result.metadata.center10Absent = {central: review.center10Absent.central, peripheral: review.center10Absent.peripheral};
  } else if (review.center10Absent !== undefined || review.traceConfirmed === true) {
    throw new TypeError('中心10°の所見は、確認済みトレースまたは計算欄から指定してください。');
  }
  if (review.groupId !== undefined || review.collectionId !== undefined) {
    if (!/^gp-[0-9]{6}$/.test(review.groupId || '') || !/^gpcol-[a-f0-9]{16}$/.test(review.collectionId || '')) {
      throw new TypeError('写真の匿名番号を確認してください。');
    }
    result.metadata.groupId = review.groupId;
    result.metadata.collectionId = review.collectionId;
  }
  return result;
}

// Keep this case identity even if a main-form number is subsequently edited.
// A new person's field must not combine with previous eyes or visual acuity.
export function gpPhotoGroupAfterApply(result, currentGroup = null) {
  const review = result.metadata;
  const next = review.groupId ? {groupId: review.groupId, collectionId: review.collectionId} : null;
  if (currentGroup && (!next || next.groupId !== currentGroup.groupId || next.collectionId !== currentGroup.collectionId)) {
    throw new TypeError('別の匿名番号の値が計算欄に残っています。別の人の計算を始める場合は、確認画面を閉じて「全入力をクリア」してから写真を取り込んでください。現在の入力は変更していません。');
  }
  return next || currentGroup;
}
