// One report model feeds the on-screen preview, native print and local PDF.
// This module formats supplied results; it never calculates or changes grades.
export const REPORT_PAGE=Object.freeze({width:595.28,height:841.89,margin:36,bottom:783.89});
export const REPORT_FONT='"Hiragino Kaku Gothic ProN","Hiragino Sans","Yu Gothic",Meiryo,"Noto Sans CJK JP","Noto Sans JP",sans-serif';
const COLORS={ink:'#162d3a',muted:'#536773',line:'#d8e2e7',soft:'#f4f7f9',handbook:'#17645c',handbookSoft:'#edf7f3',pension:'#275d95',pensionSoft:'#eef4fb'};
const text=value=>value===null||value===undefined?'':String(value);
const items=value=>(Array.isArray(value)?value:value===null||value===undefined?[]:[value]).map(text).filter(value=>value.trim());
const grade=value=>typeof value==='string'?{grade:value,detail:''}:{grade:text(value?.grade)||'未入力',detail:text(value?.detail)};
const rows=value=>(Array.isArray(value)?value:[]).map(row=>({label:text(row?.label),value:text(row?.value)}));

export function isStructuredReport(report){return !!report&&typeof report==='object'&&!Array.isArray(report);}

/** Copy every displayed field at opening time; later form edits cannot leak in. */
export function snapshotReport(report){
  if(typeof report==='string')return report;
  if(!isStructuredReport(report))throw new TypeError('印刷する記録がありません。');
  const normalizeSystem=(value,title)=>!value?null:{
    title:text(value.title)||title,acuity:grade(value.acuity),field:grade(value.field),combined:grade(value.combined),
    calculation:items(value.calculation),reasons:items(value.reasons),
    basic:text(value.basic),employee:text(value.employee),allowance:text(value.allowance),healing:text(value.healing)
  };
  return {
    title:text(report.title)||'FO 視覚障害 等級チェック',createdAt:text(report.createdAt),method:text(report.method),
    inputs:rows(report.inputs),handbook:normalizeSystem(report.handbook,'身体障害者手帳'),pension:normalizeSystem(report.pension,'障害年金'),
    notes:items(report.notes),sources:(Array.isArray(report.sources)?report.sources:[]).map(source=>({label:text(source?.label),url:text(source?.url)})),
    plainText:text(report.plainText)
  };
}

/** Shared semantic blocks keep both output paths complete and in the same order. */
export function reportSections(report){
  const model=snapshotReport(report);
  if(typeof model==='string')throw new TypeError('構造化された計算記録を指定してください。');
  const summary=[{type:'header',title:model.title,subtitle:'視力・視野と総合判定の記録',createdAt:model.createdAt,method:model.method}];
  if(model.inputs.length)summary.push({type:'table',title:'検査・入力値',rows:model.inputs});
  const detail=[];
  for(const [key,system] of [['handbook',model.handbook],['pension',model.pension]]){
    if(!system)continue;
    summary.push({type:'heading',text:system.title,theme:key});
    summary.push({type:'cards',theme:key,cards:[
      {label:'視力',grade:system.acuity.grade},{label:'視野',grade:system.field.grade},{label:'総合',grade:system.combined.grade}
    ]});
    const benefits=[['障害基礎年金',system.basic],['障害厚生年金',system.employee],['障害手当金',system.allowance],['治癒・症状固定',system.healing]].filter(([,value])=>value).map(([label,value])=>({label,value}));
    if(benefits.length)summary.push({type:'table',rows:benefits,compact:true});
    const grounds=[['視力の判定根拠',system.acuity.detail],['視野の判定根拠',system.field.detail],['総合判定の根拠',system.combined.detail]].filter(([,value])=>value).map(([label,value])=>({label,value}));
    if(grounds.length||system.calculation.length||system.reasons.length){
      detail.push({type:'heading',text:system.title,theme:key});
      if(grounds.length)detail.push({type:'table',rows:grounds});
      if(system.calculation.length)detail.push({type:'paragraphs',title:'計算の内訳',items:system.calculation});
      if(system.reasons.length)detail.push({type:'paragraphs',title:'確認事項',items:system.reasons});
    }
  }
  if(model.notes.length)detail.push({type:'paragraphs',title:'免責事項・確認事項',items:model.notes});
  if(model.sources.length)detail.push({type:'sources',title:'参照基準',sources:model.sources});
  const sections=[{kind:'summary',blocks:summary}];
  if(detail.length)sections.push({kind:'details',blocks:[{type:'header',title:'判定の根拠・確認事項',subtitle:model.title,createdAt:model.createdAt,method:''},...detail]});
  return sections;
}

