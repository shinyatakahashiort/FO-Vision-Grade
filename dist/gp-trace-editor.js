import {createEmptyGpTraces, validateGpTraces, GP_TRACE_LIMITS} from './gp-trace-geometry.js?v=31';
import {GP_SCOTOMA_DEPTH_OPTIONS, gpScotomaDepthOption, gpScotomaDepthLabel} from './gp-scotoma-depth.js?v=27';

import {sampleGpTraceContour} from './gp-trace-curves.js?v=28';

const LAYERS = ['central', 'peripheral', 'scotomas'];
const NAMES = {central: '赤 Ⅰ／2', peripheral: '青 Ⅰ／4', scotomas: '暗点'};
const COLOURS = {central: '#c32949', peripheral: '#235ed2', scotomas: '#d18116'};
const MODES = {points: '点で囲む', freehand: 'なぞる', vertices: '点を調整', pan: '画像を動かす'};
const clone = value => JSON.parse(JSON.stringify(value));
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const polygons = (data, layer) => layer === 'scotomas' ? data.scotomas.regions.map(region => region.points) : data[layer].polygons;
const hasDepth = region => {const option = gpScotomaDepthOption(region?.depth); return Boolean(option && (region.appliesTo === undefined || region.appliesTo === option.appliesTo));};
const contourSmoothing = (data, layer, index) => layer === 'scotomas' ? (data.scotomas.regions[index]?.smoothing ?? 0) : (data[layer].smoothing?.[index] ?? 0);
function setContourSmoothing(data, layer, index, value) {
  if (layer === 'scotomas') data.scotomas.regions[index].smoothing = value;
  else {data[layer].smoothing ??= data[layer].polygons.map(() => 0); data[layer].smoothing[index] = value;}
}
const depthsComplete = data => data.scotomas.regions.every(hasDepth);
export const hasGpTraceWork = (data, draftPending = false) => Boolean(draftPending || data && LAYERS.some(layer => data[layer]?.absent || data[layer]?.reviewed || data[layer]?.central10Absent || polygons(data, layer).length));
let editorCount = 0;

/** Reduce pointer samples without moving the retained vertices. */
export function simplifyGpTrace(points, tolerance = .65) {
  if (points.length < 3) return points.map(p => ({...p}));
  const kept = new Set([0, points.length - 1]), stack = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop(), a = points[first], b = points[last], dx = b.x - a.x, dy = b.y - a.y, length = dx * dx + dy * dy;
    let best = -1, max = tolerance * tolerance;
    for (let i = first + 1; i < last; i++) {
      const p = points[i], t = length ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
      const d = (p.x - a.x - t * dx) ** 2 + (p.y - a.y - t * dy) ** 2;
      if (d > max) {max = d; best = i;}
    }
    if (best >= 0) {kept.add(best); stack.push([first, best], [best, last]);}
  }
  return [...kept].sort((a, b) => a - b).map(index => ({...points[index]}));
}

function initialUi() {
  return {layer: 'central', mode: 'points', editing: false, draft: [], draftLayer: null, draftMode: null,
    selected: -1, depth: '', smoothing: .65, preferredSmoothing: .65, curveStrength: .65, awaitingDepth: false, draftEditing: false, history: [], future: [], gesture: null, linesVisible: true, absencePending: null};
}
function ensure(entry) {
  if (!entry) return null;
  entry.traceData ??= createEmptyGpTraces(); entry.traceUi ??= initialUi();
  const ui = entry.traceUi;
  ui.smoothing ??= .65; ui.preferredSmoothing ??= .65; ui.curveStrength ??= .65; ui.awaitingDepth ??= false; ui.draftEditing ??= false;
  ui.depth ??= ''; ui.linesVisible ??= true; ui.absencePending ??= null;
  ui.draftMode ??= ui.draft.length ? (ui.mode === 'freehand' ? 'freehand' : 'points') : null;
  entry.traceAppliedRevision ??= null; entry.traceDraftPending = ui.draft.length > 0;
  return ui;
}
function snapshot(entry) {
  const ui = ensure(entry);
  return {data: clone(entry.traceData), draft: clone(ui.draft), draftLayer: ui.draftLayer, draftMode: ui.draftMode,
    selected: ui.selected, layer: ui.layer, depth: ui.depth, mode: ui.mode, editing: ui.editing, smoothing: ui.smoothing, preferredSmoothing: ui.preferredSmoothing, curveStrength: ui.curveStrength, awaitingDepth: ui.awaitingDepth, draftEditing: ui.draftEditing};
}

