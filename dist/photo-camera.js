// Camera frames stay in browser memory. The guide is a visual aid, not an
// automatic measurement of the phone's angle to the paper or screen.
export function cameraGuideGeometry(width,height){
  if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)return null;
  const side=Math.min(width,height)*.72,cx=width/2,cy=height/2;
  const cropSide=Math.min(width,height)*.94;
  return {cx,cy,side,left:cx-side/2,top:cy-side/2,crop:{x:(width-cropSide)/2,y:(height-cropSide)/2,width:cropSide,height:cropSide}};
}

export function createGuidedCamera(container,{onCapture,onOpenChange}={}){
  let stream=null,generation=0,capturing=false,active=false;
  container.innerHTML=`<section class="photo-camera-panel" data-guided-camera hidden aria-label="ガイド付きカメラ">
    <div class="photo-image-heading"><div><h3 data-camera-title>中央の軸を十字に合わせて撮影</h3><p class="photo-help">上下左右の10°目盛りを4つの印に近づけ、数値図全体を枠の内側へ入れてください。</p></div><button type="button" class="photo-button" data-camera-close aria-label="カメラを閉じる">閉じる</button></div>
    <div class="photo-camera-viewport"><video data-camera-video autoplay muted playsinline aria-label="カメラの映像"></video><svg data-camera-guide viewBox="0 0 1280 960" aria-hidden="true"></svg><p class="photo-camera-wait" data-camera-wait>カメラを準備しています…</p></div>
    <p class="photo-camera-status" data-camera-status role="status">図とカメラを正面に向け、文字のピントを確認してください。</p>
    <div class="photo-camera-tips"><span>十字をそろえる</span><span>4つの目盛りを入れる</span><span>ピント・反射を確認</span></div>
    <div class="photo-camera-actions"><button type="button" class="photo-button photo-primary" data-camera-capture disabled>撮影して位置合わせ</button><button type="button" class="photo-button" data-camera-retry hidden>カメラを再試行</button></div>
    <p class="photo-help">枠の周囲を含めて取り込みます。ガイドは撮影の目安です。台形の歪みは撮影後の位置合わせで補正します。</p>
  </section>`;
  const q=s=>container.querySelector(s),panel=q('[data-guided-camera]'),video=q('[data-camera-video]');
  function setContext({eyeLabel='',captureLabel='撮影して位置合わせ'}={}){
    q('[data-camera-title]').textContent=eyeLabel?`${eyeLabel}の数値図を撮影`:'中央の軸を十字に合わせて撮影';
    q('[data-camera-capture]').textContent=captureLabel;
  }
  function drawGuide(width=1280,height=960){
    const g=cameraGuideGeometry(width,height);if(!g)return;
    const {cx,cy,side,left,top}=g,svg=q('[data-camera-guide]'),r=side*.014,stroke=Math.max(2,side*.003);
    svg.setAttribute('viewBox',`0 0 ${width} ${height}`);
    svg.innerHTML=`<path d="M0 0H${width}V${height}H0Z M${left} ${top}V${top+side}H${left+side}V${top}Z" fill="rgba(10,25,38,.4)" fill-rule="evenodd"/><rect x="${left}" y="${top}" width="${side}" height="${side}" rx="${side*.016}" fill="none" stroke="#fff" stroke-width="${stroke}"/><path d="M${left} ${cy}H${left+side} M${cx} ${top}V${top+side}" stroke="#74e1ee" stroke-width="${stroke}" stroke-dasharray="${side*.012} ${side*.012}"/>${[[cx,top],[left+side,cy],[cx,top+side],[left,cy]].map(([x,y])=>`<circle cx="${x}" cy="${y}" r="${r}" fill="#103e57" stroke="#fff" stroke-width="${stroke}"/>`).join('')}<circle cx="${cx}" cy="${cy}" r="${r*.7}" fill="none" stroke="#fff" stroke-width="${stroke}"/>`;
  }
  function stopTracks(){if(stream){stream.getTracks().forEach(track=>track.stop());stream=null;}video.srcObject=null;}
  function close(){generation++;active=false;capturing=false;stopTracks();panel.hidden=true;q('[data-camera-capture]').disabled=true;onOpenChange?.(false);}
  async function open(){
    close();const id=++generation;active=true;panel.hidden=false;q('[data-camera-wait]').hidden=false;q('[data-camera-wait]').textContent='カメラを準備しています…';q('[data-camera-retry]').hidden=true;q('[data-camera-status]').textContent='図とカメラを正面に向け、文字のピントを確認してください。';drawGuide();onOpenChange?.(true);panel.scrollIntoView({behavior:'instant',block:'start'});
    try{
      if(!navigator.mediaDevices?.getUserMedia)throw new Error('unsupported');
      const acquired=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:1920},height:{ideal:1920}}});
      if(id!==generation){acquired.getTracks().forEach(track=>track.stop());return;}
      stream=acquired;video.srcObject=stream;await video.play();if(id!==generation)return;
      for(const track of stream.getVideoTracks())track.addEventListener('ended',()=>{if(id===generation){stopTracks();q('[data-camera-capture]').disabled=true;q('[data-camera-status]').textContent='カメラの接続が終了しました。再試行するか、写真を選んでください。';q('[data-camera-retry]').hidden=false;}});
      if(video.videoWidth&&video.videoHeight){drawGuide(video.videoWidth,video.videoHeight);if(video.readyState>=2){q('[data-camera-wait]').hidden=true;q('[data-camera-capture]').disabled=false;}}
    }catch(err){if(id!==generation)return;stopTracks();q('[data-camera-wait]').textContent='カメラの映像を表示できません';q('[data-camera-status]').textContent=err.name==='NotAllowedError'?'カメラの使用が許可されていません。ブラウザーのカメラ設定を確認するか、写真を選んでください。':err.name==='NotFoundError'?'利用できるカメラが見つかりません。撮影済みの写真を選んでください。':'この画面ではカメラを開けませんでした。再試行するか、撮影済みの写真を選んでください。';q('[data-camera-retry]').hidden=false;}
  }
  function frameReady(){if(active&&stream&&video.videoWidth&&video.videoHeight){drawGuide(video.videoWidth,video.videoHeight);if(video.readyState>=2){q('[data-camera-wait]').hidden=true;q('[data-camera-capture]').disabled=capturing;}}}
  for(const event of ['loadedmetadata','loadeddata','canplay'])video.addEventListener(event,frameReady);
  async function capture(){
    if(!active||!stream||capturing||video.readyState<2||!video.videoWidth||!video.videoHeight)return;
    const id=generation,g=cameraGuideGeometry(video.videoWidth,video.videoHeight);capturing=true;q('[data-camera-capture]').disabled=true;
    try{
      const frame=document.createElement('canvas');frame.width=Math.round(g.crop.width);frame.height=Math.round(g.crop.height);frame.getContext('2d').drawImage(video,g.crop.x,g.crop.y,g.crop.width,g.crop.height,0,0,frame.width,frame.height);
      const blob=await new Promise(resolve=>frame.toBlob(resolve,'image/jpeg',.96));if(id!==generation)return;
      if(!blob)throw new Error('empty capture');
      close();await onCapture?.(blob);
    }catch{if(id===generation){capturing=false;q('[data-camera-capture]').disabled=false;q('[data-camera-status]').textContent='撮影画像を作れませんでした。ピントを確認してもう一度撮影してください。';}}
  }
  q('[data-camera-close]').addEventListener('click',close);q('[data-camera-retry]').addEventListener('click',()=>void open());q('[data-camera-capture]').addEventListener('click',()=>void capture());
  window.addEventListener('pagehide',close);document.addEventListener('visibilitychange',()=>{if(document.hidden&&active)close();});
  return {open,close,setContext,isOpen:()=>active};
}
