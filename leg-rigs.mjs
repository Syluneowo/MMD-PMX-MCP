import {boneRole,boneSide,isAuxiliaryBone} from './bone-names.mjs';

const legRole=/^(?:left|right)(?:UpperLeg|LowerLeg|Foot|Toes)$/;
const control=b=>b.ik||b.bits&0x20;
const auxiliary=b=>isAuxiliaryBone(b.name)||isAuxiliaryBone(b.englishName);
function wrongSide(b,side){
  const a=boneSide(b.name),c=boneSide(b.englishName);
  return (a&&a!==side)||(c&&c!==side);
}

// A VMD position/rotation track addresses a local name. Separately, two
// different local names can claim the same role through English aliases.
function identify(bones){
  const names=new Map(),joints=new Map();
  bones.forEach((b,i)=>{
    if(typeof b.name==='string'&&b.name.trim())names.set(b.name,names.has(b.name)?-1:i);
    if(control(b)||b.grant)return;
    const a=boneRole(b.name),c=boneRole(b.englishName);
    const role=legRole.test(a)?a:c;
    // 足首D and IK helpers sometimes repeat the actual ankle's translation.
    if(!legRole.test(role)||auxiliary(b))return;
    const side=role.startsWith('left')?'left':'right';
    const ambiguous=joints.has(role)||(a&&c&&a!==c)||wrongSide(b,side);
    joints.set(role,ambiguous?-1:i);
  });
  for(const [role,i] of joints)if(i>=0&&names.get(bones[i].name)===-1)joints.set(role,-1);
  return {joints,names};
}

// Only walk the handful of selected paths. Bound each walk even if the
// parent cycle is above the hip, and leave unrelated components alone.
function reaches(bones,child,parent,side,blocked){
  let i=bones[child].parent;
  for(let n=0;n<bones.length;n++){
    if(i===parent)return true;
    if(!Number.isInteger(i)||!bones[i]||i===blocked)return false;
    const b=bones[i];
    if(parent!==-1&&(control(b)||wrongSide(b,side)||
        ((boneRole(b.name)||boneRole(b.englishName))&&!auxiliary(b))))return false;
    i=b.parent;
  }
  return false;
}

function distance(bones,i,j){
  const a=bones[i].position,b=bones[j].position;
  if(!a||!b||![a[0],a[1],a[2],b[0],b[1],b[2]].every(Number.isFinite))return 0;
  const size=Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
  return size>1e-8&&Number.isFinite(size)?size:0;
}

function compatible(bones,id,{side,hip,knee}){
  const b=bones[id],{links,loops,angle}=b.ik;
  if(!Array.isArray(links)||links.length!==2||wrongSide(b,side))return false;
  if(loops!==undefined&&(!Number.isInteger(loops)||loops<1)||
      angle!==undefined&&(!Number.isFinite(angle)||!angle))return false;
  // A goal parented to the leg follows its own solution. Moving a goal
  // above the hip in the hierarchy also moves the entire leg with it.
  if(!reaches(bones,id,-1,side,hip)||!reaches(bones,hip,-1,side,id))return false;
  const a=links[0]?.id,c=links[1]?.id;
  return a===knee&&c===hip||a===hip&&c===knee;
}

// Transfer can disambiguate controllers by their actual pairings and
// switch tracks, which are unavailable when inspecting a PMX by itself.
export function pairedControllers(bones,leg,paired){
  return [...paired].filter(id=>bones[id].ik?.target===leg.ankle&&compatible(bones,id,leg));
}

function footController(bones,names,side,hip,knee,ankle,paired){
  let id=null;
  for(let i=0;i<bones.length;i++){
    if(bones[i].ik?.target!==ankle||paired&&!paired.has(i))continue;
    if(id!==null)return -1;
    id=i;
  }
  if(id===null)return null;
  return names.get(bones[id].name)!==-1&&compatible(bones,id,{side,hip,knee})?id:-1;
}

export function legRigs({bones},paired){
  const {joints,names}=identify(bones),legs=[],warnings=[];
  for(const side of ['left','right']){
    const label=side==='left'?'左腿':'右腿';
    const main=['UpperLeg','LowerLeg','Foot'].map(role=>joints.get(side+role));
    if(main.filter(i=>i!==undefined).length<2)continue;
    if(main.includes(-1)){
      warnings.push(label+'骨骼重名或角色、左右侧冲突，已跳过。');
      continue;
    }
    const [hip,knee,ankle]=main;
    if(main.includes(undefined)||!reaches(bones,hip,-1,side)||
        !reaches(bones,knee,hip,side)||!reaches(bones,ankle,knee,side)){
      warnings.push(label+'大腿、膝盖和脚踝的父子链不完整或存在循环，已跳过。');
      continue;
    }
    const upper=distance(bones,hip,knee),lower=distance(bones,knee,ankle);
    if(!upper||!lower||!Number.isFinite(upper+lower)){
      warnings.push(label+'静止骨段退化或坐标无效，已跳过。');
      continue;
    }
    let toe=joints.get(side+'Toes')??null;
    if(toe!==null&&(toe===-1||!reaches(bones,toe,ankle,side)||!distance(bones,ankle,toe))){
      warnings.push(label+'脚趾骨骼有歧义、未连接脚踝或已退化，已忽略脚趾。');
      toe=null;
    }
    const controller=footController(bones,names,side,hip,knee,ankle,paired);
    if(controller===-1)warnings.push(label+'脚踝的 IK 控制器不唯一或双段链无效，已忽略该控制器。');
    legs.push({side,hip,knee,ankle,toe,length:upper+lower,controller:controller===-1?null:controller});
  }
  return {legs,warnings};
}