/** A guided editor in source-image coordinates. No automatic prediction is a contour. */
export function createGpTraceEditor({mount, toolbarMount, canvas, getEntry, redraw = () => {}, onModeChange, onChange, onApply, onUseAuto}) {
  let disabled = false, frame = null, lastEntry = null;
  const panelId = `gp-trace-guide-${++editorCount}`;
  mount.classList.add('gpt-guide-mount'); mount.classList.remove('gpt-editor');
  mount.innerHTML = `<section class="gpt-guide" data-gpt-panel aria-label="視野の作画ガイド">
    <div class="gpt-guide-toolbar" data-gpt-toolbar>
      <div class="gpt-layer-tabs" role="tablist" aria-label="作画する層">
        ${LAYERS.map((layer, index) => `<button type="button" class="gpp-button gpt-layer-tab gpt-tab-${layer}" id="${panelId}-${layer}" role="tab" data-gpt-layer="${layer}" aria-controls="${panelId}-body" aria-selected="${index === 0}" tabindex="${index === 0 ? 0 : -1}"><span class="gpt-tab-number" aria-hidden="true">${index + 1}</span><span class="gpt-tab-copy"><strong>${NAMES[layer]}</strong><small data-gpt-tab-status="${layer}">未作成</small></span></button>`).join('')}
      </div>
      <div class="gpt-mode-buttons" role="group" aria-label="描き方">
        ${Object.entries(MODES).map(([mode, label]) => `<button type="button" class="gpp-button gpt-mode-button" data-gpt-mode="${mode}" aria-pressed="false">${label}</button>`).join('')}
      </div>
      <div class="gpt-canvas-actions">
        <button type="button" class="gpp-button" data-gpt-undo aria-label="1つ戻す" title="1つ戻す（Ctrl／⌘＋Z）">戻す</button>
        <button type="button" class="gpp-button" data-gpt-redo aria-label="やり直す" title="やり直す（Ctrl／⌘＋Shift＋Z）">やり直す</button>
        <button type="button" class="gpp-button gpt-close-contour" data-gpt-close>輪郭を閉じる</button>
        <button type="button" class="gpp-button gpt-visibility" data-gpt-visibility aria-pressed="true" aria-label="作画線を隠す">線 ON</button>
      </div>
      <div class="gpt-curve-controls" aria-label="点のつなぎ方">
        <div class="gpt-curve-buttons" role="group" aria-label="線の形"><button type="button" class="gpp-button" data-gpt-curve="smooth" aria-pressed="true">曲線</button><button type="button" class="gpp-button" data-gpt-curve="linear" aria-pressed="false">直線</button></div>
        <label class="gpt-curve-strength">丸み<select data-gpt-roundness aria-label="カーブの丸み"><option value="0.35">弱め</option><option value="0.65" selected>標準</option><option value="1">強め</option></select></label>
      </div>
      <p class="gpt-canvas-hint" data-gpt-instruction></p>
    </div>
    <div class="gpt-guide-body" data-gpt-content role="tabpanel" id="${panelId}-body" aria-labelledby="${panelId}-central">
      <div class="gpt-guide-heading"><div><p class="gpt-current-label" data-gpt-current-label></p><h3 data-gpt-heading></h3></div><span class="gpt-progress" data-gpt-progress></span></div>
      <p class="gpt-layer-summary" data-gpt-layer-summary></p>
      <div class="gpt-dark-steps" data-gpt-dark-steps hidden aria-label="暗点の入力手順"><span data-gpt-dark-step="draw">囲む</span><span data-gpt-dark-step="depth">見え方を選ぶ</span><span data-gpt-dark-step="confirm">確定する</span></div>
      <div class="gpt-dark-decision" data-gpt-depth-wrap hidden>
        <h4 data-gpt-depth-title>この暗点は、どの視標で見えませんか？</h4>
        <p class="gpt-dark-explanation">検査結果に合う方を選びます。黒い塗りの濃さからは決めません。</p>
        <div class="gpt-depth-choices">
          ${GP_SCOTOMA_DEPTH_OPTIONS.map(option => `<button type="button" class="gpp-button gpt-depth-choice" data-gpt-depth="${option.value}" aria-pressed="false"><strong>${option.appliesTo === 'central' ? 'Ⅰ／2では見えず、Ⅰ／4では見える' : 'Ⅰ／4でも見えない'}</strong><small>${option.label} · ${option.appliesTo === 'central' ? '赤のⅠ／2から差し引く' : '赤・青の両方から差し引く'}</small></button>`).join('')}
        </div>
        <p class="gpt-dark-selection" data-gpt-depth-selection role="status"></p>
        <button type="button" class="gpp-button gpt-dark-confirm" data-gpt-dark-confirm>この暗点を確定</button>
        <button type="button" class="gpp-button gpt-dark-revise" data-gpt-dark-revise>囲みを修正する</button>
      </div>
      <p class="gpt-dark-complete" data-gpt-dark-complete hidden role="status"></p>
      <div class="gpt-region-controls">
        <label>編集する領域<select data-gpt-region aria-label="編集する作画領域"></select></label>
        <button type="button" class="gpp-button" data-gpt-add>＋ 領域を追加</button>
        <button type="button" class="gpp-button gpt-delete-region" data-gpt-delete>選択領域を削除</button>
      </div>
      <div class="gpt-main-region" data-gpt-main-region-wrap hidden><label>計算に使う中心部の領域<select data-gpt-main-region aria-label="計算に使うⅠ／4の領域"></select></label><p>周辺の島も残します。計算に使う中心部の1領域を選んでください。</p></div>
      <div class="gpt-confirm-actions">
        <button type="button" class="gpp-button gpt-next-primary" data-gpt-next>赤線を確認して青線へ</button>
        <p class="gpt-finish-status" data-gpt-finish-status hidden role="status" aria-live="polite"></p>
        <button type="button" class="gpp-button gpt-next-primary" data-gpt-apply hidden>作画を確認して角度を計算</button>
        <button type="button" class="gpp-button gpt-absent-action" data-gpt-absent></button>
      </div>
      <div class="gpt-absence-confirm" data-gpt-absence-confirm hidden role="alert"><p data-gpt-absence-message></p><div><button type="button" class="gpp-button" data-gpt-cancel-absent>領域を残す</button><button type="button" class="gpp-button gpt-confirm-removal" data-gpt-confirm-absent>描いた領域を取り消して次へ</button></div></div>
      <p class="gpt-guide-result" data-gpt-result role="status" aria-live="polite"></p>
      <details class="gpt-guide-details"><summary>細かな設定・補助</summary>
        <label class="gpt-central10" data-gpt-central10-wrap><input type="checkbox" data-gpt-central10><span>この視標で中心10°以内に視野がないことを確認しました。</span></label>
        <p data-gpt-depth-help></p>
        <p data-gpt-peripheral-note>Ⅰ／4に複数の領域がある場合、周辺の島も作画に残し、計算には選択した中心部の1領域を使います。</p>
        <p class="gpt-keyboard-help">Enter：輪郭を閉じる　Esc：画像を動かす　Ctrl／⌘＋Z：戻す</p>
        <button type="button" class="gpp-button gpt-auto-help" data-gpt-auto>作画を残して自動読取りを使う</button>
      </details>
    </div>
  </section>`;
  if (toolbarMount) {
    toolbarMount.classList.add('gpt-guide-toolbar-host');
    toolbarMount.append(mount.querySelector('[data-gpt-toolbar]')); toolbarMount.hidden = true;
  }
  const q = selector => mount.querySelector(selector) || toolbarMount?.querySelector(selector);
  const qs = selector => [...mount.querySelectorAll(selector), ...(toolbarMount?.querySelectorAll(selector) || [])];
  const entry = () => {const e = getEntry(); ensure(e); return e;};
  function notify(text, isError = false) {q('[data-gpt-result]').textContent = text; q('[data-gpt-result]').classList.toggle('gpt-error', isError);}
  function renderSoon() {if (frame !== null) return; frame = requestAnimationFrame(() => {frame = null; redraw();});}
  function saveHistory(e) {e.traceUi.history.push(snapshot(e)); if (e.traceUi.history.length > 40) e.traceUi.history.shift(); e.traceUi.future = [];}
  function changed(reason, {layer = true} = {}) {
    const e = entry(); if (!e) return;
    e.traceData.revision++; if (layer) e.traceData[e.traceUi.layer].reviewed = false;
    e.traceUi.absencePending = null; e.traceDraftPending = e.traceUi.draft.length > 0;
    e.traceAppliedRevision = null; e.traceUsing = true; onChange?.(reason); refresh(); notify(reason); renderSoon();
  }
  function mutate(fn, reason, options) {const e = entry(); if (!e || disabled) return; saveHistory(e); fn(e, e.traceUi); changed(reason, options);}
  function releasePointer(id) {if (id === undefined) return; try {if (!canvas.hasPointerCapture || canvas.hasPointerCapture(id)) canvas.releasePointerCapture?.(id);} catch {}}
  function finishGesture(e, cancelled = false) {
    const ui = e.traceUi, gesture = ui.gesture; if (!gesture) return;
    if (gesture.type === 'vertex' || gesture.type === 'draft-vertex') {
      const shape = gesture.type === 'draft-vertex' ? ui.draft : polygons(e.traceData, ui.layer)[ui.selected];
      try {if (cancelled) throw new Error('点の移動を取り消しました。'); if (gesture.type === 'draft-vertex') checkDraft(e, [...ui.draft, {...ui.draft[0]}], {outlineOnly: true}); else validateGpTraces(e.traceData, {width: e.source.width, height: e.source.height, requireReviewed: false});}
      catch (error) {if (shape) shape.splice(0, shape.length, ...gesture.before); notify(error.message || '交差する調整を元に戻しました。', !cancelled);}
    }
    releasePointer(gesture.pointerId); ui.gesture = null;
  }
  function stopEditing() {
    const e = entry(); if (e) {finishGesture(e); e.traceUi.editing = false; e.traceUi.absencePending = null;}
    onModeChange?.(false); refresh();
  }
  function draftBlock() {
    const e = entry(); if (!e?.traceDraftPending) return false;
    notify(e.traceUi.awaitingDepth ? 'この暗点の見え方を選び、「この暗点を確定」を押してください。囲みは保持しています。' : '描きかけを保持しています。先に「輪郭を閉じる」か「戻す」で整理してください。', true); return true;
  }
  function updateSelection(e) {
    const ui = e.traceUi, list = polygons(e.traceData, ui.layer);
    if (ui.selected >= list.length) ui.selected = list.length - 1;
    if (ui.selected >= 0 && !ui.draft.length) {ui.smoothing = contourSmoothing(e.traceData, ui.layer, ui.selected); if (ui.smoothing > 0) ui.curveStrength = ui.smoothing;}
    if (ui.layer === 'scotomas' && ui.selected >= 0) ui.depth = hasDepth(e.traceData.scotomas.regions[ui.selected]) ? e.traceData.scotomas.regions[ui.selected].depth : '';
  }
  function edit(mode) {
    const e = entry(); if (!e || disabled || !Object.hasOwn(MODES, mode)) return false;
    const ui = e.traceUi;
    if (ui.awaitingDepth && mode !== 'pan') {notify('囲みは閉じています。見え方を選んで確定するか、「囲みを修正する」を押してください。', true); return false;}
    if (ui.draftEditing && !['vertices', 'pan'].includes(mode)) {notify('白い点を動かして囲みを修正し、「囲みを閉じて次へ」を押してください。', true); return false;}
    if (ui.draft.length && mode !== 'pan' && mode !== ui.draftMode && !(ui.draftEditing && mode === 'vertices')) {notify('描きかけの輪郭を閉じてから、描き方を変更してください。画像の移動はできます。', true); return false;}
    if (mode !== 'pan' && !e.aligned) {ui.editing = false; onModeChange?.(false); refresh(); notify('先に中心と上下左右の30°の位置を確認してください。確認後に作画できます。', true); return false;}
    finishGesture(e); ui.absencePending = null; ui.mode = mode; ui.editing = mode !== 'pan';
    if (ui.editing) ui.linesVisible = true;
    onModeChange?.(ui.editing); mount.hidden = false; if (toolbarMount) toolbarMount.hidden = false;
    refresh(); redraw(); if (ui.editing) canvas.focus({preventScroll: true}); return true;
  }
  function selectLayer(layer, {start = true} = {}) {
    const e = entry(); if (!e || disabled || !LAYERS.includes(layer) || draftBlock()) return false;
    finishGesture(e); const ui = e.traceUi; ui.layer = layer; ui.selected = polygons(e.traceData, layer).length ? 0 : -1;
    ui.depth = ''; ui.absencePending = null; if (ui.selected < 0) ui.smoothing = ui.preferredSmoothing; updateSelection(e);
    if (start) edit('points'); else {refresh(); redraw();}
    return true;
  }
  function readyMessage(e, layer = e.traceUi.layer) {
    const data = e.traceData, list = polygons(data, layer);
    if (e.traceDraftPending && e.traceUi.draftLayer === layer) return e.traceUi.awaitingDepth ? 'この暗点の見え方を選び、暗点を確定してください。' : '描きかけの輪郭を閉じてください。';
    if (e.traceUi.gesture && e.traceUi.layer === layer) return '点の移動を終えてから確認してください。';
    if (data[layer].absent && list.length) return '作画した領域と「なし」の状態を確認してください。';
    if (!list.length && !data[layer].absent) return layer === 'scotomas' ? '暗点を囲むか、「暗点なし」を選んでください。' : '輪郭を囲むか、視野がないことを明示してください。';
    if (layer === 'peripheral' && !data.peripheral.absent && (!Number.isInteger(data.peripheral.calculationRegionIndex) || data.peripheral.calculationRegionIndex < 0 || data.peripheral.calculationRegionIndex >= list.length)) return 'Ⅰ／4の計算に使う中心部の領域を選んでください。';
    if (layer === 'scotomas' && !depthsComplete(data)) return 'すべての暗点の深さを選んでください。';
    return '';
  }
  function confirmed(e, layer) {return e.traceData[layer].reviewed === true && !readyMessage(e, layer);}
  function finishState(e) {
    const ui = e.traceUi, dark = e.traceData.scotomas;
    if (!e.aligned) return {action: 'alignment', label: '30°の位置を確認してください', message: '先に中心と上下左右の30°の位置を確認してください。作画は保持しています。'};
    if (disabled) return {action: 'busy', label: '処理が終わるまでお待ちください', message: '処理中です。作画と見え方の選択は保持しています。'};
    if (ui.gesture) return {action: 'wait', label: '点の操作を終えてください', message: '指やマウスを離して点の操作を終えてから進んでください。'};
    if (ui.draft.length) {
      if (ui.awaitingDepth) return gpScotomaDepthOption(ui.depth)
        ? {action: 'confirm', label: '暗点の確定へ', message: '見え方は選択済みです。「この暗点を確定」を押すと、この囲みを暗点として保存します。'}
        : {action: 'depth', label: '暗点の見え方を選ぶ', message: '囲みは閉じています。どの視標で見えないかを選び、「この暗点を確定」を押してください。'};
      if (ui.draft.length >= 3) return {action: 'close', label: '囲みを閉じて次へ', message: '描いた暗点はまだ下書きです。このボタンで囲みを閉じて、見え方の選択へ進めます。'};
      return {action: 'draw', label: '暗点の囲みを続ける', message: '暗点の輪郭には離れた3点以上が必要です。写真へ戻り、残りの点を置いてください。'};
    }
    const missingDepth = dark.regions.findIndex(region => !hasDepth(region));
    if (missingDepth >= 0) return {action: 'legacy-depth', index: missingDepth, label: `暗点${missingDepth + 1}の見え方を確認`, message: `暗点${missingDepth + 1}の見え方が未確認です。深さを推測せず、検査結果に合う選択肢を確認してください。`};
    if (!dark.regions.length && !dark.absent) return {action: 'draw', label: '暗点を囲む', message: '暗点がある場合は写真上で囲んでください。ない場合は、下の「暗点なしとして角度を計算」を選びます。'};
    const issue = readyMessage(e, 'scotomas');
    if (issue) return {action: 'check', label: '暗点の状態を確認', message: issue};
    const pending = ['central', 'peripheral'].find(layer => !confirmed(e, layer));
    if (pending) return {action: 'prerequisite', layer: pending, label: `${NAMES[pending]}の確認へ`, message: `${NAMES[pending]}が未確認です。確定した暗点を保持して、その層の作画・「なし」・計算対象を確認する画面へ進みます。`};
    return {action: 'calculate', label: '暗点の入力を終えて角度を計算', message: '赤線・青線は確認済みです。暗点の入力を終えて、確認した輪郭から8方向の角度を計算できます。'};
  }
  function finishInput() {
    const e = entry(); if (!e || disabled || !e.aligned || e.traceUi.layer !== 'scotomas') return;
    const state = finishState(e);
    if (state.action === 'close') {closeContour(); return;}
    if (['depth', 'confirm', 'legacy-depth'].includes(state.action)) {
      if (state.action === 'legacy-depth') {stopEditing(); e.traceUi.selected = state.index; updateSelection(e); refresh(); redraw();}
      notify(state.message); q('[data-gpt-depth-wrap]').scrollIntoView?.({block: 'start', behavior: 'instant'});
      (state.action === 'confirm' ? q('[data-gpt-dark-confirm]') : qs('[data-gpt-depth]')[0]).focus({preventScroll: true}); return;
    }
    if (state.action === 'draw') {edit(e.traceUi.draftEditing ? 'vertices' : (e.traceUi.draftMode || 'points')); notify(state.message); scrollToToolbar(); return;}
    if (['wait', 'check', 'alignment', 'busy'].includes(state.action)) {notify(state.message, true); return;}
    // Ending dark input confirms that layer, then the existing guide directs
    // the user to each missing prerequisite without confirming it implicitly.
    confirmNext();
    if (state.action === 'prerequisite' && e.traceUi.layer === state.layer) {
      if (state.layer === 'peripheral' && e.traceData.peripheral.polygons.length > 1 && !Number.isInteger(e.traceData.peripheral.calculationRegionIndex)) {
        q('[data-gpt-main-region-wrap]').scrollIntoView?.({block: 'start', behavior: 'instant'}); q('[data-gpt-main-region]').focus({preventScroll: true});
      } else if (!readyMessage(e)) {
        q('[data-gpt-content]').scrollIntoView?.({block: 'start', behavior: 'instant'}); q('[data-gpt-next]').focus({preventScroll: true});
      }
    }
  }
  function checkCurrent(e) {
    if (!e.aligned) throw new Error('先に中心と上下左右の30°の位置を確認してください。');
    const message = readyMessage(e); if (message) throw new Error(message);
    validateGpTraces(e.traceData, {width: e.source.width, height: e.source.height, requireReviewed: false});
  }
  function markCurrentConfirmed() {
    const e = entry(); if (!e || disabled) return false;
    try {checkCurrent(e);} catch (error) {notify(error.message, true); return false;}
    mutate((doc, ui) => {doc.traceData[ui.layer].reviewed = true;}, `${NAMES[e.traceUi.layer]}の作画を確認しました。`, {layer: false});
    return true;
  }
  function applyAll({alreadyConfirmed = false} = {}) {
    const e = entry(); if (!e || disabled || !e.aligned || e.traceDraftPending) return false;
    const pending = ['central', 'peripheral'].find(layer => !confirmed(e, layer));
    if (pending) {notify(`先に${NAMES[pending]}を確認してください。未確認の層は0として計算しません。`, true); return false;}
    if (!alreadyConfirmed && !markCurrentConfirmed()) return false;
    if (!LAYERS.every(layer => confirmed(e, layer))) {notify('すべての層の作画、または明示した「なし」を確認してください。', true); return false;}
    try {
      validateGpTraces(e.traceData, {width: e.source.width, height: e.source.height, requireReviewed: true});
      onApply?.(e.traceData); stopEditing(); refresh(); return true;
    } catch (error) {notify(error.message || '作画と30°の位置を確認してください。', true); return false;}
  }
  function scrollToToolbar() {(toolbarMount || q('[data-gpt-toolbar]')).scrollIntoView?.({block: 'start', behavior: 'instant'});}
  function advanceConfirmed() {
    const e = entry(); if (!e) return;
    const index = LAYERS.indexOf(e.traceUi.layer);
    if (index < 2) {selectLayer(LAYERS[index + 1]); notify(`${NAMES[LAYERS[index]]}を確認しました。次は${NAMES[LAYERS[index + 1]]}を作画してください。`); scrollToToolbar();}
    else if (!applyAll({alreadyConfirmed: true})) {
      const pending = LAYERS.find(layer => !confirmed(e, layer));
      if (pending && pending !== e.traceUi.layer) {selectLayer(pending); notify(`暗点の確認を保存しました。続けて${NAMES[pending]}を確認してください。`); scrollToToolbar();}
    }
  }
  function confirmNext() {if (markCurrentConfirmed()) advanceConfirmed();}
  function setAbsent() {
    const e = entry(); if (!e || disabled || !e.aligned || draftBlock()) return;
    mutate((doc, ui) => {
      const layer = doc.traceData[ui.layer];
      if (ui.layer === 'scotomas') layer.regions = []; else {layer.polygons = []; if (layer.smoothing) layer.smoothing = []; layer.central10Absent = true;}
      layer.absent = true; layer.reviewed = true;
      if (ui.layer === 'peripheral') layer.calculationRegionIndex = null;
      ui.selected = -1; ui.depth = ''; ui.absencePending = null;
    }, `${NAMES[e.traceUi.layer]}がないことを明示しました。`, {layer: false});
    advanceConfirmed();
  }
  function checkDraft(e, points, {outlineOnly = false, smoothing = e.traceUi.smoothing} = {}) {
    const data = clone(e.traceData), layer = e.traceUi.layer; data[layer].reviewed = false; data[layer].absent = false;
    if (layer === 'scotomas') {
      const option = gpScotomaDepthOption(e.traceUi.depth) || (outlineOnly ? GP_SCOTOMA_DEPTH_OPTIONS[0] : null);
      if (!option) throw new TypeError('この暗点の深さを「Ⅰ／2以上」「Ⅰ／4以上」から選んでください。');
      data.scotomas.regions.push({points, depth: option.value, appliesTo: option.appliesTo, smoothing});
    } else {data[layer].smoothing ??= data[layer].polygons.map(() => 0); data[layer].polygons.push(points); data[layer].smoothing.push(smoothing);}
    if (layer === 'peripheral') data.peripheral.calculationRegionIndex = data.peripheral.polygons.length === 1 ? 0 : null;
    validateGpTraces(data, {width: e.source.width, height: e.source.height, requireReviewed: false}); return data;
  }
  function closeContour({confirmDark = false} = {}) {
    const e = entry(); if (!e || disabled || !e.aligned) return;
    const ui = e.traceUi; if (ui.draft.length < 3) {notify('離れた3点以上で輪郭を囲んでください。', true); return;}
    let open = ui.draft.map(p => ({...p})); if (distance(open[0], open.at(-1)) < .1) open.pop();
    if (open.length < 3) {notify('離れた3点以上で輪郭を囲んでください。', true); return;}
    if (ui.draftMode === 'freehand' && !ui.awaitingDepth && !ui.draftEditing) open = simplifyGpTrace(open, .65);
    if (open.length + 1 > GP_TRACE_LIMITS.maxPolygonPoints) {notify('点が多すぎます。「戻す」で整理するか、点で囲む方法で描き直してください。', true); return;}
    let next;
    try {next = checkDraft(e, [...open, {...open[0]}], {outlineOnly: ui.layer === 'scotomas' && !confirmDark});} catch (error) {notify(error.message || '輪郭を確認してください。', true); return;}
    finishGesture(e);
    if (ui.layer === 'scotomas' && !confirmDark) {
      if (!ui.awaitingDepth) mutate((_doc, state) => {state.draft = open; state.awaitingDepth = true; state.draftEditing = false; state.editing = false;}, '囲みを閉じました。次に、この暗点の見え方を選んで確定してください。');
      onModeChange?.(false); refresh(); redraw(); q('[data-gpt-depth-wrap]').scrollIntoView?.({block: 'start', behavior: 'instant'}); return;
    }
    const dark = ui.layer === 'scotomas', number = e.traceData.scotomas.regions.length + 1;
    mutate((doc, state) => {doc.traceData = next; state.draft = []; state.draftLayer = null; state.draftMode = null; state.awaitingDepth = false; state.draftEditing = false; state.gesture = null; state.selected = polygons(doc.traceData, state.layer).length - 1; state.editing = false;}, dark ? `暗点${number}を確定しました。ほかにもある場合は「次の暗点を追加」、すべて終わったら、下の案内に沿って次へ進んでください。` : '輪郭を閉じました。写真と照合して、下の大きな確認ボタンで次へ進んでください。');
    onModeChange?.(false); refresh(); redraw();
    if (dark) q('[data-gpt-dark-complete]').scrollIntoView?.({block: 'start', behavior: 'instant'});
    else if (ui.layer === 'peripheral' && e.traceData.peripheral.polygons.length > 1 && !Number.isInteger(e.traceData.peripheral.calculationRegionIndex)) {
      notify('青線を閉じました。計算に使う中心部の1領域を選び、確認してください。');
      q('[data-gpt-main-region-wrap]').scrollIntoView?.({block: 'start', behavior: 'instant'}); q('[data-gpt-main-region]').focus({preventScroll: true});
    } else {
      q('[data-gpt-next]').scrollIntoView?.({block: 'center', behavior: 'instant'}); q('[data-gpt-next]').focus({preventScroll: true});
    }
  }
  function changeSmoothing(value) {
    const e = entry(); if (!e || disabled || !e.aligned || !Number.isFinite(value) || value < 0 || value > 1) return;
    finishGesture(e); const ui = e.traceUi; if (ui.smoothing === value) return;
    let next = null;
    try {
      if (ui.selected >= 0 && !ui.draft.length) {next = clone(e.traceData); next[ui.layer].reviewed = false; setContourSmoothing(next, ui.layer, ui.selected, value); validateGpTraces(next, {width: e.source.width, height: e.source.height, requireReviewed: false});}
      else if (ui.awaitingDepth) checkDraft(e, [...ui.draft, {...ui.draft[0]}], {outlineOnly: true, smoothing: value});
    } catch (error) {notify(error.message || 'カーブを調整できません。丸みを弱めてください。', true); refresh(); return;}
    mutate((doc, state) => {if (next) doc.traceData = next; state.smoothing = value; state.preferredSmoothing = value; if (value > 0) state.curveStrength = value;}, value ? '点を通るカーブに変更しました。写真の輪郭に合っているか確認してください。' : '点の間を直線でつなぎました。');
  }
  function undo(redo = false) {
    const e = entry(); if (!e || disabled) return;
    finishGesture(e); const ui = e.traceUi, from = redo ? ui.future : ui.history, to = redo ? ui.history : ui.future;
    if (!from.length) return;
    to.push(snapshot(e)); const saved = from.pop(), revision = e.traceData.revision + 1;
    e.traceData = clone(saved.data); e.traceData.revision = revision;
    Object.assign(ui, {draft: clone(saved.draft), draftLayer: saved.draftLayer, draftMode: saved.draftMode ?? (saved.draft.length ? 'points' : null), selected: saved.selected, layer: saved.layer, depth: saved.depth || '', mode: saved.mode || 'points', smoothing: saved.smoothing ?? .65, preferredSmoothing: saved.preferredSmoothing ?? .65, curveStrength: saved.curveStrength ?? .65, awaitingDepth: saved.awaitingDepth === true, draftEditing: saved.draftEditing === true, gesture: null, absencePending: null, linesVisible: true});
    e.traceDraftPending = ui.draft.length > 0; e.traceAppliedRevision = null; e.traceUsing = true;
    ui.editing = Boolean((saved.editing ?? (ui.editing || ui.draft.length)) && e.aligned && ui.mode !== 'pan' && !ui.awaitingDepth); onModeChange?.(ui.editing);
    onChange?.(redo ? '作画をやり直しました' : '作画を1つ戻しました'); refresh(); redraw(); notify('編集内容が変わりました。各層を確認して、角度を計算し直してください。');
  }
  function refresh() {
    const e = entry(); if (!e) {for (const control of qs('button,input,select')) control.disabled = true; return;}
    const ui = e.traceUi, data = e.traceData;
    if (ui.editing && !e.aligned) {finishGesture(e, true); ui.editing = false; onModeChange?.(false);}
    if (lastEntry !== e) {lastEntry = e; ui.absencePending = null; notify(e.traceDraftPending ? '描きかけを保持しています。続けて輪郭を閉じてください。' : '赤線、青線、暗点の順に、写真と照合しながら進めます。');}
    updateSelection(e);
    const locked = disabled || !e.aligned, list = polygons(data, ui.layer), currentReady = !readyMessage(e);
    for (const button of qs('[data-gpt-layer]')) {
      const selected = button.dataset.gptLayer === ui.layer; button.disabled = disabled;
      button.setAttribute('aria-selected', String(selected)); button.setAttribute('aria-pressed', String(selected)); button.tabIndex = selected ? 0 : -1;
    }
    for (const status of qs('[data-gpt-tab-status]')) {
      const layer = status.dataset.gptTabStatus, count = polygons(data, layer).length;
      status.textContent = confirmed(e, layer) ? (data[layer].absent ? 'なし・確認済み' : '確認済み') : layer === 'scotomas' && count && !depthsComplete(data) ? '深さを選択' : ui.draftLayer === layer && ui.draft.length ? '描きかけ' : count ? '確認待ち' : data[layer].absent ? 'なし・確認待ち' : '未作成';
      status.classList.toggle('is-confirmed', confirmed(e, layer));
    }
    for (const button of qs('[data-gpt-mode]')) {button.disabled = disabled || (!e.aligned && button.dataset.gptMode !== 'pan'); button.setAttribute('aria-pressed', String(button.dataset.gptMode === ui.mode && (ui.editing || ui.mode === 'pan')));}
    q('[data-gpt-close]').disabled = locked || ui.draft.length < 3; q('[data-gpt-close]').textContent = ui.layer === 'scotomas' ? (ui.awaitingDepth ? '見え方を選ぶ' : '囲みを閉じて次へ') : '輪郭を閉じる';
    for (const button of qs('[data-gpt-curve]')) {button.disabled = locked; button.setAttribute('aria-pressed', String(button.dataset.gptCurve === (ui.smoothing > 0 ? 'smooth' : 'linear')));}
    q('[data-gpt-roundness]').value = String(ui.smoothing > 0 ? ui.smoothing : ui.curveStrength); q('[data-gpt-roundness]').disabled = locked || ui.smoothing === 0;
    q('[data-gpt-undo]').disabled = disabled || !ui.history.length; q('[data-gpt-redo]').disabled = disabled || !ui.future.length;
    const visibility = q('[data-gpt-visibility]'); visibility.disabled = disabled; visibility.textContent = ui.linesVisible ? '線 ON' : '線 OFF'; visibility.setAttribute('aria-pressed', String(ui.linesVisible)); visibility.setAttribute('aria-label', ui.linesVisible ? '作画線を隠して原図を見る' : '作画線を表示する');
    const instruction = ui.awaitingDepth ? '囲みは閉じています。写真の下で見え方を選び、暗点を確定してください。' : !e.aligned ? '30°の位置の確認後に作画できます。' : !ui.linesVisible ? '原図を表示中。描き方を押すと再開。' : ui.mode === 'pan' ? '移動後は描き方を押して再開。' : ui.mode === 'vertices' ? '白い点を動かして境界に合わせます。' : ui.mode === 'freehand' ? `境界をなぞり「${ui.layer === 'scotomas' ? '囲みを閉じて次へ' : '輪郭を閉じる'}」。` : `境界を順に押し「${ui.layer === 'scotomas' ? '囲みを閉じて次へ' : '輪郭を閉じる'}」（Enter）。`;
    q('[data-gpt-instruction]').textContent = `${NAMES[ui.layer]} · ${MODES[ui.mode]}：${instruction}${ui.draft.length && !ui.awaitingDepth ? ` ${ui.draft.length}点・描きかけ。` : ''}`;
    q('[data-gpt-depth-wrap]').hidden = ui.layer !== 'scotomas' || (!ui.awaitingDepth && ui.selected < 0);
    q('[data-gpt-dark-steps]').hidden = ui.layer !== 'scotomas';
    q('[data-gpt-dark-complete]').hidden = ui.layer !== 'scotomas' || ui.draft.length > 0 || ui.selected < 0 || !hasDepth(data.scotomas.regions[ui.selected]);
    q('[data-gpt-dark-complete]').textContent = ui.layer === 'scotomas' && ui.selected >= 0 ? `暗点${ui.selected + 1}は確定済みです。次の暗点を追加するか、入力を終えて角度を計算してください。` : '';
    for (const step of qs('[data-gpt-dark-step]')) {const active = ui.awaitingDepth ? (ui.depth ? 'confirm' : 'depth') : ui.selected >= 0 ? 'confirm' : 'draw'; step.classList.toggle('is-current', step.dataset.gptDarkStep === active);}
    q('[data-gpt-depth-title]').textContent = ui.awaitingDepth ? `暗点${list.length + 1}は、どの視標で見えませんか？` : `暗点${ui.selected + 1}の見え方`;
    q('[data-gpt-depth-selection]').textContent = ui.depth ? (ui.awaitingDepth ? '見え方を選びました。下のボタンで、この暗点を確定してください。' : 'この暗点は確定済みです。見え方を変更した場合は、最後に角度を計算し直してください。') : 'どちらかを選んでください。判断がつかない場合は、未確定のまま検査結果を確認できます。';
    q('[data-gpt-dark-confirm]').hidden = !ui.awaitingDepth; q('[data-gpt-dark-confirm]').disabled = locked || !ui.awaitingDepth || !gpScotomaDepthOption(ui.depth);
    q('[data-gpt-dark-revise]').hidden = !ui.awaitingDepth; q('[data-gpt-dark-revise]').disabled = locked;
    for (const button of qs('[data-gpt-depth]')) {button.disabled = locked || (!ui.awaitingDepth && ui.selected < 0); button.setAttribute('aria-pressed', String(button.dataset.gptDepth === ui.depth));}
    const depthOption = gpScotomaDepthOption(ui.depth), selectedDark = ui.layer === 'scotomas' && ui.selected >= 0 ? data.scotomas.regions[ui.selected] : null;
    q('[data-gpt-depth-help]').hidden = ui.layer !== 'scotomas';
    q('[data-gpt-depth-help]').textContent = depthOption ? `${depthOption.description} この暗点にだけ適用します。` : selectedDark ? `${gpScotomaDepthLabel(selectedDark)}。従来の差引き先を保持しています。深さを選び直して確認してください。` : '暗点ごとに選びます。Ⅰ／2以上：Ⅰ／2では見えず、Ⅰ／4では見える。Ⅰ／4以上：Ⅰ／4でも見えない。';
    q('[data-gpt-content]').setAttribute('aria-labelledby', `${panelId}-${ui.layer}`);
    q('[data-gpt-current-label]').textContent = `作画 ${LAYERS.indexOf(ui.layer) + 1} / 3 · ${NAMES[ui.layer]}`;
    q('[data-gpt-heading]').textContent = ui.layer === 'central' ? '赤線を囲んで確認' : ui.layer === 'peripheral' ? '青線を囲んで確認' : '暗点を1つずつ確定する';
    q('[data-gpt-progress]').textContent = `${LAYERS.filter(layer => confirmed(e, layer)).length} / 3 確認済み`;
    q('[data-gpt-layer-summary]').textContent = ui.layer === 'scotomas' && !data.scotomas.absent ? `${data.scotomas.regions.filter(hasDepth).length}個の暗点を確定しました。${ui.awaitingDepth ? '今囲んだ暗点は、まだ確定していません。下の見え方を選んでください。' : '1つずつ囲んで見え方を選びます。すべて確定したら角度を計算します。'}` : `${data[ui.layer].absent ? 'この層は「なし」と明示しています。' : list.length ? `${list.length}領域を作画しました。追加する場合は「領域を追加」を選びます。` : '写真の輪郭を囲んでください。該当する視野や暗点がない場合は「なし」を明示します。'}${ui.layer !== 'scotomas' && data[ui.layer].central10Absent ? ' 中心10°以内に視野なしの所見を保持しています。' : ''}`;
    const region = q('[data-gpt-region]'); region.replaceChildren(); const blank = document.createElement('option'); blank.value = '-1'; blank.textContent = '新しい領域'; region.append(blank);
    list.forEach((_, index) => {const option = document.createElement('option'); option.value = String(index); option.textContent = `${ui.layer === 'scotomas' ? '暗点' : '領域'} ${index + 1}${ui.layer === 'scotomas' ? `・${gpScotomaDepthLabel(data.scotomas.regions[index])}` : ''}`; region.append(option);});
    region.value = String(ui.selected); region.disabled = locked || ui.draft.length > 0 || !list.length;
    q('[data-gpt-add]').textContent = ui.layer === 'scotomas' ? (list.length ? '次の暗点を追加' : '暗点を追加') : '＋ 領域を追加'; q('[data-gpt-add]').disabled = locked || ui.draft.length > 0; q('[data-gpt-delete]').disabled = locked || ui.selected < 0 || ui.draft.length > 0;
    q('[data-gpt-main-region-wrap]').hidden = ui.layer !== 'peripheral' || data.peripheral.polygons.length < 2;
    const main = q('[data-gpt-main-region]'); main.replaceChildren(); const choose = document.createElement('option'); choose.value = ''; choose.textContent = '中心部の領域を選ぶ'; main.append(choose);
    data.peripheral.polygons.forEach((_, index) => {const option = document.createElement('option'); option.value = String(index); option.textContent = `領域 ${index + 1}`; main.append(option);});
    main.value = Number.isInteger(data.peripheral.calculationRegionIndex) ? String(data.peripheral.calculationRegionIndex) : ''; main.disabled = locked || ui.draft.length > 0 || data.peripheral.absent;
    q('[data-gpt-peripheral-note]').hidden = ui.layer !== 'peripheral'; q('[data-gpt-central10-wrap]').hidden = ui.layer === 'scotomas';
    q('[data-gpt-central10]').checked = ui.layer !== 'scotomas' && Boolean(data[ui.layer].central10Absent); q('[data-gpt-central10]').disabled = locked || ui.layer === 'scotomas' || ui.draft.length > 0 || data[ui.layer].absent;
    const next = q('[data-gpt-next]'); next.hidden = ui.layer === 'scotomas'; next.textContent = ui.layer === 'central' ? '赤線を確認して青線へ' : '青線を確認して暗点へ'; next.disabled = locked || !currentReady;
    const finish = finishState(e), apply = q('[data-gpt-apply]'); apply.textContent = finish.label; apply.hidden = ui.layer !== 'scotomas'; apply.disabled = locked || ui.layer !== 'scotomas';
    q('[data-gpt-finish-status]').hidden = ui.layer !== 'scotomas'; q('[data-gpt-finish-status]').textContent = finish.message;
    if (ui.layer === 'scotomas' && ui.selected >= 0 && !ui.draft.length && hasDepth(data.scotomas.regions[ui.selected])) q('[data-gpt-dark-complete]').textContent = `暗点${ui.selected + 1}は確定済みです。${finish.action === 'prerequisite' ? `${NAMES[finish.layer]}の確認が残っています。下のボタンで確認へ進めます。` : '次の暗点を追加するか、下の案内に沿って入力を終えてください。'}`;
    q('[data-gpt-absent]').textContent = ui.layer === 'central' ? '赤の視野なしとして青線へ' : ui.layer === 'peripheral' ? '青の視野なしとして暗点へ' : '暗点なしとして角度を計算';
    q('[data-gpt-absent]').disabled = locked || ui.draft.length > 0 || Boolean(ui.gesture);
    q('[data-gpt-absence-confirm]').hidden = ui.absencePending !== ui.layer;
    q('[data-gpt-absence-message]').textContent = `${NAMES[ui.layer]}の${list.length}領域を取り消して「なし」にします。よろしいですか？「戻す」で復元できます。`;
    q('[data-gpt-confirm-absent]').disabled = locked || ui.absencePending !== ui.layer || ui.draft.length > 0;
    q('[data-gpt-cancel-absent]').disabled = disabled; q('[data-gpt-auto]').disabled = disabled || ui.draft.length > 0;
    if (e.traceAppliedRevision === data.revision && e.traceUsing) notify('作画から角度を計算しました。8方向の数値を確認して反映できます。');
  }

  for (const button of qs('[data-gpt-layer]')) {
    button.addEventListener('click', () => selectLayer(button.dataset.gptLayer));
    button.addEventListener('keydown', event => {
      const index = LAYERS.indexOf(button.dataset.gptLayer), next = event.key === 'ArrowRight' ? (index + 1) % 3 : event.key === 'ArrowLeft' ? (index + 2) % 3 : event.key === 'Home' ? 0 : event.key === 'End' ? 2 : -1;
      if (next < 0) return; event.preventDefault(); if (selectLayer(LAYERS[next])) qs('[data-gpt-layer]')[next].focus();
    });
  }
  for (const button of qs('[data-gpt-mode]')) button.addEventListener('click', () => edit(button.dataset.gptMode));
  for (const button of qs('[data-gpt-curve]')) button.addEventListener('click', () => changeSmoothing(button.dataset.gptCurve === 'linear' ? 0 : (entry()?.traceUi.curveStrength || .65)));
  q('[data-gpt-roundness]').addEventListener('change', event => changeSmoothing(Number(event.target.value)));
  q('[data-gpt-dark-confirm]').addEventListener('click', () => {const e = entry(); if (e?.traceUi.awaitingDepth && gpScotomaDepthOption(e.traceUi.depth)) closeContour({confirmDark: true});});
  q('[data-gpt-dark-revise]').addEventListener('click', () => {const e = entry(); if (!e || disabled || !e.aligned || !e.traceUi.awaitingDepth) return; mutate((_doc, ui) => {ui.awaitingDepth = false; ui.draftEditing = true;}, '白い点を動かして囲みを修正し、「囲みを閉じて次へ」を押してください。'); if (edit('vertices')) scrollToToolbar();});
  q('[data-gpt-close]').addEventListener('click', () => closeContour()); q('[data-gpt-undo]').addEventListener('click', () => undo()); q('[data-gpt-redo]').addEventListener('click', () => undo(true));
  q('[data-gpt-visibility]').addEventListener('click', () => {const e = entry(); if (!e || disabled) return; e.traceUi.linesVisible = !e.traceUi.linesVisible; if (!e.traceUi.linesVisible) {stopEditing(); e.traceUi.mode = 'pan';} refresh(); redraw();});
  q('[data-gpt-region]').addEventListener('change', event => {const e = entry(); if (!e || disabled || draftBlock()) return; finishGesture(e); e.traceUi.selected = Number(event.target.value); e.traceUi.depth = ''; e.traceUi.absencePending = null; refresh(); redraw();});
  q('[data-gpt-add]').addEventListener('click', () => {const e = entry(); if (!e || disabled || draftBlock()) return; e.traceUi.selected = -1; e.traceUi.depth = ''; e.traceUi.smoothing = e.traceUi.preferredSmoothing; if (edit(e.traceUi.mode === 'freehand' ? 'freehand' : 'points')) scrollToToolbar();});
  q('[data-gpt-delete]').addEventListener('click', () => {const e = entry(); if (!e || disabled || !e.aligned || draftBlock() || e.traceUi.selected < 0) return; mutate((doc, ui) => {if (ui.layer === 'scotomas') doc.traceData.scotomas.regions.splice(ui.selected, 1); else {doc.traceData[ui.layer].polygons.splice(ui.selected, 1); doc.traceData[ui.layer].smoothing?.splice(ui.selected, 1);} doc.traceData[ui.layer].absent = false; if (ui.layer === 'peripheral') doc.traceData.peripheral.calculationRegionIndex = doc.traceData.peripheral.polygons.length === 1 ? 0 : null; ui.selected = -1; ui.depth = ''; ui.smoothing = ui.preferredSmoothing;}, '選択した領域を削除しました。「戻す」で復元できます。');});
  for (const button of qs('[data-gpt-depth]')) button.addEventListener('click', () => {const e = entry(), option = gpScotomaDepthOption(button.dataset.gptDepth); if (!e || disabled || !e.aligned || e.traceUi.layer !== 'scotomas' || !option || (!e.traceUi.awaitingDepth && e.traceUi.selected < 0) || e.traceUi.depth === option.value) return; mutate((doc, ui) => {ui.depth = option.value; if (ui.selected >= 0) {const region = doc.traceData.scotomas.regions[ui.selected]; region.depth = option.value; region.appliesTo = option.appliesTo;}}, e.traceUi.awaitingDepth ? '見え方を選びました。「この暗点を確定」を押してください。' : 'この暗点の見え方を変更しました。角度を計算し直してください。');});
  q('[data-gpt-main-region]').addEventListener('change', event => {const e = entry(); if (!e || disabled || !e.aligned || draftBlock()) return; mutate((doc, ui) => {doc.traceData.peripheral.calculationRegionIndex = event.target.value === '' ? null : Number(event.target.value); ui.selected = doc.traceData.peripheral.calculationRegionIndex ?? -1;}, '計算に使うⅠ／4の領域を変更しました。');});
  q('[data-gpt-central10]').addEventListener('change', event => {const e = entry(); if (!e || disabled || !e.aligned || draftBlock() || e.traceUi.layer === 'scotomas' || e.traceData[e.traceUi.layer].absent) return; mutate((doc, ui) => {doc.traceData[ui.layer].central10Absent = event.target.checked;}, '中心10°以内の所見を変更しました。');});
  q('[data-gpt-next]').addEventListener('click', () => {if (entry()?.traceUi.layer !== 'scotomas') confirmNext();});
  q('[data-gpt-apply]').addEventListener('click', finishInput);
  q('[data-gpt-absent]').addEventListener('click', () => {const e = entry(); if (!e || disabled || !e.aligned || draftBlock()) return; if (polygons(e.traceData, e.traceUi.layer).length) {stopEditing(); e.traceUi.absencePending = e.traceUi.layer; refresh(); q('[data-gpt-cancel-absent]').focus({preventScroll: true});} else setAbsent();});
  q('[data-gpt-confirm-absent]').addEventListener('click', () => {const e = entry(); if (e?.traceUi.absencePending === e?.traceUi.layer) setAbsent();});
  q('[data-gpt-cancel-absent]').addEventListener('click', () => {const e = entry(); if (!e || disabled) return; e.traceUi.absencePending = null; refresh(); notify('作画した領域を残しました。');});
  q('[data-gpt-auto]').addEventListener('click', () => {if (!entry() || disabled || draftBlock()) return; stopEditing(); if (onUseAuto?.() === false) return; notify('描いた線は保持しています。作画を使う場合は、各層を確認して角度を計算し直してください。');});

  function point(event) {
    const rect = canvas.getBoundingClientRect(), e = entry();
    if (!e || rect.width <= 0 || rect.height <= 0 || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return null;
    return {x: Math.max(0, Math.min(e.source.width - 1, (event.clientX - rect.left) * canvas.width / rect.width)), y: Math.max(0, Math.min(e.source.height - 1, (event.clientY - rect.top) * canvas.height / rect.height))};
  }
  function consume(event) {event.preventDefault(); event.stopImmediatePropagation();}
  function pointerDown(event) {
    if (event.isPrimary === false) return;
    const e = entry(), ui = e?.traceUi; if (!e || disabled || !e.aligned || !ui.editing || !ui.linesVisible || event.button > 0) return;
    consume(event); if (ui.gesture) return; const p = point(event); if (!p) return;
    canvas.setPointerCapture(event.pointerId);
    if (ui.mode === 'vertices') {
      if (!ui.draftEditing && draftBlock()) return; const shape = ui.draftEditing ? ui.draft : polygons(e.traceData, ui.layer)[ui.selected]; if (!shape) {notify('調整する領域を下の欄で選んでください。', true); return;}
      const threshold = 15 * canvas.width / canvas.getBoundingClientRect().width; let best = -1, dist = threshold;
      for (let i = 0; i < shape.length - (ui.draftEditing ? 0 : 1); i++) {const d = distance(p, shape[i]); if (d < dist) {dist = d; best = i;}}
      if (best < 0) {notify('輪郭の白い点を押して動かしてください。', true); return;}
      saveHistory(e); ui.gesture = {type: ui.draftEditing ? 'draft-vertex' : 'vertex', index: best, before: clone(shape), pointerId: event.pointerId}; changed('点を調整しています。'); return;
    }
    const begin = state => {if (state.layer === 'scotomas' && !state.draft.length && state.selected >= 0) state.depth = ''; if (!state.draft.length) {state.draftMode = state.mode; state.smoothing = state.preferredSmoothing; state.awaitingDepth = false; state.draftEditing = false;} state.draftLayer = state.layer; state.selected = -1; if (e.traceData[state.layer].absent && state.layer !== 'scotomas') e.traceData[state.layer].central10Absent = false; e.traceData[state.layer].absent = false;};
    if (ui.mode === 'points') {mutate((_doc, state) => {begin(state); state.draft.push(p);}, '点を追加しました。'); return;}
    if (ui.mode === 'freehand') {saveHistory(e); begin(ui); if (!ui.draft.length || distance(ui.draft.at(-1), p) > 1) ui.draft.push(p); ui.gesture = {type: 'stroke', pointerId: event.pointerId}; changed('輪郭をなぞっています。');}
  }
  function pointerMove(event) {
    if (event.isPrimary === false) return;
    const e = entry(), ui = e?.traceUi; if (!ui?.editing || disabled || !e.aligned) return;
    consume(event); if (!ui.gesture || ui.gesture.pointerId !== event.pointerId) return;
    if (ui.gesture.type === 'stroke') {
      const coalesced = event.getCoalescedEvents?.(), samples = coalesced?.length ? coalesced : [event];
      for (const sample of samples) {const p = point(sample); if (p && ui.draft.length < 6000 && distance(ui.draft.at(-1), p) >= 1.2) ui.draft.push(p);}
      e.traceDraftPending = true; renderSoon(); return;
    }
    const p = point(event), shape = ui.gesture.type === 'draft-vertex' ? ui.draft : polygons(e.traceData, ui.layer)[ui.selected]; if (!p || !shape) return;
    shape[ui.gesture.index] = p; if (ui.gesture.index === 0 && ui.gesture.type !== 'draft-vertex') shape[shape.length - 1] = {...p}; renderSoon();
  }
  function pointerUp(event) {
    if (event.isPrimary === false) return;
    const e = entry(), ui = e?.traceUi; if (!ui?.editing) return;
    consume(event); if (ui.gesture && ui.gesture.pointerId !== event.pointerId) return;
    const cancelled = event.type === 'pointercancel';
    if (!cancelled && ui.gesture?.type === 'stroke') {const p = point(event); if (p && ui.draft.length < 6000 && distance(ui.draft.at(-1), p) >= 1.2) ui.draft.push(p);}
    finishGesture(e, cancelled); releasePointer(event.pointerId); e.traceDraftPending = ui.draft.length > 0; refresh(); redraw();
    if (cancelled && ui.draft.length) notify('操作が中断されました。描きかけを保持しています。続けるか「戻す」で整理できます。');
  }
  function keyDown(event) {
    const ui = entry()?.traceUi; if (!ui?.editing) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {consume(event); undo(event.shiftKey); return;}
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {consume(event); undo(true); return;}
    if (event.key === 'Escape') {consume(event); edit('pan'); return;}
    if (event.key === 'Enter' && ui.draft.length >= 3) {consume(event); closeContour(); return;}
    if (event.key === 'Backspace') {consume(event); undo();}
  }
  canvas.addEventListener('pointerdown', pointerDown, true); canvas.addEventListener('pointermove', pointerMove, true); canvas.addEventListener('pointerup', pointerUp, true); canvas.addEventListener('pointercancel', pointerUp, true); canvas.addEventListener('keydown', keyDown, true);
  function draw(ctx) {
    const e = entry(); if (!e) return; const ui = e.traceUi;
    if (!ui.linesVisible || !e.traceUsing && !ui.editing && !ui.draft.length) return;
    const scale = canvas.width / (canvas.getBoundingClientRect().width || 800); ctx.save();
    for (const layer of LAYERS) for (const [index, shape] of polygons(e.traceData, layer).entries()) {
      let path; try {path = sampleGpTraceContour(shape, contourSmoothing(e.traceData, layer, index));} catch (error) {notify(error.message, true); continue;}
      ctx.beginPath(); path.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.closePath();
      ctx.fillStyle = layer === 'scotomas' ? 'rgba(245,160,20,.18)' : layer === 'central' ? 'rgba(210,30,65,.04)' : 'rgba(35,90,210,.025)'; ctx.fill();
      ctx.lineWidth = (layer === ui.layer && index === ui.selected ? 3.5 : layer === ui.layer ? 2.5 : 1.6) * scale; ctx.strokeStyle = '#fff'; ctx.lineWidth += 2 * scale; ctx.stroke(); ctx.strokeStyle = COLOURS[layer]; ctx.lineWidth -= 2 * scale; ctx.stroke();
      if (layer === ui.layer) {
        const label = `${layer === 'scotomas' ? '暗点' : '領域'} ${index + 1}${layer === 'scotomas' ? `・${gpScotomaDepthLabel(e.traceData.scotomas.regions[index])}` : layer === 'peripheral' && e.traceData.peripheral.calculationRegionIndex === index ? '・計算用' : ''}`;
        ctx.font = `600 ${12 * scale}px system-ui,sans-serif`; const width = ctx.measureText(label).width, x = Math.max(3 * scale, Math.min(canvas.width - width - 6 * scale, shape[0].x + 7 * scale)), y = Math.max(17 * scale, shape[0].y - 7 * scale);
        ctx.fillStyle = 'rgba(255,255,255,.95)'; ctx.fillRect(x - 3 * scale, y - 13 * scale, width + 6 * scale, 17 * scale); ctx.fillStyle = layer === 'scotomas' ? '#80500c' : COLOURS[layer]; ctx.fillText(label, x, y);
      }
      if (ui.editing && ui.mode === 'vertices' && ui.layer === layer && ui.selected === index) for (let i = 0; i < shape.length - 1; i++) {ctx.beginPath(); ctx.arc(shape[i].x, shape[i].y, 4 * scale, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill(); ctx.strokeStyle = COLOURS[layer]; ctx.lineWidth = 1.5 * scale; ctx.stroke();}
    }
    if (ui.draft.length) {
      let path;
      try {const anchors = ui.draftMode === 'freehand' && !ui.awaitingDepth && !ui.draftEditing ? simplifyGpTrace(ui.draft, .65) : ui.draft, closed = ui.awaitingDepth || ui.draftEditing; path = sampleGpTraceContour(closed ? [...anchors, {...anchors[0]}] : anchors, ui.smoothing, {closed});}
      catch (error) {path = ui.draft; notify(`${error.message} 描きかけの点を表示しています。`, true);}
      ctx.beginPath(); path.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); if (ui.awaitingDepth || ui.draftEditing) {ctx.closePath(); ctx.fillStyle = 'rgba(245,160,20,.18)'; ctx.fill();} ctx.strokeStyle = COLOURS[ui.draftLayer || ui.layer]; ctx.lineWidth = 2.5 * scale; ctx.stroke();
      const first = ui.draft[0]; ctx.beginPath(); ctx.arc(first.x, first.y, 6 * scale, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill(); ctx.stroke();
      if (ui.draftMode === 'points' || ui.draftEditing) for (const p of ui.draft.slice(1)) {ctx.beginPath(); ctx.arc(p.x, p.y, 3 * scale, 0, Math.PI * 2); ctx.fillStyle = ui.draftEditing ? '#fff' : COLOURS[ui.layer]; ctx.fill(); if (ui.draftEditing) ctx.stroke();}
    }
    ctx.restore();
  }
  function open({start = false} = {}) {
    const e = entry(); mount.hidden = false; if (toolbarMount) toolbarMount.hidden = false; if (!e) {refresh(); return;}
    if (start) {
      if (e.traceUi.awaitingDepth) {e.traceUi.editing = false; onModeChange?.(false); refresh(); redraw(); q('[data-gpt-depth-wrap]').scrollIntoView?.({block: 'start', behavior: 'instant'}); return;}
      if (!e.traceDraftPending) {const pending = LAYERS.find(layer => !confirmed(e, layer)); if (pending) selectLayer(pending, {start: false});}
      edit(e.traceUi.draftEditing ? 'vertices' : (e.traceUi.draftMode || 'points'));
    } else refresh();
  }
  refresh();
  return {refresh, draw, stopEditing, isEditing: () => Boolean(entry()?.traceUi.editing), hasDraft: () => Boolean(entry()?.traceDraftPending), setBusy(value) {disabled = value; if (value) stopEditing(); refresh();}, open, notify,
    destroy() {if (frame !== null) cancelAnimationFrame(frame); canvas.removeEventListener('pointerdown', pointerDown, true); canvas.removeEventListener('pointermove', pointerMove, true); canvas.removeEventListener('pointerup', pointerUp, true); canvas.removeEventListener('pointercancel', pointerUp, true); canvas.removeEventListener('keydown', keyDown, true); mount.replaceChildren(); toolbarMount?.replaceChildren();}};
}
