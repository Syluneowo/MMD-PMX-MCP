import {readFile} from 'node:fs/promises';
import {animator} from './motion.mjs';
import {twistPeak} from './twist-math.mjs';

// Budget both skeletons together. The final interval can be shorter so that
// both inclusive endpoints survive even when the VMD spans millions of frames.
function samples(start,end,boneCount,contacts=[],projected=[],twists=[]){
  const limit=Math.min(600,Math.floor(600000/boneCount));
  if(!boneCount||limit<2)throw new Error('骨架对比报告的骨骼数量无效或超限。');
  const step=Math.max(1,Math.ceil((end-start)/(limit-1))),frameNumbers=[];
  for(let frame=start;frame<end;frame+=step)frameNumbers.push(frame);
  frameNumbers.push(end);
  if(step===1||!contacts.length&&!projected.length&&!twists.length)return {step,frameNumbers};

  const peaks=new Map();
  for(const {before,after} of contacts)for(const {peakFrame,peakDrift} of [before,after])
    peaks.set(peakFrame,Math.max(peaks.get(peakFrame)??0,peakDrift));
  for(const {start:first,ikEnabled} of contacts)if(ikEnabled){
    for(let i=0;i<ikEnabled.length;i++)if(!i||ikEnabled[i]!==ikEnabled[i-1])
      peaks.set(first+i,peaks.get(first+i)??0);
  }
  for(const {peakFrame,peakDegrees} of projected)
    peaks.set(peakFrame,Math.max(peaks.get(peakFrame)??0,peakDegrees/180));
  for(const {peakFrame,peakDegrees} of twists)if(peakFrame!==undefined)
    peaks.set(peakFrame,Math.max(peaks.get(peakFrame)??0,Math.abs(peakDegrees)/180));
  const frames=[...new Set([...frameNumbers,...peaks.keys()])].sort((a,b)=>a-b);
  // Keep the endpoints and discard ordinary samples before peaks. At equal
  // drift remove the frame whose two adjacent gaps have the smallest product.
  while(frames.length>limit){
    let drop,lowest=Infinity,cost=Infinity;
    for(let i=1;i<frames.length-1;i++){
      const drift=peaks.get(frames[i])??-1,gap=(frames[i]-frames[i-1])*(frames[i+1]-frames[i]);
      if(drift<lowest||drift===lowest&&gap<cost){drop=i;lowest=drift;cost=gap;}
    }
    frames.splice(drop,1);
  }
  return {step,frameNumbers:frames};
}

