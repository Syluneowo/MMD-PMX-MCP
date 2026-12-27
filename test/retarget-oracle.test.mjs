import test from 'node:test';
import assert from 'node:assert/strict';
import {animator,parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {retargetMotion} from '../retarget.mjs';
import {retargetFixture,compactTarget} from './retarget-fixture.mjs';

const parse=bytes=>parsePmx(bytes,{deform:true,skeleton:true});
const direction=(states,a,b)=>states[b].point.clone().sub(states[a].point);
const displacement=state=>state.point.clone().sub(state.pivot);

test('a 21-bone rig with no English aliases reproduces the 23-bone rig on every skinned vertex',()=>{
  const {source,target,motion}=retargetFixture(),pilot=parse(source),input=parseMotion(motion);
  const scout=parse(target),rover=parse(compactTarget());
  const full=retargetMotion(pilot,scout,input);
  const compact=retargetMotion(pilot,rover,input,{strict:true});
  assert.deepEqual(compact.result.methods,{role:21});
  assert.deepEqual(compact.result.combinedControls,[{source:1,target:0}]);
  assert.equal(compact.result.droppedBones,0);
  const a=animator(scout,parseMotion(full.vmd)),b=animator(rover,parseMotion(compact.vmd));
  for(let frame=0;frame<=60;frame++){
    const x=a.pose(frame),y=b.pose(frame);
    assert.equal(x.length,y.length);
    let worst=0;
    for(let i=0;i<x.length;i++)worst=Math.max(worst,Math.abs(x[i]-y[i]));
    assert.ok(worst<1e-5,'frame '+frame+' maximum coordinate error '+worst);
  }
});

test('Pilot to Scout VMD replays both arm chains and scales center travel on every frame',()=>{
  const {source,target,motion}=retargetFixture();
  const original=[source,target,motion].map(bytes=>Buffer.from(bytes));
  const {vmd}=retargetMotion(parse(source),parse(target),parseMotion(motion));
  assert.deepEqual([source,target,motion],original);
  assert.ok(Buffer.isBuffer(vmd));

  // Read both performances from bytes so in-memory corrections cannot affect the reference.
  const pilot=parse(source),scout=parse(target),input=parseMotion(motion),output=parseMotion(vmd);
  assert.equal(output.name,scout.name);
  assert.deepEqual([input.first,input.last],[0,60]);
  assert.equal(output.first,input.first);
  assert.equal(output.last,input.last);
  assert.ok(output.bones.has('センター'));
  const src=animator(pilot,input),dst=animator(scout,output);
  assert.equal(dst.info.ignoredCount,0);

  // The two fixture skeletons have the same joint order, independent of the inferred pairs.
  const index=name=>{
    const id=scout.bones.findIndex(b=>b.name===name);
    assert.notEqual(id,-1,name);
    return id;
  };
  const center=index('センター');
  assert.equal(pilot.bones[center].name,'Center');
  const segments=['左','右'].flatMap(side=>{
    const shoulder=index(side+'肩'),arm=index(side+'腕'),elbow=index(side+'ひじ'),wrist=index(side+'手首');
    return [[shoulder,arm],[arm,elbow],[elbow,wrist]];
  });
  for(let frame=input.first;frame<=input.last;frame++){
    const a=src.updateSkeleton(frame),b=dst.updateSkeleton(frame);
    for(const [start,end] of segments){
      const angle=direction(a,start,end).angleTo(direction(b,start,end));
      assert.ok(angle<1e-5,`frame ${frame} ${scout.bones[start].name} error ${angle} rad`);
    }
    const expected=displacement(a[center]).multiplyScalar(1.5);
    const error=expected.distanceTo(displacement(b[center]));
    assert.ok(error<1e-5,`frame ${frame} center error ${error}`);
    assert.ok(dst.pose(frame).every(Number.isFinite),`frame ${frame} non-finite vertex`);
  }
});
