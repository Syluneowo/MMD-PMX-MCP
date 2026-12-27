import test from 'node:test';
import assert from 'node:assert/strict';
import {animator,parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {retargetMotion} from '../retarget.mjs';
import {writeRetargetVmd} from '../retarget-vmd.mjs';
import {advancedFixture} from './advanced-fixture.mjs';

const {target}=advancedFixture();
const atlas=()=>parsePmx(target,{deform:true,skeleton:true});
const both={footLock:'manual',footContacts:['left','right'].map(side=>({side,start:0,end:10}))};
const key=(name,frame,y,z=0)=>({name,frame,position:[0,y,z],quaternion:[0,0,0,1]});
const left='左足ＩＫ',right='右足ＩＫ',eps=1e-5;

function transfers(model,bones,switches){
  const input=writeRetargetVmd(null,{modelName:'Atlas',bones,switches});
  return options=>{
    const {vmd,result}=retargetMotion(model,model,parseMotion(input),{ikMode:'transfer',footBlend:0,...options});
    const out=parseMotion(vmd);
    return {vmd,feet:result.feet,switches:out.switches,pose:animator(model,out).updateSkeleton,
      raw:animator(model,out,{ik:false}).updateSkeleton};
  };
}

for(const auto of [false,true]){
  test((auto?'auto':'manual')+' double support preserves the stationary leg and its distant IK goal',()=>{
    // The right leg is already straight and planted. Its goal stays one
    // unit below the ankle even while IK temporarily releases the knee.
    const switches=new Map([[right,[{frame:4,enabled:false},{frame:7,enabled:true}]]]);
    const model=atlas();
    model.bones[12].bits|=4;
    const run=transfers(model,[key(left,0,.2),key(left,10,.2,auto ? .18 : 1),
      key(right,0,-1),key('左ひざ',0,-.03)],switches);
    const opts=auto?{footLock:'auto'}:both,off=run({footLock:'off'});
    assert.ok(run({...opts,footStrength:0}).vmd.equals(off.vmd));
    const anchor=off.pose(0)[13].point.clone();
    assert.ok(off.pose(10)[13].point.distanceTo(anchor)>.15);
    for(const footStrength of [.5,1]){
      const locked=run({...opts,footStrength});
      assert.equal(locked.feet.contactCount,2);
      assert.equal(locked.feet.shiftedFrames,0);
      for(let f=0;f<=10;f++){
        const a=off.pose(f),b=locked.pose(f),raw=locked.raw(f);
        const enabled=locked.switches.get(right).findLast(k=>k.frame<=f)?.enabled??true;
        assert.equal(enabled,f<4||f>=7,'right switch at '+f);
        const expected=a[13].point.clone().lerp(anchor,footStrength);
        assert.ok(b[13].point.distanceTo(expected)<eps,'left plant at '+f);
        assert.ok(raw[13].point.distanceTo(b[13].point)<eps,'left FK at '+f);
        assert.ok(Math.abs(raw[12].translation.y+.03)<eps,'knee translation at '+f);
        for(const id of [32,19,20,21,22])
          assert.ok(a[id].point.distanceTo(b[id].point)<eps,model.bones[id].name+' moved at '+f);
      }
    }
  });
}

test('an FK correction still aligns the opposite IK leg without moving its controller',()=>{
  const model=atlas();
  model.bones[11].bits|=4;
  const switches=new Map([[left,[{frame:0,enabled:false}]]]);
  const run=transfers(model,[key('左足',0,0),key('左足',10,-.4,1),key(right,0,.5)],switches);
  const off=run({footLock:'off'}),locked=run(both);
  assert.equal(locked.feet.shiftedFrames,0);
  assert.equal(locked.feet.controllerFrames,0);
  assert.equal(locked.feet.alignedFrames,11);
  const anchor=off.pose(0)[13].point.clone();
  for(let f=0;f<=10;f++){
    const a=off.pose(f),b=locked.raw(f);
    assert.ok(b[13].point.distanceTo(anchor)<eps,'left FK at '+f);
    for(const id of [20,21,32])assert.ok(a[id].point.distanceTo(b[id].point)<eps,'right pose at '+f);
  }
});

test('a shared pelvis correction still compensates a stationary goal parented to Center',()=>{
  const model=atlas();
  model.bones[32].parent=1;
  // The rising center pulls the left ankle above its goal. The right
  // control already cancels that rise and needs to follow the correction.
  const run=transfers(model,[key('センター',0,0),key('センター',10,.3),
    key(left,0,0),key(right,0,.6),key(right,10,.3)]);
  const off=run({footLock:'off'}),locked=run(both);
  const start=off.pose(0),anchors=[13,21,32].map(id=>start[id].point.clone());
  assert.ok(off.pose(10)[13].point.distanceTo(anchors[0])>.29);
  assert.ok(locked.feet.maxRootShift>.29);
  for(let f=0;f<=10;f++){
    const a=off.pose(f),b=locked.pose(f);
    assert.ok(a[32].point.distanceTo(anchors[2])<eps);
    for(const [i,id] of [13,21,32].entries())
      assert.ok(b[id].point.distanceTo(anchors[i])<eps,model.bones[id].name+' drift at '+f);
  }
});
