import {Quaternion,Vector3} from 'three';
import {radialStep} from './ik-solver.mjs';
import {solveLeg} from './leg-solver.mjs';

const identity=new Quaternion();
const inverse=q=>q.clone().invert();

// Convert an effective local rotation back to the raw key that precedes
// bone morphs. Leg selection excludes grant-driven joints.
export function writeLocal(key,state,local){
  const raw=new Quaternion().fromArray(key.quaternion);
  key.quaternion=local.clone().multiply(inverse(state.local)).multiply(raw).normalize().toArray();
}

function project(q,id,bones,limits){
  limits.get(id)?.project(q);
  const axis=bones[id].axis;
  if(axis){
    const v=new Vector3().fromArray(axis).normalize();
    v.multiplyScalar(q.x*v.x+q.y*v.y+q.z*v.z);
    q.set(v.x,v.y,v.z,q.w);
  }
  return q.normalize();
}

// The hinge must turn *before* aiming the hip. Projecting a free knee
// after aiming the leg would lose the lateral component of the foot lock.
function hingeKnee(limit,knee,parent,thigh,shin,distanceSq){
  const {index,axis}=limit.parameter;
  const local=knee.local.clone(),angles=limit.project(local);
  const worldAxis=axis.clone().applyQuaternion(parent);
  if(Math.abs(local.dot(knee.local))<1-1e-14){
    const projection=parent.clone().multiply(local).multiply(inverse(knee.world));
    shin=shin.clone().applyQuaternion(projection);
  }
  const step=radialStep(thigh,shin,worldAxis,distanceSq,angles[index],{axis,link:limit.link,index,angles,limit});
  return local.premultiply(new Quaternion().setFromAxisAngle(axis,step));
}

// An angled stop shortens maximum extension. A flexion stop creates an
// inner unreachable region as well. Compute the actual radii in the current
// parent frame, including oblique axes and non-collinear bind segments.
export function legReach(leg,states,bones,limits){
  const knee=states[leg.knee],parent=states[bones[leg.knee].parent]?.world??identity;
  const thigh=knee.point.clone().sub(states[leg.hip].point),shin=states[leg.ankle].point.clone().sub(knee.point);
  const upper=thigh.length(),lower=shin.length(),reach=upper+lower;
  const limit=limits.get(leg.knee);
  if(limit?.parameter||limit&&limit.link.min.every((x,i)=>x===limit.link.max[i])){
    function radius(squared){
      const q=limit.parameter?hingeKnee(limit,knee,parent,thigh,shin,squared):knee.local.clone();
      project(q,leg.knee,bones,limits);
      const bend=parent.clone().multiply(q).multiply(inverse(knee.world)).normalize();
      return shin.clone().applyQuaternion(bend).add(thigh).length();
    }
    const a=radius(0),b=radius(reach*reach);
    return {minReach:Math.min(a,b),reach:Math.max(a,b,1e-12)};
  }
  return {minReach:Math.abs(upper-lower),reach};
}

// Deltas propagate through any intermediate helpers. The ankle counter-
// rotates so the foot keeps its original world orientation and toe roll.
export function plantLeg(leg,goal,states,bones,limits,key){
  const {hip,knee,ankle}=leg,h=states[hip],k=states[knee],a=states[ankle];
  const parent=id=>states[bones[id].parent]?.world??identity;
  const thigh=k.point.clone().sub(h.point),shin=a.point.clone().sub(k.point);
  const aim=goal.clone().sub(h.point),hinge=limits.get(knee);
  let upper,kneeLocal;
  if(hinge?.parameter){
    kneeLocal=hingeKnee(hinge,k,parent(knee),thigh,shin,aim.lengthSq());
  }else{
    const straight=thigh.clone().cross(shin).lengthSq()<1e-10*thigh.lengthSq()*shin.lengthSq();
    const pole=straight?(leg.previousPole?.clone()??new Vector3(0,0,-1)).applyQuaternion(parent(hip)):null;
    const solved=solveLeg(h.point,k.point,a.point,goal,{previousPole:pole});
    leg.previousPole=solved.pole.applyQuaternion(inverse(parent(hip)));
    upper=solved.upper;
    kneeLocal=inverse(parent(knee)).multiply(inverse(upper)).multiply(solved.lower).multiply(k.world);
  }
  project(kneeLocal,knee,bones,limits);
  const bend=parent(knee).clone().multiply(kneeLocal).multiply(inverse(k.world)).normalize();
  if(!upper||hinge||bones[knee].axis){
    const legVector=thigh.add(shin.applyQuaternion(bend));
    upper=new Quaternion();
    if(legVector.lengthSq()&&aim.lengthSq())upper.setFromUnitVectors(legVector.normalize(),aim.normalize());
  }
  const hipLocal=inverse(parent(hip)).multiply(upper).multiply(h.world);
  project(hipLocal,hip,bones,limits);
  upper=parent(hip).clone().multiply(hipLocal).multiply(inverse(h.world));
  const ankleLocal=inverse(upper.multiply(bend).multiply(parent(ankle))).multiply(a.world);
  project(ankleLocal,ankle,bones,limits);
  writeLocal(key(hip),h,hipLocal);
  writeLocal(key(knee),k,kneeLocal);
  writeLocal(key(ankle),a,ankleLocal);
}
