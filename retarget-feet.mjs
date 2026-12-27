import {Quaternion,Vector3} from 'three';
import {animator,parseMotion} from './motion.mjs';
import {boneRole} from './bone-names.mjs';
import {legRigs,pairedControllers} from './leg-rigs.mjs';
import {bindLimit} from './ik-basis.mjs';
import {detectContacts} from './foot-contacts.mjs';
import {contactSchedule} from './foot-anchors.mjs';
import {footSample,contactMetrics} from './foot-metrics.mjs';
import {pelvisOffset} from './pelvis-offset.mjs';
import {legReach,plantLeg,writeLocal} from './foot-pose.mjs';

const joints=['hip','knee','ankle'];
const compare=(a,b)=>a.start-b.start||a.end-b.end||(a.side===b.side?0:a.side==='left'?-1:1);
const identity=new Quaternion();

function mappedLegs(source,target,pairs,settings,warnings){
  const paired=settings.ikMode==='transfer'?new Set(pairs.map(p=>p.target)):null;
  const a=legRigs(source),b=legRigs(target,paired);
  for(const message of a.warnings)warnings.add('源模型'+message);
  for(const message of b.warnings)warnings.add('目标模型'+message);
  const ids=new Map(pairs.map(p=>[p.target,p.source])),legs=[];
  for(const leg of b.legs){
    const {side}=leg;
    const from=a.legs.find(other=>other.side===side);
    const contacts=settings.footContacts.filter(c=>c.side===side).sort(compare);
    if(settings.footLock==='manual'&&!contacts.length)continue;
    if(!joints.every(j=>ids.has(leg[j])&&(settings.footLock==='manual'||ids.get(leg[j])===from?.[j]))){
      warnings.add((side==='left'?'左':'右')+'腿骨骼未完整配对，已跳过锁脚。');
      continue;
    }
    const controls=paired?pairedControllers(target.bones,leg,paired):[];
    const constraints=new Map();
    // When a switch releases the knee to FK, keep its hinge in the
    // controller's own space instead of inventing a world-space pole.
    if(settings.ikLimits==='auto')for(const id of controls){
      const limits=new Map();
      for(const link of target.bones[id].ik.links)if(link.min)
        limits.set(link.id,{link,...bindLimit(link,target.bones[link.id],link.space)});
      constraints.set(id,limits);
    }
    legs.push({...leg,from,contacts,controls,constraints,lastControl:controls[0],samples:[],before:[],after:[]});
  }
  for(const {side} of settings.footContacts)if(!legs.some(leg=>leg.side===side))
    throw new Error('footContacts 的 '+side+' 腿缺少可写入且唯一配对的髋、膝或脚踝。');
  return legs;
}

function sample(legs,start,end,pose,field){
  for(let frame=start;frame<=end;frame++){
    const states=pose(frame);
    for(const leg of legs)leg[field].push(footSample(states,field==='samples'?leg.from:leg,frame));
  }
}

function detect(source,motion,legs,settings,ikControllers){
  const {start,end,ikLimits,footMinFrames:minFrames,footSpeed:speed,footHeight:height}=settings;
  sample(legs,start,end,animator(source,motion,{ikLimits,ikControllers}).updateSkeleton,'samples');
  for(const leg of legs){
    const {ankle,length:legLength}=leg.from,floor=source.bones[ankle].position[1];
    const contacts=detectContacts(leg.samples,{legLength,floor,minFrames,speed,height});
    // A long, slow glide can pass the per-frame threshold indefinitely.
    // Require a compact footprint as well, without rejecting small jitter.
    leg.contacts=contacts.filter(c=>contactMetrics(leg.samples,c.start,c.end).peakDrift<=2*speed*legLength);
  }
}

function ancestor(bones,id,root){
  for(let p=bones[id].parent;p>=0;p=bones[p].parent)if(p===root)return true;
  return false;
}

function movableRoot(bones,legs,pairs){
  const options=new Map();
  for(const {target:id} of pairs){
    const b=bones[id];
    if(!(b.bits&4)||b.grant||b.ik||b.axis||!legs.every(leg=>ancestor(bones,leg.hip,id)))continue;
    const role=boneRole(b.name)??boneRole(b.englishName);
    if(!options.has(role))options.set(role,id);
  }
  return options.get('center')??options.get('groove')??options.get('hips')??options.get('root')??null;
}

