const validFrame=frame=>Number.isInteger(frame)&&frame>=0&&frame<=0xffffffff;
const horizontal=(a,b)=>Math.hypot(a[0]-b[0],a[2]-b[2]);

function checkPoint(point,frame){
  if(!Array.isArray(point)||point.length!==3||!Number.isFinite(point[0])||
    !Number.isFinite(point[1])||!Number.isFinite(point[2]))
    throw new Error('第 '+frame+' 帧的足部坐标无效。');
}

// updateSkeleton reuses its world-space points on every seek.
export function footSample(states,leg,frame){
  if(!validFrame(frame))throw new RangeError('足部采样帧号无效。');
  function snapshot(index){
    if(!Array.isArray(states)||!Number.isInteger(index)||index<0||!states[index]?.point)
      throw new Error('足部骨骼索引无效。');
    const {x,y,z}=states[index].point,point=[x,y,z];
    checkPoint(point,frame);
    return point;
  }
  const sample={frame,ankle:snapshot(leg?.ankle)};
  if(leg.toe!=null)sample.toe=snapshot(leg.toe);
  return sample;
}

export function contactMetrics(samples,start,end){
  const base=samples?.[0]?.frame;
  if(!Array.isArray(samples)||!validFrame(base)||!validFrame(start)||!validFrame(end)||
    start<base||end<start||end-base>=samples.length)
    throw new RangeError('足部接触区间的起止帧无效或超出采样范围。');

  // Dense samples allow direct indexing even when the clip starts after frame 0.
  function read(frame){
    const sample=samples[frame-base];
    if(sample?.frame!==frame)throw new Error('足部采样不连续，预期帧号 '+frame+'。');
    checkPoint(sample.ankle,frame);
    if(sample.toe!=null)checkPoint(sample.toe,frame);
    return sample;
  }
  const first=read(start);
  let previous=first.ankle,low=previous[1],high=low,peakFrame=start;
  let peakDrift=0,travel=0,peakStep=0,toeDrift=first.toe==null?null:0;
  for(let frame=start+1;frame<=end;frame++){
    const {ankle,toe}=read(frame);
    const drift=horizontal(ankle,first.ankle),step=horizontal(ankle,previous);
    if(drift>peakDrift){peakDrift=drift;peakFrame=frame;}
    travel+=step;
    peakStep=Math.max(peakStep,step);
    low=Math.min(low,ankle[1]);
    high=Math.max(high,ankle[1]);
    if(toe==null)toeDrift=null;
    else if(toeDrift!==null)toeDrift=Math.max(toeDrift,horizontal(toe,first.toe));
    previous=ankle;
  }
  const heightRange=high-low;
  if(![peakDrift,travel,peakStep,heightRange,toeDrift??0].every(Number.isFinite))
    throw new RangeError('足部接触指标超出有限数值范围。');
  return {peakDrift,travel,peakStep,heightRange,toeDrift,peakFrame};
}
