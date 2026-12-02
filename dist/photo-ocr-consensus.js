import {parsePhotoThreshold,classifyPhotoThreshold} from './photo-threshold.js';

// Compare OCR evidence only. Values below 26 dB do not contribute to the count.
// Preserve exact candidates, but allow independent same-side evidence to
// establish a range without inventing an exact value. Threshold-crossing
// conflicts are never resolved by confidence or a majority vote.
function parseCandidate(raw) {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const text = String(raw).normalize('NFKC').trim();
  // Only two recognized, same-line digits with an explicit leading 1 can use
  // this rule. A lone 1, an unread units glyph, and split 2 6 are not repaired.
  const teens = /^1[ \t]+([0-9])$/.exec(text);
  if (teens) return 10 + Number(teens[1]);
  return parsePhotoThreshold(text);
}

export function resolveOCRCandidates(candidates = []) {
  const groups = new Map();
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    if (!candidate || typeof candidate !== 'object') continue;
    const value = parseCandidate(candidate.raw);
    if (value === null) continue;
    const key = typeof value + ':' + value;
    if (!groups.has(key)) groups.set(key, {value, methods: new Set()});
    const method = typeof candidate.method === 'string'
      ? candidate.method.normalize('NFKC').trim() : '';
    // Unnamed readings can expose a conflict, but cannot establish independent
    // agreement. Repeated readings by the same method count only once.
    if (method) groups.get(key).methods.add(method);
  }
  const options = [...groups.values()].map(({value, methods}) => ({value, methods: [...methods]}));
  const above = options.some(({value}) => classifyPhotoThreshold(value) === 'above');
  const below = options.some(({value}) => classifyPhotoThreshold(value) === 'below');
  const crossesThreshold = above && below;
  const finish = result => result.value !== null && options.every(({value}) => typeof value === 'number' && value >= 10 && value <= 19)
    ? {...result,reason:'teens'} : result;
  if (!options.length) return {value: null, status: 'unread', options, crossesThreshold};
  if (options.length > 1) {
    const independentMethods = new Set(options.flatMap(option => option.methods));
    if (!above && independentMethods.size >= 2) {
      const below20 = options.every(({value}) => typeof value === 'number' ? value < 20 : Number(value.slice(1)) <= 20);
      return finish({value: below20 ? '<20' : '<26', status: 'below', options, crossesThreshold});
    }
    if (!below && independentMethods.size >= 2) return {value:'>=26',status:'above',options,crossesThreshold};
    return {value: null, status: 'conflict', options, crossesThreshold};
  }
  if (options[0].methods.length < 2) {
    // A single named method can prefill its candidate for the required visual
    // review. It still does not establish agreement between methods.
    const value = options[0].methods.length === 1 ? options[0].value : null;
    return finish({value, status: 'single', options, crossesThreshold});
  }
  return finish({value: options[0].value, status: 'agreement', options, crossesThreshold});
}