function reportDiagnostics(data,start,end,targetIndex){
  if(data===undefined)return;
  if(!data||typeof data!=='object'||Array.isArray(data))throw new Error('骨架对比报告的诊断信息无效。');
  const {contacts=[],twists=[],limitedLinks=0}=data;
  if(!Number.isSafeInteger(limitedLinks)||limitedLinks<0)throw new Error('骨架对比报告的 IK 限位数量无效。');
  const distance=x=>Number.isFinite(x)&&x>=0;
  function list(items,max,convert){
    if(!Array.isArray(items)||items.length>max)throw new Error('骨架对比报告的诊断列表无效或超过 '+max+' 项。');
    return Array.from(items,convert);
  }
  let tracePoints=0;
  function contact(item){
    const {side,start:first,end:last,ankle,before,after}=item??{};
    if(!['left','right'].includes(side)||!Number.isInteger(first)||!Number.isInteger(last)||
      first<start||last<first||last>end)throw new Error('骨架对比报告的足部接触区间无效。');
    function metrics(values){
      const {peakDrift,travel,toeDrift,peakFrame}=values??{};
      if(!distance(peakDrift)||!distance(travel)||(toeDrift!==null&&!distance(toeDrift))||
        !Number.isInteger(peakFrame)||peakFrame<first||peakFrame>last)
        throw new Error('骨架对比报告的足部接触指标或峰值帧无效。');
      return {peakDrift,travel,toeDrift,peakFrame};
    }
    const out={side,start:first,end:last,ankle:targetIndex(ankle),before:metrics(before),after:metrics(after)};
    if(item.trace!==undefined){
      const count=last-first+1;
      tracePoints+=count;
      if(count>1800||tracePoints>3600||item.trace?.length!==count)throw new Error('骨架对比报告的接触曲线长度无效。');
      out.trace=list(item.trace,count,row=>{
        if(!Array.isArray(row)||row.length!==5||!distance(row[0])||!distance(row[1])||
           ![row[2],row[3],row[4]].every(Number.isFinite))throw new Error('骨架对比报告的接触曲线数值无效。');
        return [row[0],row[1],row[2],row[3],row[4]];
      });
    }
    if(item.ikEnabled!==undefined){
      if(!out.trace||!Array.isArray(item.ikEnabled)||item.ikEnabled.length!==out.trace.length)
        throw new Error('骨架对比报告的足部 IK 开关数量无效。');
      out.ikEnabled=Array.from(item.ikEnabled,on=>{
        if(typeof on!=='boolean')throw new Error('骨架对比报告的足部 IK 开关值无效。');
        return on;
      });
    }
    return out;
  }
  function twist(item){
    const out={start:targetIndex(item?.start),end:targetIndex(item?.end),helpers:list(item?.helpers,16,targetIndex)};
    if(item.weights!==undefined){
      out.weights=list(item.weights,16,x=>{
        if(!distance(x)||x>1)throw new Error('骨架对比报告的扭转比例无效。');
        return x;
      });
      if(out.weights.length!==out.helpers.length||out.weights.reduce((a,b)=>a+b,0)>1+1e-12)
        throw new Error('骨架对比报告的扭转比例与辅助骨不符。');
    }
    if(item.angles!==undefined){
      if(!out.weights||end-start>=1800||!Array.isArray(item.angles)||item.angles.length!==end-start+1)
        throw new Error('骨架对比报告的扭转曲线长度或分配比例无效。');
      out.angles=Array.from(item.angles,angle=>{
        if(!Number.isFinite(angle)||Math.abs(angle)>1e6)throw new Error('骨架对比报告的扭转角度无效。');
        return angle;
      });
      Object.assign(out,twistPeak(out.angles,start));
    }
    return out;
  }
  const out={contacts:list(contacts,512,contact),twists:list(twists,256,twist),limitedLinks};
  if(data.projected!==undefined)out.projected=list(data.projected,256,row=>{
    const {bone,frames,peakDegrees,peakFrame}=row??{};
    if(!Number.isInteger(frames)||frames<1||frames>end-start+1||!distance(peakDegrees)||peakDegrees>180||
       !Number.isInteger(peakFrame)||peakFrame<start||peakFrame>end)throw new Error('骨架对比报告的关节限位记录无效。');
    return {bone:targetIndex(bone),frames,peakDegrees,peakFrame};
  });
  return out;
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

function skeleton(model,motion,frameNumbers,fallback,ikLimits){
  const animation=animator(model,motion,{ikLimits});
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
  pairs,ambiguous=[],unmatched=[],combined=[],excluded=[],scale=1,start=0,end=Math.max(sourceMotion.last,targetMotion.last),
  diagnostics,ikLimits='auto'
}){
  if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<start||end>0xffffffff)
    throw new Error('骨架对比报告的起止帧无效。');
  if(!['auto','legacy','off'].includes(ikLimits))throw new Error('骨架对比报告的 IK 限位模式无效。');
  if(!Number.isFinite(scale)||scale<=0)throw new Error('骨架对比报告的缩放比例无效。');
  function index(id,model){
    if(!Number.isInteger(id)||id<0||id>=model.bones.length||!model.bones[id])throw new Error('骨架对比报告的骨骼索引无效。');
    return id;
  }
  const sourceIndex=item=>index(item?.source??item,source);
  const details=reportDiagnostics(diagnostics,start,end,id=>index(id,target));
  const {step,frameNumbers}=samples(start,end,source.bones.length+target.bones.length,details?.contacts,details?.projected,details?.twists);
  // Only export display labels, correspondence, validated metrics and world-space bone points.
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
    scale,start,end,step,frameNumbers,diagnostics:details,
    source:skeleton(source,sourceMotion,frameNumbers,'源模型',ikLimits),
    target:skeleton(target,targetMotion,frameNumbers,'目标模型',ikLimits)
  };
  const template=await readFile(new URL('./src/RetargetReport.html',import.meta.url),'utf8');
  const json=JSON.stringify(payload).replaceAll('<','\\u003c');
  return template.replace('@@PAYLOAD@@',()=>json);
}
