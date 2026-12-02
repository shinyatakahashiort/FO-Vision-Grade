// HFA 10-2: a fixed 68-location lattice. Printed spacing is an image alignment
// adjustment only; it never changes the clinical test-point coordinates.
export const PHOTO_GRID_ROWS = [
  [4,5],[2,3,4,5,6,7],[1,2,3,4,5,6,7,8],[1,2,3,4,5,6,7,8],
  [0,1,2,3,4,5,6,7,8,9],[0,1,2,3,4,5,6,7,8,9],
  [1,2,3,4,5,6,7,8],[1,2,3,4,5,6,7,8],[2,3,4,5,6,7],[4,5]
];
export const PHOTO_POINTS=PHOTO_GRID_ROWS.flatMap((cols,row)=>cols.map(col=>({row,col,x:col*2-9,y:9-row*2})));
export const PHOTO_WINDOWS=Object.freeze({
  standard:Object.freeze({width:.18,height:.144}),
  wide:Object.freeze({width:.195,height:.19}),
  narrow:Object.freeze({width:.15,height:.12})
});

export function photoCellGeometry(index,{gapX=1,gapY=1,windowSize='wide'}={}){
  if(!Number.isInteger(index)||!PHOTO_POINTS[index])throw new RangeError('検査点を指定してください。');
  if(!Number.isFinite(gapX)||!Number.isFinite(gapY)||gapX<.2||gapX>1.8||gapY<.2||gapY>1.8||!Object.hasOwn(PHOTO_WINDOWS,windowSize))throw new RangeError('数字の配置を確認してください。');
  const p=PHOTO_POINTS[index];let u=p.col/5-.9,v=p.row/5-.9;
  u+=Math.sign(u)*.1*(gapX-1);v+=Math.sign(v)*.1*(gapY-1);
  const size=PHOTO_WINDOWS[windowSize],bounds={left:size.width/2,right:size.width/2,top:size.height/2,bottom:size.height/2};
  if(p.col===4)bounds.right=Math.min(bounds.right,Math.abs(u)*.85);
  if(p.col===5)bounds.left=Math.min(bounds.left,Math.abs(u)*.85);
  if(p.row===4)bounds.bottom=Math.min(bounds.bottom,Math.abs(v)*.85);
  if(p.row===5)bounds.top=Math.min(bounds.top,Math.abs(v)*.85);
  return {u,v,bounds};
}
