// Preview, native printing and PDF all retain the same report snapshot.
// A ready File can be shared directly from a tap, preserving user activation.
import {isStructuredReport,snapshotReport,renderReportHtml} from './report-layout.js?v=19';
const defaultCreatePdf=(report,options)=>import('./report-pdf.js?v=19').then(module=>module.createReportPdf(report,options));

export function setupReportPrinting({makeReport,makeReportData,createPdf=defaultCreatePdf,timeoutMs=20000}) {
  const $=id=>document.getElementById(id);
  const dialog=$('print-dialog'),preview=$('print-preview'),download=$('report-pdf-download');
  const open=$('report-pdf-open'),share=$('report-pdf-share'),saveHelp=$('report-save-help');
  const status=$('report-pdf-status'),retry=$('report-pdf-retry'),printStatus=$('report-print-status');
  let snapshot='',fileName='',generation=0,pdfUrl=null,pdfFile=null,activeJob=null;

  function releasePdf(){
    const previous=pdfUrl;pdfUrl=null;pdfFile=null;
    for(const link of [download,open]){link.hidden=true;link.removeAttribute('href');}
    share.hidden=true;share.disabled=false;saveHelp.hidden=true;saveHelp.textContent='';
    // Keep a URL alive briefly if a PDF viewer or download is already opening.
    if(previous)setTimeout(()=>URL.revokeObjectURL(previous),60000);
  }
  function cancelJob(){
    if(!activeJob)return;
    clearTimeout(activeJob.timer);activeJob.controller.abort();activeJob=null;
  }
  function captureReport(){
    const report=typeof makeReportData==='function'?makeReportData():makeReport();
    return snapshotReport(report);
  }
  function preparePreview(report){
    if(isStructuredReport(report))preview.innerHTML=renderReportHtml(report);
    else preview.textContent=report;
  }
  function preparePrint(report){
    const content=document.createElement(isStructuredReport(report)?'div':'pre');
    if(isStructuredReport(report))content.innerHTML=renderReportHtml(report);
    else content.textContent=report;
    $('print-only').replaceChildren(content);
  }
  async function preparePdf(){
    const current=++generation,report=snapshot;
    cancelJob();releasePdf();retry.hidden=true;status.textContent='PDFを作成しています…';
    const job={controller:new AbortController(),timer:null};activeJob=job;
    const deadline=new Promise((_,reject)=>{
      job.timer=setTimeout(()=>{
        const error=new Error('PDFの作成が完了しませんでした。');error.code='PDF_TIMEOUT';
        reject(error);job.controller.abort();
      },timeoutMs);
    });
    try{
      const blob=await Promise.race([createPdf(report,{
        signal:job.controller.signal,
        onProgress:({page,total})=>{
          if(current===generation&&dialog.open&&activeJob===job&&!job.controller.signal.aborted&&page&&total)status.textContent=`PDFを作成しています… ${page} / ${total}ページ`;
        }
      }),deadline]);
      if(current!==generation||!dialog.open)return;
      if(!blob||blob.type!=='application/pdf'||!blob.size)throw new Error('PDFの内容を確認できませんでした。');
      pdfUrl=URL.createObjectURL(blob);
      download.href=pdfUrl;download.download=fileName;download.hidden=false;
      open.href=pdfUrl;open.hidden=false;
      try{
        const file=new File([blob],fileName,{type:'application/pdf'});
        if(typeof navigator.share==='function'&&typeof navigator.canShare==='function'&&navigator.canShare({files:[file]}))pdfFile=file;
      }catch{/* File sharing is optional; the PDF links remain available. */}
      share.hidden=!pdfFile;saveHelp.hidden=false;
      saveHelp.textContent=pdfFile
        ?'iPhone・iPadでは「PDFを保存・共有」を押して「ファイルに保存」を選びます。「プリント」が表示される場合は、そこから印刷もできます。'
        :'「PDFを開く」で表示した後、ブラウザーの共有・印刷メニューを使えます。「ダウンロード」でも保存できます。';
      status.textContent='PDFの準備ができました。';
    }catch(error){
      if(current!==generation||!dialog.open)return;
      status.textContent=error?.code==='PDF_TIMEOUT'
        ?'PDFの作成に時間がかかったため停止しました。「PDFを再作成」を押してください。下の計算記録と入力値は保持されています。'
        :'PDFを作成できませんでした。「PDFを再作成」または「印刷する」をお試しください。下の計算記録と入力値は保持されています。';
      retry.hidden=false;
    }finally{
      clearTimeout(job.timer);if(activeJob===job)activeJob=null;
    }
  }
  $('print-report').addEventListener('click',()=>{
    snapshot=captureReport();preparePreview(snapshot);preparePrint(snapshot);
    const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date()).replace(/\D/g,'');
    fileName=`FO_vision_report_${date}.pdf`;
    printStatus.textContent='';
    if(!dialog.open)dialog.showModal();
    dialog.querySelector('.print-preview-wrap').scrollTop=0;void preparePdf();
  });
  share.addEventListener('click',()=>{
    if(!pdfFile||share.disabled)return;
    const current=generation;
    share.disabled=true;
    const settle=error=>{
      if(current!==generation||!dialog.open)return;
      share.disabled=false;
      if(error?.name==='AbortError')status.textContent='共有は完了していません。PDFは引き続き保存・表示できます。';
      else if(error)status.textContent='共有画面を開けませんでした。「PDFを開く」または「ダウンロード」をお試しください。';
      else status.textContent='PDFの準備ができています。保存・表示を再度選ぶこともできます。';
    };
    try{
      // Do not await generation, import or a timer before calling share().
      Promise.resolve(navigator.share({files:[pdfFile],title:'FO 視覚障害 等級チェック'})).then(()=>settle(),settle);
    }catch(error){settle(error);}
  });
  $('report-native-print').addEventListener('click',()=>{
    preparePrint(snapshot);
    // print() and afterprint cannot tell us whether a printer was used.
    printStatus.textContent='印刷画面が開かない場合は、PDFを保存・共有するか、PDFを開いて印刷してください。';
    try{window.print();}
    catch{printStatus.textContent='この画面から印刷を開始できませんでした。PDFを保存・共有するか、PDFを開いて印刷してください。';}
  });
  retry.addEventListener('click',()=>void preparePdf());
  $('close-print').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',()=>{
    generation++;cancelJob();releasePdf();snapshot='';preview.textContent='';
    $('print-report').focus();
  });
  window.addEventListener('beforeprint',()=>preparePrint(dialog.open?snapshot:captureReport()));
}