// Retargeting produces one key per integer frame. Feed the same player as
// VMD replay, reusing a single key per bone instead of duplicating the clip.
function densePlayer(target,tracks,extras,morphKeys,switches,{start,end,frames,ikLimits}){
  const bones=new Map(),morphs=new Map(),slots=new Map();
  for(const id of new Set([...tracks.keys(),...extras])){
    if(id==null)continue;
    const k={frame:start,position:new Vector3(),rotation:new Quaternion(),curve:new Uint8Array(16)};
    bones.set(target.bones[id].name,[k]);
    slots.set(id,k);
  }
  for(const k of morphKeys){
    if(!morphs.has(k.name))morphs.set(k.name,[]);
    morphs.get(k.name).push(k);
  }
  const clip={name:target.name,last:end,bones,morphs,switches};
  const play=animator(target,clip,{ikLimits});
  let fk;
  function pose(frame,withIk=true){
    for(const [id,keys] of tracks){
      const slot=slots.get(id),k=keys[frame-start];
      slot.position.fromArray(k.position);
      slot.rotation.fromArray(k.quaternion).normalize();
    }
    if(withIk)return play.updateSkeleton(frame);
    fk??=animator(target,clip,{ik:false});
    return fk.updateSkeleton(frame);
  }
  function edit(frame,id){
    if(!tracks.has(id)){
      if((tracks.size+1)*frames>500000)throw new Error('锁脚采样超过 50 万条骨骼键，请缩短区间。');
      const name=target.bones[id].name;
      tracks.set(id,Array.from({length:frames},(_,i)=>({
        frame:start+i,name,position:[0,0,0],quaternion:[0,0,0,1]
      })));
    }
    return tracks.get(id)[frame-start];
  }
  return {pose,edit};
}

function enabled(switches,name,frame){
  const keys=switches.get(name);
  if(!keys)return true;
  let lo=0,hi=keys.length;
  while(lo<hi){
    const i=(lo+hi)>>1;
    if(keys[i].frame<=frame)lo=i+1;
    else hi=i;
  }
  return lo===0||keys[lo-1].enabled;
}

function correct(legs,bones,player,limits,switches,settings,feet){
  const {start,end}=settings,{rootBone,shiftLimit}=feet;
  for(let frame=start;frame<=end;frame++){
    const scheduled=legs.filter(leg=>leg.schedule[frame-start]);
    if(!scheduled.length)continue;
    const states=player.pose(frame),key=id=>player.edit(frame,id);
    const parent=id=>states[bones[id].parent]?.world??identity;
    function translate(id,offset){
      const k=key(id);
      k.position=offset.applyQuaternion(parent(id).clone().invert()).add(new Vector3(...k.position)).toArray();
    }
    const constraints=scheduled.map(leg=>{
      const {ankle}=leg,hip=states[leg.hip].point,foot=states[ankle].point;
      const {goal:anchor,weight}=leg.schedule[frame-start];
      const goal=foot.clone().lerp(new Vector3(...anchor),weight);
      const active=leg.controls.filter(id=>enabled(switches,bones[id].name,frame));
      if(active.length)leg.lastControl=active.at(-1);
      const fk=leg.constraints.get(leg.lastControl)??limits;
      const move=goal.distanceTo(foot)>leg.length*1e-7;
      return {leg,hip,goal,active,fk,move,...legReach(leg,states,bones,fk)};
    });
    const moving=constraints.some(c=>c.move);
    if(!moving&&!constraints.some(c=>c.active.length))continue;
    const shift=moving?pelvisOffset(constraints,shiftLimit):new Vector3();
    const shifted=shift.lengthSq()>1e-18;
    if(shifted){
      translate(rootBone,shift.clone());
      feet.maxRootShift=Math.max(feet.maxRootShift,shift.length());
      feet.shiftedFrames++;
    }
    const controllers=[];
    for(const {leg,goal,active,fk,move} of constraints){
      const {ankle}=leg;
      // A stationary ankle may have an unreachable IK goal. Preserve it
      // when only the other leg moves, unless the shared pelvis also moved.
      const adjust=move||shifted;
      if(active.length){
        // Move each paired goal in its own parent's coordinates.
        if(adjust)for(const controller of active){
          const delta=goal.clone().sub(states[controller].point);
          if(rootBone!==null&&ancestor(bones,controller,rootBone))delta.sub(shift);
          translate(controller,delta);
        }
        controllers.push({leg,world:adjust?states[ankle].world.clone():null});
      }else if(adjust){
        const aim=goal.clone().sub(shift);
        if(aim.distanceTo(states[ankle].point)>leg.length*1e-8)plantLeg(leg,aim,states,bones,fk,key);
      }
    }
    let aligned=false;
    if(controllers.length){
      if(moving)player.pose(frame);
      // MMD starts each IK pass from the keyed FK pose. A distant start
      // can leave a visible heel jump when the switch changes, even when
      // the ankle goal is exact. Seed the two joints from the solved pose,
      // undoing bone morphs via the pre-IK locals. Keep IK and its keys.
      const raw=player.pose(frame,false);
      for(const {leg,world} of controllers){
        const {hip,knee,ankle}=leg;
        for(const id of [hip,knee]){
          if(Math.abs(raw[id].local.dot(states[id].local))>=1-1e-14)continue;
          writeLocal(key(id),raw[id],states[id].local);
          aligned=true;
        }
        if(world)writeLocal(key(ankle),states[ankle],parent(ankle).clone().invert().multiply(world));
      }
      if(controllers.some(c=>c.world))feet.controllerFrames++;
      if(aligned)feet.alignedFrames++;
    }
    if(moving||aligned)feet.correctedFrames++;
  }
}

