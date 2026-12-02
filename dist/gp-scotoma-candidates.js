import {gpScotomaDepthOption} from './gp-scotoma-depth.js?v=27';

// Candidate identity is local to one inference. Re-reading an image must clear
// its decisions: an ID from another inference is not the same dark region.
const candidateId = value => typeof value === 'string' && /^dark-[1-9][0-9]*$/.test(value);
export function gpScotomaCandidateStatus(analysis, decisions = {}) {
  const raw = Array.isArray(analysis?.scotomaComponents) ? analysis.scotomaComponents : [];
  const components = raw.filter(region => candidateId(region?.id));
  const ids = new Set(components.map(region => region.id));
  const compatible = components.length === raw.length && ids.size === components.length
    && Object.keys(decisions).every(id => ids.has(id))
    && (!analysis?.directions?.some(direction => direction.scotomas?.length && !Array.isArray(direction.scotomaRegions)))
    && !analysis?.directions?.some(direction => direction.scotomaRegions?.some(region => !ids.has(region.id)));
  const unresolved = components.filter(region => decisions[region.id] !== 'excluded' && !gpScotomaDepthOption(decisions[region.id]));
  const hasIntervals = Boolean(analysis?.directions?.some(direction => direction.scotomaRegions?.some(region => region.intervals?.length)));
  return {components, unresolved, compatible, complete: compatible && components.length > 0 && unresolved.length === 0,
    hasIntervals, excluded: components.filter(region => decisions[region.id] === 'excluded').length};
}

/** Per-stimulus intervals from explicitly classified candidates only. */
export function gpSelectedScotomaIntervals(direction, decisions, kind) {
  if (!['central', 'peripheral'].includes(kind)) throw new TypeError('暗点を差し引く視標が正しくありません。');
  return (direction?.scotomaRegions || []).flatMap(region => {
    const depth = gpScotomaDepthOption(decisions?.[region.id]);
    return depth && (depth.appliesTo === kind || depth.appliesTo === 'both') ? region.intervals || [] : [];
  });
}

/** Union before subtraction; a shared boundary or overlapping region counts once. */
export function gpMergedScotomaDeduction(spans, outer) {
  if (!Number.isFinite(outer) || outer < 0) return 0;
  const clipped = spans.filter(span => Number.isFinite(span.from) && Number.isFinite(span.to) && span.to > span.from)
    .map(span => [Math.max(0, span.from), Math.min(outer, span.to)]).filter(([from, to]) => to > from).sort((a, b) => a[0] - b[0]);
  let length = 0, end = -Infinity;
  for (const [from, to] of clipped) { length += Math.max(0, to - Math.max(from, end)); end = Math.max(end, to); }
  return Number(length.toFixed(4));
}

export function applyGpScotomaCandidateDepths(analysis, decisions, rows) {
  const status = gpScotomaCandidateStatus(analysis, decisions);
  if (!status.compatible) throw new TypeError('暗点候補の対応が古いため、写真を読み取り直すか手動でトレースしてください。');
  if (!status.complete) throw new TypeError('各暗点の深さを選んでください。印刷文字などは「候補から除外」にチェックします。');
  if (!Array.isArray(rows) || rows.length !== 8 || analysis?.directions?.length !== 8) throw new TypeError('8方向の読取り結果を確認してください。');
  return rows.map((row, i) => Object.fromEntries(['central', 'peripheral'].map(kind => [kind, {...row[kind],
    deduct: gpMergedScotomaDeduction(gpSelectedScotomaIntervals(analysis.directions[i], decisions, kind), row[kind].outer)}])));
}
