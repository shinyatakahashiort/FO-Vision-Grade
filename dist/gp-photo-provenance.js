// Export only the inference identity and predictions actually present on each
// photograph. The current exporter version cannot identify a legacy analysis.
const finite = value => typeof value === 'number' && Number.isFinite(value);
const round = value => Number(value.toFixed(4));
const identifier = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_.:-]{0,95}$/i.test(value) ? value : null;
const count = value => Number.isSafeInteger(value) && value >= 0 && value <= 1000000 ? value : null;

function modelInfo(value) {
  const id = identifier(value?.id);
  if (!id) return null;
  return {id, kind: identifier(value.kind), training_groups: count(value.trainingGroups), training_eyes: count(value.trainingEyes),
    training_charts: count(value.trainingCharts),
    independent_validation: typeof value.independentValidation === 'boolean' ? value.independentValidation : null,
    score_is_accuracy: false};
}

function prediction(value) {
  return {value: finite(value?.value) ? round(value.value) : null,
    status: ['found', 'missing', 'ambiguous'].includes(value?.status) ? value.status : 'missing',
    candidates: (Array.isArray(value?.candidates) ? value.candidates : []).filter(p => finite(p?.value) && p.value >= 0 && p.value <= 100)
      .slice(0, 12).map(p => ({value: round(p.value), confidence: finite(p.confidence) ? Math.max(0, Math.min(1, p.confidence)) : null}))};
}

/** Copy a small, allowlisted snapshot, separate from all human corrections. */
export function snapshotGpAutomaticPrediction(analysis, expectedAngles) {
  const directions = Array.isArray(analysis?.directions) ? analysis.directions : [];
  const angles = expectedAngles ?? directions.map(direction => direction?.angle);
  return {detector_version: identifier(analysis?.detectorVersion), model_info: modelInfo(analysis?.modelInfo),
    directions: angles.slice(0, 8).map((angle, i) => ({angle_deg: finite(angle) ? round(angle) : null,
      central: prediction(directions[i]?.central), peripheral: prediction(directions[i]?.peripheral),
      scotoma_candidates: (Array.isArray(directions[i]?.scotomas) ? directions[i].scotomas : [])
        .filter(s => finite(s?.from) && finite(s.to) && s.from >= 0 && s.to > s.from && s.to <= 100)
        .map(s => ({from: round(s.from), to: round(s.to)})),
      scotoma_region_candidates: (Array.isArray(directions[i]?.scotomaRegions) ? directions[i].scotomaRegions : [])
        .filter(region => typeof region?.id === 'string' && /^dark-[1-9][0-9]*$/.test(region.id))
        .map(region => ({candidate_id: region.id, intervals: (Array.isArray(region.intervals) ? region.intervals : [])
          .filter(s => finite(s?.from) && finite(s.to) && s.from >= 0 && s.to > s.from && s.to <= 100)
          .map(s => ({from: round(s.from), to: round(s.to)}))}))}))};
}

/** A preview/ZIP becomes stale when its labels or exported predictions change. */
export function gpTrainingRevisionKey(documents) {
  return JSON.stringify(documents.map(d => ({eye: d.eye, chartId: d.chartId, groupId: d.groupId, collectionId: d.collectionId,
    points: d.points, initialPoints: d.initialPoints, rows: d.rows, colourSamples: d.colourSamples,
    scotomaDepths: d.scotomaDepths, scotomaDeductionsApplied: d.scotomaDeductionsApplied,
    traceData: d.traceData, traceAppliedRevision: d.traceAppliedRevision, traceDraftPending: d.traceDraftPending,
    confirmed: d.confirmed, aligned: d.aligned, prediction: snapshotGpAutomaticPrediction(d.analysis)})));
}
