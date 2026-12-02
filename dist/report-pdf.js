// A browser-local printable copy of the supplied report snapshot. Japanese
// text is painted with the device's fonts, then embedded as 150 dpi page
// images. No report text, font request, or image is sent to a server.
import {isStructuredReport,layoutStructuredReport,REPORT_FONT} from './report-layout.js?v=19';
const PAGE_WIDTH=595.28,PAGE_HEIGHT=841.89,MARGIN=36,CONTENT_BOTTOM=PAGE_HEIGHT-MARGIN-22;
const DPI=150,SCALE=DPI/72,ENCODE_TIMEOUT_MS=1800;
const FONT=REPORT_FONT;
const encoder=new TextEncoder();

function assertReport(report){
  if(typeof report!=='string'||!report.trim())throw new TypeError('印刷する記録がありません。');
}

/** Lay out text without replacing or omitting a recognized character. */
export function layoutReportText(report,measureWidth){
  assertReport(report);
  if(typeof measureWidth!=='function')throw new TypeError('文字幅を確認できません。');
  const pages=[[]];let y=MARGIN;
  const maxWidth=PAGE_WIDTH-MARGIN*2;
  for(const [sourceLine,line] of report.replace(/\r\n?/g,'\n').split('\n').entries()){
    const fontSize=sourceLine===0?16:10.5,weight=sourceLine===0?700:400;
    const lineHeight=line===''?8.5:sourceLine===0?26:17;
    const wrapped=[];let current='';
    for(const character of line){
      const next=current+character;
      if(current&&measureWidth(next,{fontSize,weight})>maxWidth){wrapped.push(current);current=character;}
      else current=next;
    }
    wrapped.push(current);
    for(const text of wrapped){
      if(y+lineHeight>CONTENT_BOTTOM&&pages[pages.length-1].length){pages.push([]);y=MARGIN;}
      pages[pages.length-1].push({text,y,fontSize,weight,sourceLine});
      y+=lineHeight;
    }
  }
  // Empty lines retain paragraph spacing without making a trailing blank sheet.
  while(pages.length>1&&pages[pages.length-1].every(line=>line.text===''))pages.pop();
  return pages;
}

