import test from 'node:test';
import assert from 'node:assert/strict';
import {animator,parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {retargetMotion} from '../retarget.mjs';
import {makeVmd} from '../vmd.mjs';
import {retargetFixture} from './retarget-fixture.mjs';

const {source,target}=retargetFixture();
const parse=bytes=>parsePmx(bytes,{deform:true,skeleton:true});
const center=(frame,y,x=0)=>({frame,name:'Center',position:[x,y,0],quaternion:[0,0,0,1]});
const yaw=(name,frame,radians)=>({name,frame,position:[0,0,0],quaternion:[0,Math.sin(radians/2),0,Math.cos(radians/2)]});

// These motions have no slide to fix. Check both the detected intervals
// and the actual output against a run with foot locking disabled.
function check(bones,expected,destination=source){
  const bytes=makeVmd({modelName:'Pilot',bones,morphs:[],camera:[]});
  const run=footLock=>retargetMotion(parse(source),parse(destination),parseMotion(bytes),{footLock});
  const {result:{feet},vmd}=run('auto');
  assert.deepEqual(feet.contacts.map(({side,start,end})=>[side,start,end]),expected);
  assert.equal(feet.correctedFrames,0);
  assert.deepEqual(vmd,run('off').vmd);
  const model=parse(destination),clip=parseMotion(vmd),player=animator(model,clip);
  function point(name,frame){
    const id=model.bones.findIndex(b=>b.englishName===name);
    return player.updateSkeleton(frame)[id].point.clone();
  }
  return {clip,point};
}

test('a stationary airborne clip does not establish a new floor',()=>{
  check([center(0,1.2),center(12,1.2)],[]);
});

test('a vertical jump keeps both plants and the airborne pause at the apex',()=>{
  const {point}=check([center(0,0),center(4,0),center(6,1.2),center(10,1.2),center(12,0),center(16,0)],
    [['left',0,4],['right',0,4],['left',12,16],['right',12,16]]);
  for(const name of ['LeftFoot','RightFoot']){
    const land=point(name,12);
    assert.ok(point(name,4).distanceTo(land)<1e-6);
    assert.ok(Math.abs(point(name,8).y-land.y-1.2)<1e-5);
  }
});

test('a deliberate slow glide exceeds the source footprint despite low per-frame speed',()=>{
  // Pilot has six-unit legs. Each step is .012 < .015 * 6, but .24 > 2 * .015 * 6.
  const {point}=check([center(0,0),center(20,0,.24)],[],target);
  for(const name of ['LeftFoot','RightFoot'])
    assert.ok(Math.abs(point(name,20).x-point(name,0).x-.36)<1e-5); // Scout scales by 1.5.
});

test('an arm swing on an otherwise still rig adds no leg or pelvis keys',()=>{
  const {clip}=check([yaw('LeftArm',0,-.6),yaw('LeftArm',12,.6)],[['left',0,12],['right',0,12]]);
  assert.deepEqual([...clip.bones.keys()],['LeftArm']);
});

test('a turning foot with a fixed ankle and fast toe movement leaves only the other foot planted',()=>{
  const {point}=check([yaw('LeftFoot',0,-1.2),yaw('LeftFoot',8,1.2)],[['right',0,8]]);
  assert.ok(point('LeftFoot',0).distanceTo(point('LeftFoot',8))<1e-6);
  assert.ok(point('LeftToeBase',0).distanceTo(point('LeftToeBase',8))>1.4);
});
