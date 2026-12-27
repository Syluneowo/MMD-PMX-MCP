import {bindLimit} from './ik-basis.mjs';
import {intersectArcs} from './ik-limits.mjs';

function mergedLimit(links){
  const first=links[0];
  if(links.length===1)return first;
  if(links.some(link=>(first.space??'model')!==(link.space??'model')))
    throw new Error('目标骨 '+first.id+' 的多个 IK 限位坐标系冲突。');
  const min=[],max=[];
  for(let i=0;i<3;i++){
    const common=intersectArcs(links.map(link=>[link.min[i],link.max[i]]));
    if(!common)throw new Error('目标骨 '+first.id+' 的多条 IK 限位无法合并，请指定一致的 ikOverrides。');
    min.push(common[0]);max.push(common[1]);
  }
  return {...first,min,max};
}

// FK playback ignores the target's IK constraints when the controllers
// are switched off. Project the emitted local poses onto those limits.
export function targetLimits(model,settings){
  const limits=new Map(),warnings=[];
  if(settings.ikLimits==='auto'&&settings.ikMode==='bake'){
    const groups=new Map();
    for(const b of model.bones){
      for(const link of b.ik?.links??[]){
        if(!link.min)continue;
        if(!model.bones[link.id])throw new Error('目标 IK 链骨索引无效。');
        if(!groups.has(link.id))groups.set(link.id,[]);
        groups.get(link.id).push(link);
      }
    }
    for(const [id,links] of groups){
      const link=mergedLimit(links);
      limits.set(id,{link,...bindLimit(link,model.bones[id],link.space)});
    }
  }
  return {limits,warnings};
}
