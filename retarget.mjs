import {Quaternion,Vector3} from 'three';
import {animator,orderBones} from './motion.mjs';
import {frameRange} from './deformation.mjs';
import {matchSkeleton} from './skeleton-match.mjs';
import {estimateScale} from './skeleton-scale.mjs';
import {skeletonSummary} from './skeleton-summary.mjs';
import {boneRole} from './bone-names.mjs';
import {restCorrections} from './skeleton-rest.mjs';
import {retargetPlan} from './retarget-plan.mjs';
import {retargetMorphs} from './retarget-morphs.mjs';
import {retargetSwitches} from './retarget-ik.mjs';
import {simplifyTrack} from './retarget-simplify.mjs';
import {encodeRetargetVmd,canWriteVmdName} from './retarget-vmd.mjs';
import {normalizeMotionOptions} from './motion-options.mjs';
import {prepareTwists,attachTwists,twistHistory} from './retarget-twist.mjs';
import {twistPeak} from './twist-math.mjs';
import {applyIkOverrides} from './ik-overrides.mjs';
import {targetLimits} from './retarget-limits.mjs';
import {lockFeet} from './retarget-feet.mjs';

function correspondence(source,target,options){
  const match=matchSkeleton(source,target,options);
  const estimate=estimateScale(source,target,match.pairs);
  const summary=skeletonSummary(source,target,match,estimate,options);
  if(summary.ambiguous)summary.warnings.push('部分骨骼对应关系不唯一，未自动分配。请检查 ambiguous 分区并指定 overrides。');
  if(summary.methods.geometry)summary.warnings.push('已根据骨架结构推断部分配对，请检查 geometry 条目，或用 useGeometry:false 关闭。');
  return {match,summary};
}

export function matchModels(source,target,options={}){
  return correspondence(source,target,options).summary;
}

const Q=()=>new Quaternion();
const identity=Q();

function nameIndex(bones){
  const ids=new Map();
  bones.forEach(({name},i)=>ids.set(name,ids.has(name)?-1:i));
  return ids;
}

function role(bone){
  const local=boneRole(bone.name),english=boneRole(bone.englishName??'');
  if(local&&english&&local!==english)return null;
  return local??english;
}

// A compact rig may start at a movable hips joint, with no separate
// root/center/groove. Fold only a unique, continuous chain of missing
// controls into that joint. Exclusions and disputed matches stay excluded.
function controlChains(source,target,match,usable,mapped){
  const unmatched=new Set(match.unmatched),claims=new Map(),candidates=[];
  const control=new Set(['root','center','groove']);
  for(const pair of usable){
    const joint=target.bones[pair.target];
    if(!(joint.bits&4)||joint.ik)continue;
    const kind=role(joint);
    if(!['center','groove','hips'].includes(kind)||role(source.bones[pair.source])!==kind)continue;
    const ids=[],roles=new Set();
    let parent=source.bones[pair.source].parent;
    while(unmatched.has(parent)){
      const b=source.bones[parent],r=role(b);
      if(b.ik||!control.has(r)||roles.has(r))break;
      ids.push(parent);roles.add(r);parent=b.parent;
    }
    if(!ids.length||!(parent===-1||mapped.get(parent)===joint.parent))continue;
    for(const id of ids)claims.set(id,(claims.get(id)??0)+1);
    candidates.push({target:pair.target,ids,parent});
  }
  return candidates.filter(c=>c.ids.every(id=>claims.get(id)===1));
}

// A VMD has one namespace per track type, even when a PMX contains
// identically named bones at distinct indices. An override cannot change that.
function channels(source,target,motion,match,settings){
  const bake=settings.ikMode==='bake',pose=settings.rotationMode==='pose';
  const src=nameIndex(source.bones),dst=nameIndex(target.bones);
  const usable=[],mapped=new Map(),controllers=new Set(),skipped=[];
  for(const pair of match.pairs){
    const a=source.bones[pair.source],b=target.bones[pair.target];
    if(bake&&a.ik)continue;
    if(src.get(a.name)<0||dst.get(b.name)<0||!canWriteVmdName(b.name)){
      skipped.push(pair.target);continue;
    }
    usable.push(pair);mapped.set(pair.source,pair.target);
  }
  const excluded=new Set(match.excluded);
  const ikControllers=new Set();
  source.bones.forEach((b,i)=>{
    if(!b.ik||excluded.has(i))return;
    if(bake||mapped.has(i))ikControllers.add(i);
    if(bake&&b.ik.links.some(link=>mapped.has(link.id)))controllers.add(i);
  });
  const chains=pose?controlChains(source,target,match,usable,mapped):[];
  const twists=prepareTwists(source,target,motion,match,usable,settings);
  const inherited=new Map(),combined=[];
  for(const {target,ids} of chains)for(const id of ids)inherited.set(id,target);
  const dropped=[],direct=new Set();
  let driven=0;
  for(const [name] of motion.bones){
    const id=src.get(name);
    if(mapped.has(id)){
      direct.add(mapped.get(id));driven++;
    }else if(inherited.has(id)){
      const target=inherited.get(id);
      direct.add(target);driven++;combined.push({source:id,target});
    }else if(twists.inherit.has(id)){
      direct.add(twists.inherit.get(id));driven++;
    }else if(controllers.has(id))driven++;
    else dropped.push(name);
  }
  if(!driven)throw new Error('没有可重定向的骨骼轨道，请检查源 PMX、VMD 名称和骨架配对。');
  return {usable,direct,dropped,skipped,chains,combined,twists,ikControllers};
}

