import {Vector3} from 'three';
import {boneRole,boneSide,isAuxiliaryBone} from './bone-names.mjs';
import {twistRole} from './twist-names.mjs';

const segments=[
  ['UpperArm','LowerArm','上臂'],['LowerArm','Hand','前臂'],
  ['UpperLeg','LowerLeg','大腿'],['LowerLeg','Foot','小腿']
];
const joint=/^(left|right)(UpperArm|LowerArm|Hand|UpperLeg|LowerLeg|Foot)$/;
const controller=b=>b.ik||b.bits&0x20;
const granted=b=>b.grant||b.bits&0x300;
const rotatable=b=>b.bits===undefined||!!(b.bits&2);

// PMX names address VMD tracks, while both labels can claim a joint role.
// IK links may legitimately be endpoints (e.g. the knee), but never helpers.
function identify(bones){
  const names=new Map(),joints=new Map(),managed=new Set(),followers=[];
  bones.forEach((b,i)=>{
    if(b.name?.trim())names.set(b.name,names.has(b.name)?-1:i);
    if(controller(b)){
      managed.add(i);
      managed.add(b.ik?.target);
      for(const link of b.ik?.links??[])managed.add(link.id);
      return;
    }
    if(granted(b)){
      if(b.bits&0x100&&Number.isFinite(b.grant?.factor)&&b.grant.factor!==0)followers.push(i);
      return;
    }
    const a=boneRole(b.name),c=boneRole(b.englishName);
    if(!joint.test(a)&&!joint.test(c))return;
    if(isAuxiliaryBone(b.name)||isAuxiliaryBone(b.englishName))return;
    const localSide=boneSide(b.name),englishSide=boneSide(b.englishName);
    const conflict=(a&&c&&a!==c)||(localSide&&englishSide&&localSide!==englishSide);
    for(const role of new Set([a,c]))if(joint.test(role))
      joints.set(role,conflict||joints.has(role)?-1:i);
  });
  return {names,joints,managed,followers};
}

// Check the ancestry above the start too. A cycle may include both endpoints.
export function twistPath(bones,start,end){
  if(!Number.isInteger(start)||!Number.isInteger(end)||!bones[start]||!bones[end]||start===end)return null;
  const helpers=[];
  let found=false,i=bones[end].parent;
  for(let n=0;n<bones.length;n++){
    if(i===-1)return found?helpers.reverse():null;
    if(!Number.isInteger(i)||!bones[i])return null;
    if(i===start)found=true;
    else if(!found)helpers.push(i);
    i=bones[i].parent;
  }
  return null;
}

function labels(b,side,segment){
  let named=false,number=null;
  for(const name of [b.name,b.englishName]){
    if(!name)continue;
    const tag=twistRole(name),s=boneSide(name);
    if(boneRole(name)||(s&&s!==side)||(tag?.side&&tag.side!==side)||
        (tag?.segment&&tag.segment!==segment))return null;
    if(tag){
      if(number!==null&&tag.number!==null&&number!==tag.number)return null;
      number??=tag.number;named=true;
    }
  }
  return named;
}

// A twist must leave the endpoint stationary. Compare pivot distance relative
// to segment length and the sine of the axis angle, allowing PMX float32 noise.
const tolerance=1e-4;
const finite=v=>Number.isFinite(v?.[0])&&Number.isFinite(v[1])&&Number.isFinite(v[2]);
export function twistGeometry(from,to){
  if(!finite(from?.position)||!finite(to?.position))return;
  const origin=new Vector3().fromArray(from.position);
  const direction=new Vector3().fromArray(to.position).sub(origin),length=direction.length();
  if(!Number.isFinite(length)||length<=1e-8)return;
  direction.divideScalar(length);
  const v=new Vector3();
  return b=>{
    if(!finite(b?.position))return false;
    v.fromArray(b.position).sub(origin).divideScalar(length);
    const at=v.dot(direction);
    if(!(at>=-tolerance&&at<=1+tolerance&&v.cross(direction).length()<=tolerance))return false;
    if(!b.axis)return !(b.bits&0x400);
    if(!finite(b.axis))return false;
    const size=v.fromArray(b.axis).length();
    return size>0&&Number.isFinite(size)&&v.divideScalar(size).cross(direction).length()<=tolerance;
  };
}

export function twistRigs({bones}){
  const {names,joints,managed,followers}=identify(bones),chains=[],warnings=[];
  for(const side of ['left','right'])for(const [segment,tip,part] of segments){
    const start=joints.get(side+segment),end=joints.get(side+tip);
    if(start===undefined||end===undefined)continue;
    const warn=reason=>warnings.push((side==='left'?'左':'右')+part+'扭转链'+reason+'，已跳过。');
    const unique=i=>names.get(bones[i].name)===i;
    if(start<0||end<0||!unique(start)||!unique(end)){
      warn('主骨名称缺失、重名或角色冲突');continue;
    }
    const helpers=twistPath(bones,start,end);
    if(!helpers){warn('父子关系不连续或存在循环');continue;}
    if(!helpers.length)continue;
    // Only the start must carry the residual swing. An elbow with a fixed
    // axis can still be the endpoint of a valid upper-arm segment.
    const base=bones[start];
    if(!rotatable(base)||base.axis||base.bits&0x2400){
      warn('主骨不可旋转或带有固定轴、外部亲骨');continue;
    }
    const aligned=twistGeometry(base,bones[end]);
    if(!aligned){warn('静止骨段长度为零或坐标无效');continue;}
    // Do not punch holes in the path. An intervening controller would
    // contribute an extra transform to the product of the local rotations.
    let reason;
    for(const i of helpers){
      const b=bones[i],named=labels(b,side,segment);
      if(!unique(i))reason='辅助骨名称缺失或重名';
      else if(managed.has(i)||granted(b)||b.bits&0x2000)reason='包含 IK、追加变形或外部亲骨控制的辅助骨';
      else if(!rotatable(b))reason='包含不可旋转的辅助骨';
      else if(named===null)reason='辅助骨左右侧、编号或角色冲突';
      // A rejected control or contradictory twist name must not qualify
      // again through the fallback for custom fixed-axis bones.
      else if(!named&&(!b.axis||isAuxiliaryBone(b.name)||isAuxiliaryBone(b.englishName)))
        reason='包含用途不明的中间骨';
      else if(!aligned(b))reason='辅助骨位置或固定轴与骨段不同轴';
      if(reason)break;
    }
    if(reason){warn(reason);continue;}
    const drivers=new Set(helpers);
    const follows=followers.filter(i=>{
      const b=bones[i];
      return drivers.has(b.grant.source)&&!managed.has(i)&&unique(i)&&
        labels(b,side,segment)!==null&&aligned(b);
    });
    chains.push({side,segment,start,end,helpers,follows});
  }
  return {chains,warnings};
}
