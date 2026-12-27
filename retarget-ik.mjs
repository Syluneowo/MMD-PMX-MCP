import {canWriteVmdName} from './retarget-vmd.mjs';

function checkName(name,side,index){
  if(typeof name!=='string'||!name.trim()||/[\x00-\x1f\x7f\ufffd]/.test(name))
    throw new Error(side+' IK 骨骼 '+index+' 名称无效。');
}

// VMD switches address a controller by its local name. An ordinary bone
// sharing that name does not make the switch ambiguous.
function controllerPairs(source,target,pairs){
  const ids=new Map(),used=new Set(),mapped=new Map();
  source.bones.forEach(({name,ik},index)=>{
    if(ik)ids.set(name,ids.has(name)?-1:index);
  });
  for(const {source:i,target:j} of pairs){
    const from=source.bones[i],to=target.bones[j];
    if(!Number.isInteger(i)||!Number.isInteger(j)||!from||!to)
      throw new Error('IK 映射的骨骼索引无效。');
    if(!from.ik||!to.ik)continue;
    checkName(from.name,'源',i);
    if(ids.get(from.name)===-1)throw new Error('源 IK 骨骼重名，无法唯一匹配开关，索引 '+i+'。');
    if(used.has(i)||mapped.has(j))throw new Error('IK 映射冲突，来源和目标不能重复。');
    used.add(i);
    mapped.set(j,from.name);
  }
  return mapped;
}

// parseMotion sorts the input. A paired controller starts enabled even if
// the source has no switch track. An unpaired one stays off during the clip.
function clipKeys(keys,enabled,start,end){
  let i=0;
  while(i<keys.length&&keys[i].frame<=start)enabled=keys[i++].enabled;
  const out=[];
  if(!enabled){
    if(start>0)out.push({frame:start-1,enabled:true});
    out.push({frame:start,enabled:false});
  }
  for(;i<keys.length&&keys[i].frame<=end;i++){
    const key=keys[i];
    if(key.enabled===enabled)continue;
    enabled=key.enabled;
    out.push({frame:key.frame,enabled});
  }
  if(!enabled){
    if(end===0xffffffff)throw new Error('结束帧后没有可用的 VMD 帧号，无法恢复 IK 开关。');
    out.push({frame:end+1,enabled:true});
  }
  return out;
}

export function retargetSwitches(source,target,motion,pairs,{ikMode='bake',start=0,end=motion.last}={}){
  if(ikMode!=='bake'&&ikMode!=='transfer')throw new Error('ikMode 需为 bake 或 transfer。');
  if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<start||end>0xffffffff)
    throw new Error('IK 重定向起止帧无效。');
  const transfer=ikMode==='transfer';
  const mapped=transfer?controllerPairs(source,target,pairs):new Map();
  const switches=new Map(),names=new Set(),warnings=[];
  let copied=0;
  target.bones.forEach(({name,ik},index)=>{
    if(!ik)return;
    checkName(name,'目标',index);
    if(names.has(name))throw new Error('目标 IK 骨骼重名，无法独立控制开关，索引 '+index+'。');
    names.add(name);
    if(!canWriteVmdName(name,20))
      throw new Error('目标 IK 骨骼 '+index+' 名称无法在 20 个 CP932 字节内无损保存。');
    const paired=mapped.has(index);
    const track=paired?motion.switches.get(mapped.get(index)):undefined;
    if(track)copied++;
    const keys=clipKeys(track??[],paired,start,end);
    if(keys.length)switches.set(name,keys);
  });
  if(transfer){
    const disabled=names.size-mapped.size,skipped=motion.switches.size-copied;
    if(disabled)warnings.push(disabled+' 条目标 IK 链没有对应的源 IK，已在重定向区间内关闭。');
    if(skipped)warnings.push(skipped+' 条源 IK 开关轨道没有对应的目标 IK，已跳过。');
  }
  return {switches,warnings,names};
}
