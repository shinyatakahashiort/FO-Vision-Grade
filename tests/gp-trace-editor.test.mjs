import test from 'node:test';
import assert from 'node:assert/strict';
import {createGpTraceEditor,hasGpTraceWork,simplifyGpTrace} from '../dist/gp-trace-editor.js';
import {sampleGpTraceContour} from '../dist/gp-trace-curves.js';
import {measureGpTraces} from '../dist/gp-trace-geometry.js';
import {invalidateGpTraceCalculation,isGpTraceResultCurrent,canUseGpAutomaticReading} from '../dist/gp-photo.js';

class Element extends EventTarget {
  constructor(name='div'){super();this.name=name;this.value='';this.checked=false;this.disabled=false;this.hidden=false;this.open=false;this.children=[];this.attributes={};this.dataset={};this.classes=new Set();this.classList={add:(...names)=>names.forEach(name=>this.classes.add(name)),remove:(...names)=>names.forEach(name=>this.classes.delete(name)),toggle:(name,on)=>on===false?this.classes.delete(name):this.classes.add(name)};this.width=400;this.height=400;this.style={};this.captured=new Set();this.rect={left:0,top:0,width:400,height:400};}
  setAttribute(name,value){this.attributes[name]=value;}
  append(...items){this.children.push(...items);}
  replaceChildren(...items){this.children=[...items];}
  setPointerCapture(id){this.captured.add(id);}
  hasPointerCapture(id){return this.captured.has(id);}
  releasePointerCapture(id){this.captured.delete(id);}
  scrollIntoView(options){this.scrolls??=[];this.scrolls.push(options);}
  focus(){this.focused=true;}
  getBoundingClientRect(){return this.rect;}
}
class Mount extends Element {
  set innerHTML(html){this.all=[];this.selectors=new Map();for(const match of html.matchAll(/<(button|input|select|details|p|span|div|label|section|small|h3|h4)[^>]*\b(data-gpt-([a-z0-9-]+))(?:="([^"]*)")?[^>]*>/g)){const [,tag,attr,name,value]=match,el=new Element(tag);el.dataset['gpt'+name.replace(/(^|-)([a-z])/g,(_,a,b)=>b.toUpperCase())]=value||'';const selector=`[${attr}]`;if(!this.selectors.has(selector))this.selectors.set(selector,[]);this.selectors.get(selector).push(el);this.all.push(el);}}
  querySelector(selector){return this.selectors.get(selector)?.[0]||null;}
  querySelectorAll(selector){return selector==='button,input,select'?this.all.filter(el=>['button','input','select'].includes(el.name)):this.selectors.get(selector)||[];}
}
function doc(){return {source:{width:400,height:400},points:{up:{x:200,y:110},right:{x:290,y:200},down:{x:200,y:290},left:{x:110,y:200}},aligned:true,analysis:{originalPrediction:true},rows:[{old:true}]};}
function harness(t,{onUseAuto}={}){
  const before={document:globalThis.document,requestAnimationFrame:globalThis.requestAnimationFrame,cancelAnimationFrame:globalThis.cancelAnimationFrame};
  globalThis.document={createElement:name=>new Element(name)};globalThis.requestAnimationFrame=()=>1;globalThis.cancelAnimationFrame=()=>{};
  t.after(()=>{for(const [name,value] of Object.entries(before))if(value===undefined)delete globalThis[name];else globalThis[name]=value;});
  const mount=new Mount(),canvas=new Element('canvas'),state={entry:doc(),editing:false,changes:0,applies:0};
  const editor=createGpTraceEditor({mount,canvas,getEntry:()=>state.entry,redraw(){},onModeChange(value){state.editing=value;},onChange(){state.changes++;state.entry.rows=null;},onUseAuto(){return onUseAuto?.(state,editor);},onApply(data){state.applies++;state.entry.rows=measureGpTraces(data,{points:state.entry.points,width:400,height:400}).rows;state.entry.traceAppliedRevision=data.revision;}});
  const get=name=>mount.querySelector(`[data-gpt-${name}]`);
  const emit=(el,type,props={})=>{const event=new Event(type,{cancelable:true});Object.assign(event,props);el.dispatchEvent(event);return event;};
  const click=name=>{const el=get(name);if(!el.disabled)emit(el,'click');};
  const layer=name=>{const el=mount.querySelectorAll('[data-gpt-layer]').find(el=>el.dataset.gptLayer===name);if(!el.disabled)emit(el,'click');};
  const depth=value=>{const el=mount.querySelectorAll('[data-gpt-depth]').find(el=>el.dataset.gptDepth===value);assert.ok(el);if(!el.disabled)emit(el,'click');};
  const point=(x,y)=>emit(canvas,'pointerdown',{clientX:x,clientY:y,pointerId:1,button:0,pointerType:'mouse'});
  const shape=(bounds=[150,150,250,250])=>{const [l,u,r,d]=bounds;for(const [x,y] of [[l,u],[r,u],[r,d],[l,d]])point(x,y);click('close');};
  const mode=name=>{const el=mount.querySelectorAll('[data-gpt-mode]').find(el=>el.dataset.gptMode===name);assert.ok(el);if(!el.disabled)emit(el,'click');};
  const darkShape=(bounds,choice)=>{shape(bounds);depth(choice);click('dark-confirm');};
  const curve=value=>{const el=mount.querySelectorAll('[data-gpt-curve]').find(el=>el.dataset.gptCurve===value);assert.ok(el);if(!el.disabled)emit(el,'click');};
  const change=(name,value)=>{const el=get(name);el.value=value;emit(el,'change');};
  const review=()=>{const name=state.entry.traceUi.layer==='scotomas'?'apply':'next';assert.equal(get(name).disabled,false);click(name);};
  editor.refresh();return {mount,canvas,state,editor,get,emit,click,layer,depth,mode,point,shape,darkShape,curve,change,review};
}

test('all three layers require explicit confirmation and no unstarted field becomes zero',t=>{
  const h=harness(t);assert.equal(hasGpTraceWork(h.state.entry.traceData),false);assert.equal(h.get('apply').disabled,true);
  h.layer('central');h.shape();h.review();assert.equal(h.get('apply').disabled,true);
  h.layer('peripheral');h.shape([120,120,280,280]);h.review();assert.equal(h.state.applies,0);
  h.layer('scotomas');assert.equal(h.get('apply').disabled,false);assert.equal(h.get('apply').textContent,'暗点を囲む');h.click('apply');assert.equal(h.state.applies,0);assert.equal(h.state.entry.traceData.scotomas.absent,false);h.click('absent');
  assert.equal(h.state.applies,1);assert.equal(h.state.entry.rows.length,8);assert.equal(h.state.entry.traceData.scotomas.absent,true);assert.deepEqual(h.state.entry.analysis,{originalPrediction:true});
});

test('drafts invalidate derived values, consume calibration clicks and survive stopping/reopening',t=>{
  const h=harness(t);let calibrationClicks=0;h.canvas.addEventListener('pointerdown',()=>{if(!h.state.editing)calibrationClicks++;});
  h.layer('central');h.point(150,150);assert.equal(calibrationClicks,0);assert.equal(h.state.entry.traceDraftPending,true);assert.equal(h.state.entry.rows,null);
  h.editor.stopEditing();h.editor.open();assert.equal(h.state.entry.traceUi.draft.length,1);assert.equal(h.get('apply').disabled,true);
  h.mode('pan');h.point(200,200);assert.equal(h.state.entry.traceUi.draft.length,1);assert.equal(calibrationClicks,1);
  h.mode('points');h.point(250,150);h.point(250,250);h.point(150,250);h.click('close');assert.equal(h.state.entry.traceDraftPending,false);assert.equal(h.state.entry.traceData.central.polygons[0].length,5);
});

test('closed polygon deletion and closure are recoverable with undo/redo',t=>{
  const h=harness(t);h.layer('central');h.shape();assert.equal(h.editor.isEditing(),false);h.click('undo');assert.equal(h.state.entry.traceData.central.polygons.length,0);assert.equal(h.state.entry.traceUi.draft.length,4);assert.equal(h.editor.isEditing(),true);assert.equal(h.state.editing,true);
  h.click('redo');assert.equal(h.state.entry.traceData.central.polygons.length,1);assert.equal(h.state.entry.traceUi.draft.length,0);assert.equal(h.editor.isEditing(),false);assert.equal(h.state.editing,false);
  const revision=h.state.entry.traceData.revision;h.click('delete');assert.equal(h.state.entry.traceData.central.polygons.length,0);h.click('undo');assert.equal(h.state.entry.traceData.central.polygons.length,1);assert.ok(h.state.entry.traceData.revision>revision);assert.equal(h.state.entry.traceAppliedRevision,null);
});

test('multiple I/4 regions require an explicit central-region choice and scotomas retain chosen depth',t=>{
  const h=harness(t);h.layer('peripheral');h.shape([100,100,300,300]);assert.equal(h.state.entry.traceData.peripheral.calculationRegionIndex,0);
  h.click('add');h.shape([320,170,350,210]);assert.equal(h.state.entry.traceData.peripheral.polygons.length,2);assert.equal(h.state.entry.traceData.peripheral.calculationRegionIndex,null);assert.equal(h.get('next').disabled,true);
  h.change('main-region','0');h.review();assert.equal(h.state.entry.traceData.peripheral.calculationRegionIndex,0);
  h.layer('scotomas');h.darkShape([210,180,225,200],'i2-or-more');assert.equal(h.state.entry.traceData.scotomas.regions[0].appliesTo,'central');assert.equal(h.state.entry.traceData.scotomas.regions[0].depth,'i2-or-more');h.depth('i4-or-more');assert.equal(h.state.entry.traceData.scotomas.regions[0].appliesTo,'both');assert.equal(h.state.entry.traceData.scotomas.regions[0].depth,'i4-or-more');
});

test('eye changes preserve separate contours and an explicit absence can be corrected by drawing',t=>{
  const h=harness(t);h.layer('central');h.click('absent');assert.equal(h.state.entry.traceData.central.central10Absent,true);h.layer('central');h.shape();assert.equal(h.state.entry.traceData.central.absent,false);assert.equal(h.state.entry.traceData.central.central10Absent,false);
  const right=h.state.entry;h.editor.stopEditing();h.state.entry=doc();h.editor.refresh();assert.equal(h.state.entry.traceData.central.polygons.length,0);h.layer('scotomas');h.darkShape([210,180,225,200],'i2-or-more');const left=h.state.entry;h.editor.stopEditing();h.state.entry=right;h.editor.refresh();assert.equal(right.traceData.central.polygons.length,1);assert.equal(right.traceData.scotomas.regions.length,0);assert.equal(left.traceData.scotomas.regions.length,1);
});

test('crossing polygons stay pending and cannot become confirmed geometry',t=>{
  const h=harness(t);h.layer('central');for(const [x,y] of [[100,100],[300,300],[300,100],[100,300]])h.point(x,y);h.click('close');assert.equal(h.state.entry.traceData.central.polygons.length,0);assert.equal(h.state.entry.traceDraftPending,true);assert.equal(h.get('apply').disabled,true);assert.match(h.get('result').textContent,/交差|折り返し|領域/);
  assert.equal(h.editor.isEditing(),true);assert.equal(h.state.editing,true);assert.equal(h.state.entry.traceUi.draft.length,4);assert.equal(h.get('next').focused,undefined);assert.equal(h.get('next').scrolls,undefined);assert.equal(h.get('main-region-wrap').scrolls,undefined);
});

test('freehand simplification retains the corners and never mutates the input',()=>{
  const input=[{x:0,y:0},{x:10,y:.1},{x:20,y:0},{x:20,y:10},{x:20,y:20},{x:10,y:20},{x:0,y:20}],snapshot=structuredClone(input);
  const result=simplifyGpTrace(input);assert.deepEqual(result,[{x:0,y:0},{x:20,y:0},{x:20,y:20},{x:0,y:20}]);assert.deepEqual(input,snapshot);
});


test('a second finger cannot add points, move the active stroke or end the primary gesture',t=>{
  const h=harness(t);h.layer('central');h.mode('freehand');
  const pointer=(type,id,primary,x,y)=>h.emit(h.canvas,type,{pointerId:id,isPrimary:primary,pointerType:'touch',button:0,clientX:x,clientY:y});
  pointer('pointerdown',1,true,150,150);const revision=h.state.entry.traceData.revision;
  pointer('pointerdown',2,false,280,280);pointer('pointermove',2,false,300,300);pointer('pointerup',2,false,300,300);
  assert.deepEqual(h.state.entry.traceUi.draft,[{x:150,y:150}]);assert.equal(h.state.entry.traceData.revision,revision);assert.equal(h.state.entry.traceUi.gesture.type,'stroke');
  pointer('pointermove',1,true,250,150);assert.equal(h.state.entry.traceUi.draft.length,2);pointer('pointerup',1,true,250,150);assert.equal(h.state.entry.traceUi.gesture,null);
});


test('a numeric correction invalidates measurements while retaining central-10 findings and manual mode',t=>{
  const h=harness(t);const entry=h.state.entry;entry.traceUsing=true;entry.traceData.central.central10Absent=true;entry.traceData.central.reviewed=true;entry.traceData.revision=4;entry.traceAppliedRevision=4;entry.traceMeasurement={rows:[{central:{outer:20,deduct:12}}],center10Absent:{central:true,peripheral:false}};
  assert.equal(isGpTraceResultCurrent(entry),true);entry.rows=[{central:{outer:20.1,deduct:12}}];invalidateGpTraceCalculation(entry);
  assert.equal(isGpTraceResultCurrent(entry),false);assert.equal(entry.traceUsing,true);assert.equal(entry.traceData.central.central10Absent,true);assert.equal(entry.traceAppliedRevision,null);assert.equal(entry.traceMeasurement,null);assert.equal(canUseGpAutomaticReading(entry),false);
  invalidateGpTraceCalculation(entry);assert.equal(entry.traceUsing,true);assert.equal(entry.traceData.central.central10Absent,true);
});

test('returning to automatic reading cannot silently clear central-10 or explicit absence findings',t=>{
  const notice='中心10°所見を確認・整理してから自動読取りへ戻ってください。';let returned=0;
  const h=harness(t,{onUseAuto(state,editor){if(!canUseGpAutomaticReading(state.entry)){editor.notify(notice,true);return false;}returned++;return true;}});
  h.state.entry.traceData.central.central10Absent=true;h.click('auto');assert.equal(returned,0);assert.equal(h.get('result').textContent,notice);assert.equal(h.state.entry.traceData.central.central10Absent,true);
  h.state.entry.traceData.central.central10Absent=false;h.state.entry.traceData.peripheral.absent=true;h.click('auto');assert.equal(returned,0);assert.equal(h.get('result').textContent,notice);
  h.state.entry.traceData.peripheral.absent=false;h.click('auto');assert.equal(returned,1);assert.match(h.get('result').textContent,/描いた線は保持/);
});


test('a new scotoma closes first then requires an explicit visibility choice and confirmation',t=>{
  const h=harness(t);h.layer('scotomas');const buttons=h.mount.querySelectorAll('[data-gpt-depth]');
  assert.deepEqual(buttons.map(button=>button.dataset.gptDepth),['i2-or-more','i4-or-more']);
  assert.equal(buttons.every(button=>button.attributes['aria-pressed']==='false'),true);
  h.shape([210,180,230,210]);assert.equal(h.state.entry.traceData.scotomas.regions.length,0);assert.equal(h.state.entry.traceDraftPending,true);assert.equal(h.get('close').disabled,false);assert.equal(h.state.entry.traceUi.awaitingDepth,true);assert.equal(h.get('dark-confirm').disabled,true);assert.match(h.get('instruction').textContent,/見え方/);
  assert.equal(buttons.every(button=>!button.disabled),true);h.depth('i2-or-more');assert.equal(h.get('dark-confirm').disabled,false);assert.equal(h.state.entry.traceData.scotomas.regions.length,0);h.click('dark-confirm');
  const region=h.state.entry.traceData.scotomas.regions[0];assert.equal(region.depth,'i2-or-more');assert.equal(region.appliesTo,'central');assert.equal(h.state.entry.traceDraftPending,false);
  assert.match(h.get('region').children[1].textContent,/Ⅰ／2以上/);assert.match(h.get('depth-help').textContent,/Ⅰ／2/);assert.equal(buttons[0].attributes['aria-pressed'],'true');assert.equal(buttons[1].attributes['aria-pressed'],'false');
});

test('each new scotoma requires its own depth and selecting a region restores its own choice',t=>{
  const h=harness(t);h.layer('scotomas');h.darkShape([210,180,230,210],'i2-or-more');h.click('add');
  assert.equal(h.state.entry.traceUi.depth,'');h.shape([170,180,190,210]);assert.equal(h.state.entry.traceData.scotomas.regions.length,1);assert.equal(h.get('dark-confirm').disabled,true);
  h.depth('i4-or-more');h.click('dark-confirm');assert.deepEqual(h.state.entry.traceData.scotomas.regions.map(region=>region.depth),['i2-or-more','i4-or-more']);
  h.change('region','0');assert.equal(h.state.entry.traceUi.depth,'i2-or-more');h.change('region','1');assert.equal(h.state.entry.traceUi.depth,'i4-or-more');
  h.click('add');h.point(180,220);assert.equal(h.state.entry.traceUi.depth,'');assert.equal(h.state.entry.traceData.scotomas.regions[1].depth,'i4-or-more');
});

test('changing depth invalidates the reviewed calculation and undo or redo preserves exact depth',t=>{
  const h=harness(t);h.layer('central');h.shape();h.review();h.layer('peripheral');h.shape([120,120,280,280]);h.review();h.layer('scotomas');h.darkShape([210,190,230,210],'i2-or-more');h.review();
  assert.equal(h.state.applies,1);assert.ok(h.state.entry.rows[6].central.deduct>0);assert.equal(h.state.entry.rows[6].peripheral.deduct,0);
  const changes=h.state.changes;h.layer('scotomas');h.depth('i4-or-more');assert.ok(h.state.changes>changes);assert.equal(h.state.entry.rows,null);assert.equal(h.state.entry.traceAppliedRevision,null);assert.equal(h.state.entry.traceData.scotomas.reviewed,false);assert.equal(h.get('apply').disabled,false);
  h.click('undo');assert.equal(h.state.entry.traceData.scotomas.regions[0].depth,'i2-or-more');assert.equal(h.state.entry.traceData.scotomas.regions[0].appliesTo,'central');assert.equal(h.state.entry.traceUi.depth,'i2-or-more');assert.equal(h.state.entry.traceAppliedRevision,null);assert.equal(h.state.entry.rows,null);
  h.click('redo');assert.equal(h.state.entry.traceData.scotomas.regions[0].depth,'i4-or-more');assert.equal(h.state.entry.traceData.scotomas.regions[0].appliesTo,'both');assert.equal(h.state.entry.traceData.scotomas.reviewed,false);h.review();assert.equal(h.state.applies,2);assert.ok(h.state.entry.rows[6].central.deduct>0);assert.ok(h.state.entry.rows[6].peripheral.deduct>0);
});

test('legacy assignments are preserved but require an explicit depth before new confirmation',t=>{
  const h=harness(t);h.layer('central');h.shape();h.review();h.layer('peripheral');h.shape([120,120,280,280]);h.review();
  const legacy={points:[{x:210,y:190},{x:230,y:190},{x:230,y:210},{x:210,y:210},{x:210,y:190}],appliesTo:'peripheral'};
  h.state.entry.traceData.scotomas={regions:[legacy],reviewed:true,absent:false};h.layer('scotomas');
  assert.equal(legacy.appliesTo,'peripheral');assert.equal(Object.hasOwn(legacy,'depth'),false);assert.equal(h.state.entry.traceUi.depth,'');assert.equal(h.get('apply').disabled,false);assert.match(h.get('apply').textContent,/見え方を確認/);assert.match(h.get('depth-help').textContent,/深さ未指定|従来/);
  h.emit(h.get('apply'),'click');assert.equal(h.state.applies,0);h.depth('i2-or-more');assert.equal(legacy.appliesTo,'central');assert.equal(legacy.depth,'i2-or-more');assert.equal(h.get('apply').disabled,false);h.review();assert.equal(h.state.applies,1);assert.equal(h.state.entry.rows[6].peripheral.deduct,0);
});

test('depth choices and drafts stay independent across the two eyes',t=>{
  const h=harness(t);h.layer('scotomas');h.darkShape([210,190,230,210],'i4-or-more');const right=h.state.entry;
  h.editor.stopEditing();h.state.entry=doc();h.editor.refresh();h.layer('scotomas');assert.equal(h.state.entry.traceUi.depth,'');h.darkShape([170,190,190,210],'i2-or-more');const left=h.state.entry;
  h.editor.stopEditing();h.state.entry=right;h.editor.refresh();assert.equal(right.traceData.scotomas.regions[0].depth,'i4-or-more');assert.equal(right.traceUi.depth,'i4-or-more');assert.equal(left.traceData.scotomas.regions[0].depth,'i2-or-more');assert.equal(left.traceData.scotomas.regions[0].appliesTo,'central');
});

test('the guided default starts in points mode only after alignment is confirmed',t=>{
  const h=harness(t);h.state.entry.aligned=false;h.editor.open({start:true});
  assert.equal(h.editor.isEditing(),false);assert.equal(h.state.editing,false);assert.match(h.get('result').textContent,/30°/);
  h.point(150,150);h.emit(h.get('absent'),'click');assert.equal(hasGpTraceWork(h.state.entry.traceData),false);assert.equal(h.state.changes,0);
  h.state.entry.aligned=true;h.editor.open({start:true});assert.equal(h.editor.isEditing(),true);assert.equal(h.state.entry.traceUi.mode,'points');assert.equal(h.canvas.focused,true);
  assert.deepEqual(h.mount.querySelectorAll('[data-gpt-mode]').map(button=>button.dataset.gptMode),['points','freehand','vertices','pan']);
  h.point(150,150);assert.equal(h.state.entry.traceUi.draft.length,1);
});

test('the three confirmation buttons advance red then blue then calculate, preserving earlier status',t=>{
  const h=harness(t);h.editor.open({start:true});assert.equal(h.get('reviewed'),null);h.shape();
  assert.equal(h.get('next').textContent,'赤線を確認して青線へ');h.click('next');
  assert.equal(h.state.entry.traceData.central.reviewed,true);assert.equal(h.state.entry.traceUi.layer,'peripheral');assert.equal(h.state.applies,0);assert.deepEqual(h.get('toolbar').scrolls,[{block:'start',behavior:'instant'}]);
  h.point(120,120);assert.equal(h.get('progress').textContent,'1 / 3 確認済み');
  const redStatus=h.mount.querySelectorAll('[data-gpt-tab-status]').find(el=>el.dataset.gptTabStatus==='central');assert.equal(redStatus.textContent,'確認済み');
  h.point(280,120);h.point(280,280);h.point(120,280);h.click('close');assert.equal(h.get('next').textContent,'青線を確認して暗点へ');h.click('next');
  assert.equal(h.state.entry.traceUi.layer,'scotomas');assert.equal(h.get('depth-wrap').hidden,true);assert.equal(h.get('dark-steps').hidden,false);assert.equal(h.get('progress').textContent,'2 / 3 確認済み');
  h.darkShape([210,190,230,210],'i4-or-more');assert.equal(h.get('apply').disabled,false);h.click('apply');
  assert.equal(h.state.applies,1);assert.equal(h.state.entry.traceData.scotomas.reviewed,true);assert.equal(h.get('progress').textContent,'3 / 3 確認済み');assert.equal(h.editor.isEditing(),false);assert.equal(h.get('toolbar').scrolls.length,2);
});

test('adding a region returns to the drawing toolbar once and point updates do not scroll',t=>{
  const h=harness(t);h.editor.open({start:true});h.shape();const before=structuredClone(h.state.entry.traceData),changes=h.state.changes;
  h.click('add');assert.equal(h.editor.isEditing(),true);assert.equal(h.state.entry.traceUi.selected,-1);assert.deepEqual(h.get('toolbar').scrolls,[{block:'start',behavior:'instant'}]);
  assert.deepEqual(h.state.entry.traceData,before);assert.equal(h.state.changes,changes);
  h.point(280,150);h.point(300,150);assert.equal(h.get('toolbar').scrolls.length,1);h.click('add');assert.equal(h.get('toolbar').scrolls.length,1);assert.equal(h.state.entry.traceUi.draft.length,2);
});

test('explicit absence advances without treating the remaining unfinished layers as zero',t=>{
  const h=harness(t);h.editor.open({start:true});h.click('absent');
  assert.equal(h.state.entry.traceData.central.absent,true);assert.equal(h.state.entry.traceData.central.reviewed,true);assert.equal(h.state.entry.traceUi.layer,'peripheral');assert.equal(h.state.applies,0);
  h.click('absent');assert.equal(h.state.entry.traceUi.layer,'scotomas');assert.equal(h.state.applies,0);assert.equal(h.state.entry.rows,null);
  h.click('absent');assert.equal(h.state.applies,1);assert.equal(h.state.entry.rows.length,8);assert.ok(h.state.entry.rows.every(row=>row.central.outer-row.central.deduct===0&&row.peripheral.outer-row.peripheral.deduct===0));
});

test('declaring a populated layer absent requires a second action and undo recovers its contours',t=>{
  const h=harness(t);h.editor.open({start:true});h.shape();const polygon=structuredClone(h.state.entry.traceData.central.polygons),revision=h.state.entry.traceData.revision;
  h.click('absent');assert.equal(h.get('absence-confirm').hidden,false);assert.deepEqual(h.state.entry.traceData.central.polygons,polygon);assert.equal(h.state.entry.traceData.revision,revision);
  h.click('cancel-absent');assert.equal(h.get('absence-confirm').hidden,true);assert.deepEqual(h.state.entry.traceData.central.polygons,polygon);
  h.click('absent');h.click('confirm-absent');assert.equal(h.state.entry.traceData.central.absent,true);assert.equal(h.state.entry.traceData.central.polygons.length,0);assert.equal(h.state.entry.traceUi.layer,'peripheral');
  h.click('undo');assert.deepEqual(h.state.entry.traceData.central.polygons,polygon);assert.equal(h.state.entry.traceData.central.absent,false);assert.equal(h.state.entry.traceUi.layer,'central');assert.equal(h.state.entry.traceAppliedRevision,null);
});

test('line visibility pauses drawing without changing reviewed geometry or a pending draft',t=>{
  const h=harness(t);h.editor.open({start:true});h.point(150,150);const before=structuredClone(h.state.entry.traceData),draft=structuredClone(h.state.entry.traceUi.draft),changes=h.state.changes;
  h.click('visibility');assert.equal(h.state.entry.traceUi.linesVisible,false);assert.equal(h.editor.isEditing(),false);assert.equal(h.state.entry.traceUi.mode,'pan');assert.equal(h.get('visibility').attributes['aria-pressed'],'false');
  h.point(250,150);assert.deepEqual(h.state.entry.traceData,before);assert.deepEqual(h.state.entry.traceUi.draft,draft);assert.equal(h.state.changes,changes);
  h.mode('points');assert.equal(h.state.entry.traceUi.linesVisible,true);assert.equal(h.editor.isEditing(),true);h.point(250,150);assert.equal(h.state.entry.traceUi.draft.length,2);
});

test('unfinished contours block layer, region and drawing-method changes but permit pan and resume',t=>{
  const h=harness(t);h.editor.open({start:true});h.point(150,150);const draft=structuredClone(h.state.entry.traceUi.draft),revision=h.state.entry.traceData.revision;
  h.layer('peripheral');h.mode('freehand');h.change('region','0');h.emit(h.get('absent'),'click');
  assert.equal(h.state.entry.traceUi.layer,'central');assert.equal(h.state.entry.traceUi.mode,'points');assert.equal(h.state.entry.traceUi.selected,-1);assert.equal(h.state.entry.traceData.revision,revision);assert.deepEqual(h.state.entry.traceUi.draft,draft);
  h.mode('pan');assert.equal(h.editor.isEditing(),false);h.editor.stopEditing();h.editor.open({start:true});assert.equal(h.editor.isEditing(),true);assert.equal(h.state.entry.traceUi.layer,'central');assert.equal(h.state.entry.traceUi.mode,'points');assert.deepEqual(h.state.entry.traceUi.draft,draft);
});

test('pointercancel keeps a freehand draft and restores a cancelled vertex movement',t=>{
  const h=harness(t);h.editor.open({start:true});h.mode('freehand');
  const pointer=(type,x,y)=>h.emit(h.canvas,type,{pointerId:3,isPrimary:true,pointerType:'touch',button:0,clientX:x,clientY:y});
  pointer('pointerdown',150,150);pointer('pointermove',250,150);pointer('pointermove',250,250);pointer('pointermove',150,250);pointer('pointercancel',150,250);
  assert.equal(h.state.entry.traceUi.gesture,null);assert.equal(h.canvas.hasPointerCapture(3),false);assert.equal(h.state.entry.traceDraftPending,true);assert.equal(h.state.entry.traceUi.draft.length,4);
  h.editor.stopEditing();h.editor.open({start:true});assert.equal(h.state.entry.traceUi.mode,'freehand');h.click('close');const polygon=structuredClone(h.state.entry.traceData.central.polygons[0]);
  h.mode('vertices');pointer('pointerdown',150,150);pointer('pointermove',140,145);assert.notDeepEqual(h.state.entry.traceData.central.polygons[0],polygon);pointer('pointercancel',140,145);
  assert.deepEqual(h.state.entry.traceData.central.polygons[0],polygon);assert.equal(h.state.entry.traceUi.gesture,null);assert.equal(h.canvas.hasPointerCapture(3),false);
});

test('keyboard closure and escape use source coordinates under a zoomed and offset canvas',t=>{
  const h=harness(t);h.canvas.rect={left:-50,top:35,width:800,height:800};h.editor.open({start:true});
  for(const [x,y] of [[250,335],[450,335],[450,535],[250,535]])h.point(x,y);
  const closed=h.emit(h.canvas,'keydown',{key:'Enter'});assert.equal(closed.defaultPrevented,true);
  assert.deepEqual(h.state.entry.traceData.central.polygons[0],[{x:150,y:150},{x:250,y:150},{x:250,y:250},{x:150,y:250},{x:150,y:150}]);
  assert.equal(h.editor.isEditing(),false);assert.equal(h.get('next').focused,true);assert.deepEqual(h.get('next').scrolls,[{block:'center',behavior:'instant'}]);assert.equal(h.state.entry.traceData.central.reviewed,false);
  h.mode('points');h.emit(h.canvas,'keydown',{key:'Escape'});assert.equal(h.state.entry.traceUi.mode,'pan');assert.equal(h.editor.isEditing(),false);
});

test('closing red and blue brings their confirmation button into view without confirming or changing layers',t=>{
  const h=harness(t);h.editor.open({start:true});h.shape();
  const red=structuredClone(h.state.entry.traceData.central.polygons);
  assert.equal(h.state.entry.traceUi.layer,'central');assert.equal(h.state.entry.traceData.central.reviewed,false);assert.equal(h.get('next').disabled,false);assert.equal(h.get('next').textContent,'赤線を確認して青線へ');assert.equal(h.get('next').focused,true);assert.deepEqual(h.get('next').scrolls,[{block:'center',behavior:'instant'}]);assert.equal(h.state.editing,false);assert.equal(h.editor.isEditing(),false);
  h.point(280,150);assert.equal(h.state.entry.traceDraftPending,false);assert.deepEqual(h.state.entry.traceUi.draft,[]);assert.deepEqual(h.state.entry.traceData.central.polygons,red);
  h.click('next');assert.equal(h.state.entry.traceUi.layer,'peripheral');assert.equal(h.state.entry.traceData.central.reviewed,true);assert.equal(h.state.entry.traceData.peripheral.reviewed,false);
  h.get('next').focused=false;h.shape([120,120,280,280]);assert.equal(h.state.entry.traceUi.layer,'peripheral');assert.equal(h.state.entry.traceData.peripheral.reviewed,false);assert.equal(h.get('next').textContent,'青線を確認して暗点へ');assert.equal(h.get('next').focused,true);assert.equal(h.get('next').scrolls.length,2);assert.equal(h.state.editing,false);assert.equal(h.state.applies,0);
  h.mode('vertices');assert.equal(h.editor.isEditing(),true);assert.equal(h.state.entry.traceUi.selected,0);h.click('add');assert.equal(h.editor.isEditing(),true);assert.equal(h.state.entry.traceUi.mode,'points');assert.equal(h.state.entry.traceUi.selected,-1);h.point(310,170);assert.deepEqual(h.state.entry.traceUi.draft,[{x:310,y:170}]);
});

test('closing a second blue region focuses the calculation-region choice instead of the disabled confirmation',t=>{
  const h=harness(t);h.layer('peripheral');h.shape([120,120,280,280]);h.get('next').focused=false;h.click('add');h.shape([310,170,335,210]);
  assert.equal(h.state.entry.traceUi.layer,'peripheral');assert.equal(h.state.entry.traceData.peripheral.polygons.length,2);assert.equal(h.state.entry.traceData.peripheral.reviewed,false);assert.equal(h.state.entry.traceData.peripheral.calculationRegionIndex,null);assert.equal(h.get('next').disabled,true);assert.equal(h.get('next').focused,false);assert.equal(h.get('next').scrolls.length,1);assert.equal(h.get('main-region').focused,true);assert.deepEqual(h.get('main-region-wrap').scrolls,[{block:'start',behavior:'instant'}]);assert.equal(h.editor.isEditing(),false);assert.equal(h.state.applies,0);
  h.change('main-region','0');assert.equal(h.get('next').disabled,false);assert.equal(h.state.entry.traceData.peripheral.reviewed,false);h.click('next');assert.equal(h.state.entry.traceUi.layer,'scotomas');assert.equal(h.state.entry.traceData.peripheral.reviewed,true);
});

test('freehand closure has the same confirmation navigation while dark contours retain their separate decision flow',t=>{
  const h=harness(t);h.editor.open({start:true});h.mode('freehand');
  h.point(150,150);for(const [x,y] of [[250,150],[250,250],[150,250]])h.emit(h.canvas,'pointermove',{clientX:x,clientY:y,pointerId:1,isPrimary:true});h.emit(h.canvas,'pointerup',{clientX:150,clientY:150,pointerId:1,isPrimary:true});
  assert.equal(h.get('next').scrolls,undefined);h.click('close');assert.equal(h.state.entry.traceData.central.polygons.length,1);assert.equal(h.state.entry.traceData.central.reviewed,false);assert.equal(h.editor.isEditing(),false);assert.equal(h.get('next').focused,true);assert.deepEqual(h.get('next').scrolls,[{block:'center',behavior:'instant'}]);
  h.layer('scotomas');h.get('next').focused=false;h.shape([210,180,230,210]);assert.equal(h.state.entry.traceUi.awaitingDepth,true);assert.equal(h.state.entry.traceData.scotomas.regions.length,0);assert.equal(h.get('next').focused,false);assert.equal(h.get('next').scrolls.length,1);assert.deepEqual(h.get('depth-wrap').scrolls,[{block:'start',behavior:'instant'}]);
  h.depth('i2-or-more');h.click('dark-confirm');assert.equal(h.state.entry.traceData.scotomas.regions.length,1);assert.equal(h.get('next').scrolls.length,1);assert.deepEqual(h.get('dark-complete').scrolls,[{block:'start',behavior:'instant'}]);assert.equal(h.editor.isEditing(),false);assert.equal(h.state.applies,0);
});

test('alignment changes stop the active gesture and preserve its source-coordinate draft for reconfirmation',t=>{
  const h=harness(t);h.editor.open({start:true});h.mode('freehand');h.point(150,150);h.emit(h.canvas,'pointermove',{clientX:250,clientY:150,pointerId:1,isPrimary:true});
  const draft=structuredClone(h.state.entry.traceUi.draft);h.state.entry.aligned=false;h.editor.refresh();assert.equal(h.editor.isEditing(),false);assert.equal(h.state.entry.traceUi.gesture,null);
  h.editor.open({start:true});h.point(250,250);assert.deepEqual(h.state.entry.traceUi.draft,draft);assert.equal(h.state.applies,0);
  h.state.entry.aligned=true;h.editor.open({start:true});assert.equal(h.editor.isEditing(),true);assert.equal(h.state.entry.traceUi.mode,'freehand');assert.deepEqual(h.state.entry.traceUi.draft,draft);
});

test('new outlines are curved while existing straight anchors remain unchanged and switch reversibly',t=>{
  const h=harness(t);h.editor.open({start:true});h.shape();
  const anchors=structuredClone(h.state.entry.traceData.central.polygons[0]);assert.equal(h.state.entry.traceData.central.smoothing[0],.65);assert.equal(anchors.length,5);
  h.change('roundness','0.35');assert.equal(h.state.entry.traceData.central.smoothing[0],.35);assert.deepEqual(h.state.entry.traceData.central.polygons[0],anchors);
  h.curve('linear');assert.equal(h.state.entry.traceData.central.smoothing[0],0);assert.equal(h.get('roundness').disabled,true);
  h.click('undo');assert.equal(h.state.entry.traceData.central.smoothing[0],.35);h.click('redo');assert.equal(h.state.entry.traceData.central.smoothing[0],0);
  delete h.state.entry.traceData.central.smoothing;h.editor.refresh();assert.equal(h.state.entry.traceUi.smoothing,0);h.curve('smooth');assert.equal(h.state.entry.traceData.central.smoothing[0],.35);assert.deepEqual(h.state.entry.traceData.central.polygons[0],anchors);
});

test('a roundness edit invalidates numeric results and recalculation follows the visible curved outline',t=>{
  const h=harness(t);h.editor.open({start:true});h.shape();h.review();h.shape([120,120,280,280]);h.review();h.click('absent');
  const curved=h.state.entry.rows[0].central.outer;assert.ok(curved>50/3);h.layer('central');h.curve('linear');
  assert.equal(h.state.entry.rows,null);assert.equal(h.state.entry.traceAppliedRevision,null);assert.equal(h.state.entry.traceData.central.reviewed,false);
  h.review();h.review();h.click('apply');assert.equal(h.state.applies,2);assert.ok(Math.abs(h.state.entry.rows[0].central.outer-16.6667)<1e-6);assert.ok(curved>h.state.entry.rows[0].central.outer);
});

test('rendering samples the measurement curve but exposes only original editable anchor handles',t=>{
  const h=harness(t);h.editor.open({start:true});h.shape();h.mode('vertices');
  let path=[],arcs=0;const strokes=[];const ctx={save(){},restore(){},beginPath(){path=[];},moveTo(x,y){path.push({x,y});},lineTo(x,y){path.push({x,y});},closePath(){},fill(){},stroke(){if(path.length>4)strokes.push(structuredClone(path));},fillRect(){},fillText(){},measureText(){return {width:30};},arc(){arcs++;}};
  h.editor.draw(ctx);const expected=sampleGpTraceContour(h.state.entry.traceData.central.polygons[0],.65);
  assert.deepEqual(strokes[0],expected);assert.equal(arcs,4);assert.ok(expected.length>h.state.entry.traceData.central.polygons[0].length);
});

test('curve settings follow their individual regions and are kept when another region is deleted',t=>{
  const h=harness(t);h.layer('peripheral');h.shape([120,120,260,260]);h.curve('linear');h.click('add');h.curve('smooth');h.change('roundness','1');h.shape([300,180,330,220]);
  assert.deepEqual(h.state.entry.traceData.peripheral.smoothing,[0,1]);h.change('region','0');assert.equal(h.state.entry.traceUi.smoothing,0);
  h.click('delete');assert.deepEqual(h.state.entry.traceData.peripheral.smoothing,[1]);h.change('region','0');assert.equal(h.state.entry.traceUi.smoothing,1);h.click('undo');assert.deepEqual(h.state.entry.traceData.peripheral.smoothing,[0,1]);
});

test('closed undecided scotomas survive reopen and block all completion paths without assuming a depth',t=>{
  const h=harness(t);h.layer('scotomas');assert.equal(h.get('add').textContent,'暗点を追加');h.shape([210,180,230,210]);
  const draft=structuredClone(h.state.entry.traceUi.draft);assert.equal(h.state.entry.traceUi.awaitingDepth,true);assert.equal(h.editor.isEditing(),false);assert.equal(h.state.entry.traceUi.depth,'');assert.equal(h.state.entry.traceData.scotomas.regions.length,0);
  h.click('dark-confirm');h.emit(h.get('apply'),'click');h.emit(h.get('absent'),'click');h.click('auto');h.layer('central');h.click('add');
  assert.equal(h.state.entry.traceUi.layer,'scotomas');assert.deepEqual(h.state.entry.traceUi.draft,draft);assert.equal(h.state.applies,0);assert.equal(h.state.entry.traceData.scotomas.absent,false);
  h.editor.stopEditing();h.editor.open({start:true});assert.equal(h.state.entry.traceUi.awaitingDepth,true);assert.equal(h.state.editing,false);assert.equal(h.get('depth-wrap').hidden,false);
  h.depth('i4-or-more');assert.equal(h.state.entry.traceData.scotomas.regions.length,0);h.click('dark-confirm');assert.equal(h.state.entry.traceData.scotomas.regions[0].depth,'i4-or-more');assert.equal(h.state.entry.traceDraftPending,false);assert.equal(h.get('add').textContent,'次の暗点を追加');assert.match(h.get('result').textContent,/暗点1を確定/);assert.equal(h.get('dark-complete').hidden,false);assert.deepEqual(h.get('dark-complete').scrolls,[{block:'start',behavior:'instant'}]);
});

test('undo restores an open editable dark draft and redo restores its closed pending decision',t=>{
  const h=harness(t);h.layer('scotomas');h.shape([210,180,230,210]);const original=structuredClone(h.state.entry.traceUi.draft);
  h.click('undo');assert.equal(h.state.entry.traceUi.awaitingDepth,false);assert.equal(h.editor.isEditing(),true);assert.deepEqual(h.state.entry.traceUi.draft,original);
  h.click('redo');assert.equal(h.state.entry.traceUi.awaitingDepth,true);assert.equal(h.editor.isEditing(),false);h.depth('i2-or-more');h.click('dark-confirm');
  h.click('undo');assert.equal(h.state.entry.traceData.scotomas.regions.length,0);assert.equal(h.state.entry.traceUi.awaitingDepth,true);assert.equal(h.state.entry.traceUi.depth,'i2-or-more');assert.equal(h.state.entry.traceDraftPending,true);
  h.click('redo');assert.equal(h.state.entry.traceData.scotomas.regions.length,1);assert.equal(h.state.entry.traceUi.awaitingDepth,false);assert.equal(h.state.entry.traceDraftPending,false);
});

test('a closed pending dark outline can be revised through its anchors before explicit confirmation',t=>{
  const h=harness(t);h.layer('scotomas');h.shape([210,180,230,210]);h.click('dark-revise');
  assert.equal(h.state.entry.traceUi.draftEditing,true);assert.equal(h.state.entry.traceUi.mode,'vertices');assert.equal(h.editor.isEditing(),true);
  h.point(210,180);h.emit(h.canvas,'pointermove',{clientX:208,clientY:178,pointerId:1,isPrimary:true});h.emit(h.canvas,'pointerup',{clientX:208,clientY:178,pointerId:1,isPrimary:true});
  assert.deepEqual(h.state.entry.traceUi.draft[0],{x:208,y:178});assert.equal(h.state.entry.traceData.scotomas.regions.length,0);h.click('close');
  assert.equal(h.state.entry.traceUi.awaitingDepth,true);h.depth('i2-or-more');h.click('dark-confirm');assert.deepEqual(h.state.entry.traceData.scotomas.regions[0].points[0],{x:208,y:178});assert.deepEqual(h.state.entry.traceData.scotomas.regions[0].points.at(-1),{x:208,y:178});
});

test('freehand dark confirmation keeps exactly the closed preview anchors and curve setting',t=>{
  const h=harness(t);h.layer('scotomas');h.mode('freehand');
  h.point(210,180);for(const [x,y] of [[220,178],[230,180],[233,190],[230,210],[220,213],[210,210]])h.emit(h.canvas,'pointermove',{clientX:x,clientY:y,pointerId:1,isPrimary:true});h.emit(h.canvas,'pointerup',{clientX:210,clientY:210,pointerId:1,isPrimary:true});
  h.click('close');const pending=structuredClone(h.state.entry.traceUi.draft),preview=sampleGpTraceContour([...pending,{...pending[0]}],h.state.entry.traceUi.smoothing);
  h.depth('i2-or-more');h.click('dark-confirm');const region=h.state.entry.traceData.scotomas.regions[0];assert.deepEqual(region.points,[...pending,{...pending[0]}]);assert.deepEqual(sampleGpTraceContour(region.points,region.smoothing),preview);
});

test('finishing a confirmed dark region routes skipped red and blue confirmations without losing outlines',t=>{
  const h=harness(t);h.editor.open({start:true});h.shape();h.layer('peripheral');h.shape([120,120,280,280]);h.layer('scotomas');h.darkShape([210,180,230,210],'i2-or-more');
  const red=structuredClone(h.state.entry.traceData.central.polygons),blue=structuredClone(h.state.entry.traceData.peripheral.polygons),dark=structuredClone(h.state.entry.traceData.scotomas.regions);
  assert.equal(h.get('apply').disabled,false);assert.match(h.get('apply').textContent,/赤.*確認へ/);assert.match(h.get('finish-status').textContent,/赤.*未確認/);assert.match(h.get('dark-complete').textContent,/確認が残って/);
  h.click('apply');assert.equal(h.state.applies,0);assert.equal(h.state.entry.traceUi.layer,'central');assert.equal(h.state.entry.traceData.scotomas.reviewed,true);assert.equal(h.state.entry.traceData.central.reviewed,false);assert.equal(h.state.entry.traceData.peripheral.reviewed,false);assert.equal(h.get('next').focused,true);
  assert.deepEqual(h.state.entry.traceData.central.polygons,red);assert.deepEqual(h.state.entry.traceData.peripheral.polygons,blue);assert.deepEqual(h.state.entry.traceData.scotomas.regions,dark);
  h.click('next');assert.equal(h.state.entry.traceUi.layer,'peripheral');assert.equal(h.state.entry.traceData.peripheral.reviewed,false);h.click('next');assert.equal(h.state.entry.traceUi.layer,'scotomas');assert.equal(h.get('apply').textContent,'暗点の入力を終えて角度を計算');h.click('apply');assert.equal(h.state.applies,1);
});

test('finishing dark input never converts missing red or blue contours to an implicit absence',t=>{
  const h=harness(t);h.layer('scotomas');h.darkShape([210,180,230,210],'i4-or-more');h.click('apply');
  assert.equal(h.state.applies,0);assert.equal(h.state.entry.traceUi.layer,'central');assert.equal(h.editor.isEditing(),true);assert.equal(h.state.entry.traceData.central.polygons.length,0);assert.equal(h.state.entry.traceData.central.absent,false);assert.equal(h.state.entry.traceData.central.reviewed,false);assert.equal(h.state.entry.traceData.peripheral.absent,false);assert.equal(h.state.entry.rows,null);assert.equal(h.state.entry.traceData.scotomas.regions.length,1);
  h.click('absent');assert.equal(h.state.entry.traceUi.layer,'peripheral');assert.equal(h.state.entry.traceData.central.absent,true);assert.equal(h.state.entry.traceData.peripheral.absent,false);assert.equal(h.state.applies,0);
});

test('finish guides unresolved multiple I4 regions to explicit calculation-region selection',t=>{
  const h=harness(t);h.editor.open({start:true});h.shape();h.review();h.shape([120,120,280,280]);h.click('add');h.shape([310,170,335,210]);h.layer('scotomas');h.darkShape([210,180,230,210],'i2-or-more');
  assert.match(h.get('apply').textContent,/青.*確認へ/);h.click('apply');assert.equal(h.state.entry.traceUi.layer,'peripheral');assert.equal(h.state.entry.traceData.peripheral.calculationRegionIndex,null);assert.equal(h.get('main-region').focused,true);assert.equal(h.get('next').disabled,true);assert.equal(h.state.applies,0);
  h.change('main-region','0');h.click('next');h.click('apply');assert.equal(h.state.applies,1);assert.equal(h.state.entry.traceData.peripheral.calculationRegionIndex,0);
});

test('finish guides a short draft back to the photo and closes a complete draft without guessing depth',t=>{
  const h=harness(t);h.editor.open({start:true});h.shape();h.review();h.shape([120,120,280,280]);h.review();
  h.point(210,180);h.point(230,180);const short=structuredClone(h.state.entry.traceUi.draft),revision=h.state.entry.traceData.revision;
  assert.equal(h.get('apply').disabled,false);assert.match(h.get('apply').textContent,/囲みを続ける/);assert.match(h.get('finish-status').textContent,/3点以上/);h.click('apply');assert.deepEqual(h.state.entry.traceUi.draft,short);assert.equal(h.state.entry.traceData.revision,revision);assert.equal(h.state.applies,0);assert.equal(h.editor.isEditing(),true);
  h.point(230,210);h.point(210,210);h.point(210,180);assert.equal(h.state.entry.traceUi.awaitingDepth,false);assert.equal(h.get('apply').textContent,'囲みを閉じて次へ');h.click('apply');
  assert.equal(h.state.entry.traceUi.awaitingDepth,true);assert.equal(h.state.entry.traceUi.depth,'');assert.equal(h.state.entry.traceData.scotomas.regions.length,0);assert.equal(h.get('apply').textContent,'暗点の見え方を選ぶ');h.click('apply');
  assert.equal(h.mount.querySelectorAll('[data-gpt-depth]')[0].focused,true);assert.equal(h.state.entry.traceUi.depth,'');assert.equal(h.state.applies,0);
  h.depth('i2-or-more');assert.equal(h.get('apply').textContent,'暗点の確定へ');h.click('apply');assert.equal(h.get('dark-confirm').focused,true);assert.equal(h.state.entry.traceData.scotomas.regions.length,0);assert.equal(h.state.applies,0);
  h.click('dark-confirm');h.click('apply');assert.equal(h.state.applies,1);assert.equal(h.state.entry.traceData.scotomas.regions[0].depth,'i2-or-more');
});

test('finish with an unknown legacy depth only opens its explicit choice and retains its old assignment',t=>{
  const h=harness(t);h.editor.open({start:true});h.shape();h.review();h.shape([120,120,280,280]);h.review();
  const region={points:[{x:210,y:180},{x:230,y:180},{x:230,y:210},{x:210,y:210},{x:210,y:180}],appliesTo:'peripheral'};
  h.state.entry.traceData.scotomas={regions:[region],reviewed:false,absent:false};h.editor.refresh();h.click('apply');
  assert.equal(h.state.applies,0);assert.equal(h.state.entry.traceUi.selected,0);assert.equal(h.state.entry.traceUi.depth,'');assert.equal(Object.hasOwn(region,'depth'),false);assert.equal(region.appliesTo,'peripheral');assert.equal(h.mount.querySelectorAll('[data-gpt-depth]')[0].focused,true);
});

test('a zero-point extra region does not block finish or add a phantom dark region',t=>{
  const h=harness(t);h.editor.open({start:true});h.shape();h.review();h.shape([120,120,280,280]);h.review();h.darkShape([210,180,230,210],'i4-or-more');const region=structuredClone(h.state.entry.traceData.scotomas.regions);
  h.click('add');assert.equal(h.state.entry.traceUi.draft.length,0);assert.equal(h.state.entry.traceUi.depth,'');assert.equal(h.get('apply').disabled,false);h.click('apply');assert.equal(h.state.applies,1);assert.deepEqual(h.state.entry.traceData.scotomas.regions,region);
});

test('finish actions respect busy and invalidated calibration guards without mutating the pending draft',t=>{
  const h=harness(t);h.layer('scotomas');h.shape([210,180,230,210]);h.depth('i2-or-more');const draft=structuredClone(h.state.entry.traceUi.draft),revision=h.state.entry.traceData.revision;
  h.editor.setBusy(true);assert.equal(h.get('apply').disabled,true);h.emit(h.get('apply'),'click');assert.deepEqual(h.state.entry.traceUi.draft,draft);assert.equal(h.state.entry.traceData.revision,revision);assert.equal(h.state.applies,0);
  h.editor.setBusy(false);h.state.entry.aligned=false;h.editor.refresh();assert.equal(h.get('apply').disabled,true);assert.match(h.get('finish-status').textContent,/30°/);h.emit(h.get('apply'),'click');assert.deepEqual(h.state.entry.traceUi.draft,draft);assert.equal(h.state.entry.traceData.scotomas.regions.length,0);
  h.state.entry.aligned=true;h.editor.refresh();assert.equal(h.get('apply').disabled,false);h.click('apply');assert.equal(h.get('dark-confirm').focused,true);assert.equal(h.state.entry.traceUi.awaitingDepth,true);assert.equal(h.state.applies,0);
});
