import test from 'node:test';
import assert from 'node:assert/strict';
import {Quaternion,Vector3} from 'three';
import {animator,parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {retargetMotion} from '../retarget.mjs';
import {restCorrections} from '../skeleton-rest.mjs';
import {makeVmd} from '../vmd.mjs';
import {advancedFixture} from './advanced-fixture.mjs';

const parse=bytes=>parsePmx(bytes,{deform:true,skeleton:true});
const fixture=advancedFixture(),atlas=parse(fixture.target),pilot=parse(fixture.source);
const options={twistMode:'auto',strict:true,footLock:'off'};
const sourceId=name=>atlas.bones.findIndex(b=>b.name===name);
const direction=(states,i,j)=>states[j].point.clone().sub(states[i].point);

// Use the fixture's English aliases and actual parent links independently of
// the retargeter's inferred matches. The half-strength sleeves are siblings.
const arms=['Left','Right'].map(side=>['Arm','ForeArm','Hand'].map(part=>{
  const name=side+part;
  return {source:atlas.bones.findIndex(b=>b.englishName===name),target:pilot.bones.findIndex(b=>b.name===name)};
}));
const corrections=restCorrections(atlas,pilot,arms.flat());

function motion(tracks){
  const bones=Object.entries(tracks).flatMap(([name,angle])=>{
    const {axis}=atlas.bones[sourceId(name)];
    const v=axis?new Vector3(...axis).normalize():new Vector3(0,0,1);
    // The middle key disambiguates twists beyond a half turn.
    return [0,9,18].map(frame=>({name,frame,position:[0,0,0],
      quaternion:new Quaternion().setFromAxisAngle(v,angle*frame/18).toArray()}));
  });
  return parseMotion(makeVmd({modelName:atlas.name,bones,morphs:[],camera:[]}));
}

function replay(tracks){
  const input=motion(tracks);
  const {vmd,result}=retargetMotion(atlas,pilot,input,options);
  assert.equal(result.droppedBones,0);
  const output=parseMotion(vmd);
  assert.equal(output.name,pilot.name);
  assert.deepEqual([output.first,output.last],[input.first,input.last]);
  const src=animator(atlas,parseMotion(input.raw)),dst=animator(pilot,output);
  assert.equal(dst.info.ignoredCount,0);
  for(let frame=input.first;frame<=input.last;frame++){
    const a=src.updateSkeleton(frame),b=dst.updateSkeleton(frame);
    for(const [arm,elbow,wrist] of arms){
      for(const [base,tip] of [[arm,elbow],[elbow,wrist]]){
        const helper=atlas.bones[tip.source].parent;
        const expected=a[helper].world.clone().multiply(corrections.get(base.target));
        const label=pilot.bones[base.target].name+' at '+frame;
        assert.ok(b[base.target].world.angleTo(expected)<1e-5,'world rotation '+label);
        const from=direction(a,base.source,tip.source),to=direction(b,base.target,tip.target);
        assert.ok(from.angleTo(to)<1e-5,'direction '+label);
      }
      // The wrist has no child segment and inherits the forearm correction.
      const hand=a[wrist.source].world.clone().multiply(corrections.get(elbow.target));
      assert.ok(b[wrist.target].world.angleTo(hand)<1e-5,pilot.bones[wrist.target].name+' at '+frame);
    }
  }
}

for(const name of ['左腕捩','右手捩']){
  test('Atlas to Pilot accepts a VMD driven only by '+name,()=>replay({[name]:3.8}));
}

test('Atlas to Pilot folds both serial twists into moving arm segments exactly once',()=>{
  replay({左腕:.5,左腕捩:3.8,左ひじ:-1.2,左手捩:-2.3,左手首:.35,
    右腕:-.3,右腕捩:-2.6,右ひじ:.8,右手捩:3.5,右手首:-.25});
});

test('disabled, excluded and parallel source twists cannot drive a strict transfer',()=>{
  const reject=(tracks,settings={})=>assert.throws(
    ()=>retargetMotion(atlas,pilot,motion(tracks),{...options,...settings}),/没有可重定向|严格模式/);
  reject({左腕捩:1},{twistMode:'off'});
  reject({左腕:.5,左腕捩:1},{twistMode:'off'});
  reject({右手捩:1},{exclude:[sourceId('右手捩')]});
  reject({右ひじ:.8,右手捩:1},{exclude:[sourceId('右手捩')]});
  reject({左腕捩1:1});
  reject({左腕捩:1,左腕捩1:.5});
});
