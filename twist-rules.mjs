import {motionOptions} from './motion-options.mjs';
import {canWriteVmdName} from './retarget-vmd.mjs';
import {twistGeometry,twistPath} from './twist-rigs.mjs';

// A PMX index disambiguates the rule, but VMD keys still address local names.
// IK links can be ordinary main joints, while helpers must be free of IK.
function makeTrackValidator(bones){
  const names=new Map(),managed=new Set();
  for(const b of bones){
    if(!b)continue;
    names.set(b.name,(names.get(b.name)??0)+1);
    if(b.ik){
      managed.add(b.ik.target);
      for(const link of b.ik.links??[])managed.add(link.id);
    }
  }
  return (id,label,helper)=>{
    const b=bones[id];
    if(b.ik||b.bits&0x20||(helper&&managed.has(id)))throw new Error(label+' 受 IK 控制。');
    if(b.grant||b.bits&0x300)throw new Error(label+' 受追加变形控制。');
    if(b.bits&0x2000)throw new Error(label+' 受外部亲骨控制。');
    if(!(b.bits&2))throw new Error(label+' 不可旋转。');
    if(names.get(b.name)>1)throw new Error(label+' 与其他骨骼重名。');
    if(!canWriteVmdName(b.name))throw new Error(label+' 的名称无法在 VMD 的 15 个 CP932 字节内无损保存。');
  };
}

export function manualTwists(model,chains){
  // Reuse the MCP bounds, unique helper IDs and per-chain weight budget.
  const rules=motionOptions.twistChains.parse(chains);
  if(!rules.length)return [];
  const bones=model?.bones;
  if(!Array.isArray(bones))throw new Error('手动扭转链需要目标 PMX 骨骼数据。');
  const checkTrack=makeTrackValidator(bones),starts=new Set();
  // Adjacent chains may share a joint in either input order.
  const joints=new Set(rules.flatMap(({start,end})=>[start,end]));
  return rules.map(({start,end,helpers},index)=>{
    const label='手动扭转链 twistChains['+index+']';
    if(!bones[start]||!bones[end])throw new Error(label+' 主骨或末端骨索引越界。');
    if(starts.has(start))throw new Error(label+' 主骨 '+start+' 重复指定。');
    starts.add(start);
    for(const {bone} of helpers){
      if(!bones[bone])throw new Error(label+' 辅助骨索引 '+bone+' 越界。');
      if(joints.has(bone))throw new Error(label+' 辅助骨 '+bone+' 与主骨或末端骨重叠。');
    }
    const path=twistPath(bones,start,end);
    if(!path||path.length!==helpers.length||path.some((id,i)=>id!==helpers[i].bone))
      throw new Error(label+' 必须依次直接相连，请检查父子顺序、遗漏的中间骨或循环。');
    checkTrack(start,label+' 主骨 '+start,false);
    if(bones[start].axis||bones[start].bits&0x400)throw new Error(label+' 主骨不能有固定轴。');
    const aligned=twistGeometry(bones[start],bones[end]);
    if(!aligned)throw new Error(label+' 静止骨段长度为零或坐标无效。');
    for(const id of path){
      const name=label+' 辅助骨 '+id;
      checkTrack(id,name,true);
      if(!aligned(bones[id]))throw new Error(name+' 的位置须在主骨段上，固定轴须与骨段平行。');
    }
    return {start,end,helpers:path,weights:helpers.map(h=>h.weight)};
  });
}
