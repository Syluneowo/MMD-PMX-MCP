import test from 'node:test';
import assert from 'node:assert/strict';
import {animator,parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {retargetFixture} from './retarget-fixture.mjs';
import {stepContacts,stepMotion} from './step-motion.mjs';

const eps=1e-5;
const sides=['Left','Right'];
function replay(){
  const pilot=parsePmx(retargetFixture().source,{deform:true,skeleton:true});
  const bytes=stepMotion();
  assert.ok(Buffer.isBuffer(bytes));
  const clip=parseMotion(bytes),play=animator(pilot,clip);
  assert.deepEqual([clip.name,clip.first,clip.last],['Pilot',0,120]);
  assert.equal(play.info.ignoredCount,0);
  // Copy the animated values because updateSkeleton reuses its states.
  return Array.from({length:121},(_,f)=>Object.fromEntries(
    play.updateSkeleton(f).map(({point,pivot,local,world},i)=>[pilot.bones[i].name,
      {point:point.clone(),pivot,local:local.clone(),world:world.clone()}])));
}

test('Pilot plants both ankle and toe, with seven alternating swings and no flight phase',()=>{
  const frames=replay(),swings=[];
  for(const [f,pose] of frames.entries()){
    const contacts=stepContacts.filter(c=>f>=c.start&&f<=c.end);
    assert.ok(contacts.length>=1,'no support at frame '+f);
    for(const side of sides){
      const plant=contacts.find(c=>c.side===side.toLowerCase());
      const lifted=p=>p[side+'Foot'].point.y>p[side+'Foot'].pivot.y+eps;
      if(f&&lifted(pose)&&!lifted(frames[f-1]))swings.push(side);
      for(const bone of [side+'Foot',side+'ToeBase']){
        const {point,pivot,world}=pose[bone],label=bone+' frame '+f;
        assert.ok(Math.hypot(world.x,world.y,world.z)<eps,label+' tilted');
        if(plant){
          assert.ok(Math.abs(point.y-pivot.y)<eps,label+' above or below floor');
          assert.ok(point.distanceTo(frames[plant.start][bone].point)<eps,label+' slipped');
        }else{
          assert.ok(point.y>pivot.y+eps,label+' failed to clear floor');
          assert.ok(point.z<frames[f-1][bone].point.z,label+' failed to advance');
        }
      }
    }
  }
  assert.deepEqual(swings,['Left','Right','Left','Right','Left','Right','Left']);
  for(const side of sides){
    const foot=side+'Foot';
    const contacts=stepContacts.filter(c=>c.side===side.toLowerCase());
    for(const [i,plant] of contacts.slice(1).entries()){
      const swing=frames.slice(contacts[i].end+1,plant.start);
      assert.ok(Math.max(...swing.map(p=>p[foot].point.y-p[foot].pivot.y))>.55);
    }
    assert.ok(Math.abs(frames.at(-1)[foot].point.z-frames[0][foot].point.z+18)<eps);
  }
});

test('Center carries the walk with a stationary root, hinge knees and twisting forearms',()=>{
  const frames=replay(),centers=frames.map(p=>p.Center.point);
  const span=values=>Math.max(...values)-Math.min(...values);
  assert.ok(Math.abs(centers.at(-1).z-centers[0].z+18)<eps);
  assert.ok(span(centers.map(p=>p.x))>.5&&span(centers.map(p=>p.y))>.35);
  for(const [f,pose] of frames.entries()){
    if(f)assert.ok(centers[f].z<=centers[f-1].z);
    assert.ok(pose.Root.point.distanceTo(pose.Root.pivot)<eps);
    assert.ok(Math.abs(pose.Root.world.w-1)<eps);
    const stance=pose.LeftFoot.point.z-pose.RightFoot.point.z;
    const arms=pose.LeftHand.point.z-pose.RightHand.point.z;
    if(Math.abs(stance)>2.5)assert.ok(stance*arms<0,'same-side arm and leg leading at frame '+f);
    for(const side of sides){
      const q=pose[side+'Leg'].local;
      assert.ok(q.x<0&&q.w>0&&Math.hypot(q.y,q.z)<eps,side+' knee frame '+f);
    }
  }
  for(const side of sides){
    const twists=frames.map(p=>{
      const {x,w}=p[side+'ForeArm'].local;
      return 2*Math.atan2(x,w);
    });
    assert.ok(span(twists)>.65,side+' forearm twist');
    assert.ok(span(frames.map(p=>p[side+'Hand'].point.z-p.Center.point.z))>2,side+' arm swing');
  }
});
