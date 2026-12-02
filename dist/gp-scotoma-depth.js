// Depth is a human observation about stimulus visibility. It is never inferred
// from the darkness of an ink mark or from a legacy subtraction assignment.
export const GP_SCOTOMA_DEPTH_OPTIONS = Object.freeze([
  Object.freeze({value: 'i2-or-more', label: 'Ⅰ／2以上', appliesTo: 'central',
    description: 'Ⅰ／2では見えず、Ⅰ／4では見える。赤のⅠ／2から差し引きます。'}),
  Object.freeze({value: 'i4-or-more', label: 'Ⅰ／4以上', appliesTo: 'both',
    description: 'Ⅰ／4でも見えない。赤のⅠ／2・青のⅠ／4の両方から差し引きます。'}),
]);

export function gpScotomaDepthOption(value) {
  return GP_SCOTOMA_DEPTH_OPTIONS.find(option => option.value === value) || null;
}

/** Resolve a single operational assignment without upgrading legacy evidence. */
export function gpScotomaAppliesTo(region) {
  if (region?.depth !== undefined) {
    const option = gpScotomaDepthOption(region.depth);
    if (!option) throw new TypeError('暗点の深さを「Ⅰ／2以上」「Ⅰ／4以上」から選んでください。');
    if (region.appliesTo !== undefined && region.appliesTo !== option.appliesTo) {
      throw new TypeError('暗点の深さと、差し引く視標が一致しません。深さを選び直してください。');
    }
    return option.appliesTo;
  }
  if (['central', 'peripheral', 'both'].includes(region?.appliesTo)) return region.appliesTo;
  throw new TypeError('暗点の深さ・差し引く視標（Ⅰ／2・Ⅰ／4）を選んでください。');
}

export function gpScotomaDepthLabel(region) {
  const option = gpScotomaDepthOption(region?.depth);
  if (option) return option.label;
  const legacy = {central: 'Ⅰ／2のみ', peripheral: 'Ⅰ／4のみ', both: 'Ⅰ／2・Ⅰ／4'}[region?.appliesTo];
  return legacy ? `深さ未指定（従来：${legacy}）` : '深さ未指定';
}

/** Only explicitly reviewed depth choices or explicit absence form depth labels. */
export function hasCompleteGpScotomaDepths(layer) {
  if (layer?.reviewed !== true || !Array.isArray(layer.regions)) return false;
  if (layer.absent === true) return layer.regions.length === 0;
  return layer.regions.length > 0 && layer.regions.every(region => {
    const option = gpScotomaDepthOption(region?.depth);
    return option && (region.appliesTo === undefined || region.appliesTo === option.appliesTo);
  });
}
