import {boneRole,boneSide,normalizeBone} from './bone-names.mjs';
import {geometryPairs} from './skeleton-geometry.mjs';

function describe(bone,index){
  const label=value=>typeof value==='string'&&value.trim();
  const names=[bone.name,bone.englishName].filter(label);
  const sides=new Set(names.map(name=>boneSide(name)).filter(Boolean));
  return {index,ik:!!bone.ik,names,primary:label(bone.name)?bone.name:null,
    side:sides.size===1?[...sides][0]:null,conflict:sides.size>1};
}

// Manual pairs and exclusions can reduce a duplicate group to one. An
// unresolved duplicate still counts as a competing claim in both directions.
function markDuplicates(rows){
  const ordinary=new Map(),ik=new Map();
  for(const row of rows){
    if(!row.primary)continue;
    const seen=row.ik?ik:ordinary,other=seen.get(row.primary);
    if(other)other.conflict=row.conflict=true;
    else seen.set(row.primary,row);
  }
}

const multiple=-1;
function combine(a,b){
  if(a===undefined)return b;
  if(b===undefined||a===b)return a;
  return multiple;
}

// A key needs just one index or an ambiguity marker per side and IK type.
// Even a common alias on thousands of bones never produces a cross product.
function candidates(from,to){
  const ordinary=new Map(),ik=new Map(),result=new Map();
  for(const row of to){
    const index=row.ik?ik:ordinary;
    for(const key of row.keys){
      let bucket=index.get(key);
      if(!bucket)index.set(key,bucket={});
      const side=row.side??'neutral';
      bucket[side]=combine(bucket[side],row.conflict?multiple:row.index);
    }
  }
  for(const row of from){
    const index=row.ik?ik:ordinary;
    let id;
    for(const key of row.keys){
      const bucket=index.get(key);
      if(!bucket)continue;
      id=combine(id,bucket.neutral);
      if(row.side!=='right')id=combine(id,bucket.left);
      if(row.side!=='left')id=combine(id,bucket.right);
    }
    if(id!==undefined)result.set(row.index,id);
  }
  return result;
}

function roles(row){
  return row.roles??=row.names.map(name=>boneRole(name)).filter(Boolean);
}

const stages=[
  ['exact',1,row=>row.primary?[row.primary]:[]],
  ['alias',.98,row=>row.names],
  ['normalized',.94,row=>row.names.map(name=>normalizeBone(name)).filter(Boolean)],
  ['role',.88,roles]
];

function validateIndex(index,rows,what){
  if(!Number.isInteger(index)||index<0||index>=rows.length)throw new Error(what+'骨骼索引无效或越界。');
}

export function matchSkeleton(source,target,{overrides=[],exclude=[],useGeometry=true}={}){
  if(!Array.isArray(overrides)||!Array.isArray(exclude)||typeof useGeometry!=='boolean')
    throw new Error('overrides 和 exclude 必须是数组，useGeometry 必须是布尔值。');
  const src=source.bones.map(describe),dst=target.bones.map(describe);
  const selected=[],used=new Set(),ignored=new Set(),conflicts=new Set(),blocked=new Set();
  function pair(i,j,method,confidence){
    selected[i]={source:i,target:j,method,confidence};
    used.add(j);
  }
  for(const i of exclude){
    validateIndex(i,src,'排除的源');
    if(ignored.has(i))throw new Error('重复排除源骨骼 '+i);
    ignored.add(i);
  }
  for(const entry of overrides){
    const i=entry?.source,j=entry?.target;
    validateIndex(i,src,'源');validateIndex(j,dst,'目标');
    if(ignored.has(i))throw new Error('不能手动匹配已排除的源骨骼 '+i);
    if(selected[i]||used.has(j))throw new Error('手动匹配的源或目标骨骼重复。');
    const a=src[i],b=dst[j];
    if(a.ik!==b.ik)throw new Error('不能将 IK 骨骼与普通骨骼匹配。');
    if(a.conflict||b.conflict||(a.side&&b.side&&a.side!==b.side))
      throw new Error('手动匹配的骨骼左右侧冲突。');
    pair(i,j,'manual',1);
  }
  let sources=src.filter(b=>!selected[b.index]&&!ignored.has(b.index)),targets=dst.filter(b=>!used.has(b.index));
  markDuplicates(sources);markDuplicates(targets);
  for(const [method,confidence,keys] of stages){
    if(!sources.length||!targets.length)break;
    for(const row of sources)row.keys=keys(row);
    for(const row of targets)row.keys=keys(row);
    const forward=candidates(sources,targets),backward=candidates(targets,sources);
    for(const [i,j] of forward){
      // A shared translation can conceal two distinct body parts. Keep
      // exact local names authoritative, and let manual overrides resolve it.
      if(j!==multiple&&backward.get(j)===i&&
          (method==='exact'||new Set([...roles(src[i]),...roles(dst[j])]).size<=1))
        pair(i,j,method,confidence);
      else conflicts.add(i);
    }
    // Reserve both ends of every disputed match. A weaker stage, including
    // geometry, cannot take a target claimed by an unresolved stronger stage.
    for(const j of backward.keys())if(!used.has(j))blocked.add(j);
    sources=sources.filter(row=>!forward.has(row.index));
    targets=targets.filter(row=>!backward.has(row.index));
  }
  for(const row of sources)if(row.conflict)conflicts.add(row.index);
  for(const row of targets)if(row.conflict)blocked.add(row.index);
  const available=sources.filter(row=>!row.conflict).map(row=>row.index);
  if(useGeometry&&available.length&&used.size+blocked.size<dst.length){
    for(const {source:i,target:j,confidence} of geometryPairs(source,target,selected.filter(Boolean),available,blocked))
      pair(i,j,'geometry',confidence);
  }
  return {pairs:selected.filter(Boolean),unmatched:available.filter(i=>!selected[i]),
    ambiguous:src.filter(b=>conflicts.has(b.index)).map(b=>b.index),
    excluded:src.filter(b=>ignored.has(b.index)).map(b=>b.index)};
}
