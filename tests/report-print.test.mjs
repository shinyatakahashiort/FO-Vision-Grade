import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {setupReportPrinting} from '../dist/report-print.js';
import {reportFixture} from './helpers/report-fixture.mjs';

// The controller's browser contracts are exercised without adding a DOM library.
// Layout, real share sheets and native printing remain browser/device QA concerns.
class Element extends EventTarget {
  constructor(id='') {
    super();this.id=id;this.hidden=false;this.disabled=false;this.open=false;
    this.textContent='';this.children=[];this.scrollTop=0;this.focusCount=0;
  }
  removeAttribute(name){delete this[name];}
  replaceChildren(...children){this.children=children;}
  showModal(){this.open=true;}
  close(){this.open=false;this.dispatchEvent(new Event('close'));}
  focus(){this.focusCount++;}
}

function deferred(){
  let resolve,reject;
  const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
  return {promise,resolve,reject};
}
const pdf=report=>new Blob([report],{type:'application/pdf'});

function harness(t,{makeReport=()=> '記録：右眼 26 dB以上、左眼 <0',makeReportData,createPdf=async report=>pdf(report),canShare=true,shareImpl=()=>Promise.resolve(),timeoutMs=20}={}){
  const ids=['print-dialog','print-preview','report-pdf-download','report-pdf-open','report-pdf-share','report-save-help','report-pdf-status','report-pdf-retry','report-print-status','print-only','print-report','report-native-print','close-print'];
  const elements=Object.fromEntries(ids.map(id=>[id,new Element(id)]));
  for(const id of ['report-pdf-download','report-pdf-open','report-pdf-share','report-pdf-retry','report-save-help'])elements[id].hidden=true;
  const wrapper=new Element('print-preview-wrap');wrapper.scrollTop=200;
  elements['print-dialog'].querySelector=selector=>{
    assert.equal(selector,'.print-preview-wrap');return wrapper;
  };
  const calls={create:[],canShare:[],share:[],print:[],revoke:[]},urls=new Map();
  let clickDepth=0,clock=0,timerId=0,urlId=0;
  const timers=new Map();
  const window=new EventTarget();
  window.print=()=>calls.print.push(elements['print-only'].children.map(child=>child.textContent).join(''));
  const globals={
    document:{getElementById:id=>elements[id],createElement:tag=>new Element(tag)},
    window,
    navigator:{
      canShare(data){calls.canShare.push(data);return typeof canShare==='function'?canShare(data):canShare;},
      share(data){calls.share.push({data,duringClick:clickDepth>0});return shareImpl(data);}
    }
  };
  for(const [name,value] of Object.entries(globals)){
    const descriptor=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{value,writable:true,configurable:true});
    t.after(()=>descriptor?Object.defineProperty(globalThis,name,descriptor):delete globalThis[name]);
  }
  t.mock.method(globalThis,'setTimeout',(callback,delay=0)=>{
    const id=++timerId;timers.set(id,{at:clock+delay,callback});return id;
  });
  t.mock.method(globalThis,'clearTimeout',id=>timers.delete(id));
  t.mock.method(URL,'createObjectURL',blob=>{const url=`blob:test-report-${++urlId}`;urls.set(url,blob);return url;});
  t.mock.method(URL,'revokeObjectURL',url=>{calls.revoke.push(url);urls.delete(url);});
  setupReportPrinting({makeReport,makeReportData,timeoutMs,createPdf(report,options){
    calls.create.push({report,...options});return createPdf(report,options);
  }});
  return {
    elements,wrapper,calls,urls,window,
    click(id){
      const element=elements[id];if(element.disabled)return;
      clickDepth++;try{element.dispatchEvent(new Event('click'));}finally{clickDepth--;}
    },
    advance(ms){
      const until=clock+ms;
      while(true){
        const next=[...timers].filter(([,timer])=>timer.at<=until).sort((a,b)=>a[1].at-b[1].at)[0];
        if(!next)break;
        const [id,timer]=next;clock=timer.at;timers.delete(id);timer.callback();
      }
      clock=until;
    }
  };
}

