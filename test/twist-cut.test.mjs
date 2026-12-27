import test from 'node:test';
import assert from 'node:assert/strict';
import {animator,parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {retargetMotion} from '../retarget.mjs';
import {makeVmd} from '../vmd.mjs';
import {advancedFixture} from './advanced-fixture.mjs';
import {rollMotion} from './roll-motion.mjs';

const parse=bytes=>parsePmx(bytes,{deform:true,skeleton:true});
const rig=advancedFixture(),source=parse(rig.source),target=parse(rig.target);
const input=parseMotion(rollMotion());

test('continuous signed turn traces stay in diagnostics and peaks use absolute VMD frame numbers',()=>{
  const {result,diagnostics}=retargetMotion(source,target,input,{start:48,end:68});
  const [upper,forearm]=result.twists.chains;
  assert.deepEqual([upper.peakDegrees,upper.peakFrame],[240,48]);
  assert.deepEqual([forearm.peakDegrees,forearm.peakFrame],[-210,54]);
  assert.ok(result.twists.chains.every(chain=>!Object.hasOwn(chain,'angles')));
  assert.ok(diagnostics.twists.every(row=>row.angles.length===21));
  assert.equal(diagnostics.twists[0].angles[6],240);
  assert.equal(diagnostics.twists[1].angles[6],-210);
});

test('cutting a turn beyond 180 degrees preserves the whole sleeve, not just the wrist',()=>{
  const full=animator(target,parseMotion(retargetMotion(source,target,input).vmd));
  for(const [start,end] of [[48,65],[54,54],[78,119]]){
    const {vmd,result}=retargetMotion(source,target,input,{start,end});
    const clip=parseMotion(vmd),part=animator(target,clip);
    assert.equal(result.twists.warmupFrames,start);
    for(const keys of clip.bones.values())assert.deepEqual([keys[0].frame,keys.at(-1).frame],[start,end]);
    for(let f=start;f<=end;f++){
      const a=full.updateSkeleton(f),b=part.updateSkeleton(f);
      for(const i of [8,9,10,16,17,18,23,24,25,26,27,28,29,30])
        assert.ok(a[i].world.angleTo(b[i].world)<1e-5,'bone '+i+' at '+f);
    }
  }
});

test('sparse long holds recover winding from key poses and never export warmup keys',()=>{
  const bones=[0,15,30,45,60].map((frame,i)=>{
    const key=input.bones.get('LeftArm')[frame];
    return {name:'LeftArm',frame:i*100000,position:[0,0,0],quaternion:key.rotation.toArray()};
  });
  const motion=parseMotion(makeVmd({modelName:'Pilot',bones,morphs:[],camera:[]}));
  const {vmd,result}=retargetMotion(source,target,motion,{start:350000,end:350000});
  const clip=parseMotion(vmd);
  assert.equal(result.twists.warmupFrames,4);
  assert.equal(clip.bones.get('左腕捩').length,1);
  const pose=animator(target,clip).updateSkeleton(350000);
  const expected=animator(target,parseMotion(retargetMotion(source,target,input).vmd)).updateSkeleton(54);
  for(const i of [8,23,27])assert.ok(pose[i].world.angleTo(expected[i].world)<1e-5);
});
