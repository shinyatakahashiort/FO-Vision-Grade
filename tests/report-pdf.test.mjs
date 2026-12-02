import test from 'node:test';
import assert from 'node:assert/strict';
import {layoutReportText,encodeJpegPdf,createReportPdf} from '../dist/report-pdf.js';
import {reportFixture} from './helpers/report-fixture.mjs';

test('Japanese, angle signs, surrogate pairs and long URLs survive wrapping and pagination',()=>{
  const source=['FO 視覚障害 等級チェック','右眼 26 dB以上／左眼 <0・Ⅰ/4・10°・🟦','','https://example.test/'+('long-report-'.repeat(70)),...Array.from({length:100},(_,i)=>`確認 ${i+1}：右眼と左眼の値を保持`)].join('\n');
  const pages=layoutReportText(source,(text,{fontSize})=>[...text].length*fontSize);
  assert.ok(pages.length>2);
  const rows=pages.flat();
  source.split('\n').forEach((line,index)=>assert.equal(rows.filter(row=>row.sourceLine===index).map(row=>row.text).join(''),line));
  for(const page of pages){
    assert.equal(page[0].y,36);
    for(const row of page){assert.ok(row.y>=36&&row.y+row.fontSize<783.89);assert.ok([...row.text].length*row.fontSize<=523.28);}
  }
  assert.equal(rows[0].fontSize,16);assert.equal(rows[0].weight,700);
});

test('PDF xref offsets and stream lengths count binary bytes across multiple pages',async()=>{
  // Binary marker bytes exercise offsets independently of UTF-8 text length.
  const jpeg=new Uint8Array([255,216,255,224,0,8,128,10,13,0,255,217]);
  const blob=encodeJpegPdf([{width:12,height:17,data:jpeg},{width:24,height:34,data:jpeg}]);
  assert.equal(blob.type,'application/pdf');
  const bytes=Buffer.from(await blob.arrayBuffer()),text=bytes.toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4\n'));
  assert.match(text,/\/Type \/Pages \/Count 2 \/Kids \[3 0 R 6 0 R\]/);
  const startxref=Number(/startxref\n(\d+)\n%%EOF/.exec(text)[1]);
  assert.equal(bytes.subarray(startxref,startxref+4).toString(),'xref');
  const records=text.slice(startxref).split('\n').slice(3,11);
  assert.equal(records.length,8);
  for(let id=1;id<=8;id++){
    const offset=Number(records[id-1].slice(0,10));
    assert.equal(bytes.subarray(offset,offset+7).toString(),`${id} 0 obj`);
  }
  for(const match of text.matchAll(/\/Filter \/DCTDecode \/Length (\d+) >>\nstream\n/g)){
    const begin=match.index+match[0].length,end=begin+Number(match[1]);
    assert.deepEqual(bytes.subarray(begin,end),Buffer.from(jpeg));
    assert.equal(bytes.subarray(end,end+10).toString(),'\nendstream');
  }
});

test('empty reports and invalid page images fail explicitly',()=>{
  assert.throws(()=>layoutReportText('',()=>0));
  assert.throws(()=>layoutReportText('記録',null));
  for(const pages of [[],null,[{width:0,height:1,data:new Uint8Array([1])}],[{width:1,height:1,data:new Uint8Array()}]])assert.throws(()=>encodeJpegPdf(pages));
});

const JPEG=new Uint8Array([255,216,255,224,0,8,128,10,13,0,255,217]);
const DATA_URL='data:image/jpeg;base64,'+Buffer.from(JPEG).toString('base64');
const turn=()=>new Promise(resolve=>setImmediate(resolve));
async function withBrowser(options,run){
  const previous=Object.getOwnPropertyDescriptor(globalThis,'document');
  const fixture={canvases:[],drawn:[],encodes:0,fallbacks:0,allocations:[]};
  const document={
    get fonts(){throw new Error('System font rendering must not wait on document webfonts');},
    createElement(type){
      assert.equal(type,'canvas');
      const context={font:'10px sans-serif',measureText:text=>({width:[...text].length*Number(/([\d.]+)px/.exec(context.font)[1])}),
        fillText:text=>fixture.drawn.push(text),fillRect(){},scale(){},beginPath(){},moveTo(){},lineTo(){},stroke(){}};
      let width=300,height=150;
      const canvas={get width(){return width;},set width(value){width=value;fixture.allocations.push({width,height});},
        get height(){return height;},set height(value){height=value;fixture.allocations.push({width,height});},
        getContext:()=>context,
        toBlob:Object.hasOwn(options,'toBlob')?options.toBlob:callback=>{fixture.encodes++;callback(new Blob([JPEG],{type:'image/jpeg'}));},
        toDataURL:()=>{fixture.fallbacks++;return options.dataURL??DATA_URL;}
      };
      fixture.canvases.push(canvas);return canvas;
    }
  };
  Object.defineProperty(globalThis,'document',{configurable:true,value:document});
  try{return await run(fixture);}finally{if(previous)Object.defineProperty(globalThis,'document',previous);else delete globalThis.document;}
}