test('sharing calls the native API synchronously with the already prepared File',async t=>{
  const sharing=deferred(),h=harness(t,{shareImpl:()=>sharing.promise});
  h.click('print-report');
  assert.equal(h.elements['report-pdf-share'].hidden,true);
  assert.equal(h.wrapper.scrollTop,0);
  await nextTurn();
  const file=h.calls.canShare[0].files[0],url=h.elements['report-pdf-download'].href;
  assert.ok(file instanceof File);
  assert.equal(file.type,'application/pdf');
  assert.match(file.name,/^FO_vision_report_\d+\.pdf$/);
  assert.equal(await file.text(),h.calls.create[0].report);
  assert.equal(h.elements['report-pdf-share'].hidden,false);

  h.click('report-pdf-share');
  // Assert before a microtask/next turn: any await before share() breaks this.
  assert.equal(h.calls.share.length,1);
  assert.equal(h.calls.share[0].duringClick,true);
  assert.equal(h.calls.share[0].data.files[0],file);
  assert.equal(h.calls.create.length,1);
  assert.equal(h.elements['report-pdf-share'].disabled,true);
  h.click('report-pdf-share');
  assert.equal(h.calls.share.length,1,'a second tap must not start a second share');

  sharing.resolve();await nextTurn();
  assert.equal(h.elements['report-pdf-share'].disabled,false);
  assert.equal(h.elements['report-pdf-download'].href,url);
  assert.equal(h.elements['report-pdf-open'].href,url);
});

test('unsupported file sharing retains both PDF links',async t=>{
  const h=harness(t,{canShare:false});
  h.click('print-report');await nextTurn();
  assert.equal(h.elements['report-pdf-share'].hidden,true);
  for(const id of ['report-pdf-download','report-pdf-open']){
    assert.equal(h.elements[id].hidden,false);
    assert.ok(h.urls.has(h.elements[id].href));
  }
  assert.equal(h.elements['report-pdf-download'].href,h.elements['report-pdf-open'].href);
  assert.equal(h.elements['report-pdf-retry'].hidden,true);
  assert.match(h.elements['report-pdf-status'].textContent,/準備ができました/);
});

for(const name of ['AbortError','NotAllowedError']){
  test(`${name} while sharing retains the prepared PDF and permits another attempt`,async t=>{
    const h=harness(t,{shareImpl:()=>Promise.reject(new DOMException('share stopped',name))});
    h.click('print-report');await nextTurn();
    const url=h.elements['report-pdf-download'].href;
    h.click('report-pdf-share');await nextTurn();
    for(const id of ['report-pdf-download','report-pdf-open']){
      assert.equal(h.elements[id].hidden,false);
      assert.equal(h.elements[id].href,url);
    }
    assert.equal(h.elements['report-pdf-share'].hidden,false);
    assert.equal(h.elements['report-pdf-share'].disabled,false);
    assert.equal(h.elements['report-pdf-retry'].hidden,true);
    assert.equal(h.calls.create.length,1);
    assert.doesNotMatch(h.elements['report-pdf-status'].textContent,/PDFを作成できません/);
    assert.match(h.elements['report-pdf-status'].textContent,name==='AbortError'?/共有は完了していません/:/共有画面を開けません/);
  });
}

test('generation timeout aborts, preserves the report, ignores late progress and allows retry',async t=>{
  const jobs=[];
  const h=harness(t,{createPdf:()=>{const job=deferred();jobs.push(job);return job.promise;}});
  h.click('print-report');
  const first=h.calls.create[0],report=h.elements['print-preview'].textContent;
  first.onProgress({page:1,total:3});
  assert.match(h.elements['report-pdf-status'].textContent,/1 \/ 3ページ/);
  h.advance(20);await nextTurn();
  assert.equal(first.signal.aborted,true);
  assert.equal(h.elements['report-pdf-retry'].hidden,false);
  assert.equal(h.elements['print-preview'].textContent,report);
  const stopped=h.elements['report-pdf-status'].textContent;
  assert.match(stopped,/停止しました/);

  first.onProgress({page:2,total:3});
  jobs[0].resolve(pdf('late result'));await nextTurn();
  assert.equal(h.elements['report-pdf-status'].textContent,stopped);
  assert.equal(h.elements['report-pdf-download'].hidden,true);
  assert.equal(h.urls.size,0);

  h.click('report-pdf-retry');
  assert.equal(h.calls.create.length,2);
  assert.equal(h.calls.create[1].report,report);
  assert.equal(h.calls.create[1].signal.aborted,false);
  jobs[1].resolve(pdf(report));await nextTurn();
  assert.equal(h.elements['report-pdf-retry'].hidden,true);
  assert.equal(h.elements['report-pdf-download'].hidden,false);
  assert.match(h.elements['report-pdf-status'].textContent,/準備ができました/);
});

