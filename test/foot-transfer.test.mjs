import test from 'node:test';
import assert from 'node:assert/strict';
import {animator,parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {retargetMotion} from '../retarget.mjs';
import {writeRetargetVmd} from '../retarget-vmd.mjs';
import {advancedFixture} from './advanced-fixture.mjs';

const {target:bytes}=advancedFixture();
const atlas=()=>parsePmx(bytes,{deform:true,skeleton:true});
const main='左足ＩＫ',spare='左サブIK';
const key=(name,frame,position=[0,0,0],quaternion=[0,0,0,1])=>({name,frame,position,quaternion});
const manual={footLock:'manual',footBlend:0,footContacts:[{side:'left',start:0,end:10}]};

test('a stationary live IK goal still prepares the corresponding FK pose without moving the controller',()=>{
  const model=atlas(),bones=[key(main,0,[0,.6,.1]),key(main,10,[0,.6,.1])];
  const clip=parseMotion(writeRetargetVmd(null,{modelName:'Atlas',bones}));
  const {vmd,result}=retargetMotion(atlas(),model,clip,{ikMode:'transfer',...manual});
  assert.equal(result.feet.alignedFrames,11);
  assert.equal(result.feet.controllerFrames,0);
  assert.equal(result.feet.shiftedFrames,0);
  const output=parseMotion(vmd),raw=animator(model,output,{ik:false}),reference=animator(model,clip);
  for(let f=0;f<=10;f++){
    const a=reference.updateSkeleton(f),b=raw.updateSkeleton(f);
    for(const id of [11,12,13,31]){
      assert.ok(a[id].point.distanceTo(b[id].point)<1e-5);
      assert.ok(a[id].world.angleTo(b[id].world)<1e-5);
    }
  }
});

function replay(target,bones,disableAt,options){
  const switches=new Map([[main,[{frame:disableAt,enabled:false}]]]);
  const input=parseMotion(writeRetargetVmd(null,{modelName:'Atlas',bones,switches}));
  const {vmd}=retargetMotion(atlas(),target,input,{ikMode:'transfer',...options});
  const output=parseMotion(vmd),play=animator(target,output);
  return Array.from({length:11},(_,frame)=>{
    const states=play.updateSkeleton(frame);
    const enabled=name=>output.switches.get(name)?.findLast(k=>k.frame<=frame)?.enabled??true;
    return {ankle:states[13].point.clone(),knee:states[12].point.clone(),world:states[13].world.clone(),
      main:enabled(main),spare:enabled(spare)};
  });
}

function planted(frames,origin){
  for(const [i,{ankle}] of frames.entries()){
    const error=ankle.distanceTo(origin);
    assert.ok(error<1e-4,'ankle moved '+error+' at frame '+i);
  }
}

test('automatic contacts cannot reintroduce an excluded foot IK through FK keys',()=>{
  const bones=[key(main,0,[.6,.1,0]),key(main,10,[.6,.1,0]),key('頭',0)];
  const frames=replay(atlas(),bones,5,{footLock:'auto',exclude:[31]});
  assert.ok(frames.every(f=>!f.main));
  const baseline=replay(atlas(),bones,5,{footLock:'off',exclude:[31]});
  planted(frames,baseline[0].ankle);
});

test('a turned model keeps its knee bending forwards when foot IK switches off',()=>{
  const q=Math.SQRT1_2;
  const bones=[key('全ての親',0,[0,0,0],[0,q,0,q]),key('センター',0),key('センター',10,[0,-1,0])];
  const frames=replay(atlas(),bones,5,manual);
  assert.ok(frames[4].main&&!frames[5].main);
  planted(frames,frames[0].ankle);
  // With the root turned 90 degrees, the knee bends along world X.
  assert.ok(frames[4].knee.distanceTo(frames[5].knee)<.3,'knee jumped on the switch');
  for(const {knee,ankle} of frames)assert.ok(Math.abs(knee.z-ankle.z)<1e-4,'sideways bend');
});

for(const extra of [false,true]){
  test('manual lock follows the enabled foot IK'+(extra?' despite a disabled spare chain':''),()=>{
    const target=atlas();
    if(extra)target.bones.push({...structuredClone(target.bones[31]),name:spare,englishName:'LeftAltFootIK'});
    const bones=[key(main,0,[0,.5,0]),key(main,10,[0,.5,1.5])];
    const off=replay(target,bones,8,{footLock:'off'}),locked=replay(target,bones,8,manual);
    assert.ok(off[7].ankle.distanceTo(off[0].ankle)>1);
    assert.ok(locked.every((f,i)=>f.main===(i<8)&&(!extra||!f.spare)));
    planted(locked,off[0].ankle);
    for(const [i,f] of locked.entries())assert.ok(f.world.angleTo(off[i].world)<1e-4,'foot rotation at '+i);
  });
}