// A target joint with no corresponding segment (e.g. a wrist) inherits
// its parent's rest correction, so it does not undo the parent's swing.
function rigFor(target,order,usable,corrections){
  const rig=target.bones.map(b=>({world:Q(),local:Q(),translation:new Vector3(),
    axis:b.axis?new Vector3(...b.axis).normalize():null}));
  for(const pair of usable)rig[pair.target].source=pair.source;
  for(const i of order){
    const b=target.bones[i],s=rig[i];
    s.correction=corrections.get(i)??rig[b.parent]?.correction??identity;
    s.parent=rig[b.parent];s.grant=rig[b.grant?.source];
  }
  return rig;
}

// Solve in parent order, including PMX append dependencies. The emitted
// local key precedes grant inheritance and fixed-axis projection in MMD.
function bakeBones(source,target,motion,selection,settings,limits){
  const {rotationMode,ikMode,start,end,frames,scale,ikLimits}=settings;
  const {usable,direct}=selection;
  const budget=Math.floor(12_000_000/(source.bones.length+target.bones.length));
  if(frames>budget)
    throw new Error('骨架计算量过大，请缩短重定向区间。');
  const history=twistHistory(selection.twists,motion,start,Math.min(1800,budget-frames));
  const pose=rotationMode==='pose',order=orderBones(target.bones);
  const corrections=pose?restCorrections(source,target,usable):new Map();
  const rig=rigFor(target,order,usable,corrections);
  attachTwists(target,rig,selection.twists);
  for(const [id,limit] of limits)rig[id].limit=limit;
  for(const chain of selection.chains)rig[chain.target].anchor=chain.parent;
  // Bone and group morphs are carried as independent tracks. Baking their
  // rotation into the skeleton as well would apply them twice on replay.
  const animation=animator(source,{...motion,morphs:new Map()},{ik:ikMode==='bake',ikLimits,ikControllers:selection.ikControllers});
  const rot=Q(),extra=Q(),inverse=Q(),grantInverse=Q(),shift=new Vector3(),offset=new Vector3();
  const tracks=new Map();
  const constrained=Q(),projection=new Map();
  let projectedKeys=0;
  function record(i,f){
    let keys=tracks.get(i);
    if(!keys){
      if((tracks.size+1)*frames>500000)throw new Error('逐帧采样超过 50 万条骨骼键，请缩短区间或排除不需要的骨骼。');
      tracks.set(i,keys=[]);
    }
    const name=target.bones[i].name;
    if(!keys.length&&f>start){
      // The track first moved after start. A preceding identity key
      // prevents the player from extending that movement back to frame 0.
      for(let k=start;k<f;k++)keys.push({name,frame:k,position:[0,0,0],quaternion:[0,0,0,1]});
    }
    keys.push({name,frame:f,position:shift.toArray(),quaternion:rot.toArray()});
  }
  for(const frame of [...history,...Array.from({length:frames},(_,i)=>start+i)]){
    const states=animation.updateSkeleton(frame);
    for(const i of order){
      const b=target.bones[i],s=rig[i],a=states[s.source],p=s.parent?.world??identity;
      extra.identity();offset.set(0,0,0);
      if(s.grant){
        if(b.bits&0x100)extra.slerp(s.grant.local,b.grant.factor);
        if(b.bits&0x200)offset.copy(s.grant.translation).multiplyScalar(b.grant.factor);
      }
      rot.identity();shift.set(0,0,0);
      if(s.twist)rot.copy(s.twist);
      else if(a){
        if(pose){
          inverse.copy(p).invert();
          const orientation=states[s.orientation]??a;
          rot.copy(inverse).multiply(orientation.world).multiply(s.correction).multiply(grantInverse.copy(extra).invert()).normalize();
          const parent=states[source.bones[s.source].parent];
          // Transform a displacement relative to the source joint's rest
          // pivot. Never copy the source model's absolute bind position.
          if(s.anchor!==undefined){
            // Subtract the bind pivot in the last retained ancestor's
            // frame. This includes the arc of an off-centre rotating control.
            const anchor=states[s.anchor];
            shift.copy(a.pivot);
            if(anchor)shift.applyQuaternion(anchor.world).add(anchor.offset);
            shift.subVectors(a.point,shift);
          }else{
            shift.copy(a.translation);
            const sb=source.bones[s.source];
            if(sb.grant&&(sb.bits&0x200)&&states[sb.grant.source])shift.addScaledVector(states[sb.grant.source].translation,sb.grant.factor);
            if(parent)shift.applyQuaternion(parent.world);
          }
          shift.applyQuaternion(inverse).multiplyScalar(scale).sub(offset);
        }else{
          rot.copy(a.rotation).normalize();
          shift.copy(a.translation).multiplyScalar(scale);
        }
        if(s.limit){
          constrained.copy(rot).multiply(extra);
          s.angles=s.limit.project(constrained,s.angles);
          constrained.multiply(grantInverse.copy(extra).invert()).normalize();
          if(Math.abs(constrained.dot(rot))<1-1e-14){
            if(frame>=start){
              const degrees=constrained.angleTo(rot)*180/Math.PI;
              if(!projection.has(i))projection.set(i,{bone:i,frames:0,peakDegrees:0,peakFrame:frame});
              const row=projection.get(i);
              row.frames++;projectedKeys++;
              if(degrees>row.peakDegrees){row.peakDegrees=degrees;row.peakFrame=frame;}
            }
            rot.copy(constrained);
          }
        }
        if(s.distribute){
          const angle=s.distribute(rot);
          if(frame>=start)s.roll.push(Math.round(angle*180/Math.PI*1e4)/1e4);
        }
      }
      if(a||s.twist){
        if(!Number.isFinite(shift.lengthSq()+rot.lengthSq()))throw new Error('重定向产生无效骨骼变换，请核对帧 '+frame);
        if(frame>=start&&(direct.has(i)||tracks.has(i)||shift.lengthSq()>1e-18||rot.x**2+rot.y**2+rot.z**2>1e-18))
          record(i,frame);
      }
      s.translation.copy(shift);s.local.copy(rot).multiply(extra);
      if(s.axis){
        const q=s.local,v=s.axis,k=q.x*v.x+q.y*v.y+q.z*v.z;
        q.set(k*v.x,k*v.y,k*v.z,q.w).normalize();
      }
      s.world.copy(p).multiply(s.local).normalize();
    }
  }
  const projected=[...projection.values()].sort((a,b)=>b.peakDegrees-a.peakDegrees||a.bone-b.bone);
  // Bone positions alone cannot show a turn about the bone's own axis.
  // Keep the signed continuous angles for the HTML, outside the MCP result.
  const rolls=selection.twists.chains.map(c=>rig[c.start].roll);
  return {tracks,projectedKeys,projected,rolls,warmupFrames:history.length,corrections:corrections.size,warnings:animation.info.warnings};
}

