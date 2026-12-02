import {detectPhotoAnchors} from './photo-auto-align.js';
import {createPhotoAlignment} from './photo-alignment.js';
import {estimatePhotoSpacing} from './photo-auto-spacing.js';

self.onmessage=event=>{
  try{
    const {width,height,data}=event.data||{};
    const image={width,height,data:new Uint8ClampedArray(data)};
    const result=detectPhotoAnchors(image);
    if(!result?.ok){self.postMessage({ok:false});return;}
    const alignment=createPhotoAlignment(result.anchors);
    if(!alignment.valid){self.postMessage({ok:false});return;}
    const spacing=estimatePhotoSpacing(image,alignment.matrix);
    self.postMessage({ok:true,anchors:result.anchors,spacing});
  }catch{self.postMessage({ok:false});}
};
