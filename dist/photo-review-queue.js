// Keep review navigation separate from recognition. A missing reading is never
// replaced with zero, and moving between points never changes their values.
export function photoReviewQueue(parsedValues, statuses, mode = 'unresolved', candidateValues = []) {
  if (!Array.isArray(parsedValues)) return [];
  return parsedValues.flatMap((value, index) => {
    const candidates = Array.isArray(candidateValues[index]) ? candidateValues[index] : [];
    const accepted = statuses?.[index] === 'reviewed' ||
      (statuses?.[index] === 'learned' && value !== null);
    const needsReview = !accepted &&
      (value === null || ['single','unread','conflict'].includes(statuses?.[index]) ||
      [value, ...candidates].some(v => (typeof v === 'number' && v >= 20) || v === '>=26' || v === '≥26'));
    const include = mode === 'all' || (mode === 'at-least-20' || mode === 'pending'
      ? needsReview
      : mode === 'single'
      ? value !== null && statuses?.[index] === 'single'
      : value === null);
    return include ? [index] : [];
  });
}

export function nextPhotoReviewPoint(queue, current, direction = 1) {
  if (!Array.isArray(queue) || !queue.length) return null;
  if (direction < 0) {
    for (let i = queue.length - 1; i >= 0; i--) if (queue[i] < current) return queue[i];
    return null;
  }
  for (const index of queue) if (index > current) return index;
  return null;
}

// Reaching the end of a filtered list is different from completing it: skipped
// earlier points must stay visible in the remaining count and can be resumed
// explicitly by the UI. Navigation never silently wraps to the first point.
export function photoReviewProgress(queue, current) {
  const points = Array.isArray(queue) ? queue : [];
  const nextIndex = nextPhotoReviewPoint(points, current);
  const previousIndex = nextPhotoReviewPoint(points, current, -1);
  return {
    remaining: points.length,
    nextIndex,
    previousIndex,
    earlierRemaining: points.filter(index => index < current).length,
    atEnd: points.length > 0 && nextIndex === null,
    complete: points.length === 0,
  };
}
