import {gpScotomaAppliesTo, hasCompleteGpScotomaDepths} from './gp-scotoma-depth.js?v=27';
import {resolveGpTraceContours} from './gp-trace-curves.js?v=28';

// Rasterise only reviewed manual contours. Automatic colour traces are never
// passed to this module. Pixel centres and half-open polygon edges define the
// binary masks; no antialiasing or confidence threshold changes a label.
export function rasteriseGpPolygons(polygons, width, height) {
  const result = new Uint8Array(width * height);
  for (const polygon of polygons) {
    const top = Math.max(0, Math.ceil(Math.min(...polygon.map(p => p.y)) - .5));
    const bottom = Math.min(height, Math.ceil(Math.max(...polygon.map(p => p.y)) - .5));
    for (let y = top; y < bottom; y++) {
      const sy = y + .5, intersections = [];
      for (let i = 1; i < polygon.length; i++) {
        const a = polygon[i - 1], b = polygon[i];
        if ((a.y > sy) !== (b.y > sy)) intersections.push(a.x + (sy - a.y) * (b.x - a.x) / (b.y - a.y));
      }
      intersections.sort((a, b) => a - b);
      for (let i = 0; i + 1 < intersections.length; i += 2) {
        const left = Math.max(0, Math.ceil(intersections[i] - .5));
        const right = Math.min(width, Math.ceil(intersections[i + 1] - .5));
        if (right > left) result.fill(255, y * width + left, y * width + right);
      }
    }
  }
  return result;
}

export function buildGpTraceMasks(traces, width, height) {
  // The same sampled boundary is drawn and measured. The sparse editing
  // anchors must not become straight-sided segmentation targets.
  traces = resolveGpTraceContours(traces);
  const regions = traces.scotomas.regions;
  const central = rasteriseGpPolygons(traces.central.polygons, width, height);
  const peripheral = rasteriseGpPolygons(traces.peripheral.polygons, width, height);
  const assigned = regions.map(region => ({...region, appliesTo: gpScotomaAppliesTo(region)}));
  const darkCentral = rasteriseGpPolygons(assigned.filter(r => r.appliesTo === 'central' || r.appliesTo === 'both').map(r => r.points), width, height);
  const darkPeripheral = rasteriseGpPolygons(assigned.filter(r => r.appliesTo === 'peripheral' || r.appliesTo === 'both').map(r => r.points), width, height);
  const allDark = rasteriseGpPolygons(regions.map(r => r.points), width, height);
  const selectedIndex = traces.peripheral.calculationRegionIndex;
  if (traces.peripheral.polygons.length > 1 && (!Number.isInteger(selectedIndex)
      || selectedIndex < 0 || selectedIndex >= traces.peripheral.polygons.length)) {
    throw new Error('Ⅰ/4の計算対象領域を確認してください。');
  }
  const selectedPeripheral = traces.peripheral.absent ? [] : traces.peripheral.polygons.length === 1
    ? [traces.peripheral.polygons[0]]
    : Number.isInteger(selectedIndex) ? [traces.peripheral.polygons[selectedIndex]] : [];
  const calculationPeripheral = rasteriseGpPolygons(selectedPeripheral, width, height);
  const centralVisible = new Uint8Array(width * height), peripheralVisible = new Uint8Array(width * height);
  const calculationVisible = new Uint8Array(width * height);
  for (let i = 0; i < central.length; i++) {
    centralVisible[i] = central[i] && !darkCentral[i] ? 255 : 0;
    peripheralVisible[i] = peripheral[i] && !darkPeripheral[i] ? 255 : 0;
    calculationVisible[i] = calculationPeripheral[i] && !darkPeripheral[i] ? 255 : 0;
    // These two masks describe dark regions inside the respective traced field;
    // all_dark_annotations separately retains the complete annotated polygons.
    darkCentral[i] = central[i] && darkCentral[i] ? 255 : 0;
    darkPeripheral[i] = peripheral[i] && darkPeripheral[i] ? 255 : 0;
  }
  const masks = {
    central_region: central,
    peripheral_region: peripheral,
    central_visible: centralVisible,
    peripheral_visible: peripheralVisible,
    central_scotoma: darkCentral,
    peripheral_scotoma: darkPeripheral,
    all_dark_annotations: allDark,
    peripheral_calculation_region: calculationPeripheral,
    peripheral_calculation_visible: calculationVisible,
  };
  // Legacy "both" labels retain their calculation semantics but are not
  // silently promoted to a clinician-confirmed I/4-depth observation.
  if (hasCompleteGpScotomaDepths(traces.scotomas)) {
    const shallow = rasteriseGpPolygons(regions.filter(r => r.depth === 'i2-or-more').map(r => r.points), width, height);
    const deep = rasteriseGpPolygons(regions.filter(r => r.depth === 'i4-or-more').map(r => r.points), width, height);
    // A deeper area nested in a shallower area must not become two exclusive
    // training classes. Angular subtraction still unions the applicable areas.
    for (let i = 0; i < shallow.length; i++) if (deep[i]) shallow[i] = 0;
    masks.scotoma_depth_i2_only = shallow;
    masks.scotoma_depth_i4_or_more = deep;
  }
  return masks;
}

/** Excluded pixels are written as zero, but only validity=255 is a label. */
export function gpMaskRgba(mask, validity, width, height) {
  if (!(mask instanceof Uint8Array) || !(validity instanceof Uint8Array)
      || mask.length !== width * height || validity.length !== mask.length) throw new Error('学習用マスクの大きさが一致しません。');
  const data = new Uint8ClampedArray(mask.length * 4);
  for (let i = 0; i < mask.length; i++) {
    const value = validity[i] && mask[i] ? 255 : 0, offset = i * 4;
    data[offset] = value; data[offset + 1] = value; data[offset + 2] = value; data[offset + 3] = 255;
  }
  return {width, height, data};
}

export const GP_TRACE_MASK_MEANINGS = {
  central_region: 'Union of all human-confirmed I/2 contours, before scotoma subtraction',
  peripheral_region: 'Union of all human-confirmed I/4 contours, including islands excluded from grade calculation',
  central_visible: 'All traced I/2 regions minus scotomas explicitly assigned to I/2',
  peripheral_visible: 'All traced I/4 regions minus scotomas explicitly assigned to I/4; includes excluded islands',
  central_scotoma: 'Scotomas assigned to I/2, intersected with all traced I/2 regions',
  peripheral_scotoma: 'Scotomas assigned to I/4, intersected with all traced I/4 regions',
  all_dark_annotations: 'Union of all human-confirmed scotoma annotations, without clipping to either isopter',
  peripheral_calculation_region: 'Only the explicitly selected I/4 region used for angular calculation',
  peripheral_calculation_visible: 'Selected I/4 calculation region minus its assigned scotomas',
  scotoma_depth_i2_only: 'Explicitly confirmed I/2-unseen but I/4-seen scotoma regions, excluding overlaps with the deeper I/4-unseen class; not clipped to either isopter. Omitted when any scotoma depth is unspecified.',
  scotoma_depth_i4_or_more: 'Explicitly confirmed I/4-unseen scotoma regions, assigned to both stimuli; not clipped to either isopter. Omitted when any scotoma depth is unspecified.',
  validity: '255 means a usable image/label pixel; 0 means outside the exported diagram, transparent source, or privacy redaction. Ignore all targets where validity is 0.',
};
