// A range is a counting decision, not a fabricated exact sensitivity value.
// The manual two-state control stores only <26 or >=26. Exact OCR readings and
// narrower below-threshold limits remain usable for reviewing the source.
export function parsePhotoThreshold(raw) {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const text = String(raw).normalize('NFKC').trim();
  if (/^\d{1,2}$/.test(text) && Number(text) <= 60) return Number(text);
  if (/^(?:>=|≥)\s*26$/.test(text)) return '>=26';
  const limit = /^<\s*(\d{1,2})$/.exec(text);
  if (limit && Number(limit[1]) <= 26) return Number(limit[1]) === 0 ? 0 : '<' + Number(limit[1]);
  return null;
}

export function classifyPhotoThreshold(raw) {
  const value = parsePhotoThreshold(raw);
  if (value === null) return 'unknown';
  if (value === '>=26' || (typeof value === 'number' && value >= 26)) return 'above';
  return 'below';
}

export function countPhotoThresholds(values = []) {
  return (Array.isArray(values) ? values : []).filter(value => classifyPhotoThreshold(value) === 'above').length;
}