export function retargetMotion(source,target,motion,options={}){
  const advanced=normalizeMotionOptions(options);
  const {visibilityMode='preserve'}=options;
  const planId=retargetPlan(source,target,motion,{...options,...advanced,visibilityMode});
  source=applyIkOverrides(source,'source',advanced.ikOverrides);
  target=applyIkOverrides(target,'target',advanced.ikOverrides);
  const {match,summary}=correspondence(source,target,options);
  const {start=0,rotationMode='pose',ikMode='bake',morphMode='matched',simplify=true,strict=false}=options;
  const range=frameRange({start,end:options.end},null,motion.last);
  const scale=options.scale??Number(summary.estimatedScale.toPrecision(7));
  if(!Number.isFinite(scale)||scale<=0||scale>1000)throw new Error('位移比例异常，请指定 (0,1000] 内的 scale。');
  if(!['pose','local'].includes(rotationMode))throw new Error('rotationMode 参数无效。');
  const settings={...range,rotationMode,ikMode,morphMode,visibilityMode,scale,simplify,...advanced};
  if(ikMode==='transfer'&&advanced.ikOverrides.length)throw new Error('自定义 IK 限位需要 ikMode 为 bake，VMD 不能修改目标 PMX 的 IK 限位。');
  if(advanced.footContacts.some(c=>c.start<range.start||c.end>range.end))
    throw new Error('footContacts 接触区间必须在重定向帧范围内。');
  const selection=channels(source,target,motion,match,settings);
  const morph=retargetMorphs(source,target,motion,settings);
  const ik=retargetSwitches(source,target,motion,selection.usable,settings);
  const {dropped,skipped}=selection;
  const ikSources=new Set(selection.usable.filter(p=>source.bones[p.source].ik).map(p=>source.bones[p.source].name));
  const missedIK=ikMode==='transfer'?[...motion.switches.keys()].filter(n=>!ikSources.has(n)):[];
  if(strict&&(dropped.length||(morphMode==='matched'&&morph.dropped.length)||missedIK.length))
    throw new Error('严格模式下有无法迁移的动作轨道，请先检查骨架配对、表情与 IK 名称。');
  const constraints=targetLimits(target,settings);
  const baked=bakeBones(source,target,motion,selection,settings,constraints.limits);
  if(!baked.tracks.size)throw new Error('没有可输出的骨骼关键帧，请检查骨架映射和动作范围。');
  const {chains,folded}=selection.twists;
  const warnings=new Set([...summary.warnings,...baked.warnings,...morph.warnings,...ik.warnings,
    ...selection.twists.warnings,...constraints.warnings]);
  if(skipped.length)warnings.add('已跳过源或目标重名、目标名称无法写入 15 个 CP932 字节的骨骼。');
  if(selection.combined.length)warnings.add('已把缺少对应骨的根骨、中心或 Groove 控制轨道合并到可移动的目标关节，请复核 combinedControls 和重心轨迹。');
  if(dropped.length)warnings.add('部分骨骼轨道没有可直接写入的目标。姿势模式下，源父骨的旋转仍可影响已配对的子骨。');
  if(!canWriteVmdName(target.name,20))warnings.add('目标模型名无法写入 VMD，文件头使用 Retarget。');
  if(target.bones.some(b=>b.axis||b.grant||b.bits&0x2000))warnings.add('目标包含固定轴、追加变形或外部亲骨，请在 MMD 复核姿势。');
  const measureFeet=lockFeet(source,target,motion,selection,baked.tracks,morph.morphs,ik.switches,
    constraints.limits,settings,warnings);
  const bones=[];
  for(const keys of baked.tracks.values())for(const key of simplify?simplifyTrack(keys):keys)bones.push(key);
  const {vmd,ikTracks,droppedVisibility}=encodeRetargetVmd(motion,
    {modelName:target.name,bones,morphs:morph.morphs,switches:ik.switches,visibilityMode},ik.names);
  if(droppedVisibility)warnings.add('按 visibilityMode="drop" 舍弃了 '+droppedVisibility+' 个模型隐藏帧，导入后请复核显隐状态。');
  const boneTracks=baked.tracks.size,limitedLinks=constraints.limits.size;
  const projected=baked.projected.slice(0,256);
  if(projected.length<baked.projected.length)warnings.add('受限位校正的骨骼超过 256 根，仅列出角度变化最大的 256 根。');
  const twists=chains.map((chain,i)=>({...chain,...twistPeak(baked.rolls[i],range.start)}));
  const diagnostics={twists:twists.map((t,i)=>({...t,angles:baked.rolls[i]})),limitedLinks,projected,contacts:[]};
  const feet=measureFeet(vmd,diagnostics);
  const result={...summary,...settings,planId,applied:options.apply===true,strict,
    feet,twists:{chains:twists,folded,warmupFrames:baked.warmupFrames},
    ik:{limitedLinks,projectedKeys:baked.projectedKeys,projected,overrides:advanced.ikOverrides.length},
    correctedSegments:baked.corrections,boneTracks,boneKeys:bones.length,sampledKeys:boneTracks*range.frames,
    morphTracks:morph.matched,morphKeys:morph.morphs.length,ikTracks,bytes:vmd.length,
    droppedBones:dropped.length,droppedBoneNames:dropped.slice(0,32),
    combinedControlCount:selection.combined.length,combinedControls:selection.combined.slice(0,32),
    skippedPairs:skipped.length,skippedTargetIndices:skipped.slice(0,32),
    droppedMorphs:morph.dropped.length,droppedMorphNames:morph.dropped.slice(0,32),
    droppedSwitches:missedIK.length,droppedVisibility,warnings:[...warnings]};
  return {result,match,vmd,combined:selection.combined,diagnostics,source,target};
}
