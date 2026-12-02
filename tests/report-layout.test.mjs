import test from 'node:test';
import assert from 'node:assert/strict';
import {snapshotReport,reportSections,renderReportHtml,wrapReportText,layoutStructuredReport,REPORT_PAGE} from '../dist/report-layout.js';
import {reportFixture} from './helpers/report-fixture.mjs';

const measure=(text,{fontSize})=>[...text].reduce((width,character)=>width+fontSize*(/[\u0000-\u007f]/.test(character)?.55:1),0);
const clone=()=>structuredClone(reportFixture);
function assertFits(pages){
  for(const page of pages)for(const command of page){
    assert.ok(Number.isFinite(command.y));
    if(command.footer)continue;
    assert.ok(command.y>=REPORT_PAGE.margin);
    if(command.type==='rect')assert.ok(command.y+command.height<=REPORT_PAGE.bottom+.01,JSON.stringify(command));
    else{
      assert.ok(command.y+command.fontSize<=REPORT_PAGE.bottom+.01,JSON.stringify(command));
      assert.ok(command.x+measure(command.text,command)<=REPORT_PAGE.width-REPORT_PAGE.margin+.01,JSON.stringify(command));
    }
  }
}

test('standard handbook and pension report keeps six grade cards on the first A4 page and grounds on the second',()=>{
  const pages=layoutStructuredReport(reportFixture,measure);
  assert.equal(pages.length,2);
  assert.deepEqual(pages[0].filter(command=>command.type==='text'&&command.fontSize>=19).map(command=>command.text),[
    reportFixture.title,'3級','2級','1級','2級相当','1級相当','1級相当'
  ]);
  assert.equal(pages[1].filter(command=>command.type==='text')[1].text,'判定の根拠・確認事項');
  assert.ok(pages[1].some(command=>command.text==='免責事項・確認事項'));
  assertFits(pages);
});

test('pending and allowance grades retain their supplied meaning instead of becoming numeric grades',()=>{
  const report=clone();
  report.pension.acuity.grade='数値基準に該当なし';
  report.pension.field.grade='判定保留';
  report.pension.combined.grade='治癒状態を確認';
  report.pension.allowance='障害手当金相当';
  const pages=layoutStructuredReport(report,measure),drawn=pages.flat().filter(command=>command.type==='text').map(command=>command.text).join('');
  for(const value of ['数値基準に該当なし','判定保留','治癒状態を確認','障害手当金相当'])assert.ok(drawn.includes(value),value);
  assertFits(pages);
});

test('full GP inputs, clinical-review grades and actual disclaimer text fit two A4 pages',()=>{
  const report=clone();report.method='GP（ゴールドマン）';
  report.inputs=[
    {label:'矯正視力',value:'右 0.15 ／ 左 0.02'},
    {label:'Ⅰ／4 周辺視野の総和',value:'右 中心10°内なし → 80°以下扱い ／ 左 80°'},
    {label:'Ⅰ／2 中心視野の総和',value:'右 中心10°内なし → 0° ／ 左 56°'},
    {label:'両眼中心視野角度',value:'42°'},
    {label:'両眼視野1/2以上欠損',value:'未評価'},
    {label:'年金：GPの5°面積条件',value:'未確認'},
    {label:'年金：GPの総合認定',value:'Ⅴ／4を含む医師の確認が必要'}
  ];
  for(const key of ['field','combined'])report.pension[key].grade='医師による確認が必要';
  report.pension.acuity.grade='治癒状態を確認';
  report.pension.basic='医師による確認が必要';report.pension.employee='医師による確認が必要';
  report.pension.allowance='治癒・症状固定の確認が必要';
  report.pension.reasons=['確認前の候補：1級相当 ／ 2級相当 ／ 3級相当 ／ 障害手当金相当 ／ 数値基準に該当なし'];
  report.notes.splice(4,0,'視力0.15：手帳は0.1に換算、年金は原値0.15で照合。');
  const pages=layoutStructuredReport(report,measure);
  assert.equal(pages.length,2);assertFits(pages);
  assert.ok(pages[0].some(command=>command.text==='治癒・症状固定'));
  assert.ok(pages[1].some(command=>command.text===report.sources.at(-1).url));
});

test('HTML escapes values and treats non-HTTP sources as plain text',()=>{
  const report=clone();
  report.title='<img src=x onerror="alert(1)">';
  report.inputs[0].value='左 <0 & "右"';
  report.pension.combined.grade='<script>bad()</script>';
  report.sources.push({label:'検証',url:'javascript:alert(1)'});
  const html=renderReportHtml(report);
  assert.doesNotMatch(html,/<img|<script|href="javascript:/i);
  assert.match(html,/&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(html,/左 &lt;0 &amp; &quot;右&quot;/);
  assert.match(html,/javascript:alert\(1\)/);
  assert.match(html,/href="https:\/\/www\.mhlw\.go\.jp/);
});

test('the structured snapshot is independent of later form/model mutations',()=>{
  const report=clone(),snapshot=snapshotReport(report),before=renderReportHtml(snapshot);
  report.inputs[0].value='変更';report.handbook.acuity.grade='変更';report.notes.push('後から追加');report.sources[0].url='https://changed.test';
  assert.equal(renderReportHtml(snapshot),before);
  assert.equal(snapshot.inputs[0].value,reportFixture.inputs[0].value);
  assert.equal(snapshot.pension.combined.grade,'1級相当');
});

test('long notes and URLs paginate with no clipped or dropped code points',()=>{
  const report=clone(),long='繰'.repeat(6000),url='https://example.test/'+('資料🟦'.repeat(400));
  report.notes=[long,'最後の確認事項'];report.sources=[{label:'長い参照URL',url}];
  const pages=layoutStructuredReport(report,measure);
  assert.ok(pages.length>2);assertFits(pages);
  const drawn=pages.flat().filter(command=>command.type==='text').map(command=>command.text);
  assert.equal(drawn.filter(line=>/^繰+$/.test(line)).join(''),long);
  assert.ok(drawn.includes('最後の確認事項'));
  const wrapped=wrapReportText(url,300,{fontSize:10,weight:400},measure);
  assert.equal(wrapped.join(''),url);
  assert.ok(wrapped.every(line=>measure(line,{fontSize:10})<=300));
});

test('an unusually tall input row splits safely and an empty detail section adds no blank page',()=>{
  const report={title:'長い入力の検証',inputs:[{label:'検査入力',value:'値'.repeat(5000)}]};
  const pages=layoutStructuredReport(report,measure);
  assert.ok(pages.length>1);assertFits(pages);
  assert.equal(pages.flat().filter(command=>command.type==='text'&&/^値+$/.test(command.text)).map(command=>command.text).join(''),'値'.repeat(5000));
  assert.equal(reportSections({title:'最小の記録'}).length,1);
  assert.equal(layoutStructuredReport({title:'最小の記録'},measure).length,1);
});
