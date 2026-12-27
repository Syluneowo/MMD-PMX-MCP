import test from 'node:test';
import assert from 'node:assert/strict';
import {Quaternion,Vector3} from 'three';
import {animator,parseMotion} from '../motion.mjs';
import {retargetMotion} from '../retarget.mjs';
import {makeVmd} from '../vmd.mjs';

const sides=[['Left','左',1],['Right','右',-1]];
const axis=sign=>new Vector3(.8*sign,-.6,0);
const rad=Math.PI/180;
const turn=(v,degrees)=>new Quaternion().setFromAxisAngle(v,degrees*rad);
const last=42,probe=24; // 120° and 144° at the probe, 210° and 252° by the end.
const identity=new Quaternion();

// Identical bind poses. Each target segment has two serial, independent
// helpers and optionally a half-strength append bone on a parallel branch.
function rig(target,append=false){
  const bones=[],ids={},ends={},drivers=[],followers=[];
  function add(englishName,jp,parent,position,bits=0x1a,extra={}){
    const name=target?jp:englishName;
    const id=bones.length;
    bones.push({name,englishName,parent,position,bits,layer:0,tailOffset:[0,0,0],...extra});
    ids[englishName]=id;
    return id;
  }
  const center=add('Center','センター',-1,[0,5,0],0x1e);
  for(const [en,jp,sign] of sides){
    const v=axis(sign),point=d=>new Vector3(sign,9,0).addScaledVector(v,d).toArray();
    let parent=center;
    for(const [part,label,twist,d] of [['Arm','腕','腕捩',0],['ForeArm','ひじ','手捩',3]]){
      const main=add(en+part,jp+label,parent,point(d));
      parent=main;
      if(!target)continue;
      const helper=(n,base,distance,grant)=>add(en+part+'Twist'+n,jp+twist+n,base,point(d+distance),
        grant?0x502:0x41a,{axis:v.toArray(),grant});
      const first=helper(1,main,1),second=helper(2,first,2);
      drivers.push(first,second);
      if(append)followers.push(helper(3,main,1.5,{source:first,factor:.5}));
      ends[main]=second;
      parent=second;
    }
    add(en+'Hand',jp+'手首',parent,point(6));
  }
  return {name:target?'Target':'Source',bones,morphs:[],raw:Buffer.from(JSON.stringify(bones)),ids,ends,drivers,followers};
}

function motion(){
  const bones=[],z=new Vector3(0,0,1),y=new Vector3(0,1,0);
  for(let frame=0;frame<=last;frame++){
    const key=(name,q,position=[0,0,0])=>bones.push({name,frame,position,quaternion:q.toArray()});
    key('Center',turn(y,frame/2),[frame/10,.2*Math.sin(frame/5),-frame/20]);
    for(const [en,,sign] of sides){
      // Vary swing as both segments cross a half turn in opposite directions.
      key(en+'Arm',turn(z,sign*(24+frame/4)).multiply(turn(axis(sign),sign*5*frame)));
      key(en+'ForeArm',turn(z,-sign*(50-frame/3)).multiply(turn(axis(sign),-sign*6*frame)));
      key(en+'Hand',turn(y,sign*frame/3));
    }
  }
  return makeVmd({modelName:'Source',bones,morphs:[],camera:[]});
}

function replay(source,target,input,twistMode){
  const {vmd}=retargetMotion(source,target,parseMotion(input),{twistMode,footLock:'off'});
  const output=parseMotion(vmd),player=animator(target,output);
  assert.equal(player.info.ignoredCount,0);
  assert.ok(output.bones.has('センター'));
  return {tracks:output.bones,seek:player.updateSkeleton};
}

test('twist off keeps the original keys on the main joints and leaves every helper idle',()=>{
  const source=rig(false),target=rig(true,true),input=motion();
  const original=animator(source,parseMotion(input)),off=replay(source,target,input,'off');
  for(const i of [...target.drivers,...target.followers])assert.ok(!off.tracks.has(target.bones[i].name));
  for(let frame=0;frame<=last;frame++){
    const a=original.updateSkeleton(frame),b=off.seek(frame);
    for(const [name,id] of Object.entries(source.ids)){
      const joint=b[target.ids[name]];
      assert.ok(joint.point.distanceTo(a[id].point)<1e-5,name+' position at '+frame);
      assert.ok(joint.rotation.angleTo(a[id].rotation)<1e-5,name+' rotation at '+frame);
    }
  }
});

test('auto shares both upper and lower arm twists continuously and preserves each segment on VMD replay',()=>{
  const source=rig(false),target=rig(true),input=motion();
  const auto=replay(source,target,input,'auto'),off=replay(source,target,input,'off');
  const previous=[];
  for(const i of target.drivers)assert.ok(auto.tracks.has(target.bones[i].name),target.bones[i].name);
  for(let frame=0;frame<=last;frame++){
    const a=off.seek(frame),b=auto.seek(frame);
    for(const name of Object.keys(source.ids)){
      // A segment's full rotation now lives at its last serial helper.
      const i=target.ids[name],end=target.ends[i]??i;
      assert.ok(b[i].point.distanceTo(a[i].point)<1e-5,name+' position at '+frame);
      assert.ok(b[end].world.angleTo(a[i].world)<1e-5,name+' world rotation at '+frame);
      if(frame===probe&&end!==i)assert.ok(b[i].rotation.angleTo(a[i].rotation)>.05,name+' retained all twist');
    }
    for(const i of target.drivers){
      const label=target.bones[i].name+' at '+frame,q=b[i].rotation;
      assert.ok(q.angleTo(b[i].local)<1e-5,'off-axis key '+label);
      assert.ok(b[i].translation.length()<1e-6,'unexpected translation '+label);
      if(!frame)assert.ok(q.angleTo(identity)<1e-5,'swing leaked '+label);
      if(frame===probe||frame===last)assert.ok(q.angleTo(identity)>.05,'idle helper '+label);
      if(previous[i])assert.ok(q.angleTo(previous[i])<10*rad,'twist jump '+label);
      previous[i]=q.clone();
    }
  }
});

test('auto writes no extra keys for grant followers and applies the driver rotation only once',()=>{
  const source=rig(false),target=rig(true,true),auto=replay(source,target,motion(),'auto');
  for(const i of target.followers)assert.ok(!auto.tracks.has(target.bones[i].name),target.bones[i].name);
  for(let frame=0;frame<=last;frame++){
    const states=auto.seek(frame);
    for(const i of target.followers){
      const {name,grant,parent}=target.bones[i];
      const inherited=new Quaternion().slerp(states[grant.source].local,grant.factor);
      if(frame===probe)assert.ok(inherited.angleTo(identity)>.02,'idle grant source for '+name);
      const expected=states[parent].world.clone().multiply(inherited);
      assert.ok(states[i].world.angleTo(expected)<1e-5,name+' grant at '+frame);
    }
  }
});
