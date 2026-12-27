import {Quaternion} from 'three';

const tolerance=1e-6;
// For unit quaternions on the same arc, the chord is 2 sin(rotation / 4).
// Measuring it directly avoids the loss of precision in acos(dot) near 1.
const chordSquared=(2*Math.sin(tolerance/4))**2;
function close(a,b){
  return (a.x-b.x)**2+(a.y-b.y)**2+(a.z-b.z)**2+(a.w-b.w)**2<=chordSquared;
}

export function simplifyTrack(keys){
  const last=keys.length-1;
  if(last<0)return [];
  const rotations=[],flips=new Uint8Array(keys.length);
  for(const [i,{quaternion:q}] of keys.entries()){
    const length=Math.hypot(...q);
    if(!Number.isFinite(length)||length<1e-5)throw new Error('VMD 旋转四元数无效。');
    const r=new Quaternion(q[0]/length,q[1]/length,q[2]/length,q[3]/length);
    if(i&&rotations[i-1].dot(r)<0){
      flips[i]=1;
      r.set(-r.x,-r.y,-r.z,-r.w);
    }
    rotations.push(r);
  }
  function keep(i){
    const key=keys[i],q=key.quaternion;
    return {...key,position:[...key.position],quaternion:flips[i]?q.map(v=>v?-v:0):[...q]};
  }

  const interpolated=new Quaternion(),storedA=new Quaternion(),storedB=new Quaternion();
  function stored(q,out){
    return out.set(Math.fround(q.x),Math.fround(q.y),Math.fround(q.z),Math.fround(q.w)).normalize();
  }
  function fits(i,j){
    const a=rotations[i],b=rotations[j],dot=a.dot(b);
    // VMD uses the short arc. Rounding to float32 can reverse a half turn.
    if(dot<0||stored(a,storedA).dot(stored(b,storedB))<0)return false;
    const left=keys[i],right=keys[j],p=left.position,r=right.position;
    const angle=Math.acos(Math.min(1,dot)),sin=Math.sin(angle);
    for(let k=i+1;k<j;k++){
      const t=(keys[k].frame-left.frame)/(right.frame-left.frame),v=keys[k].position;
      let distance=0,encoded=0;
      for(let d=0;d<3;d++){
        distance+=(p[d]+(r[d]-p[d])*t-v[d])**2;
        const start=Math.fround(p[d]);
        encoded+=(start+(Math.fround(r[d])-start)*t-v[d])**2;
      }
      if(!(distance<=tolerance**2))return false;
      // Large coordinates can lose more than the tolerance even with every
      // frame written. Never increase that unavoidable quantization error.
      if(encoded>tolerance**2){
        let dense=0;
        for(let d=0;d<3;d++)dense+=(Math.fround(v[d])-v[d])**2;
        if(encoded>dense)return false;
      }
      const expected=rotations[k];
      if(!close(interpolated.slerpQuaternions(a,b,t),expected))return false;
      if(!close(interpolated.slerpQuaternions(storedA,storedB,t),expected))return false;
      // Three.js uses normalized linear interpolation for small angles.
      // Verify exact SLERP there as well for players that always use it.
      if(dot>=.9995&&sin){
        const u=Math.sin((1-t)*angle)/sin,w=Math.sin(t*angle)/sin;
        interpolated.set(a.x*u+b.x*w,a.y*u+b.y*w,a.z*u+b.z*w,a.w*u+b.w*w);
        if(!close(interpolated,expected))return false;
      }
    }
    return true;
  }

  if(last>1&&fits(0,last))return [keep(0),keep(last)];
  // Double the span and back off by bisection. Only keep verified spans,
  // even when the error is non-monotone. At most O(n log n) sample checks.
  const result=[keep(0)];
  for(let i=0;i<last;){
    let good=i+1,probe=Math.min(last,i+2);
    while(probe>good&&fits(i,probe)){
      good=probe;
      probe=Math.min(last,i+2*(good-i));
    }
    while(probe-good>1){
      const mid=Math.floor((good+probe)/2);
      if(fits(i,mid))good=mid;
      else probe=mid;
    }
    result.push(keep(good));
    i=good;
  }
  return result;
}
