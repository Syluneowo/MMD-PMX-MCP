// Only shorten display labels. Bone indices and match decisions refer to the
// original skeletons, even if two labels have the same visible prefix.
function displayNames(row){
  for(const key of ['sourceName','targetName']){
    const name=row[key];
    if(!name)continue;
    const label=name.slice(0,120).replace(/[\uD800-\uDBFF]$/,'');
    if(label!==name){
      row[key]=label;
      row[key+'Truncated']=true;
    }
  }
  return row;
}

export function skeletonSummary(source,target,match,estimate,{offset=0,limit=50,section='pairs'}={}){
  if(!['pairs','ambiguous','unmatched','excluded','unusedTargets'].includes(section))
    throw new Error('未知的骨架匹配分区 section。');
  if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1)
    throw new Error('offset 应为非负整数，limit 应为正整数。');

  const used=new Set(),methods=new Map();
  for(const pair of match.pairs){
    used.add(pair.target);
    methods.set(pair.method,(methods.get(pair.method)??0)+1);
  }
  let rows=match[section];
  if(section==='unusedTargets'){
    rows=[];
    target.bones.forEach((_,i)=>{if(!used.has(i))rows.push(i);});
  }
  const total=rows.length;
  const items=rows.slice(offset,offset+limit).map(row=>{
    if(section==='unusedTargets')return displayNames({target:row,targetName:target.bones[row].name});
    if(section!=='pairs')return displayNames({source:row,sourceName:source.bones[row].name});
    const {source:i,target:j,method,confidence}=row;
    return displayNames({source:i,sourceName:source.bones[i].name,target:j,targetName:target.bones[j].name,
      method,confidence});
  });
  return displayNames({
    sourceName:source.name,targetName:target.name,sourceBones:source.bones.length,targetBones:target.bones.length,
    matched:match.pairs.length,unmatched:match.unmatched.length,ambiguous:match.ambiguous.length,
    excluded:match.excluded.length,unusedTargets:target.bones.length-used.size,methods:Object.fromEntries(methods),
    estimatedScale:estimate.scale,scaleMethod:estimate.method,scaleSamples:estimate.samples,
    section,total,offset,limit,nextOffset:offset+items.length<total?offset+items.length:null,items,
    warnings:[...estimate.warnings]
  });
}