/** Encode opaque RGB JPEG page images in a byte-addressed A4 PDF. */
export function encodeJpegPdf(pages){
  if(!Array.isArray(pages)||!pages.length)throw new TypeError('PDFのページがありません。');
  for(const page of pages){
    if(!Number.isInteger(page?.width)||page.width<=0||!Number.isInteger(page?.height)||page.height<=0||!(page?.data instanceof Uint8Array)||!page.data.length)throw new TypeError('PDFのページ画像を確認してください。');
  }
  const parts=[],offsets=[0];let length=0;
  function append(value){const bytes=typeof value==='string'?encoder.encode(value):value;parts.push(bytes);length+=bytes.byteLength;}
  function object(id,body){offsets[id]=length;append(`${id} 0 obj\n`);append(body);append('\nendobj\n');}
  append('%PDF-1.4\n%');append(new Uint8Array([0xe2,0xe3,0xcf,0xd3,10]));
  object(1,'<< /Type /Catalog /Pages 2 0 R >>');
  object(2,`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_,i)=>`${3+i*3} 0 R`).join(' ')}] >>`);
  for(let index=0;index<pages.length;index++){
    const {width,height,data}=pages[index],pageId=3+index*3,imageId=pageId+1,contentId=pageId+2;
    object(pageId,`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /XObject << /PageImage ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`);
    offsets[imageId]=length;append(`${imageId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${data.byteLength} >>\nstream\n`);
    append(data);append('\nendstream\nendobj\n');
    const commands=`q\n${PAGE_WIDTH} 0 0 ${PAGE_HEIGHT} 0 0 cm\n/PageImage Do\nQ\n`;
    object(contentId,`<< /Length ${encoder.encode(commands).byteLength} >>\nstream\n${commands}endstream`);
  }
  const xrefOffset=length;
  append(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for(let id=1;id<offsets.length;id++)append(`${String(offsets[id]).padStart(10,'0')} 00000 n \n`);
  append(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  return new Blob(parts,{type:'application/pdf'});
}

const abortError=()=>Object.assign(new Error('PDFの作成を中止しました。'),{name:'AbortError'});
function assertActive(signal){if(signal?.aborted)throw abortError();}

// Some embedded browsers expose an image encoder but never finish its callback.
// Bound each wait, clean up listeners, and ignore results delivered after abort.
function boundedOperation(start,signal){
  assertActive(signal);
  return new Promise((resolve,reject)=>{
    let settled=false;
    const finish=(fn,value)=>{
      if(settled)return;settled=true;clearTimeout(timer);
      signal?.removeEventListener('abort',onAbort);fn(value);
    };
    const onAbort=()=>finish(reject,abortError());
    const timer=setTimeout(()=>finish(reject,new Error('PDFの画像処理が完了しませんでした。')),ENCODE_TIMEOUT_MS);
    signal?.addEventListener('abort',onAbort,{once:true});
    try{start(value=>finish(resolve,value),error=>finish(reject,error));}
    catch(error){finish(reject,error);}
  });
}

function nextTask(signal){
  assertActive(signal);
  return new Promise((resolve,reject)=>{
    const onAbort=()=>{clearTimeout(timer);signal?.removeEventListener('abort',onAbort);reject(abortError());};
    const timer=setTimeout(()=>{signal?.removeEventListener('abort',onAbort);resolve();},0);
    signal?.addEventListener('abort',onAbort,{once:true});
  });
}

function isJpeg(bytes){return bytes.length>=4&&bytes[0]===255&&bytes[1]===216&&bytes[bytes.length-2]===255&&bytes[bytes.length-1]===217;}

async function jpegBytes(canvas,signal){
  assertActive(signal);
  if(typeof canvas.toBlob==='function'){
    try{
      const blob=await boundedOperation(resolve=>canvas.toBlob(resolve,'image/jpeg',.94),signal);
      assertActive(signal);
      if(blob&&(!blob.type||/^image\/jpe?g$/i.test(blob.type))&&typeof blob.arrayBuffer==='function'){
        const buffer=await boundedOperation((resolve,reject)=>Promise.resolve(blob.arrayBuffer()).then(resolve,reject),signal);
        assertActive(signal);
        const bytes=new Uint8Array(buffer);if(isJpeg(bytes))return bytes;
      }
    }catch(error){
      if(signal?.aborted||error?.name==='AbortError')throw abortError();
      // Missing, throwing, or unfinished APIs fall through to the same canvas.
    }
  }
  assertActive(signal);
  try{
    const dataURL=canvas.toDataURL('image/jpeg',.94);
    assertActive(signal);
    const match=typeof dataURL==='string'&&/^data:image\/jpe?g;base64,([A-Za-z0-9+/=]+)$/.exec(dataURL);
    if(!match)throw new Error('JPEG unavailable');
    const binary=atob(match[1]),bytes=new Uint8Array(binary.length);
    for(let index=0;index<binary.length;index++)bytes[index]=binary.charCodeAt(index);
    if(!isJpeg(bytes))throw new Error('JPEG incomplete');
    return bytes;
  }catch(error){
    if(signal?.aborted||error?.name==='AbortError')throw abortError();
    throw new Error('PDFの画像を作成できませんでした。もう一度お試しください。');
  }
}

export async function createReportPdf(report,{signal,onProgress}={}){
  if(!isStructuredReport(report))assertReport(report);
  assertActive(signal);onProgress?.({stage:'layout'});assertActive(signal);
  // Only installed system fonts are used. Waiting for document.fonts.ready
  // would unnecessarily depend on unrelated page fonts or a stalled loader.
  const canvas=document.createElement('canvas'),context=canvas.getContext('2d');
  if(!context)throw new Error('この環境ではPDFを作成できません。');
  try{
    const structured=isStructuredReport(report);
    const pages=(structured?layoutStructuredReport:layoutReportText)(report,(text,{fontSize,weight})=>{
      context.font=`${weight} ${fontSize}px ${FONT}`;
      return context.measureText(text).width;
    });
    const images=[];
    for(let index=0;index<pages.length;index++){
      assertActive(signal);onProgress?.({stage:'render',page:index+1,total:pages.length});
      await nextTask(signal);assertActive(signal);
      canvas.width=Math.ceil(PAGE_WIDTH*SCALE);canvas.height=Math.ceil(PAGE_HEIGHT*SCALE);
      context.fillStyle='#fff';context.fillRect(0,0,canvas.width,canvas.height);
      context.scale(SCALE,SCALE);context.textBaseline='top';context.fillStyle='#17242c';
      if(structured){
        for(const command of pages[index]){
          context.fillStyle=command.fill;
          if(command.type==='rect'){
            context.fillRect(command.x,command.y,command.width,command.height);
            if(command.border){
              context.fillStyle=command.border;
              context.fillRect(command.x,command.y,command.width,.6);
              context.fillRect(command.x,command.y+command.height-.6,command.width,.6);
              context.fillRect(command.x,command.y,.6,command.height);
              context.fillRect(command.x+command.width-.6,command.y,.6,command.height);
            }
          }else{
            context.font=`${command.weight} ${command.fontSize}px ${FONT}`;
            context.textAlign=command.align||'left';context.fillText(command.text,command.x,command.y);
          }
        }
        context.textAlign='left';
      }else{
        for(const line of pages[index]){
          context.font=`${line.weight} ${line.fontSize}px ${FONT}`;
          context.fillText(line.text,MARGIN,line.y);
        }
        context.strokeStyle='#d7dfe4';context.lineWidth=.5;context.beginPath();
        context.moveTo(MARGIN,PAGE_HEIGHT-MARGIN-9);context.lineTo(PAGE_WIDTH-MARGIN,PAGE_HEIGHT-MARGIN-9);context.stroke();
        context.fillStyle='#56656e';context.font=`400 8px ${FONT}`;
        context.fillText('FO 視覚障害 等級チェック',MARGIN,PAGE_HEIGHT-MARGIN);
        context.textAlign='right';context.fillText(`${index+1} / ${pages.length}`,PAGE_WIDTH-MARGIN,PAGE_HEIGHT-MARGIN);context.textAlign='left';
      }
      const data=await jpegBytes(canvas,signal);assertActive(signal);
      images.push({width:canvas.width,height:canvas.height,data});
      canvas.width=1;canvas.height=1;
    }
    assertActive(signal);onProgress?.({stage:'encode'});assertActive(signal);
    const pdf=encodeJpegPdf(images);assertActive(signal);return pdf;
  }finally{
    // Release the large raster allocation even if a font/canvas operation fails.
    canvas.width=1;canvas.height=1;
  }
}
