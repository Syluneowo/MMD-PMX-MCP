import {Quaternion,Vector3} from 'three';
import {boneRole} from './bone-names.mjs';

const trunk=['root','center','groove','hips','spine','chest','upperChest','neck','head','eyes'];
const chains=[trunk];
for(const side of ['left','right']){
  chains.push(['Shoulder','UpperArm','LowerArm','Hand'].map(part=>side+part));
  chains.push(['UpperLeg','LowerLeg','Foot','Toes'].map(part=>side+part));
}

function role(bone){
  return boneRole(bone.name||'')||(bone.englishName&&boneRole(bone.englishName));
}

function priority(parent,child){
  for(const chain of chains){
    const from=chain.indexOf(parent),to=chain.indexOf(child);
    if(from>=0&&to>from)return to-from;
  }
  const i=trunk.indexOf(child);
  return i<0?Infinity:trunk.length+i;
}

// Each helper passes its nearest mapped ancestor to its children. Walk the
// hierarchy once, even for deep chains or bones stored before their parents.
function mappedParents(bones,pairs,side){
  const owner=new Int32Array(bones.length).fill(-1);
  pairs.forEach((pair,i)=>{owner[pair[side]]=i;});
  const parents=new Int32Array(pairs.length).fill(-1);
  const children=bones.map(()=>[]),order=[];
  bones.forEach(({parent},id)=>{
    if(parent===-1)order.push(id);
    else children[parent]?.push(id);
  });
  for(let i=0;i<order.length;i++){
    const id=order[i],bone=bones[id],parent=owner[bone.parent]??-1;
    if(bone.ik||bone.bits&0x20)owner[id]=-1;
    else if(owner[id]===-1)owner[id]=parent;
    else parents[owner[id]]=parent;
    for(const child of children[id])order.push(child);
  }
  return parents;
}

function direction(bones,from,to){
  return new Vector3().fromArray(bones[to].position).sub(new Vector3().fromArray(bones[from].position));
}

function swing(from,to){
  // from × (to + from) equals from × to. Adding first avoids subtracting
  // large, almost equal products when the directions are nearly opposite.
  const dot=from.dot(to),axis=new Vector3().crossVectors(from,dot<0?to.clone().add(from):to);
  const sin=axis.length();
  // Subtracting two float32 PMX pivots amplifies rounding in short bones.
  // Ignore sub-0.0002 degree rest swings on otherwise proportional rigs.
  if(dot>0&&sin<3e-6)return new Quaternion();
  // atan2 keeps the small deviation from a half turn. For exact opposites
  // three.js chooses a deterministic perpendicular axis.
  if(sin<1e-12)return new Quaternion().setFromUnitVectors(from,to);
  return new Quaternion().setFromAxisAngle(axis.divideScalar(sin),Math.atan2(sin,dot));
}

// qTargetWorld = qSourceWorld * correction. Only corresponding segments
// constrain a swing. The caller inherits a parent's correction for leaves.
export function restCorrections(source,target,pairs){
  if(pairs.length<2)return new Map();
  const a=mappedParents(source.bones,pairs,'source'),b=mappedParents(target.bones,pairs,'target');
  const roles=pairs.map(p=>role(target.bones[p.target])||role(source.bones[p.source]));
  const groups=new Map(),result=new Map();
  for(let i=0;i<pairs.length;i++){
    if(a[i]===-1||a[i]!==b[i])continue;
    const parent=pairs[a[i]],child=pairs[i];
    const src=direction(source.bones,parent.source,child.source);
    const dst=direction(target.bones,parent.target,child.target);
    // A taller shoe changes the ankle-to-toe slope, not the intended
    // pitch of the sole. Align the toe heading on the floor and preserve
    // the source's animated roll and pitch relative to the target bind.
    const joint=roles[a[i]];
    if((joint==='leftFoot'||joint==='rightFoot')&&roles[i]===joint.replace('Foot','Toes')){
      src.y=0;dst.y=0;
      if(src.lengthSq()<1e-16||dst.lengthSq()<1e-16){
        result.set(parent.target,new Quaternion());
        continue;
      }
    }
    if(src.lengthSq()<1e-16||dst.lengthSq()<1e-16)continue;
    const rank=priority(roles[a[i]],roles[i]),best=groups.get(parent.target);
    if(best&&rank>best.rank)continue;
    src.normalize();dst.normalize();
    if(!best||rank<best.rank)groups.set(parent.target,{rank,src,dst});
    else{
      // Equal branches contribute equally regardless of limb length.
      best.src.add(src);best.dst.add(dst);
    }
  }
  for(const [id,{src,dst}] of groups){
    if(src.lengthSq()<1e-16||dst.lengthSq()<1e-16)continue;
    result.set(id,swing(dst.normalize(),src.normalize()));
  }
  return result;
}
