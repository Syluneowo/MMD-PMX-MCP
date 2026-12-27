import test from 'node:test';
import assert from 'node:assert/strict';
import {Quaternion,Vector3} from 'three';
import {simplifyTrack} from '../retarget-simplify.mjs';
import {makeVmd} from '../vmd.mjs';
import {animator,parseMotion} from '../motion.mjs';

const turn=angle=>[0,0,Math.sin(angle/2),Math.cos(angle/2)];
const key=(frame,position=[0,0,0],quaternion=turn(0))=>({name:'Rail',frame,position,quaternion});
const rotation=k=>new Quaternion().fromArray(k.quaternion).normalize();
function checkPose(source,p,q){
  assert.ok(p.distanceTo(new Vector3(...source.position))<=1e-6,'translation at '+source.frame);
  const relative=rotation(source).invert().multiply(q);
  const angle=2*Math.atan2(Math.hypot(relative.x,relative.y,relative.z),Math.abs(relative.w));
  assert.ok(angle<=1e-6,'rotation at '+source.frame+' differs by '+angle);
}

// Test both the returned samples and the actual VMD player, which re-reads
// float32 components and chooses the rotation arc from their dot product.
function check(keys){
  const original=structuredClone(keys),out=simplifyTrack(keys);
  assert.deepEqual(keys,original);
  assert.equal(out[0].frame,keys[0].frame);
  assert.equal(out.at(-1).frame,keys.at(-1).frame);
  for(let i=0;i<out.length;i++){
    const k=out[i],source=keys[k.frame-keys[0].frame];
    assert.equal(k.name,source.name);
    assert.deepEqual(k.position,source.position);
    if(i){
      assert.ok(out[i-1].frame<k.frame);
      assert.ok(rotation(out[i-1]).dot(rotation(k))>=-1e-15);
    }
  }
  const vmd=makeVmd({modelName:'Test',bones:out,morphs:[],camera:[]});
  const model={bones:[{name:'Rail',parent:-1,position:[0,0,0]}],morphs:[],skin:{},positions:new Float32Array()};
  const player=animator(model,parseMotion(vmd));
  let i=0;
  for(const k of keys){
    while(out[i+1]?.frame<=k.frame)i++;
    const a=out[i],b=out[i+1]??a,t=a===b?0:(k.frame-a.frame)/(b.frame-a.frame);
    const p=new Vector3(...a.position).lerp(new Vector3(...b.position),t);
    checkPose(k,p,rotation(a).slerp(rotation(b),t));
    player.pose(k.frame);
    checkPose(k,player.states[0].translation,player.states[0].rotation);
  }
  return out.map(k=>k.frame);
}

test('empty, single and stationary tracks keep endpoints and repair alternating quaternion signs',()=>{
  assert.deepEqual(simplifyTrack([]),[]);
  const keys=Array.from({length:29},(_,i)=>key(20+i,[5,-2,0],i%2?[-.2,0,0,-.7]:[.2,0,0,.7]));
  assert.deepEqual(check(keys.slice(0,1)),[20]);
  assert.deepEqual(check(keys.slice(0,2)),[20,21]);
  assert.deepEqual(check(keys),[20,48]);
});

test('simultaneous linear translation and constant angular velocity reduce to two keys',()=>{
  const keys=Array.from({length:41},(_,i)=>key(71+i,[.25*i,2-i,-.5*i],turn(.06*i).map(v=>i%3?v:-v)));
  assert.deepEqual(check(keys),[71,111]);
});

test('separate position and rotation corners survive a pause and a return to the original pose',()=>{
  const keys=Array.from({length:41},(_,i)=>{
    const x=i<=10?0:i<=20?(i-10)/4:i<=30?2.5:(40-i)/4;
    return key(i,[x,0,0],turn(Math.min(i,10,40-i)*.1));
  });
  assert.deepEqual(check(keys),[0,10,20,30,40]);
});

test('two complete turns retain intermediate keys instead of taking a shortcut',()=>{
  const keys=Array.from({length:73},(_,i)=>key(i,undefined,turn(i*Math.PI/18).map(v=>i%2?-v:v)));
  const frames=check(keys);
  assert.ok(frames.length>=5&&frames.length<10);
});

test('a half-turn whose short arc reverses after VMD rounding is split',()=>{
  const a=new Quaternion().setFromAxisAngle(new Vector3(1,2,3).normalize(),.01);
  const b=a.clone().multiply(new Quaternion().setFromAxisAngle(new Vector3(3,2,1).normalize(),Math.PI-1e-10));
  assert.ok(a.dot(b)>0);
  const keys=Array.from({length:9},(_,i)=>key(i,undefined,a.clone().slerp(b,i/8).toArray()));
  assert.ok(check(keys).length>2);
});

test('tolerances use 3D distance and rotation radians at every interior frame',()=>{
  const sample=(p,angle)=>check([key(0),key(1,p,turn(angle)),key(2)]);
  assert.deepEqual(sample([.6e-6,.6e-6,0],.9e-6),[0,2]);
  assert.deepEqual(sample([.8e-6,.8e-6,0],0),[0,1,2]);
  assert.deepEqual(sample([0,0,0],1.01e-6),[0,1,2]);
  const keys=Array.from({length:65},(_,i)=>key(i,[i===17 ? .01 : 0,0,0]));
  assert.deepEqual(check(keys),[0,16,17,18,64]);
});

test('float32 endpoint rounding cannot push an omitted position beyond tolerance',()=>{
  const keys=[2.0000001,2.00000105,2.0000001].map((x,i)=>key(i,[x,0,0]));
  assert.deepEqual(check(keys),[0,1,2]);
});

test('small rotations respect both exact SLERP and the player’s normalized linear approximation',()=>{
  const angle=.06323,target=new Quaternion(...turn(angle));
  for(const exact of [true,false]){
    const keys=Array.from({length:65},(_,i)=>key(i,undefined,
      exact?turn(angle*i/64):new Quaternion().slerp(target,i/64).toArray()));
    const frames=check(keys);
    assert.ok(frames.length>2&&frames.length<keys.length);
    for(let i=1;i<frames.length;i++){
      const a=frames[i-1],b=frames[i];
      const yaw=k=>2*Math.atan2(keys[k].quaternion[2],keys[k].quaternion[3]);
      for(let k=a+1;k<b;k++)assert.ok(Math.abs(yaw(a)+(yaw(b)-yaw(a))*(k-a)/(b-a)-yaw(k))<=1e-6);
    }
  }
});
