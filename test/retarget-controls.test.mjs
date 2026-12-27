import test from 'node:test';
import assert from 'node:assert/strict';
import {animator,parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {retargetMotion} from '../retarget.mjs';
import {makeVmd} from '../vmd.mjs';

// A minimal PMX with a single test vertex attached to the last joint.
function model(spec){
  const data=Buffer.alloc(2048);
  let p=0;
  const byte=n=>{p=data.writeUInt8(n&255,p);};
  const int=n=>{p=data.writeInt32LE(n,p);};
  const f=(...numbers)=>{for(const n of numbers)p=data.writeFloatLE(n,p);};
  const label=s=>{int(Buffer.byteLength(s));p+=data.write(s,p);};
  p=data.write('PMX ');f(2);[8,1,0,1,1,1,1,1,1].forEach(byte);
  ['Rig','','',''].forEach(label);
  int(1);f(0,1,0,0,1,0,0,0);byte(0);byte(spec.length-1);f(1);
  int(0);int(0);int(0);int(spec.length);
  for(const [name,parent,y,movable=true] of spec){
    label(name);label('');f(0,y,0);byte(parent);int(0);byte(movable?30:26);byte(0);f(0,1,0);
  }
  int(0);int(0);int(0);int(0);
  return parsePmx(data.subarray(0,p),{deform:true,skeleton:true});
}

function motion(names){
  const bones=names.flatMap((name,i)=>[0,12].map(frame=>{
    const angle=frame*(i+1)/64;
    return {name,frame,position:[frame/12,0,frame*i/12],quaternion:[0,0,Math.sin(angle),Math.cos(angle)]};
  }));
  return parseMotion(makeVmd({modelName:'Rig',bones,morphs:[],camera:[]}));
}

const source=model([['全ての親',-1,0],['センター',0,1],['グルーブ',1,1.2],['下半身',2,2]]);
for(const keepRoot of [true,false]){
  test('collapse missing center and groove into a movable pelvis, retained root '+keepRoot,()=>{
    const target=model(keepRoot?[['Root',-1,0],['Hips',0,3]]:[['Hips',-1,3]]);
    const input=motion(['全ての親','センター','グルーブ']);
    const {vmd,result}=retargetMotion(source,target,input,{scale:1.5,strict:true});
    assert.equal(result.combinedControlCount,keepRoot?2:3);
    assert.equal(result.droppedBones,0);
    const output=parseMotion(vmd);
    assert.deepEqual([...output.bones.keys()].sort(),keepRoot?['Hips','Root']:['Hips']);
    const src=animator(source,input),dst=animator(target,output);
    for(let frame=0;frame<=12;frame++){
      const hip=src.updateSkeleton(frame).at(-1),pelvis=dst.updateSkeleton(frame).at(-1);
      assert.ok(hip.point.clone().multiplyScalar(1.5).distanceTo(pelvis.point)<1e-5);
      assert.ok(hip.world.angleTo(pelvis.world)<1e-5);
    }
  });
}

test('a missing control never drives excluded, ambiguous, fixed or local-only destinations',()=>{
  const input=motion(['センター']);
  const reject=(target,options={})=>assert.throws(()=>retargetMotion(source,model(target),input,options),/没有可重定向/);
  reject([['Hips',-1,3]],{exclude:[1]});
  reject([['Hips',-1,3]],{rotationMode:'local'});
  reject([['Hips',-1,3,false]]);
  reject([['Hips',-1,3],['Center',-1,0],['Center',-1,0]]);
});
