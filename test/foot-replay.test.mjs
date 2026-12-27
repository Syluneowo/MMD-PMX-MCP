import test from 'node:test';
import assert from 'node:assert/strict';
import {animator,parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {retargetMotion} from '../retarget.mjs';
import {retargetFixture} from './retarget-fixture.mjs';

const parse=bytes=>parsePmx(bytes,{deform:true,skeleton:true});
const sides=['Left','Right'];
const horizontal=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);

function unevenScout(bytes){
  const scout=parse(bytes);
  for(const side of sides){
    const bone=name=>scout.bones.find(b=>b.englishName===side+name);
    const hip=bone('UpLeg'),knee=bone('Leg'),ankle=bone('Foot');
    // Keep the 9-unit reach and both ends fixed. Moving only the knee
    // makes Pilot's equal-link rotations slide on the new proportions.
    knee.position[1]=hip.position[1]-3.45;
    hip.tailOffset[1]=-3.45;
    knee.tailOffset[1]=ankle.position[1]-knee.position[1];
  }
  return scout;
}

function replay(options){
  const {source,target,motion}=retargetFixture(),pilot=parse(source),scout=unevenScout(target);
  function output(settings){
    const {vmd}=retargetMotion(parse(source),unevenScout(target),parseMotion(motion),settings);
    const clip=parseMotion(vmd);
    assert.deepEqual([clip.first,clip.last],[0,60]);
    return animator(scout,clip);
  }
  const src=animator(pilot,parseMotion(motion)),off=output({footLock:'off'}),locked=output(options);
  const legs=sides.map(side=>{
    // Both fixtures use the same bone order. Look up the joints independently of retargeting.
    const [hip,knee,ankle,toe]=['UpLeg','Leg','Foot','ToeBase'].map(name=>{
      const id=pilot.bones.findIndex(b=>b.name===side+name);
      assert.equal(scout.bones[id].englishName,side+name);
      return id;
    });
    const markers=[ankle,toe].map(id=>({id,before:0,after:0}));
    return {side,hip,knee,ankle,toe,markers};
  });
  const manual=options.footLock==='manual',start=manual?18:0,end=manual?40:60;
  for(let frame=0;frame<=60;frame++){
    const a=src.updateSkeleton(frame),b=off.updateSkeleton(frame),c=locked.updateSkeleton(frame);
    const moving=new Set(),turning=new Set();
    for(const {side,hip,knee,ankle,toe,markers} of legs){
      const label=side+' frame '+frame;
      assert.ok(Math.abs(c[hip].point.distanceTo(c[knee].point)-3.45)<1e-5,'thigh '+label);
      assert.ok(Math.abs(c[knee].point.distanceTo(c[ankle].point)-5.55)<1e-5,'shin '+label);
      for(const {id} of markers)
        assert.ok(a[id].point.distanceTo(a[id].pivot)<1e-5,'Pilot '+pilot.bones[id].name+' '+label);
      if(frame<start||frame>end||(manual&&side==='Right'))continue;
      moving.add(knee).add(ankle).add(toe);
      turning.add(hip).add(knee);
      for(const marker of markers){
        const {id}=marker;
        // Skeleton states are reused on seek, so snapshot the contact origin.
        if(frame===start)marker.origin=b[id].point.clone();
        marker.before=Math.max(marker.before,horizontal(b[id].point,marker.origin));
        marker.after=Math.max(marker.after,horizontal(c[id].point,marker.origin));
      }
    }
    // Even in a contact, the hip position and world orientation of the foot stay intact.
    for(const [id,{name}] of scout.bones.entries()){
      const label=name+' frame '+frame;
      if(!moving.has(id))assert.ok(c[id].point.distanceTo(b[id].point)<1e-5,'position '+label);
      if(!turning.has(id))assert.ok(c[id].world.angleTo(b[id].world)<1e-5,'rotation '+label);
    }
  }
  for(const {side,markers} of legs){
    if(manual&&side==='Right')continue;
    for(const {id,before,after} of markers){
      const label=scout.bones[id].name+' drift '+before+' -> '+after;
      assert.ok(before>(manual ? .2 : .8),label);
      assert.ok(after<before*.02,label);
    }
  }
}

test('auto foot lock plants both ankles and toes when the target has longer shins',()=>{
  replay({footLock:'auto'});
});

test('manual lock without blending changes only the left leg on inclusive frames 18 through 40',()=>{
  replay({footLock:'manual',footContacts:[{side:'left',start:18,end:40}],footBlend:0});
});
