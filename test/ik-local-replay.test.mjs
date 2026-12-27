import test from 'node:test';
import assert from 'node:assert/strict';
import {Quaternion,Vector3} from 'three';
import {animator,parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {retargetMotion} from '../retarget.mjs';
import {makeVmd} from '../vmd.mjs';
import {advancedFixture} from './advanced-fixture.mjs';
import {stepMotion} from './step-motion.mjs';

const fixture=advancedFixture(),parse=bytes=>parsePmx(bytes,{deform:true,skeleton:true});
const atlas=parse(fixture.target),id=name=>atlas.bones.findIndex(b=>b.englishName===name);
const hip=id('LeftUpLeg'),knee=id('LeftLeg'),ankle=id('LeftFoot'),controller=id('LeftFootIK');
const pivot=index=>new Vector3(...atlas.bones[index].position);
const thigh=pivot(hip).distanceTo(pivot(knee)),shin=pivot(knee).distanceTo(pivot(ankle));
const rad=Math.PI/180,x=new Vector3(1,0,0);
const bend=angle=>new Quaternion().setFromAxisAngle(x,angle*rad);
const goal=angle=>new Vector3(0,shin*(1-Math.cos(angle*rad)),-shin*Math.sin(angle*rad));
const angles=[-12,-47,-5];

function replay(bytes,model,space,min,footLock='off'){
  const source=parse(model==='source'?fixture.target:fixture.source),target=parse(fixture.target);
  const link=(model==='source'?source:target).bones[knee];
  link.bits|=0x800;
  // After orthogonalization, source local Y and target local Z both point along model +X.
  link.localAxes=model==='source'?{x:[0,0,2],z:[0,3,1]}:{x:[0,2,0],z:[3,1,0]};
  const ikOverrides=[{model,space,controller,link:knee,min,max:[0,0,0]}];
  const {vmd}=retargetMotion(source,target,parseMotion(bytes),{ikMode:'bake',ikOverrides,footLock});
  // Replay only the serialized keys and switches, without applying the overrides again.
  return animator(target,parseMotion(vmd)).updateSkeleton;
}

for(const model of ['source','target']){
  test(model+' local hinge bends Atlas around X while the same numeric model-space limit keeps it straight',()=>{
    // Drive source IK using only the goal, or drive target FK from Pilot's knee keys.
    const useGoal=model==='source',name=useGoal?atlas.bones[controller].name:'LeftLeg';
    const bones=angles.map((a,frame)=>({name,frame,position:useGoal?goal(a).toArray():[0,0,0],
      quaternion:bend(useGoal?0:a).toArray()}));
    const bytes=makeVmd({modelName:useGoal?'Atlas':'Pilot',bones,morphs:[],camera:[]});
    const min=useGoal?[0,-30,0]:[0,0,-30];
    const local=replay(bytes,model,'local',min),modelSpace=replay(bytes,model,'model',min);
    for(const [frame,angle] of angles.entries()){
      const bent=local(frame),straight=modelSpace(frame),expected=Math.max(-30,angle);
      const reach=Math.sqrt(thigh**2+shin**2+2*thigh*shin*Math.cos(expected*rad));
      const label=model+' frame '+frame;
      assert.ok(bent[knee].local.angleTo(bend(expected))<1e-5,'local rotation '+label);
      assert.ok(straight[knee].local.angleTo(bend(0))<1e-5,'model rotation '+label);
      assert.ok(Math.abs(bent[hip].point.distanceTo(bent[ankle].point)-reach)<1e-5,'bent reach '+label);
      assert.ok(Math.abs(straight[hip].point.distanceTo(straight[ankle].point)-thigh-shin)<1e-5,'straight reach '+label);
      if(angle>=-30)assert.ok(bent[ankle].point.distanceTo(pivot(ankle).add(goal(angle)))<1e-5,'landing '+label);
    }
  });
}

test('automatic foot locking respects a local Z knee cap throughout the exported walk',()=>{
  const bytes=stepMotion();
  const local=replay(bytes,'target','local',[0,0,-30],'auto');
  const equivalent=replay(bytes,'target','model',[-30,0,0],'auto');
  const off=replay(bytes,'target','local',[0,0,-30]);
  let deepest=0,change=0;
  for(let frame=0;frame<=120;frame++){
    const a=local(frame),b=equivalent(frame),q=a[knee].local;
    // The same orientation can be encoded as q or -q.
    const angle=Math.atan2(2*q.x*q.w,q.w*q.w-q.x*q.x)/rad;
    assert.ok(angle>=-30.0001&&angle<=.0001,'knee angle '+angle+' at '+frame);
    assert.ok(q.angleTo(bend(angle))<1e-5,'off-axis knee at '+frame);
    assert.ok(a[ankle].point.distanceTo(b[ankle].point)<1e-5,'equivalent landing at '+frame);
    deepest=Math.min(deepest,angle);
    change=Math.max(change,q.angleTo(off(frame)[knee].local));
  }
  assert.ok(deepest<-29.99,'walk reaches the knee limit');
  assert.ok(change>.001,'locking actively changed the knee rotation');
});