test('close and reopen aborts the old job and excludes its late PDF and progress',async t=>{
  const jobs=[];let report='前の記録：右眼 10';
  const h=harness(t,{makeReport:()=>report,createPdf:()=>{const job=deferred();jobs.push(job);return job.promise;}});
  h.click('print-report');
  const old=h.calls.create[0];
  h.click('close-print');
  assert.equal(old.signal.aborted,true);
  assert.equal(h.elements['print-dialog'].open,false);
  assert.equal(h.elements['print-preview'].textContent,'');
  assert.equal(h.elements['print-report'].focusCount,1);

  report='新しい記録：左眼 27';h.click('print-report');
  jobs[1].resolve(pdf(report));await nextTurn();
  const newUrl=h.elements['report-pdf-download'].href,ready=h.elements['report-pdf-status'].textContent;
  old.onProgress({page:9,total:10});jobs[0].resolve(pdf('古い結果'));await nextTurn();
  assert.equal(h.elements['print-preview'].textContent,report);
  assert.equal(h.elements['report-pdf-status'].textContent,ready);
  assert.equal(h.elements['report-pdf-download'].href,newUrl);
  assert.equal(await h.urls.get(newUrl).text(),report);
  assert.equal(h.urls.size,1,'the stale result must not create a Blob URL');
  assert.equal(h.elements['report-pdf-retry'].hidden,true);
});

test('a share completion from a closed record cannot overwrite the next record',async t=>{
  const sharing=deferred();let report='記録A';
  const h=harness(t,{makeReport:()=>report,shareImpl:()=>sharing.promise});
  h.click('print-report');await nextTurn();h.click('report-pdf-share');
  const oldUrl=h.elements['report-pdf-download'].href;
  h.click('close-print');report='記録B';h.click('print-report');await nextTurn();
  const newUrl=h.elements['report-pdf-download'].href,ready=h.elements['report-pdf-status'].textContent;
  sharing.reject(new DOMException('old share rejected','NotAllowedError'));await nextTurn();
  assert.equal(h.elements['report-pdf-status'].textContent,ready);
  assert.equal(h.elements['report-pdf-download'].href,newUrl);
  assert.equal(h.elements['report-pdf-share'].disabled,false);
  assert.equal(h.urls.has(oldUrl),true,'an opening viewer needs time to consume the old URL');
  h.advance(60000);
  assert.deepEqual(h.calls.revoke,[oldUrl]);
  assert.equal(h.urls.has(newUrl),true);
});

test('preview, generated PDF and native print share one snapshot; closed-dialog beforeprint uses current data',async t=>{
  let report='記録A：右眼 26、左眼 <0';
  const h=harness(t,{makeReport:()=>report});
  h.click('print-report');await nextTurn();
  const snapshot=report;
  report='記録B：変更後の入力値';
  h.click('report-native-print');
  h.window.dispatchEvent(new Event('beforeprint'));
  assert.equal(h.elements['print-preview'].textContent,snapshot);
  assert.equal(h.calls.create[0].report,snapshot);
  assert.equal(await h.urls.get(h.elements['report-pdf-download'].href).text(),snapshot);
  assert.deepEqual(h.calls.print,[snapshot]);
  assert.equal(h.elements['print-only'].children[0].textContent,snapshot);

  h.click('close-print');h.window.dispatchEvent(new Event('beforeprint'));
  assert.equal(h.elements['print-only'].children[0].textContent,report);
});

test('structured preview, PDF retry, native print and share use one detached data snapshot',async t=>{
  const model=structuredClone(reportFixture);let snapshots=0,attempts=0;
  const h=harness(t,{
    makeReport:()=>{throw new Error('the structured builder supplies the entire snapshot');},
    makeReportData:()=>{snapshots++;return model;},
    createPdf:report=>++attempts===1?Promise.reject(new Error('first encoder failed')):Promise.resolve(pdf(JSON.stringify(report)))
  });
  h.click('print-report');await nextTurn();
  const preview=h.elements['print-preview'].innerHTML;
  assert.match(preview,/report-grade-grid/);
  assert.match(preview,/免責事項・確認事項/);
  assert.equal(h.elements['report-pdf-retry'].hidden,false);
  model.handbook.combined.grade='変更後';model.inputs[0].value='変更後';model.notes.push('後からの追記');
  h.click('report-pdf-retry');await nextTurn();
  assert.equal(snapshots,1);
  assert.deepEqual(h.calls.create[0].report,h.calls.create[1].report);
  assert.equal(h.calls.create[1].report.handbook.combined.grade,'1級');
  assert.equal(h.elements['print-preview'].innerHTML,preview);
  h.click('report-native-print');
  assert.equal(h.elements['print-only'].children[0].innerHTML,preview);
  h.window.dispatchEvent(new Event('beforeprint'));
  assert.equal(h.elements['print-only'].children[0].innerHTML,preview);
  h.click('report-pdf-share');
  assert.equal(h.calls.share[0].duringClick,true);
  const shared=JSON.parse(await h.calls.share[0].data.files[0].text());
  assert.equal(shared.handbook.combined.grade,'1級');
  assert.equal(shared.notes.includes('後からの追記'),false);
});
