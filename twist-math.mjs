import {Quaternion,Vector3} from 'three';

const turn=2*Math.PI;

// Preserve the sign and take the first frame of a flat peak. The start
// frame can be nonzero, and angles can span several complete turns.
export function twistPeak(angles,start){
  let peak=0;
  for(let i=1;i<angles.length;i++)if(Math.abs(angles[i])>Math.abs(angles[peak]))peak=i;
  return {peakFrame:start+peak,peakDegrees:angles[peak]};
}

// q = swing * twist in the input axis's local frame. The closest branch
// assumes less than a half turn of twist between consecutive samples.
export function splitTwist(q,axis,previous=0){
  const scale=Math.max(Math.abs(axis.x),Math.abs(axis.y),Math.abs(axis.z));
  if(!scale||!Number.isFinite(scale))throw new RangeError('扭转轴必须是非零有限向量。');
  const lengthSq=q.lengthSq();
  if(!lengthSq||!Number.isFinite(lengthSq))throw new RangeError('扭转四元数无效。');
  if(!Number.isFinite(previous))throw new RangeError('上一帧扭转角无效。');

  const unit=new Vector3(axis.x/scale,axis.y/scale,axis.z/scale).normalize();
  const p=q.x*unit.x+q.y*unit.y+q.z*unit.z,w=q.w;
  // (w,p) is the twist half-angle pair scaled by cos(swing/2). At a
  // 180-degree swing, float32 noise can determine its entire direction.
  // Hold the last twist there and keep the full residual in the swing.
  let angle=previous;
  if(w*w+p*p>1e-14*lengthSq){
    // Double the angle before atan2 so q and -q give the same branch.
    const wrapped=Math.atan2(2*w*p,w*w-p*p);
    angle=wrapped+turn*Math.round((previous-wrapped)/turn);
  }
  const swing=new Quaternion().setFromAxisAngle(unit,-angle).premultiply(q).normalize();
  if((swing.w||swing.x||swing.y||swing.z)<0)swing.set(-swing.x,-swing.y,-swing.z,-swing.w);
  return {swing,angle};
}
