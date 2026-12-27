import test from 'node:test';
import assert from 'node:assert/strict';
import {animator,parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {retargetMotion} from '../retarget.mjs';
import {retargetReport} from '../retarget-report.mjs';
import {writeRetargetVmd} from '../retarget-vmd.mjs';
import {advancedFixture} from './advanced-fixture.mjs';
import {stepContacts,stepMotion} from './step-motion.mjs';

const parse=bytes=>parsePmx(bytes,{deform:true,skeleton:true});
const last=120;

function replay(model,clip){
  const play=animator(model,clip);
  assert.equal(play.info.ignoredCount,0);
  function id(name){
    const index=model.bones.findIndex(b=>b.englishName===name);
    assert.notEqual(index,-1,name);
    return index;
  }
  const center=id('Center'),left=id('LeftFoot'),right=id('RightFoot');
  // Snapshot the actual joints. Atlas also has two separate IK goals.
  return Array.from({length:last+1},(_,frame)=>{
    const states=play.updateSkeleton(frame);
    if(model.name==='Atlas')for(const ankle of [left,right]){
      const knee=model.bones[ankle].parent,hip=model.bones[knee].parent;
      const label=model.bones[ankle].name+' at '+frame;
      assert.ok(Math.abs(states[hip].point.distanceTo(states[knee].point)-3.45)<1e-5,'thigh '+label);
      assert.ok(Math.abs(states[knee].point.distanceTo(states[ankle].point)-5.55)<1e-5,'shin '+label);
    }
    return {z:states[center].point.z,left:states[left].point.clone(),right:states[right].point.clone()};
  });
}

function plant(frames,{side,start,end}){
  const points=frames.slice(start,end+1).map(f=>f[side]),first=points[0];
  const drift=Math.max(...points.map(p=>Math.hypot(p.x-first.x,p.z-first.z)));
  const heights=points.map(p=>p.y),low=Math.min(...heights),high=Math.max(...heights);
  return {drift,height:high-low,low,high};
}

function checkWalk(pilot,off,locked){
  // Allow small pelvis corrections while preserving all 27 units of forward motion.
  for(const [frame,{z}] of locked.entries())
    assert.ok(Math.abs(z-1.5*pilot[frame].z)<.2,'center at frame '+frame);
  for(const side of ['left','right']){
    const contacts=stepContacts.filter(c=>c.side===side);
    for(let i=1;i<contacts.length;i++){
      const {end}=contacts[i-1],{start}=contacts[i],mid=(end+start)/2;
      const a=locked[end][side],b=locked[start][side],swing=locked[mid][side];
      const stride=1.5*(pilot[end][side].z-pilot[start][side].z);
      const label=side+' swing '+end+' to '+start;
      assert.ok(Math.abs(a.z-b.z-stride)<.5,label+' stride');
      assert.ok(a.z-swing.z>.2*stride&&swing.z-b.z>.2*stride,label+' progress');
      assert.ok(swing.y>Math.max(a.y,b.y)+.5,label+' clearance');
      assert.ok(swing.distanceTo(off[mid][side])<.2,label+' changed at apex');
    }
  }
}

function checkReport(contacts,off,locked,tolerance){
  assert.equal(contacts.length,stepContacts.length);
  for(const {side,start,end} of stepContacts){
    const label=side+' plant '+start+' to '+end;
    const match=contacts.find(c=>c.side===side&&Math.abs(c.start-start)<=tolerance&&Math.abs(c.end-end)<=tolerance);
    assert.ok(match,'missing '+label);
    // Recompute on the reported bounds in case auto picked a neighbouring frame.
    assert.ok(Math.abs(match.before.peakDrift-plant(off,match).drift)<1e-4,label+' before report');
    assert.ok(Math.abs(match.after.peakDrift-plant(locked,match).drift)<1e-4,label+' after report');
  }
}

test('Pilot walk on Atlas keeps the nine plants and seven swings after VMD export',async t=>{
  const {source,target}=advancedFixture(),motion=stepMotion();
  const pilot=replay(parse(source),parseMotion(motion));
  function transfer(options){
    const {vmd,result}=retargetMotion(parse(source),parse(target),parseMotion(motion),options);
    const output=parseMotion(vmd);
    assert.equal(output.name,'Atlas');
    // Replay with IK enabled so missing switches would pull Atlas back to its bind pose.
    for(const name of ['左足ＩＫ','右足ＩＫ'])
      assert.deepEqual(output.switches.get(name),[{frame:0,enabled:false},{frame:last+1,enabled:true}]);
    return {frames:replay(parse(target),output),result};
  }
  const {frames:off}=transfer({footLock:'off'});
  await t.test('equal Pilot links stay planted but the 3.45 / 5.55 Atlas links slide with locking off',()=>{
    assert.equal(stepContacts.length,9);
    checkWalk(pilot,off,off);
    for(const contact of stepContacts){
      const input=plant(pilot,contact),before=plant(off,contact);
      assert.ok(input.drift<1e-5&&input.height<1e-5);
      assert.ok(before.drift>.15,'missing drift at '+contact.side+' '+contact.start);
      if(contact.start>0&&contact.end<last)assert.ok(before.height>.29);
    }
  });
  for(const options of [{footLock:'auto'},{footLock:'manual',footContacts:stepContacts}]){
    await t.test(options.footLock,()=>{
      const {frames:locked,result}=transfer(options);
      // Always judge every known plant, including endpoints and double support.
      for(const contact of stepContacts){
        const before=plant(off,contact),after=plant(locked,contact);
        const label=contact.side+' plant '+contact.start+' to '+contact.end;
        assert.ok(after.drift<before.drift*.2,label+' drift '+before.drift+' -> '+after.drift);
        assert.ok(after.height<Math.max(.01,before.height*.4),label+' height '+before.height+' -> '+after.height);
        // Atlas's ankle centre is 1.05 units above the sole in the bind pose.
        assert.ok(after.low>1.05-.16&&after.high<1.05+.16,label+' levels '+after.low+' to '+after.high);
      }
      checkWalk(pilot,off,locked);
      assert.equal(result.footLock,options.footLock);
      checkReport(result.feet.contacts,off,locked,options.footLock==='auto'?1:0);
    });
  }
});

test('a 1800-frame excerpt keeps merged plants, absolute peak frames and full travel',async()=>{
  const fixture=advancedFixture(),source=parse(fixture.source),target=parse(fixture.target);
  const walk=parseMotion(stepMotion({rootTravel:true})),bones=[];
  // The walking cycle ends with both feet planted, just as the next one
  // begins. Drop the repeated last frame and accumulate only root travel.
  for(let run=0;run<16;run++)for(const [name,keys] of walk.bones)for(const key of keys){
    if(key.frame===last)continue;
    const position=key.position.toArray();
    if(name==='Root')position[2]-=18*run;
    bones.push({name,frame:run*last+key.frame,position,quaternion:key.rotation.toArray()});
  }
  const motion=parseMotion(writeRetargetVmd(null,{modelName:'Pilot',bones,morphs:[],switches:new Map()}));
  const start=last,end=16*last-1;
  assert.throws(()=>retargetMotion(source,target,motion,{start:start-1,end}),/1800/);
  const {result,vmd,match,diagnostics}=retargetMotion(source,target,motion,{start,end});
  assert.equal(result.frames,1800);
  assert.equal(result.feet.contactCount,15*9-14*2);
  assert.ok(result.feet.peakBefore>.3&&result.feet.peakAfter<1e-5&&result.feet.maxError<1e-5);
  const clip=parseMotion(vmd),replay=animator(target,clip);
  assert.equal(replay.info.ignoredCount,0);
  for(const frame of [start,end]){
    const z=replay.updateSkeleton(frame)[0].point.z;
    assert.ok(Math.abs(z-(frame===start?-27:-432))<1e-5);
  }
  const html=await retargetReport(source,target,motion,clip,{pairs:match.pairs,start,end,scale:result.scale,diagnostics});
  const data=JSON.parse(html.match(/<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/)[1]);
  const {frameNumbers}=data;
  assert.equal(frameNumbers[0],start);
  assert.equal(frameNumbers.at(-1),end);
  assert.ok(frameNumbers.length<=600);
  for(const c of data.diagnostics.contacts){
    assert.equal(c.trace.length,c.end-c.start+1);
    assert.ok(frameNumbers.includes(c.before.peakFrame)&&frameNumbers.includes(c.after.peakFrame));
  }
});
