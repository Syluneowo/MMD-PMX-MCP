const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
const point=p=>p?.length===3&&Number.isFinite(p[0])&&Number.isFinite(p[1])&&Number.isFinite(p[2]);

// Use the lowest level sustained by two adjacent frames. A single downward
// spike cannot set the floor, even when there are very few grounded frames.
// A clip entirely in the air needs a known ankle-centre floor from the rig.
function estimateFloor(samples){
  let low=Infinity,pair=Infinity;
  for(const [i,{frame,ankle}] of samples.entries()){
    low=Math.min(low,ankle[1]);
    const prev=samples[i-1];
    if(prev?.frame===frame-1)pair=Math.min(pair,Math.max(prev.ankle[1],ankle[1]));
  }
  return Number.isFinite(pair)?pair:low;
}

function steady(samples,i,key,step){
  const left=samples[i-1],right=samples[i],a=left[key],b=right[key];
  if(!a||!b)return true; // Optional toe marker missing on this edge.
  const move=distance(a,b);
  if(move<=step)return true;
  // Tolerate a small single-frame reversal when the surrounding positions
  // agree. A fast lift must still break contact, even if it immediately lands.
  if(move>1.5*step)return false;
  const prev=samples[i-2],next=samples[i+1];
  return prev?.frame===left.frame-1&&prev[key]&&distance(prev[key],b)<=step||
    next?.frame===right.frame+1&&next[key]&&distance(a,next[key])<=step;
}

// World-space, Y up. Defaults allow 1.5% of one leg per frame and 4% of
// that leg above/below the grounded ankle centre for at least three frames.
export function detectContacts(samples,{legLength=1,floor,minFrames=3,speed=.015,height=.04}={}){
  if(!Number.isFinite(legLength)||legLength<=0)throw new Error('legLength 必须为正数。');
  if(floor!==undefined&&!Number.isFinite(floor))throw new Error('floor 需要有效的踝关节参考高度。');
  if(!Number.isSafeInteger(minFrames)||minFrames<1)throw new Error('minFrames 必须为正整数。');
  if(!Number.isFinite(speed)||speed<0||!Number.isFinite(height)||height<0)
    throw new Error('speed 和 height 必须为非负数。');
  for(const [i,s] of samples.entries()){
    if(!Number.isInteger(s?.frame)||s.frame<0||s.frame>0xffffffff||i&&s.frame<=samples[i-1].frame)
      throw new Error('足部采样帧号无效或未严格递增。');
    if(!point(s.ankle)||s.toe!=null&&!point(s.toe))throw new Error('足部采样坐标无效，帧 '+s.frame+'。');
  }
  if(samples.length<minFrames)return [];
  floor??=estimateFloor(samples);
  // Allow cancellation error in world-coordinate differences at inclusive
  // boundaries. An explicit zero still means exactly stationary / level.
  const limit=ratio=>ratio===0?0:(ratio+1e-12)*legLength;
  const step=limit(speed),band=limit(height),contacts=[];
  // Test motion between samples. A fast edge ends one run at its left
  // endpoint and can start the next at its right endpoint.
  let start;
  function close(end){
    if(end-start+1>=minFrames)contacts.push({start,end});
    start=undefined;
  }
  for(const [i,{frame,ankle}] of samples.entries()){
    const low=Math.abs(ankle[1]-floor)<=band;
    if(start!==undefined&&(!low||frame!==samples[i-1].frame+1||
      !steady(samples,i,'ankle',step)||!steady(samples,i,'toe',step)))close(samples[i-1].frame);
    if(low&&start===undefined)start=frame;
  }
  if(start!==undefined)close(samples.at(-1).frame);
  return contacts;
}

export function contactWeight(frame,start,end,blend=0){
  const gap=Math.max(start-frame,frame-end);
  if(gap<=0)return 1;
  if(gap>=blend)return 0;
  const t=1-gap/blend;
  return t*t*(3-2*t);
}
