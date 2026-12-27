import test from 'node:test';
import assert from 'node:assert/strict';
import {Quaternion,Vector3} from 'three';
import {animator,parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {makeVmd} from '../vmd.mjs';
import {advancedFixture} from './advanced-fixture.mjs';
import {retargetFixture} from './retarget-fixture.mjs';

const parse=data=>parsePmx(data,{deform:true,skeleton:true});
const original=retargetFixture(),fixture=advancedFixture();
const scout=parse(original.target),atlas=parse(fixture.target),{bones,skin}=atlas;
const point=id=>new Vector3(...bones[id].position);
const near=(a,b)=>assert.ok(Math.abs(a-b)<2e-6,a+' vs '+b);
function playback(name,position,rotation=new Quaternion()){
  const bones=[{name,frame:0,position,quaternion:rotation.toArray()}];
  return animator(atlas,parseMotion(makeVmd({modelName:'Atlas',bones,morphs:[],camera:[]})));
}

test('Atlas keeps Pilot input bytes, Scout mesh topology and original joint IDs',()=>{
  assert.deepEqual(fixture.source,original.source);
  assert.deepEqual(fixture.motion,original.motion);
  assert.deepEqual([atlas.name,atlas.version,atlas.layout.encoding],['Atlas',2,'utf16le']);
  assert.deepEqual(atlas.indices,scout.indices);
  assert.deepEqual(atlas.materials,scout.materials);
  assert.equal(atlas.positions.length,scout.positions.length);
  assert.equal(atlas.layout.nodeEnd+8,fixture.target.length);
  assert.equal(bones.length,33);
  for(const [id,bone] of scout.bones.entries()){
    assert.equal(bones[id].name,bone.name);
    assert.equal(bones[id].englishName,bone.englishName);
    if(id!==12&&id!==20)assert.deepEqual(bones[id].position,bone.position);
  }
  for(const [id,bone] of bones.entries()){
    for(const dep of [bone.parent,bone.grant?.source]){
      if(dep===undefined||dep===-1)continue;
      assert.ok(bones[dep].layer<bone.layer||(bones[dep].layer===bone.layer&&dep<id),bone.name);
    }
  }
  assert.ok(bones[1].bits&4);
  const center=playback('センター',[.5,-.25,.125]).updateSkeleton(0)[1];
  near(center.point.distanceTo(point(1).add(new Vector3(.5,-.25,.125))),0);
});

test('display frames list each visible joint exactly once and omit passive followers',()=>{
  const {raw,layout}=atlas,ids=[];
  let at=layout.nodeStart+4;
  const int=()=>{at+=4;return raw.readInt32LE(at-4);};
  for(let i=0;i<layout.nodeCount;i++){
    for(let j=0;j<2;j++){
      const length=int();
      at+=length;
    }
    at++; // Special frame flag.
    for(let n=int();n>0;n--){
      assert.equal(raw[at++],0);
      ids.push(int());
    }
  }
  assert.equal(at,layout.nodeEnd);
  assert.deepEqual(ids,bones.flatMap((b,i)=>b.bits&8?[i]:[]));
});

test('unequal leg segments meet at the new knee, retaining the ankle, sole and limited foot IK',()=>{
  for(const [hip,control,side] of [[11,31,'左'],[19,32,'右']]){
    const knee=hip+1,foot=hip+2,{name,ik,parent,position}=bones[control];
    near(point(hip).distanceTo(point(knee)),3.45);
    near(point(knee).distanceTo(point(foot)),5.55);
    near(point(hip).distanceTo(point(foot)),9);
    for(const id of [hip,knee])near(point(id).add(new Vector3(...bones[id].tailOffset)).distanceTo(point(id+1)),0);
    assert.equal(name,side+'足ＩＫ');
    assert.equal(parent,0);
    assert.deepEqual(position,bones[foot].position);
    assert.equal(ik.target,foot);
    assert.deepEqual(ik.links,[{id:knee,min:[Math.fround(-2.6),0,0],max:[0,0,0]},{id:hip}]);
    // A pure knee rotation gives a known one-step CCD solution.
    const bend=-.6,offset=[0,5.55*(1-Math.cos(bend)),-5.55*Math.sin(bend)];
    const states=playback(name,offset).updateSkeleton(0);
    near(states[knee].local.x,Math.sin(bend/2));
    near(states[foot].point.distanceTo(states[control].point),0);
    // A deeper bend also needs hip rotation to bring the ankle to the goal.
    const bent=playback(name,[0,3,2]).updateSkeleton(0);
    assert.ok(bent[hip].local.x>0&&bent[knee].local.x<0);
    const error=bent[foot].point.distanceTo(bent[control].point);
    assert.ok(error<1e-4,'ankle residual '+error);
    let sole=Infinity;
    for(let v=0;v<skin.kind.length;v++){
      const id=scout.skin.links[4*v],old=scout.positions[3*v+1],y=atlas.positions[3*v+1];
      if(id===foot||id===foot+1)sole=Math.min(sole,y);
      if(id!==hip&&id!==knee)continue;
      const expected=old>=10.05?old:old>=5.55?10.05-(10.05-old)*3.45/4.5:1.05+(old-1.05)*5.55/4.5;
      near(y,expected);
    }
    assert.equal(sole,0);
  }
  for(let v=0;v<skin.kind.length;v++){
    const id=scout.skin.links[4*v];
    near(new Vector3().fromArray(skin.normals,3*v).length(),1);
    if(![8,9,16,17].includes(id))assert.equal(skin.links[4*v],id);
    for(let k=0;k<3;k++)if(k!==1||![11,12,19,20].includes(id))
      assert.equal(atlas.positions[3*v+k],scout.positions[3*v+k]);
  }
});

test('each arm sleeve has stationary, half and full twist rings on its fixed axis',()=>{
  for(const [base,twist,name] of [[8,23,'左腕捩'],[9,24,'左手捩'],[16,25,'右腕捩'],[17,26,'右手捩']]){
    const half=twist+4,origin=point(base),axis=point(base+1).sub(origin).normalize();
    assert.equal(bones[twist].name,name);
    assert.equal(bones[twist].parent,base);
    assert.equal(bones[base+1].parent,twist);
    near(new Vector3(...bones[twist].axis).distanceTo(axis),0);
    assert.equal(bones[half].parent,base);
    assert.deepEqual(bones[half].grant,{source:twist,factor:.5});
    const pose=playback(name,[0,0,0],new Quaternion().setFromAxisAngle(axis,1)).pose(0);
    const seen=new Set();
    for(let v=0;v<skin.kind.length;v++){
      if(scout.skin.links[4*v]!==base)continue;
      const owner=skin.links[4*v];
      assert.equal(skin.kind[v],0);
      assert.ok([base,half,twist].includes(owner));
      const angle=owner===base ? 0 : owner===half ? .5 : 1;
      const local=new Vector3().fromArray(scout.positions,3*v).sub(origin);
      if(local.clone().cross(axis).length()>.2)seen.add(angle);
      const expected=local.applyAxisAngle(axis,angle).add(origin);
      near(new Vector3().fromArray(pose,3*v).distanceTo(expected),0);
    }
    assert.deepEqual(seen,new Set([0,.5,1]));
  }
});
