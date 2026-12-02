import {countThreshold} from './calc.js';

const isObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);

function validateEye(data,expectedEye){
  if(!isObject(data)||data.confirmed!==true)throw new Error('元画像を確認してから反映してください。');
  if(data.type!=='10-2')throw new Error('10-2の検査結果を選択してください。');
  if(!['right','left'].includes(data.eye)||data.eye!==expectedEye)throw new Error('左右眼の組合せを確認してください。');
  const count=countThreshold(data.values);
  if(count!==data.count)throw new Error('読取り点数が一致しません。もう一度確認してください。');
  return {values:[...data.values],count};
}

// Validate every eye before returning anything the form can apply. In paired
// mode a bad/missing left result must never leave only the right result applied.
export function preparePhotoResult(data){
  if(!isObject(data)||data.confirmed!==true)throw new Error('元画像を確認してから反映してください。');
  if(data.type==='10-2-pair'){
    if(!isObject(data.eyes)||Object.keys(data.eyes).length!==2||!Object.hasOwn(data.eyes,'right')||!Object.hasOwn(data.eyes,'left'))throw new Error('右眼・左眼の両方を確認してから反映してください。');
    const right=validateEye(data.eyes.right,'right');
    const left=validateEye(data.eyes.left,'left');
    return {paired:true,eyes:{right,left}};
  }
  if(data.type!=='10-2')throw new Error('10-2の検査結果を選択してください。');
  const eye=data.eye;
  return {paired:false,eyes:{[eye]:validateEye(data,eye)}};
}
