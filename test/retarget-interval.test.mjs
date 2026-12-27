import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePmx} from '../pmx-reader.mjs';
import {animator,parseMotion} from '../motion.mjs';
import {retargetMotion} from '../retarget.mjs';
import {garment} from './garment.mjs';

function scene(){
  const {pmx,vmd}=garment();
  const read=()=>parsePmx(Buffer.from(pmx),{deform:true,skeleton:true});
  return {source:read(),target:read(),motion:parseMotion(vmd)};
}

function checkClip({source,target,motion},options){
  const {start,end=48,scale=1}=options;
  const frames=Array.from({length:end-start+1},(_,i)=>start+i);
  const original=animator(source,parseMotion(Buffer.from(motion.raw)));
  const {result,vmd}=retargetMotion(source,target,motion,{...options,rotationMode:'local',simplify:false});
  assert.deepEqual([result.start,result.end,result.frames,result.scale],[start,end,frames.length,scale]);
  assert.deepEqual([result.boneTracks,result.boneKeys],[2,2*frames.length]);
  const clip=parseMotion(vmd),replay=animator(target,clip);
  assert.deepEqual([clip.first,clip.last],[start,end]);
  assert.deepEqual([...clip.bones.keys()].sort(),['Form','Rail']);
  for(const [name,keys] of clip.bones)
    assert.deepEqual(keys.map(key=>key.frame),frames,name);

  for(const frame of frames){
    const before=original.updateSkeleton(frame),after=replay.updateSkeleton(frame);
    for(const [id,{name}] of source.bones.entries()){
      const expected=before[id].translation.clone().multiplyScalar(scale);
      const key=clip.bones.get(name)[frame-start];
      assert.ok(key.position.distanceTo(expected)<1e-6,`${name} key at ${frame}`);
      const point=expected.add(before[id].pivot);
      assert.ok(after[id].point.distanceTo(point)<1e-6,`${name} replay at ${frame}`);
      assert.ok(after[id].world.angleTo(before[id].world)<1e-6,`${name} rotation at ${frame}`);
    }
  }
}

test('retarget keeps absolute frames, curved clip boundaries and the interior key at 24',()=>{
  const sample=scene();
  // Make the incoming Rail X curve nonlinear. At frame 12 it reaches 1/8 of its travel.
  const curve=sample.motion.bones.get('Rail')[1].curve;
  for(const [i,value] of [0,0,127,0].entries())curve[4*i]=value;
  checkClip(sample,{start:12,end:35});
});

test('retarget scales both translations around their bind positions on a single interpolated frame',()=>{
  checkClip(scene(),{start:17,end:17,scale:1.75});
});

test('retarget with only a start retains the original last key at frame 48',()=>{
  checkClip(scene(),{start:31});
});

test('retarget rejects a reversed inclusive interval',()=>{
  const {source,target,motion}=scene();
  assert.throws(()=>retargetMotion(source,target,motion,{start:25,end:24,rotationMode:'local'}),/帧|区间|start|end/);
});
