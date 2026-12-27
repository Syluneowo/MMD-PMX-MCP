// File-only round trip. The same exercise runs over stdio and the Codex RPC.
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {basename,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {animator,parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {advancedFixture,serialFixture} from './advanced-fixture.mjs';
import {stepContacts,stepMotion} from './step-motion.mjs';
import {rollMotion} from './roll-motion.mjs';
import {handoffMotion} from './handoff-motion.mjs';
import {connect} from './client.mjs';

function checkReport(html,folder,plan){
  assert.ok(!html.includes('@@PAYLOAD@@')&&!html.includes(basename(folder)));
  const json=html.match(/<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/);
  assert.ok(json);
  const data=JSON.parse(json[1]);
  assert.equal(data.source.name,'Pilot');
  assert.equal(data.target.name,'Atlas');
  assert.equal(data.diagnostics.limitedLinks,2);
  assert.equal(data.diagnostics.twists.length,4);
  assert.deepEqual(data.diagnostics.projected,plan.ik.projected);
  assert.deepEqual(data.diagnostics.twists.map(row=>row.weights),plan.twists.chains.map(row=>row.weights));
  assert.equal(data.frameNumbers.length,121);
  assert.deepEqual(data.diagnostics.contacts.map(({side,start,end})=>({side,start,end})),stepContacts);
  for(const [i,row] of data.diagnostics.contacts.entries()){
    assert.equal(row.trace.length,row.end-row.start+1);
    assert.equal(Math.max(...row.trace.map(v=>v[0])),row.before.peakDrift);
    assert.equal(Math.max(...row.trace.map(v=>v[1])),row.after.peakDrift);
    assert.ok(!('trace' in plan.feet.contacts[i]));
    for(const key of ['before','after']){
      const expected=plan.feet.contacts[i][key];
      assert.equal(row[key].peakDrift,expected.peakDrift);
      assert.equal(row[key].peakFrame,expected.peakFrame);
      assert.ok(data.frameNumbers.includes(expected.peakFrame));
    }
  }
}

function checkReplay(target,before,after,limited){
  const model=parsePmx(target,{deform:true,skeleton:true});
  const player=bytes=>animator(model,parseMotion(bytes));
  const a=player(before),b=player(after),c=player(limited);
  let leftBend=0,rightBend=0,limitedBend=0;
  for(const row of stepContacts){
    const id=row.side==='left'?13:21;
    const start=a.updateSkeleton(row.start)[id].point.clone();
    const anchor=b.updateSkeleton(row.start)[id].point.clone();
    let worst=0;
    for(let f=row.start;f<=row.end;f++){
      const old=a.updateSkeleton(f)[id].point,point=b.updateSkeleton(f)[id].point;
      worst=Math.max(worst,Math.hypot(old.x-start.x,old.z-start.z));
      assert.ok(point.distanceTo(anchor)<1e-5&&Math.abs(point.y-1.05)<1e-5);
    }
    assert.ok(worst>.15);
  }
  for(let frame=0;frame<=120;frame++){
    const pose=b.updateSkeleton(frame),custom=c.updateSkeleton(frame);
    const bend=q=>Math.abs(2*Math.atan2(q.x,q.w))*180/Math.PI;
    leftBend=Math.max(leftBend,bend(pose[12].local));
    rightBend=Math.max(rightBend,bend(custom[20].local));
    limitedBend=Math.max(limitedBend,bend(custom[12].local));
    assert.ok(pose[20].local.angleTo(custom[20].local)<1e-5);
    if(frame===120)assert.ok(Math.abs(pose[0].point.z+27)<1e-6);
  }
  assert.ok(leftBend>50&&rightBend>50&&Math.abs(limitedBend-45)<1e-4);
  return {leftBend,rightBend,limitedBend};
}

async function checkSleeves(call,file,sourcePath){
  const {source,target}=serialFixture(),motion=rollMotion();
  const path=file('Relay.pmx'),motionPath=file('Roll.vmd');
  assert.deepEqual(await readFile(sourcePath),source);
  await writeFile(path,target,{flag:'wx'});await writeFile(motionPath,motion,{flag:'wx'});
  const rig=await call('pmx_inspect_rig',{path,section:'twist'});
  assert.equal(rig.twistChains,4);
  const drivers=rig.items.flatMap(c=>c.helpers),followers=rig.items.flatMap(c=>c.follows);
  assert.deepEqual([drivers.length,followers.length],[8,8]);
  const model=parsePmx(target,{deform:true,skeleton:true});
  async function take(name,options,reportPath){
    const input={path,sourcePath,motionPath,strict:true,...options},outputPath=file(name);
    const plan=await call('pmx_retarget_motion',{...input,reportPath});
    const done=await call('pmx_retarget_motion',{...input,apply:true,planId:plan.planId,outputPath});
    assert.equal(plan.boneKeys,done.boneKeys);
    const clip=parseMotion(await readFile(outputPath)),play=animator(model,clip);
    assert.equal(play.info.ignoredCount,0);
    assert.equal(clip.name,'Relay');
    for(const {index} of followers)assert.ok(!clip.bones.has(model.bones[index].name));
    for(const {index} of drivers)assert.equal(clip.bones.has(model.bones[index].name),options.twistMode!=='off');
    return {seek:play.updateSkeleton,tracks:plan.boneTracks,keys:plan.boneKeys};
  }
  const full=await take('Relay.vmd',{},file('Roll.html'));
  const report=await readFile(file('Roll.html'),'utf8');
  const turns=JSON.parse(report.match(/<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/)[1]).diagnostics.twists;
  assert.deepEqual(turns.map(t=>[t.peakDegrees,t.peakFrame]),[[240,45],[-210,54],[240,51],[-210,60]]);
  assert.deepEqual(turns.slice(0,2).map(t=>t.angles[54]),[240,-210]);
  const rigid=await take('Rigid.vmd',{twistMode:'off'});
  const cut=await take('Excerpt.vmd',{start:48,end:68});
  let wristError=0,cutError=0;
  const angle=q=>2*Math.acos(Math.min(1,Math.abs(q.w)))*180/Math.PI;
  for(let frame=0;frame<=120;frame++){
    const pose=full.seek(frame),base=rigid.seek(frame);
    for(const i of [10,18]){
      wristError=Math.max(wristError,pose[i].world.angleTo(base[i].world));
      assert.ok(pose[i].point.distanceTo(base[i].point)<1e-5);
    }
    if(frame===54){
      for(const id of [23,33])assert.ok(Math.abs(angle(pose[id].local)-80)<1e-4);
      for(const id of [24,34])assert.ok(Math.abs(angle(pose[id].local)-70)<1e-4);
      for(const id of [27,37])assert.ok(Math.abs(angle(pose[id].local)-40)<1e-4);
    }
    if(frame>=48&&frame<=68){
      const part=cut.seek(frame);
      for(const [id,s] of pose.entries())cutError=Math.max(cutError,s.world.angleTo(part[id].world));
    }
  }
  assert.ok(wristError<1e-5&&cutError<1e-5);
  assert.deepEqual(await readFile(path),target);assert.deepEqual(await readFile(motionPath),motion);
  return {bones:rig.bones,chains:rig.twistChains,drivers:drivers.length,followers:followers.length,
    tracks:full.tracks,keys:full.keys,wristError,cutError};
}

export async function exerciseAdvanced(call){
  const local=fileURLToPath(new URL('../local/',import.meta.url));
  await mkdir(local,{recursive:true});
  const folder=await mkdtemp(join(local,'advanced-')),file=name=>join(folder,name);
  console.log('Advanced motion test folder',folder);
  const {source,target}=advancedFixture(),walk=stepMotion({rootTravel:true});
  const path=file('Atlas.pmx'),sourcePath=file('Pilot.pmx'),motionPath=file('Step.vmd');
  const files=[[sourcePath,source],[path,target],[motionPath,walk]];
  for(const [name,data] of files)await writeFile(name,data,{flag:'wx'});
  const rig=await call('pmx_inspect_rig',{path,section:'ik'});
  assert.deepEqual([rig.bones,rig.twistChains,rig.ikControllers,rig.limitedLinks,rig.legs],[33,4,2,2,2]);
  const match=await call('pmx_match_skeleton',{path,sourcePath});
  assert.equal(match.matched,23);
  const input={sourcePath,path,motionPath};
  async function exportClip(name,settings={},reportPath,request=input){
    const plan=await call('pmx_retarget_motion',{...request,...settings,reportPath});
    assert.equal(plan.applied,false);
    assert.match(plan.planId,/^[a-f0-9]{64}$/);
    if(reportPath&&request===input)checkReport(await readFile(reportPath,'utf8'),folder,plan);
    const outputPath=file(name);
    const done=await call('pmx_retarget_motion',{...request,...settings,apply:true,planId:plan.planId,outputPath});
    assert.ok(done.applied);
    for(const key of ['planId','boneKeys','boneTracks','feet','twists','ik'])assert.deepEqual(done[key],plan[key]);
    const check=await call('pmx_inspect_motion',{path:request.path,motionPath:outputPath,section:'bones',unmatchedOnly:true});
    assert.equal(check.total,0);
    assert.equal(check.motion.bones.matched,done.boneTracks);
    const bytes=await readFile(outputPath);
    assert.equal(bytes.length,done.bytes);
    return {bytes,plan};
  }
  const auto=await exportClip('Atlas.vmd',{},file('Compare.html'));
  const off=await exportClip('Uncorrected.vmd',{footLock:'off'});
  const custom=await exportClip('Limited.vmd',{
    twistChains:[{start:8,end:9,helpers:[{bone:23,weight:.65}]}],
    ikOverrides:[{model:'target',controller:31,link:12,min:[-45,0,0],max:[0,0,0]}]
  },file('Limited.html'));
  const {feet,frames,twists,ik,boneTracks,boneKeys,scale,matched}=auto.plan;
  assert.deepEqual([frames,scale,matched,feet.contactCount,twists.chains.length,ik.limitedLinks],[121,1.5,23,9,4,2]);
  assert.ok(feet.peakBefore>.3&&feet.peakAfter<1e-5&&feet.maxError<1e-5);
  assert.ok(custom.plan.ik.projectedKeys>0);
  assert.deepEqual(custom.plan.ik.projected.map(row=>row.bone),[12]);
  const clip=parseMotion(auto.bytes),model=parsePmx(target,{deform:true,skeleton:true});
  for(const {helpers} of twists.chains)for(const id of helpers){
    assert.ok(clip.bones.has(model.bones[id].name));
    assert.ok(!clip.bones.has(model.bones[id+4].name));
  }
  const knees=checkReplay(target,off.bytes,auto.bytes,custom.bytes);
  const serial=await checkSleeves(call,file,sourcePath);
  const handoff=await checkHandoff(file,exportClip);
  for(const [name,data] of files)assert.deepEqual(await readFile(name),data,basename(name));
  const summary={matched,frames,scale,boneTracks,boneKeys,twistChains:twists.chains.length,limitedLinks:ik.limitedLinks,
    contacts:feet.contactCount,peakBefore:feet.peakBefore,peakAfter:feet.peakAfter,
    projectedKeys:custom.plan.ik.projectedKeys,serial,handoff};
  const projected=custom.plan.ik.projected;
  await writeFile(file('results.json'),JSON.stringify({passed:true,...summary,feet,twists,knees,projected},null,2),{flag:'wx'});
  console.log('Advanced motion replay passed',JSON.stringify(summary));
  console.log('Open the offline comparison',file('Compare.html'));
  return summary;
}

async function checkHandoff(file,exportClip){
  const load=async name=>parsePmx(await readFile(file(name)),{deform:true,skeleton:true});
  const motion=handoffMotion(await load('Pilot.pmx'),await load('Relay.pmx'));
  const request={sourcePath:file('Relay.pmx'),path:file('Atlas.pmx'),motionPath:file('Switch.vmd'),strict:true};
  await writeFile(request.motionPath,motion,{flag:'wx'});
  const lock={footLock:'manual',footContacts:[{side:'left',start:18,end:38}],footBlend:0};
  const report=file('Handoff.html');
  const off=await exportClip('Slide.vmd',{ikMode:'transfer',footLock:'off'},undefined,request);
  const live=await exportClip('Handoff.vmd',{...lock,ikMode:'transfer'},report,request);
  const baked=await exportClip('Baked.vmd',{...lock,ikMode:'bake'},undefined,request);
  const reverse=await exportClip('Return.vmd',{...lock,ikMode:'bake'},undefined,{...request,path:file('Pilot.pmx')});
  const {feet,matched}=live.plan;
  assert.ok(feet.peakBefore>.26&&feet.peakAfter<1e-5&&baked.plan.feet.peakAfter<1e-5);
  assert.equal(feet.alignedFrames,12);
  const html=await readFile(report,'utf8');
  assert.ok(!html.includes(request.motionPath));
  const {diagnostics}=JSON.parse(html.match(/<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/)[1]);
  assert.deepEqual(diagnostics.contacts[0].ikEnabled,Array.from({length:21},(_,i)=>i<7||i>=14));
  const model=await load('Atlas.pmx');
  const anchor=animator(model,parseMotion(off.bytes)).updateSkeleton(18)[13].point;
  for(const take of [live,baked]){
    const output=parseMotion(take.bytes);
    assert.equal(output.switches.size,2);
    for(const keys of output.switches.values())assert.deepEqual(keys.map(k=>k.frame),[0,16,25,32,41,121]);
    assert.deepEqual(output.switches.get('左足ＩＫ').map(k=>k.enabled),
      [false,take===live,false,take===live,false,true]);
    for(const ik of [true,false]){
      const play=animator(model,output,{ik});
      for(let f=18;f<=38;f++)assert.ok(play.updateSkeleton(f)[13].point.distanceTo(anchor)<1e-5);
    }
  }
  // A source switch must not leave empty IK rows on an FK-only rig. MMD
  // needs the model-frame count itself to be zero in this case.
  const fk=parseMotion(reverse.bytes),pilot=await load('Pilot.pmx');
  assert.deepEqual([fk.name,reverse.plan.ikTracks,fk.switches.size],['Pilot',0,0]);
  assert.deepEqual(reverse.bytes.subarray(fk.morphEnd),Buffer.alloc(16));
  assert.ok(reverse.plan.feet.peakAfter<1e-5);
  const play=animator(pilot,fk),origin=play.updateSkeleton(18)[13].point.clone();
  for(let f=18;f<=38;f++)assert.ok(play.updateSkeleton(f)[13].point.distanceTo(origin)<1e-5);
  assert.deepEqual(await readFile(request.motionPath),motion);
  return {matched,aligned:feet.alignedFrames,peakBefore:feet.peakBefore,peakAfter:feet.peakAfter,
    bakedPeak:baked.plan.feet.peakAfter,reversePeak:reverse.plan.feet.peakAfter};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const {call,client}=await connect();
  try{await exerciseAdvanced(call);}
  finally{await client.close();}
}
