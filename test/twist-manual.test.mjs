import test from 'node:test';
import assert from 'node:assert/strict';
import {Quaternion,Vector3} from 'three';
import {animator,parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {retargetMotion} from '../retarget.mjs';
import {makeVmd} from '../vmd.mjs';
import {advancedFixture} from './advanced-fixture.mjs';

const parse=bytes=>parsePmx(bytes,{deform:true,skeleton:true});
const fixture=advancedFixture(),pilot=parse(fixture.source),atlas=parse(fixture.target);
const bindAxis=({bones})=>new Vector3(...bones[9].position).sub(new Vector3(...bones[8].position)).normalize();
const sourceAxis=bindAxis(pilot),axis=bindAxis(atlas),rad=Math.PI/180;
// The shoulder stays horizontal in both PMXs. The entire A-to-T correction
// belongs to the upper arm, so its unsplit rotation is swing * roll(axis).
const swing=new Quaternion().setFromUnitVectors(axis,sourceAxis);
const manual=(weight,twistStrength)=>({twistMode:'auto',twistStrength,
  twistChains:[{start:8,end:9,helpers:[{bone:23,weight}]}]});

// Reverse beyond both half turns. Even the largest individual share stays
// below 180 degrees, so its signed angle can be read without unwrapping.
const angles=[0,100,180,220,180,100,0,-100,-180,-220,-180,-100,0];
const bones=angles.map((angle,frame)=>({name:'LeftArm',frame,position:[0,0,0],
  quaternion:new Quaternion().setFromAxisAngle(sourceAxis,angle*rad).toArray()}));
const input=makeVmd({modelName:pilot.name,bones,morphs:[],camera:[]});

function replay(options){
  const {vmd}=retargetMotion(pilot,atlas,parseMotion(input),{footLock:'off',...options});
  const output=parseMotion(vmd);
  assert.equal(output.name,atlas.name);
  // Atlas restores foot IK one frame after the last bone key.
  const arm=output.bones.get('左腕');
  assert.deepEqual([arm[0].frame,arm.at(-1).frame],[0,angles.length-1]);
  return {tracks:output.bones,seek:animator(atlas,output).updateSkeleton};
}

// Measure a perpendicular marker's signed rotation around the bind axis.
// Checking the raw key also catches swing hidden by PMX fixed-axis projection.
const marker=new Vector3().crossVectors(axis,sourceAxis).normalize();
const tangent=new Vector3().crossVectors(axis,marker);
function checkRoll(q,expected,label){
  assert.ok(axis.clone().applyQuaternion(q).distanceTo(axis)<1e-5,label+' unexpected swing');
  const p=marker.clone().applyQuaternion(q);
  const degrees=Math.atan2(p.dot(tangent),p.dot(marker))/rad;
  assert.ok(Math.abs(degrees-expected)<1e-4,label+' expected '+expected.toFixed(4)+'°, got '+degrees+'°');
}

// The helper sits 70% along the arm. A second weight distinguishes the
// explicit setting from a share inferred from the helper's position.
for(const [weight,strength,share] of [[.7,1,.7],[.7,.5,.35],[.25,1,.25]]){
  test('manual Atlas upper-arm twist gives the helper '+share*100+'% through reversals',()=>{
    const off=replay({twistMode:'off'}),split=replay(manual(weight,strength));
    assert.ok(split.tracks.has('左腕捩'),'missing manual helper track');
    assert.ok(!split.tracks.has('左腕捩1'),'grant follower was keyed');
    for(const [frame,angle] of angles.entries()){
      const original=off.seek(frame),states=split.seek(frame);
      const residual=swing.clone().invert().multiply(states[8].rotation);
      checkRoll(residual,angle*(1-share),'upper arm at '+frame);
      checkRoll(states[23].rotation,angle*share,'helper at '+frame);
      assert.ok(states[23].world.angleTo(original[8].world)<1e-5,'combined rotation at '+frame);
      assert.ok(states[9].point.distanceTo(original[9].point)<1e-5,'elbow position at '+frame);
    }
  });
}

test('zero strength leaves the same VMD bone tracks as disabling twist',()=>{
  const off=replay({twistMode:'off'}),zero=replay(manual(.7,0));
  assert.ok(!zero.tracks.has('左腕捩'));
  assert.deepEqual(zero.tracks,off.tracks);
  for(const [frame,angle] of angles.entries()){
    const expected=new Quaternion().setFromAxisAngle(sourceAxis,angle*rad).multiply(swing);
    assert.ok(zero.seek(frame)[8].rotation.angleTo(expected)<1e-5,'unsplit arm at '+frame);
  }
});