test('system fonts render all pages at 150 dpi without awaiting unrelated fonts, with progress and one released canvas',async()=>{
  await withBrowser({},async fixture=>{
    const report=['FO 視覚障害 等級チェック','改ページ確認',...Array.from({length:90},(_,i)=>`確認${i+1}：右眼26 dB以上・左眼<0・10°`)].join('\n');
    const progress=[];
    const pdf=await createReportPdf(report,{onProgress:value=>progress.push(value)});
    const text=Buffer.from(await pdf.arrayBuffer()).toString('latin1');
    assert.match(text,/\/Type \/Pages \/Count 3 /);
    assert.equal((text.match(/\/Width 1241 \/Height 1754/g)||[]).length,3);
    assert.deepEqual(fixture.drawn.filter(line=>/^確認\d+：/.test(line)),report.split('\n').slice(2));
    assert.deepEqual(progress.filter(value=>value.stage==='render').map(({page,total})=>[page,total]),[[1,3],[2,3],[3,3]]);
    assert.equal(progress[0].stage,'layout');assert.equal(progress.at(-1).stage,'encode');
    assert.equal(fixture.canvases.length,1);assert.equal(fixture.encodes,3);assert.equal(fixture.fallbacks,0);
    assert.ok(fixture.allocations.every(({width,height})=>width<=1241&&height<=1754));
    assert.deepEqual([fixture.canvases[0].width,fixture.canvases[0].height],[1,1]);
  });
});

test('missing, null, throwing and incompatible blob APIs fall back to the same JPEG canvas',async()=>{
  const cases=[
    {toBlob:undefined},
    {toBlob:callback=>callback(null)},
    {toBlob:()=>{throw new Error('encoder unavailable');}},
    {toBlob:callback=>callback({type:'image/jpeg'})},
    {toBlob:callback=>callback({type:'image/jpeg',arrayBuffer:()=>Promise.reject(new Error('unavailable'))})},
    {toBlob:callback=>callback(new Blob([JPEG],{type:'image/png'}))}
  ];
  for(const options of cases)await withBrowser(options,async fixture=>{
    const pdf=await createReportPdf('FO 印刷\n右眼 26 dB以上／左眼 <0');
    const bytes=Buffer.from(await pdf.arrayBuffer());
    assert.equal(pdf.type,'application/pdf');assert.ok(bytes.includes(Buffer.from(JPEG)));
    assert.equal(fixture.fallbacks,1);assert.deepEqual([fixture.canvases[0].width,fixture.canvases[0].height],[1,1]);
  });
});

test('unfinished toBlob and arrayBuffer operations end their wait and use a JPEG fallback',async t=>{
  for(const mode of ['callback','arrayBuffer'])await t.test(mode,async t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const toBlob=mode==='callback'?()=>{}:callback=>callback({type:'image/jpeg',arrayBuffer:()=>new Promise(()=>{})});
    await withBrowser({toBlob},async fixture=>{
      const job=createReportPdf('FO 印刷\n左右眼の値を保持');
      t.mock.timers.tick(0);await turn();
      assert.equal(fixture.fallbacks,0);
      t.mock.timers.tick(1800);
      const pdf=await job;
      assert.equal(pdf.type,'application/pdf');assert.equal(fixture.fallbacks,1);
      assert.deepEqual([fixture.canvases[0].width,fixture.canvases[0].height],[1,1]);
    });
  });
});

test('abort ends a pending encoder, releases its canvas, and ignores late completion',async()=>{
  const controller=new AbortController(),progress=[];
  let complete,started;
  const ready=new Promise(resolve=>{started=resolve;});
  await withBrowser({toBlob:callback=>{complete=callback;started();}},async fixture=>{
    const job=createReportPdf('FO 印刷\n右眼 26 dB以上',{signal:controller.signal,onProgress:value=>progress.push(value)});
    await ready;controller.abort();
    await assert.rejects(job,{name:'AbortError'});
    const prior=progress.length;
    complete(new Blob([JPEG],{type:'image/jpeg'}));await turn();
    assert.equal(progress.length,prior);assert.ok(progress.every(value=>value.stage!=='encode'));
    assert.equal(fixture.fallbacks,0);assert.deepEqual([fixture.canvases[0].width,fixture.canvases[0].height],[1,1]);
  });
});

test('an already aborted request allocates no canvas and invalid JPEG fallback fails explicitly',async()=>{
  const controller=new AbortController();controller.abort();
  await withBrowser({},async fixture=>{
    await assert.rejects(createReportPdf('FO 印刷',{signal:controller.signal}),{name:'AbortError'});
    assert.equal(fixture.canvases.length,0);
  });
  for(const dataURL of ['data:,','data:image/png;base64,iVBORw0KGgo=','data:image/jpeg;base64,AAAA'])await withBrowser({toBlob:undefined,dataURL},async fixture=>{
    await assert.rejects(createReportPdf('FO 印刷'),/PDFの画像を作成できませんでした/);
    assert.deepEqual([fixture.canvases[0].width,fixture.canvases[0].height],[1,1]);
  });
});

test('structured grades and full disclaimer are rendered into the PDF without waiting on external fonts',async()=>{
  await withBrowser({},async fixture=>{
    const pdf=await createReportPdf(reportFixture);
    assert.equal(pdf.type,'application/pdf');
    for(const label of ['身体障害者手帳','障害年金','視力','視野','総合','3級','2級','1級','2級相当','1級相当','免責事項・確認事項'])assert.ok(fixture.drawn.includes(label),label);
    assert.ok(fixture.drawn.join('').includes(reportFixture.notes.at(-1)));
    assert.ok(fixture.drawn.join('').includes(reportFixture.sources[1].url));
    assert.deepEqual([fixture.canvases[0].width,fixture.canvases[0].height],[1,1]);
  });
});