// Keep the baseline for diagnostics, but measure the result from the actual
// encoded, simplified VMD including IK switches, morphs and float32 rounding.
export function lockFeet(source,target,motion,selection,tracks,morphs,switches,limits,settings,warnings){
  const {usable:pairs,ikControllers}=selection;
  const {start,end,footLock,footStrength:strength,footBlend:blend,ikLimits}=settings;
  const feet={contacts:[],contactCount:0,rootBone:null,shiftLimit:0,maxRootShift:0,shiftedFrames:0,
    correctedFrames:0,controllerFrames:0,alignedFrames:0,peakBefore:0,peakAfter:0,maxError:0};
  if(footLock==='off'||(footLock==='auto'&&settings.rotationMode==='local'))return ()=>feet;
  let legs=mappedLegs(source,target,pairs,settings,warnings);
  if(!legs.length)return ()=>feet;
  if(footLock==='auto')detect(source,motion,legs,settings,ikControllers);
  legs=legs.filter(leg=>leg.contacts.length);
  if(!legs.length)return ()=>feet;
  feet.rootBone=movableRoot(target.bones,legs,pairs);
  if(feet.rootBone!==null)feet.shiftLimit=settings.maxRootShift??Math.min(...legs.map(leg=>leg.length))*.05;
  const extras=[feet.rootBone,...legs.flatMap(l=>[l.hip,l.knee,l.ankle,...l.controls])];
  const player=densePlayer(target,tracks,extras,morphs,switches,settings);
  sample(legs,start,end,player.pose,'before');
  for(const leg of legs){
    leg.schedule=contactSchedule(leg.before,leg.contacts,{blend,strength});
    if(footLock==='auto'){
      // Unequal shins bias the initial contact in the direction of the
      // bent knee. Use the source displacement from its own bind ankle
      // when close to the target landing, retaining the target's stance
      // width and sole height. Keep a distant or unusual rig's own anchor.
      const bind=target.bones[leg.ankle].position;
      const origin=source.bones[leg.from.ankle].position;
      for(const entry of leg.schedule)if(entry){
        const plant=leg.samples[leg.contacts[entry.contact].start-start];
        const point=plant.ankle.map((x,i)=>bind[i]+(x-origin[i])*settings.scale);
        if(Math.hypot(...point.map((x,i)=>x-entry.goal[i]))<=leg.length*.08)entry.goal=point;
      }
    }
    // Fade the boundary displacement, not the swing itself. Pulling an
    // already airborne ankle back to a fixed anchor can snap the knee
    // straight just as the toes leave the floor.
    for(const [i,entry] of leg.schedule.entries())if(entry){
      const c=leg.contacts[entry.contact];
      const edge=Math.min(c.end,Math.max(c.start,i+start))-start;
      if(edge!==i)for(let n=0;n<3;n++)
        entry.goal[n]+=leg.before[i].ankle[n]-leg.before[edge].ankle[n];
    }
  }
  correct(legs,target.bones,player,limits,switches,settings,feet);
  return (vmd,diagnostics)=>{
    const replay=parseMotion(vmd);
    sample(legs,start,end,animator(target,replay,{ikLimits}).updateSkeleton,'after');
    for(const leg of legs){
      const {side,ankle}=leg;
      for(const {start,end} of leg.contacts){
        const before=contactMetrics(leg.before,start,end),after=contactMetrics(leg.after,start,end);
        feet.contacts.push({side,ankle,start,end,before,after});
        feet.peakBefore=Math.max(feet.peakBefore,before.peakDrift);
        feet.peakAfter=Math.max(feet.peakAfter,after.peakDrift);
      }
      for(const [i,entry] of leg.schedule.entries())if(entry){
        const goal=new Vector3(...leg.before[i].ankle).lerp(new Vector3(...entry.goal),entry.weight);
        const error=goal.distanceTo(new Vector3(...leg.after[i].ankle));
        feet.maxError=Math.max(feet.maxError,error);
        if(error>leg.length*.001)warnings.add('部分落脚点受腿长、关节限位或重心移动上限影响，已保留可达姿势。请复核 feet.maxError 和防滑诊断。');
      }
    }
    feet.contacts.sort(compare);
    feet.contactCount=feet.contacts.length;
    if(feet.contactCount>512){
      feet.contacts.length=512;
      warnings.add('接触区间超过 512 段，所有区间均已处理，仅列出前 512 段。');
    }
    // The full curves belong to the offline report only, never the MCP
    // summary. Each curve starts at its own contact origin, like peakDrift.
    diagnostics.contacts=feet.contacts.map(c=>{
      const {before,after,controls}=legs.find(leg=>leg.side===c.side);
      const first=c.start-start;
      function drift(rows,i){
        const a=rows[first].ankle,b=rows[i].ankle;
        return Math.hypot(b[0]-a[0],b[2]-a[2]);
      }
      const trace=[];
      for(let i=first;i<=c.end-start;i++)trace.push([drift(before,i),drift(after,i),...before[i].ankle]);
      const row={...c,trace};
      if(controls.length)row.ikEnabled=trace.map((_,i)=>
        controls.some(id=>enabled(replay.switches,target.bones[id].name,c.start+i)));
      return row;
    });
    return feet;
  };
}
