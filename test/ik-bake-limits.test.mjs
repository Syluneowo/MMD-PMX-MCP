import test from 'node:test';
import assert from 'node:assert/strict';
import {Quaternion,Vector3} from 'three';
import {animator,parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {retargetMotion} from '../retarget.mjs';
import {writeRetargetVmd} from '../retarget-vmd.mjs';
import {advancedFixture} from './advanced-fixture.mjs';

const raw=advancedFixture(),parse=bytes=>parsePmx(bytes,{deform:true,skeleton:true});
const rad=Math.PI/180,x=new Vector3(1,0,0),bend=angle=>new Quaternion().setFromAxisAngle(x,angle);
const left={model:'target',controller:31,link:12,min:[-15,0,0],max:[0,0,0],space:'model'};
const key=(name,frame,q,position=[0,0,0])=>({name,frame,position,quaternion:q.toArray()});

function bake(inputBytes,options={},sourceBytes=raw.source){
  const source=parse(sourceBytes),target=parse(raw.target),input=parseMotion(inputBytes);
  const {vmd}=retargetMotion(source,target,input,{ikMode:'bake',footLock:'off',...options});
  const output=parseMotion(vmd);
  assert.equal(output.name,'Atlas');
  // Existing model keys still carry an explicit, complete IK panel.
  const frames=new Set([0,...[...input.switches.values()].flatMap(keys=>keys.map(k=>k.frame))]);
  for(const id of [31,32]){
    const name=target.bones[id].name;
    assert.ok(!output.bones.has(name));
    assert.deepEqual(output.switches.get(name),[
      ...[...frames].sort((a,b)=>a-b).map(frame=>({frame,enabled:false})),
      {frame:input.last+1,enabled:true}
    ]);
  }
  // Replay the serialized switches too. Live target IK would hide incorrect FK keys.
  return animator(parse(raw.target),output).updateSkeleton;
}

function check(states,id,expected,frame){
  const actual=states[id].local,error=actual.angleTo(expected);
  assert.ok(error<5e-6,`knee ${id} at frame ${frame}: ${actual.toArray()} differs by ${error} rad`);
}

function manualPose(){
  const swing=new Quaternion().setFromAxisAngle(new Vector3(0,1,0),.45);
  const bones=[
    key('LeftLeg',0,bend(-165*rad)),key('RightLeg',0,bend(25*rad)),
    key('LeftLeg',1,swing.multiply(bend(-55*rad))),key('RightLeg',1,bend(-120*rad))
  ];
  return writeRetargetVmd(null,{modelName:'Pilot',bones});
}

test('default bake projects FK knee keys onto both Atlas PMX hinges with foot lock off',()=>{
  const seek=bake(manualPose());
  const first=seek(0);
  check(first,12,bend(Math.fround(-2.6)),0);
  check(first,20,bend(0),0);
  const last=seek(1);
  check(last,12,bend(-55*rad),1);
  check(last,20,bend(-120*rad),1);
});

test('ikLimits off preserves out-of-range and off-axis FK keys on replay',()=>{
  const bytes=manualPose(),input=parseMotion(bytes),seek=bake(bytes,{ikLimits:'off'});
  for(let frame=0;frame<=1;frame++){
    const states=seek(frame);
    check(states,12,input.bones.get('LeftLeg')[frame].rotation,frame);
    check(states,20,input.bones.get('RightLeg')[frame].rotation,frame);
  }
});

test('a target override caps only the left knee and releases it as Pilot straightens',()=>{
  const input=parseMotion(raw.motion);
  const seek=bake(raw.motion,{ikLimits:'auto',ikOverrides:[left]});
  for(let frame=0;frame<=60;frame++){
    const states=seek(frame),q=input.bones.get('LeftLeg')[frame].rotation;
    check(states,12,bend(Math.max(-15*rad,2*Math.atan2(q.x,q.w))),frame);
    check(states,20,input.bones.get('RightLeg')[frame].rotation,frame);
  }
});

function switchedPose(){
  // Use Atlas on both sides so source and target have the same controller and link IDs.
  const source=parse(raw.target),name=source.bones[31].name;
  const shin=source.bones[12].position[1]-source.bones[13].position[1],angle=-35*rad;
  const goal=[0,shin*(1-Math.cos(angle)),-shin*Math.sin(angle)];
  const bones=[key(name,0,bend(0),goal),
    ...[-9,-26,-9].map((degrees,frame)=>key(source.bones[12].name,frame,bend(degrees*rad)))];
  const switches=new Map([[name,[{frame:1,enabled:false},{frame:2,enabled:true}]]]);
  return writeRetargetVmd(null,{modelName:'Atlas',bones,switches});
}

for(const [description,ikOverrides,angles] of [
  ['source IK yields to the manual knee on frame 1 and resumes on frame 2',[],[-35,-26,-35]],
  ['a source limit applies only while its controller is enabled',[{...left,model:'source'}],[-15,-26,-15]],
  ['a target limit applies to both solved and manual source poses',[left],[-15,-15,-15]]
]){
  test(description,()=>{
    const seek=bake(switchedPose(),{ikOverrides},raw.target);
    for(const [frame,degrees] of angles.entries())check(seek(frame),12,bend(degrees*rad),frame);
  });
}

test('a single-frame bake honors a fixed nonzero angle even from an identity key',()=>{
  const bones=[key('LeftLeg',0,bend(0))];
  const input=writeRetargetVmd(null,{modelName:'Pilot',bones});
  const seek=bake(input,{ikOverrides:[{...left,max:[-15,0,0]}]});
  check(seek(0),12,bend(-15*rad),0);
});
