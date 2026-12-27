import {readFile} from 'node:fs/promises';
import {animator} from './motion.mjs';

// Budget both skeletons together. The final interval can be shorter so that
// both inclusive endpoints survive even when the VMD spans millions of frames.
function samples(start,end,boneCount){
  if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<start||end>0xffffffff)
    throw new Error('骨架对比报告的起止帧无效。');
  const limit=Math.min(600,Math.floor(600000/boneCount));
  if(!boneCount||limit<2)throw new Error('骨架对比报告的骨骼数量无效或超限。');
  const step=Math.max(1,Math.ceil((end-start)/(limit-1))),frameNumbers=[];
  for(let frame=start;frame<end;frame+=step)frameNumbers.push(frame);
  frameNumbers.push(end);
  return {step,frameNumbers};
}

function label(name,fallback){
  const text=name?.slice(0,120).replace(/[\uD800-\uDBFF]$/,'').replace(/[\x00-\x1f\x7f]/g,' ').trim();
  if(!text||/(?:[a-z]:[\\/]|\\\\|file:\/|(?:^|\s)(?:\/|\.{1,2}[\\/]))/i.test(text))return fallback;
  return text;
}

function coordinate(x){
  const value=Math.round(x*1e6)/1e6;
  if(!Number.isFinite(value))throw new Error('骨架对比报告中出现无效坐标。');
  return value;
}

function skeleton(model,motion,frameNumbers,fallback){
  const animation=animator(model,motion);
  const bones=model.bones.map(({name,parent},index)=>({index,name:label(name,'#'+index),parent}));
  const frames=frameNumbers.map(frame=>{
    const points=[];
    for(const {point} of animation.updateSkeleton(frame))
      points.push(coordinate(point.x),coordinate(point.y),coordinate(point.z));
    return points;
  });
  return {name:label(model.name,fallback),bones,frames};
}

export async function retargetReport(source,target,sourceMotion,targetMotion,{
  pairs,ambiguous=[],unmatched=[],combined=[],excluded=[],scale=1,start=0,end=Math.max(sourceMotion.last,targetMotion.last)
}){
  const {step,frameNumbers}=samples(start,end,source.bones.length+target.bones.length);
  if(!Number.isFinite(scale)||scale<=0)throw new Error('骨架对比报告的缩放比例无效。');
  function index(id,model){
    if(!Number.isInteger(id)||!model.bones[id])throw new Error('骨架对比报告的骨骼索引无效。');
    return id;
  }
  const sourceIndex=item=>index(item?.source??item,source);
  // Only export display labels, correspondence and world-space bone points.
  // The models, paths, track metadata and geometry stay out of the HTML.
  const payload={
    pairs:pairs.map(p=>{
      const {method,confidence}=p;
      if(!['manual','exact','alias','normalized','role','geometry'].includes(method)||
        !Number.isFinite(confidence)||confidence<0||confidence>1)throw new Error('骨架对比报告的配对信息无效。');
      return {source:sourceIndex(p),target:index(p.target,target),method,confidence};
    }),
    ambiguous:ambiguous.map(sourceIndex),unmatched:unmatched.map(sourceIndex),excluded:excluded.map(sourceIndex),
    combined:combined.map(p=>({source:sourceIndex(p),target:index(p.target,target)})),
    scale,start,end,step,frameNumbers,
    source:skeleton(source,sourceMotion,frameNumbers,'源模型'),
    target:skeleton(target,targetMotion,frameNumbers,'目标模型')
  };
  const template=await readFile(new URL('./src/RetargetReport.html',import.meta.url),'utf8');
  const json=JSON.stringify(payload).replaceAll('<','\\u003c');
  return template.replace('@@PAYLOAD@@',()=>json);
}
