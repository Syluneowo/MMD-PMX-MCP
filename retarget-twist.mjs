import {Quaternion,Vector3} from 'three';
import {splitTwist} from './twist-math.mjs';
import {twistRigs} from './twist-rigs.mjs';
import {manualTwists} from './twist-rules.mjs';
import {canWriteVmdName} from './retarget-vmd.mjs';

// The same wrist quaternion can follow either +240° or -120°. Those
// histories need different helper keys. Recover the continuous branch
// before a cut, without exporting the earlier frames or iterating to an
// arbitrary uint32 timestamp. Sparse long holds need only their key poses.
export function twistHistory(plan,motion,start,budget){
  if(!plan.chains.length||start<=motion.first)return [];
  const end=Math.min(motion.last,start-1);
  const length=end-motion.first+1;
  const consecutive=n=>Array.from({length:n},(_,i)=>end-n+1+i);
  if(length<=budget)return consecutive(length);
  const frames=new Set();
  for(const map of [motion.bones,motion.switches])for(const keys of map.values()){
    for(const key of keys){
      if(key.frame>end)break;
      frames.add(key.frame);
      if(frames.size>budget){
        plan.warnings.push('扭转历史超出计算预算，仅参考片段前最近 '+budget+' 帧。请复核开头是否跨整圈。');
        return consecutive(budget);
      }
    }
  }
  return [...frames].sort((a,b)=>a-b);
}

// Only redistribute twist on a complete serial path. A follower with an
// append rotation is deliberately absent from the set of keyed helpers.
export function prepareTwists(source,target,motion,match,usable,settings){
  const {twistMode,twistChains,twistStrength,rotationMode}=settings;
  const chains=[],folded=[],warnings=[],inherit=new Map();
  const out={chains,folded,warnings,inherit,followers:new Set()};
  if(twistMode==='off')return out;
  const manual=manualTwists(target,twistChains);
  if(rotationMode!=='pose'){
    if(manual.length)throw new Error('手动扭转链需要 rotationMode 为 pose。');
    return out;
  }
  const missing=new Set(match.unmatched),src=new Map(),dst=new Map();
  for(const pair of usable){src.set(pair.source,pair);dst.set(pair.target,pair);}
  const input=twistRigs(source),output=twistRigs(target);
  warnings.push(...input.warnings,...output.warnings);
  const retained=new Set();
  for(const c of input.chains){
    if(!src.has(c.start)||!src.has(c.end)||!c.helpers.every(i=>missing.has(i)||src.has(i)))continue;
    if(!c.helpers.some(i=>missing.has(i)&&motion.bones.has(source.bones[i].name)))continue;
    // On unequal rigs, an explicitly retained twist can divide the
    // segment into several runs. Fold each run into the preceding match
    // only if all retained drivers occur in the same serial order.
    const from=src.get(c.start).target,to=src.get(c.end).target;
    const path=output.chains.find(t=>t.start===from&&t.end===to)?.helpers??[];
    let previous=-1,ordered=true;
    for(const id of c.helpers)if(src.has(id)){
      const next=path.indexOf(src.get(id).target);
      if(next<=previous){ordered=false;break;}
      previous=next;
    }
    if(!ordered){warnings.push('源与目标的扭转辅助骨顺序不一致，已保留原始配对。');continue;}
    let base=c.start,run=[];
    for(const id of [...c.helpers,c.end]){
      if(missing.has(id)){run.push(id);continue;}
      if(run.some(i=>motion.bones.has(source.bones[i].name))){
        const main=src.get(base).target;
        for(const i of run)inherit.set(i,main);
        retained.add(main);
        folded.push({source:base,target:main,helpers:run});
      }
      base=id;run=[];
    }
  }
  const explicit=new Set(manual.flatMap(c=>[c.start,...c.helpers]));
  function accept(c,isManual){
    const {start,end,helpers}=c;
    let reason;
    if(!dst.has(start)||!dst.has(end))reason='主骨或末端骨缺少可用配对';
    else if(helpers.length>16)reason='单段超过 16 根辅助骨';
    else if(helpers.some(i=>!canWriteVmdName(target.bones[i].name)))reason='辅助骨名称无法写入 VMD';
    else if(helpers.some(i=>{
      const pair=dst.get(i);
      return retained.has(i)||pair&&(pair.method==='manual'||motion.bones.has(source.bones[pair.source].name));
    }))reason='辅助骨已有手动映射或独立动作轨道';
    if(reason){
      if(isManual)throw new Error('手动扭转链 '+start+' 的'+reason+'。');
      warnings.push('保留目标骨段 '+start+' 的原始配对，'+reason+'。');
      return;
    }
    if(!twistStrength)return;
    // Equally share axial rotation across the main joint and all serial
    // helpers. Explicit weights leave the unassigned portion on the main.
    const weights=c.weights??helpers.map(()=>1/(1+helpers.length));
    chains.push({start,end,helpers,weights:weights.map(w=>w*twistStrength),manual:isManual});
  }
  for(const c of manual)accept(c,true);
  for(const c of output.chains)if(![c.start,...c.helpers].some(i=>explicit.has(i)))accept(c,false);
  // A matched but unkeyed sleeve still follows its driver's *new* share.
  // Baking its old world rotation would cancel the PMX append factor.
  const drivers=new Set([...chains.flatMap(c=>c.helpers),...retained]);
  for(const {follows} of output.chains)for(const i of follows){
    const pair=dst.get(i);
    if(!pair||!drivers.has(target.bones[i].grant.source))continue;
    if(pair.method!=='manual'&&!motion.bones.has(source.bones[pair.source].name))out.followers.add(i);
  }
  return out;
}

export function attachTwists(model,rig,plan){
  for(const {target,helpers} of plan.folded)rig[target].orientation=helpers.at(-1);
  for(const i of plan.followers)rig[i].source=undefined;
  for(const chain of plan.chains){
    const {start,end,helpers,weights}=chain;
    const axis=new Vector3(...model.bones[end].position).sub(new Vector3(...model.bones[start].position)).normalize();
    const residual=Math.max(0,1-weights.reduce((a,b)=>a+b,0));
    const slots=helpers.map(i=>rig[i].twist=new Quaternion());
    let previous=0;
    rig[start].roll=[];
    rig[start].distribute=q=>{
      const {swing,angle}=splitTwist(q,axis,previous);
      previous=angle;
      q.setFromAxisAngle(axis,angle*residual).premultiply(swing).normalize();
      slots.forEach((slot,i)=>slot.setFromAxisAngle(axis,angle*weights[i]));
      return angle;
    };
  }
}
