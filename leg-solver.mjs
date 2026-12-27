import {Quaternion,Vector3} from 'three';

const forward=new Vector3(0,0,-1),right=new Vector3(1,0,0),down=new Vector3(0,-1,0);

// At full fold the two joints coincide and any direction is valid.
// Otherwise ignore the noisy azimuth of nearly parallel vectors.
function direction(v,axis){
  if(!v?.lengthSq())return;
  if(!axis.lengthSq())return v.clone().normalize();
  const p=new Vector3().crossVectors(axis,v).cross(axis);
  if(p.lengthSq()>1e-16*v.lengthSq())return p.normalize();
}

function swing(from,to){
  const q=new Quaternion();
  if(!from.lengthSq()||!to.lengthSq())return q;
  from.normalize();
  to.normalize();
  const dot=from.dot(to);
  if(dot>-.99)return q.setFromUnitVectors(from,to);
  // setFromUnitVectors snaps near-antiparallel vectors to a half turn.
  // Crossing with the small residual retains the actual angle and axis.
  const axis=new Vector3().crossVectors(from,to.clone().add(from)),sine=axis.length();
  if(sine<1e-14)return q.setFromUnitVectors(from,to);
  return q.setFromAxisAngle(axis.divideScalar(sine),Math.atan2(sine,dot));
}

function reach(a,b,bend){
  if(bend===0)return a+b;
  if(bend===Math.PI)return Math.abs(a-b);
  return Math.min(a+b,Math.hypot(a-b,2*Math.sqrt(a*b)*Math.cos(bend/2)));
}

// All inputs are world-space. Pole hints are directions. Each returned
// rotation acts on its original segment independently, before parent changes.
export function solveLeg(hip,knee,ankle,goal,{pole,previousPole,minBend=0,maxBend=Math.PI}={}){
  if(!Number.isFinite(minBend)||!Number.isFinite(maxBend)||minBend<0||maxBend>Math.PI||minBend>maxBend)
    throw new RangeError('膝盖屈曲角度需满足 0 ≤ minBend ≤ maxBend ≤ π。');
  const thigh=knee.clone().sub(hip),shin=ankle.clone().sub(knee);
  const a=thigh.length(),b=shin.length(),original=ankle.clone().sub(hip).normalize();
  const axis=goal.clone().sub(hip),requested=axis.length();
  const near=reach(a,b,maxBend),far=reach(a,b,minBend);
  const distance=Math.max(near,Math.min(requested,far));
  const current=direction(thigh,original);
  if(!distance)axis.set(0,0,0);
  else if(requested)axis.divideScalar(requested);
  else if(original.lengthSq())axis.copy(original);
  else axis.copy(direction(down,current)??direction(right,current));
  const bend=direction(pole,axis)??direction(previousPole,axis)??
    direction(current,axis)??direction(forward,axis)??direction(right,axis);

  // Intersect the two spheres. Factor the height to avoid subtracting
  // nearly equal squared lengths at full extension and near the hip.
  let along=0,height=a;
  if(distance){
    const ratio=(a-b)/distance;
    along=(distance+(a+b)*ratio)/2;
    if(distance===far||distance===near){
      const angle=distance===far?minBend:maxBend;
      height=angle===Math.PI?0:a*b*Math.sin(angle)/distance;
    }else if(goal.equals(ankle)){
      // A last-bit error in a+b can create a spurious bend on a straight leg.
      height=axis.clone().cross(thigh).length();
    }else{
      height=Math.sqrt((a+b-distance)*(a+b+distance)*(1-ratio)*(1+ratio))/2;
    }
  }
  const upperTarget=axis.clone().multiplyScalar(along).addScaledVector(bend,height);
  const lowerTarget=axis.clone().multiplyScalar(distance-along).addScaledVector(bend,-height);
  const solvedKnee=hip.clone().add(upperTarget);
  const solvedAnkle=distance===requested?goal.clone():hip.clone().addScaledVector(axis,distance);
  return {upper:swing(thigh,upperTarget),lower:swing(shin,lowerTarget),
    knee:solvedKnee,ankle:solvedAnkle,pole:bend,error:solvedAnkle.distanceTo(goal)};
}