export function escapeReportHtml(value){return text(value).replace(/[&<>"']/g,character=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));}
const safeHref=url=>/^https?:\/\//i.test(url)?escapeReportHtml(url):'';

export function renderReportHtml(report){
  if(typeof report==='string')return `<pre class="report-plain">${escapeReportHtml(report)}</pre>`;
  const escape=escapeReportHtml;
  const renderBlock=block=>{
    if(block.type==='header')return `<header class="report-heading"><p class="report-eyebrow">FO / 計算記録</p><h2>${escape(block.title)}</h2><p class="report-subtitle">${escape(block.subtitle)}</p><div class="report-meta">${block.createdAt?`<span>作成：${escape(block.createdAt)}</span>`:''}${block.method?`<span>視野検査：${escape(block.method)}</span>`:''}</div></header>`;
    if(block.type==='heading')return `<h3 class="report-system-title report-theme-${block.theme}">${escape(block.text)}</h3>`;
    if(block.type==='cards')return `<div class="report-grade-grid report-theme-${block.theme}">${block.cards.map((card,index)=>`<section class="report-grade-card${index===2?' report-grade-total':''}"><h4>${escape(card.label)}</h4><p class="report-grade-value${[...card.grade].length>8?' report-grade-long':[...card.grade].length>6?' report-grade-medium':''}">${escape(card.grade)}</p></section>`).join('')}</div>`;
    if(block.type==='table')return `<section class="report-table-section${block.compact?' report-table-compact':''}">${block.title?`<h3 class="report-section-title">${escape(block.title)}</h3>`:''}<dl class="report-data-list">${block.rows.map(row=>`<div class="report-data-row"><dt>${escape(row.label)}</dt><dd>${escape(row.value)}</dd></div>`).join('')}</dl></section>`;
    if(block.type==='paragraphs')return `<section class="report-text-section"><h3 class="report-section-title">${escape(block.title)}</h3>${block.items.map(item=>`<p>${escape(item)}</p>`).join('')}</section>`;
    if(block.type==='sources')return `<section class="report-text-section report-sources"><h3 class="report-section-title">${escape(block.title)}</h3>${block.sources.map(source=>`<p><span>${escape(source.label)}</span>${source.url?`<br>${safeHref(source.url)?`<a href="${safeHref(source.url)}">${escape(source.url)}</a>`:`<span>${escape(source.url)}</span>`}`:''}</p>`).join('')}</section>`;
    return '';
  };
  return `<article class="vision-report">${reportSections(report).map(section=>`<section class="report-sheet report-sheet-${section.kind}" aria-label="${section.kind==='summary'?'判定の概要':'判定の根拠と確認事項'}">${section.blocks.map(renderBlock).join('')}<footer class="report-sheet-footer">FO 視覚障害 等級チェック / 入力値に基づく参考結果</footer></section>`).join('')}</article>`;
}

/** Wrap by code points so a surrogate pair is never lost or cut in half. */
export function wrapReportText(value,maxWidth,style,measureWidth){
  const result=[];
  for(const line of text(value).replace(/\r\n?/g,'\n').split('\n')){
    let current='';
    for(const character of line){
      const next=current+character;
      if(current&&measureWidth(next,style)>maxWidth){result.push(current);current=character;}else current=next;
    }
    result.push(current);
  }
  return result;
}

/** A4 display list. Blocks move or split safely instead of shrinking the page. */
export function layoutStructuredReport(report,measureWidth){
  if(typeof measureWidth!=='function')throw new TypeError('文字幅を確認できません。');
  const {width,height,margin,bottom}=REPORT_PAGE,contentWidth=width-2*margin;
  const pages=[];let page,y;
  const newPage=()=>{page=[];pages.push(page);y=margin;};
  const ensure=height=>{if(y+height>bottom&&page.length)newPage();};
  const rect=(x,top,w,h,fill,border)=>page.push({type:'rect',x,y:top,width:w,height:h,fill,border});
  const put=(value,x,top,fontSize=10.5,weight=400,fill=COLORS.ink)=>page.push({type:'text',text:value,x,y:top,fontSize,weight,fill});
  const wrap=(value,max=contentWidth,fontSize=10.5,weight=400)=>wrapReportText(value,max,{fontSize,weight},measureWidth);
  const lines=(value,{x=margin,max=contentWidth,size=10.5,weight=400,color=COLORS.ink,leading=16,gap=0}={})=>{
    for(const line of wrap(value,max,size,weight)){ensure(leading);put(line,x,y,size,weight,color);y+=leading;}y+=gap;
  };
  const heading=(value,theme)=>{
    const color=COLORS[theme]||COLORS.ink;
    const wrapped=wrap(value,contentWidth-12,13,700);ensure(wrapped.length*19+28);y+=7;
    rect(margin,y,3,wrapped.length*19-2,color);
    for(const line of wrapped){put(line,margin+11,y,13,700,color);y+=19;}y+=7;
  };
  const tableRow=(row,index)=>{
    const labelWidth=116,padding=6,leading=14.5;
    const labelLines=wrap(row.label,labelWidth-padding*2,9.5,700),valueLines=wrap(row.value,contentWidth-labelWidth-padding*2,10.2,400);
    let offset=0;const count=Math.max(labelLines.length,valueLines.length);
    const fullHeight=count*leading+padding*2;
    if(fullHeight<=bottom-margin)ensure(fullHeight);
    while(offset<count){
      ensure(leading+padding*2);
      const capacity=Math.max(1,Math.floor((bottom-y-padding*2)/leading)),take=Math.min(count-offset,capacity),rowHeight=take*leading+padding*2;
      rect(margin,y,contentWidth,rowHeight,index%2===0?'#f5f8fa':'#ffffff');
      rect(margin,y+rowHeight-.5,contentWidth,.5,COLORS.line);
      for(let index=0;index<take;index++){
        if(labelLines[offset+index]!==undefined)put(labelLines[offset+index],margin+padding,y+padding+index*leading,9.5,700,COLORS.muted);
        if(valueLines[offset+index]!==undefined)put(valueLines[offset+index],margin+labelWidth+padding,y+padding+index*leading,10.2);
      }
      y+=rowHeight;offset+=take;if(offset<count)newPage();
    }
  };
  const prepareCards=block=>{
    const cardWidth=(contentWidth-20)/3;
    const cards=block.cards.map(card=>{
      const characters=[...card.grade],size=characters.length>8?16:characters.length>6?19:28;
      let cardLines=wrap(card.grade,cardWidth-22,size,700);
      // A one-character final line makes a pending result needlessly difficult
      // to read. Balance only when every resulting line still fits unchanged.
      if(!card.grade.includes('\n')&&cardLines.length>1&&[...cardLines.at(-1)].length<=2){
        const length=Math.ceil(characters.length/cardLines.length),balanced=[];
        for(let at=0;at<characters.length;at+=length)balanced.push(characters.slice(at,at+length).join(''));
        if(balanced.every(line=>measureWidth(line,{fontSize:size,weight:700})<=cardWidth-22))cardLines=balanced;
      }
      return {...card,size,lines:cardLines};
    });
    return {cards,cardWidth,cardHeight:Math.max(94,...cards.map(card=>44+card.lines.length*(card.size+7)+14))};
  };
  for(const section of reportSections(report)){
    newPage();
    for(const [blockIndex,block] of section.blocks.entries()){
      if(block.type==='header'){
        lines('FO / 計算記録',{size:9,weight:700,color:COLORS.muted,leading:13});
        lines(block.title,{size:19,weight:700,leading:25});
        lines(block.subtitle,{size:10.2,color:COLORS.muted,leading:15,gap:3});
        if(block.createdAt)lines(`作成：${block.createdAt}`,{size:9,color:COLORS.muted,leading:12});
        if(block.method)lines(`視野検査：${block.method}`,{size:10,weight:700,leading:14});
        y+=5;rect(margin,y,contentWidth,1.5,COLORS.ink);y+=10;
      }else if(block.type==='heading'){
        const next=section.blocks[blockIndex+1];
        if(next?.type==='cards')ensure(prepareCards(next).cardHeight+45);
        heading(block.text,block.theme);
      }
      else if(block.type==='cards'){
        const gap=10,{cards,cardWidth,cardHeight}=prepareCards(block);
        ensure(cardHeight+12);
        cards.forEach((card,index)=>{
          const x=margin+index*(cardWidth+gap),color=COLORS[block.theme];
          rect(x,y,cardWidth,cardHeight,index===2?COLORS[`${block.theme}Soft`]:'#ffffff',COLORS.line);
          rect(x,y,cardWidth,3,color);
          put(card.label,x+11,y+15,11,700,COLORS.muted);
          card.lines.forEach((line,lineIndex)=>put(line,x+11,y+39+lineIndex*(card.size+7),card.size,700,index===2?color:COLORS.ink));
        });
        y+=cardHeight+12;
      }else if(block.type==='table'){
        if(block.title){ensure(50);lines(block.title,{size:11,weight:700,leading:20});}
        block.rows.forEach(tableRow);y+=9;
      }else if(block.type==='paragraphs'){
        ensure(44);lines(block.title,{size:11,weight:700,leading:20});
        for(const item of block.items)lines(item,{leading:16,gap:6});
        y+=4;
      }else if(block.type==='sources'){
        ensure(44);lines(block.title,{size:11,weight:700,leading:20});
        for(const source of block.sources){
          ensure(30);if(source.label)lines(source.label,{size:9.5,weight:700,leading:15});
          if(source.url)lines(source.url,{size:8.5,color:COLORS.muted,leading:13});y+=6;
        }
      }
    }
  }
  pages.forEach((commands,index)=>{
    commands.push({type:'rect',x:margin,y:height-margin-10,width:contentWidth,height:.5,fill:COLORS.line,footer:true});
    commands.push({type:'text',text:'FO 視覚障害 等級チェック / 入力値に基づく参考結果',x:margin,y:height-margin,fontSize:8,weight:400,fill:COLORS.muted,footer:true});
    commands.push({type:'text',text:`${index+1} / ${pages.length}`,x:width-margin,y:height-margin,fontSize:8,weight:400,fill:COLORS.muted,align:'right',footer:true});
  });
  return pages;
}
