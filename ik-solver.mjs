import {Quaternion,Vector3} from 'three';
import {bindLimit} from './ik-basis.mjs';

const pi=Math.PI,turn=2*pi;
const clamp=(value,a,b)=>Math.max(a,Math.min(b,value));
const delta=(a,b)=>Math.atan2(Math.sin(b-a),Math.cos(b-a));

// A projected goal may lie on the other side of the forbidden gap.
// Follow the allowed arc, even if the other arc is a shorter rotation.
function distance(a,b,link,index){
  if(index<0)return delta(a,b);
  const low=link.min[index],high=link.max[index];
  if(high-low>=turn-1e-10)return delta(a,b);
  if(low<=high)return b-a;
  return (b<low?b+turn:b)-(a<low?a+turn:a);
}

export function compileChain(bones,ik,mode){
  const links=ik.links.map(link=>{
    const bone=bones[link.id];
    if(!bone)throw new Error('IK 链索引无效。');
    const limit=mode==='off'?null:bindLimit(link,bone,link.space);
    const index=limit?.parameter?.index??-1;
    const fixed=bone.axis&&new Vector3(...bone.axis).normalize();
    const axis=limit?.parameter?.axis??(!limit&&fixed?.lengthSq()?fixed:null);
    return {id:link.id,link,axis,index,limit};
  });
  // A two-link chain with a free base has an extra degree of freedom:
  // solve the hinge for the desired radius, then aim the whole limb.
  const [child,parent]=links;
  const analytic=links.length===2&&child.axis&&!parent.axis&&!parent.limit&&
    bones[ik.target]?.parent===child.id&&bones[child.id].parent===parent.id&&
    !bones[parent.id].grant&&!bones[child.id].grant&&!bones[child.id].axis;
  return {links,analytic};
}

// Dot product of a and b after turning b by t around axis is
// parallel + cosine*cos(t) + sine*sin(t). Works on non-planar binds too.
export function radialStep(a,b,axis,goalDistanceSq,current,joint){
  const parallel=a.dot(axis)*b.dot(axis);
  const cosine=a.dot(b)-parallel,sine=a.dot(new Vector3().crossVectors(axis,b));
  const span=Math.hypot(cosine,sine);
  if(span<1e-15)return 0;
  const required=(goalDistanceSq-a.lengthSq()-b.lengthSq())*.5-parallel;
  const phase=Math.atan2(sine,cosine),angle=Math.acos(clamp(required/span,-1,1));
  let best=Infinity,step=0;
  const candidates=[phase+angle,phase-angle];
  if(joint.index>=0){
    const {link,index}=joint;
    candidates.push(link.min[index]-current,link.max[index]-current);
  }
  for(const change of candidates){
    const d=projectStep(current,change,joint);
    const error=Math.abs(cosine*Math.cos(d)+sine*Math.sin(d)-required);
    if(error<best-span*1e-10||(Math.abs(error-best)<=span*1e-10&&Math.abs(d)<Math.abs(step))){
      best=error;step=d;
    }
  }
  return step;
}

function projectStep(current,change,joint){
  const {limit,index,axis,link,angles}=joint;
  if(!limit)return delta(0,change);
  const desired=new Quaternion().setFromAxisAngle(axis,current+change);
  if(limit.parameter?.rest)desired.multiply(limit.parameter.rest);
  return distance(current,limit.project(desired,angles)[index],link,index);
}

function hingeStep(joint,state,end,goal,parent,analytic,cap){
  const {axis,index,angles}=joint;
  const worldAxis=axis.clone();
  if(parent)worldAxis.applyQuaternion(parent.world);
  const u=end.point.clone().sub(state.point);
  const current=index>=0?angles[index]:0;
  let step;
  if(analytic){
    const a=state.point.clone().sub(parent.point);
    step=radialStep(a,u,worldAxis,goal.distanceToSquared(parent.point),current,joint);
  }else{
    const v=goal.clone().sub(state.point);
    const c=u.dot(v)-worldAxis.dot(u)*worldAxis.dot(v);
    const s=worldAxis.dot(new Vector3().crossVectors(u,v));
    if(Math.hypot(c,s)<1e-16)return false;
    step=projectStep(current,Math.atan2(s,c),joint);
  }
  if(Math.abs(step)<1e-10)return false;
  state.rotation.premultiply(new Quaternion().setFromAxisAngle(axis,clamp(step,-cap,cap))).normalize();
  return true;
}

function freeStep(joint,state,end,goal,cap,oppositeAxis,bone){
  const inverse=state.world.clone().invert();
  const u=end.point.clone().sub(state.point).applyQuaternion(inverse).normalize();
  const v=goal.clone().sub(state.point).applyQuaternion(inverse).normalize();
  const dot=u.dot(v);
  let axis=new Vector3().crossVectors(u,v);
  const angle=Math.min(cap,Math.atan2(axis.length(),dot));
  if(angle<1e-10)return false;
  if(dot<0&&axis.lengthSq()<1e-15)
    axis=oppositeAxis(u,state.rotation,joint.limit?joint.link:{},bone.axis);
  if(axis.lengthSq()<1e-20)return false;
  state.rotation.multiply(new Quaternion().setFromAxisAngle(axis.normalize(),angle)).normalize();
  return true;
}

export function solveChain(chain,bones,states,update,oppositeAxis,steps){
  const {id,ik,prepared:{links,analytic}}=chain;
  const goal=states[id].point.clone(),end=states[ik.target];
  if(!end)throw new Error('IK 目标索引无效。');
  const cap=Math.min(pi,Math.abs(ik.angle)),rounds=Math.min(ik.loops,32);
  const before=new Quaternion();
  let constrained=false;
  // A fixed nonzero angle must apply even when the endpoint already
  // coincides with the goal. Never carry an iteration hint across seeks.
  for(const joint of links)if(joint.limit){
    if(++steps>8192)throw new Error('IK 链计算量过大，请检查模型或禁用 ik。');
    const q=states[joint.id].rotation;
    before.copy(q);
    joint.angles=joint.limit.project(q);
    if(Math.abs(before.dot(q))<1-1e-15)constrained=true;
  }
  if(constrained)update();
  if(!cap)return steps;
  for(let n=0;n<rounds&&goal.distanceToSquared(end.point)>1e-12;n++){
    let moved=false;
    for(const joint of links){
      if(++steps>8192)throw new Error('IK 链计算量过大，请检查模型或禁用 ik。');
      const bone=bones[joint.id],s=states[joint.id];
      before.copy(s.rotation);
      const changed=joint.axis?
        hingeStep(joint,s,end,goal,states[bone.parent],analytic,cap):
        freeStep(joint,s,end,goal,cap,oppositeAxis,bone);
      if(!changed)continue;
      if(joint.limit)joint.angles=joint.limit.project(s.rotation,joint.angles);
      if(Math.abs(before.dot(s.rotation))>=1-1e-15)continue;
      update();moved=true;
    }
    if(!moved)break;
  }
  return steps;
}
