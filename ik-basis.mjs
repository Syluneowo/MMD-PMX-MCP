import {Euler,Matrix4,Quaternion,Vector3} from 'three';
import {constrainRotation,hingeAxis,variableAxis} from './ik-limits.mjs';

function direction(values,label){
  if(values?.length!==3||![values[0],values[1],values[2]].every(Number.isFinite))
    throw new Error('PMX 局部轴 '+label+' 需要三个有限数值。');
  const v=new Vector3().fromArray(values);
  const length=Math.hypot(v.x,v.y,v.z);
  if(length<1e-8||!Number.isFinite(length))throw new Error('PMX 局部轴 '+label+' 长度无效或退化。');
  return v.divideScalar(length);
}

export function localBasis(bone){
  const axes=bone?.localAxes;
  if(!axes)throw new Error('IK 局部限位需要骨骼定义 PMX 局部轴（localAxes）。');
  const x=direction(axes.x,'X'),z=direction(axes.z,'Z');
  // Keep X fixed. X × (Z × X) removes the component of Z parallel to X.
  const y=new Vector3().crossVectors(z,x);
  if(y.lengthSq()<1e-16)throw new Error('PMX 局部轴 X 与 Z 平行或接近平行，坐标系退化。');
  z.crossVectors(x,y).normalize();
  // Recompute Y so roundoff in the first cross product cannot tilt X.
  y.crossVectors(z,x).normalize();
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x,y,z)).normalize();
}

export function bindLimit({min,max},bone,space='model'){
  if(min==null&&max==null)return null;
  if(!min||!max)throw new Error('IK 角度限制需要同时提供上下限。');
  if(space!=='model'&&space!=='local')throw new Error('IK 限位坐标系需为 model 或 local。');
  const basis=space==='local'?localBasis(bone):new Quaternion();
  const index=hingeAxis(min,max);
  const axis=index<0?null:new Vector3().setComponent(index,1).applyQuaternion(basis).normalize();
  const inverse=space==='local'?basis.clone().invert():null;
  const moving=index<0?variableAxis(min,max):index;
  let parameter=null;
  if(axis)parameter={index,axis};
  else if(moving>=0){
    // For example, Rx(a) Ry(t) Rz(b) rotates about Rx(a) * Y,
    // with the constant orientation Rx(a) Rz(b) at t = 0.
    const prefix=min.map((v,i)=>i<moving?v:0),zero=min.map((v,i)=>i===moving?0:v);
    const direction=new Vector3().setComponent(moving,1)
      .applyEuler(new Euler(...prefix,'XYZ')).applyQuaternion(basis).normalize();
    const rest=new Quaternion().setFromEuler(new Euler(...zero,'XYZ'));
    if(inverse)rest.premultiply(basis).multiply(inverse).normalize();
    parameter={index:moving,axis:direction,rest};
  }
  const candidate=inverse&&new Quaternion();
  function project(q,reference){
    if(!inverse)return constrainRotation(q,min,max,reference);
    // Only the rotation changes frames. Reference angles stay in limit space.
    candidate.multiplyQuaternions(inverse,q).multiply(basis);
    const angles=constrainRotation(candidate,min,max,reference);
    q.copy(candidate.premultiply(basis).multiply(inverse).normalize());
    return angles;
  }
  return {basis,axis,parameter,project};
}
