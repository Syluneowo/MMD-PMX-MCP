import {localBasis} from './ik-basis.mjs';

function validIndex(bones,id){
  return Number.isInteger(id)&&id>=0&&id<bones.length&&!!bones[id];
}

function radians(values,label){
  if(!Array.isArray(values)||values.length!==3||
    ![0,1,2].every(i=>Number.isFinite(values[i])&&Math.abs(values[i])<=360))
    throw new Error(label+' 需要三个在 [-360, 360] 范围内的有限角度值（度）。');
  // Preserve reversed endpoints for arcs that cross ±180 degrees.
  return values.map(v=>v*Math.PI/180);
}

function indexChain(bones,controller,label){
  const ik=bones[controller].ik;
  if(!Array.isArray(ik?.links))throw new Error(label+' 缺少 IK 链。');
  if(!validIndex(bones,ik.target)||ik.target===controller)throw new Error(label+' 的 IK 目标索引无效。');
  // Only parent transforms establish ancestry. Grants and IK membership do not.
  const parents=new Set();
  for(let id=bones[ik.target].parent;id!==-1;id=bones[id].parent){
    if(!validIndex(bones,id))throw new Error(label+' 的 IK 目标父骨索引无效。');
    if(id===ik.target||parents.has(id))throw new Error(label+' 的 IK 目标父骨存在循环。');
    parents.add(id);
  }
  const positions=new Map();
  for(const [i,link] of ik.links.entries()){
    const id=link?.id;
    if(!validIndex(bones,id))throw new Error(label+' 的 IK 链索引无效。');
    if(positions.has(id))throw new Error(label+' 的 IK 链中骨骼 '+id+' 重复。');
    positions.set(id,i);
  }
  return {parents,positions};
}

export function applyIkOverrides(model,side,overrides=[]){
  if(side!=='source'&&side!=='target')throw new Error('IK 限位的 side 需为 source 或 target。');
  if(!Array.isArray(overrides))throw new Error('IK 限位覆盖项需为数组。');
  const groups=new Map();
  for(const row of overrides){
    if(row?.model!=='source'&&row?.model!=='target')throw new Error('IK 限位的 model 需为 source 或 target。');
    if(row.model!==side)continue;
    const {controller,link}=row;
    if(!Array.isArray(model?.bones))throw new Error(side+' IK 限位需要 PMX 骨骼数据。');
    if(!validIndex(model.bones,controller))throw new Error(side+' IK 控制骨索引无效。');
    if(!validIndex(model.bones,link))throw new Error(side+' IK 控制骨 '+controller+' 的链骨索引无效。');
    if(!groups.has(controller))groups.set(controller,new Map());
    const patches=groups.get(controller);
    if(patches.has(link))throw new Error(side+' IK 控制骨 '+controller+' 的链骨 '+link+' 重复指定限位。');
    patches.set(link,row);
  }

  if(!groups.size)return model;
  let bones=model.bones;
  for(const [controller,patches] of groups){
    const bone=model.bones[controller],label=side+' IK 控制骨 '+controller;
    const {parents,positions}=indexChain(model.bones,controller,label);
    let links=bone.ik.links;
    for(const [id,row] of patches){
      const i=positions.get(id),name=label+' 的链骨 '+id;
      if(i===undefined)throw new Error(name+' 不在 IK 链中。');
      if(id===controller||!parents.has(id))throw new Error(name+' 不是 IK 目标的有效祖先。');
      const {space}=row;
      if(space!=='model'&&space!=='local')throw new Error(name+' 的限位坐标系 space 需为 model 或 local。');
      if(space==='local'){
        try{localBasis(model.bones[id]);}
        catch(error){throw new Error(name+' 的局部轴无效。'+error.message,{cause:error});}
      }
      const min=radians(row.min,name+' min'),max=radians(row.max,name+' max'),link=links[i];
      if(link.space===space&&min.every((v,k)=>v===link.min?.[k])&&max.every((v,k)=>v===link.max?.[k]))continue;
      if(links===bone.ik.links)links=links.slice();
      links[i]={...link,min,max,space};
    }
    if(links===bone.ik.links)continue;
    if(bones===model.bones)bones=bones.slice();
    bones[controller]={...bone,ik:{...bone.ik,links}};
  }
  return bones===model.bones?model:{...model,bones};
}
