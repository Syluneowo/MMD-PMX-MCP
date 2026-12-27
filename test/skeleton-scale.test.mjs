import test from 'node:test';
import assert from 'node:assert/strict';
import {estimateScale} from '../skeleton-scale.mjs';

function rig(...rows){
  return {bones:rows.map(([name,parent,x,y=0,z=0])=>({name,parent,position:[x,y,z]}))};
}
const pair=(source,target=source)=>({source,target});
const match=model=>model.bones.map((_,i)=>pair(i));

test('leg scale uses both sides, the knee and mapped rest positions in different coordinate frames',()=>{
  // Bent left leg has two 3-4-5 segments. Its hip-to-ankle chord is only 6.
  const source=rig(['LeftUpLeg',-1,0,6],['LeftLeg',0,0,3,4],['LeftFoot',1,0,0],
    ['RightUpLeg',-1,2,10],['RightFoot',3,2,0]);
  const target=rig(['右足首',1,8,1],['右足',-1,8,16],['左足首',3,5,1],
    ['左ひざ',4,5,9],['左足',-1,5,16]);
  const pairs=source.bones.map((_,i)=>pair(i,4-i));
  assert.deepEqual(estimateScale(source,target,pairs),
    {scale:1.5,method:'legLength',samples:2,warnings:[]});
  assert.equal(estimateScale(target,source,pairs).scale,2/3);
});

test('a matched pelvis and a single ankle work with custom target names and no parent relation',()=>{
  const source=rig(['Hips',-1,0,4],['LeftFoot',-1,3,0],['RightFoot',-1,1,0]);
  const target=rig(['Hub',-1,0,8],['Stop',-1,6,0],['Spare',-1,500,0]);
  assert.deepEqual(estimateScale(source,target,[pair(0),pair(1)]),
    {scale:2,method:'legLength',samples:1,warnings:[]});
});

test('English PMX labels can identify joints while matching IK controls do not count as limbs',()=>{
  const build=(length,offset)=>{
    const model=rig(['A',-1,0],['B',0,length],['C',0,offset]);
    model.bones[0].englishName='Hips';
    model.bones[1].englishName='RightFoot';
    model.bones[2].englishName='LeftFoot';
    model.bones[2].ik={target:1};
    return model;
  };
  const source=build(4,1),target=build(5,30);
  assert.deepEqual(estimateScale(source,target,match(source)),
    {scale:1.25,method:'legLength',samples:1,warnings:[]});
});

test('an auxiliary leg alias cannot hide the actual ankle',()=>{
  const build=height=>{
    const model=rig(['Hips',-1,height+1],['LeftUpLeg',0,height],['LeftFoot',1,0],['LeftFootD',1,0]);
    model.bones[3].englishName='LeftFoot';
    return model;
  };
  const source=build(10),target=build(20);
  for(const pairs of [match(source),match(source).reverse()])
    assert.deepEqual(estimateScale(source,target,pairs),
      {scale:2,method:'legLength',samples:1,warnings:[]});
});

test('a displaced ankle cannot dominate the other three leg segments',()=>{
  const model=end=>rig(['左足',-1,5],['左ひざ',0,3],['左足首',1,1],
    ['右足',-1,5],['右ひざ',3,3],['右足首',4,end]);
  const source=model(1),target=model(-100);
  for(const b of target.bones)b.position[0]*=1.5;
  const r=estimateScale(source,target,match(source));
  assert.equal(r.method,'boneMedian');assert.equal(r.scale,1.5);
  assert.equal(r.samples,4);assert.match(r.warnings.join(''),/左右腿/);
});

test('core segments take precedence over dense fingers, hair and auxiliary chains',()=>{
  const build=(length,extra)=>{
    const model=rig(['Hips',-1,0],['Spine',0,length],['Head',1,3*length]);
    for(const name of ['LeftIndexDistal','Hair','Helper'])for(let i=1;i<=80;i++)
      model.bones.push({name:name+i,parent:i===1?2:model.bones.length-1,position:[3*length+i*extra,0,0]});
    return model;
  };
  const source=build(3,.1),target=build(6,.005);
  assert.deepEqual(estimateScale(source,target,match(source).reverse()),
    {scale:2,method:'boneMedian',samples:2,warnings:[]});
});

test('custom skeletons compare only corresponding ancestors across inserted bones and reversed indices',()=>{
  const source=rig(['BaseA',-1,0],['MotorA',0,0,3,4],['RodA',1,5,3,4],['TipA',0,20]);
  const target=rig(['RodB',2,29],['BaseB',-1,7],['MotorB',3,17],['Inline',1,9],['TipB',0,50]);
  // Two matching lengths, 10/5 and 12/5. The tip has a different parent.
  const pairs=[pair(0,1),pair(1,2),pair(2,0),pair(3,4)];
  assert.deepEqual(estimateScale(source,target,pairs),
    {scale:2.2,method:'boneMedian',samples:2,warnings:[]});
});

test('custom rigs use the median and omit grants, finger chains and zero lengths',()=>{
  function build(sizes){
    const model=rig(['Origin',-1,0],...sizes.map((x,i)=>['Part'+i,0,x]));
    for(let i=1;i<=20;i++){
      model.bones.push({name:'Joint'+i,parent:0,position:[0,i,0],grant:{source:0,factor:.5}});
      model.bones.push({name:'Finger'+i,parent:0,position:[0,0,i]});
      model.bones.push({name:'Aux'+i,parent:0,position:[0,i,i]});
    }
    return model;
  }
  const source=build([0,1,2,2,3]),target=build([4,0,1,1,900]);
  const r=estimateScale(source,target,match(source));
  assert.equal(r.method,'boneMedian');assert.equal(r.scale,.5);assert.equal(r.samples,3);
  assert.ok(r.warnings.length);
});

test('a rig with only finger segments can still report its scale and warns about limited evidence',()=>{
  const source=rig(['LeftIndexProximal',-1,0],['LeftIndexIntermediate',0,1]);
  const target=rig(['LeftIndexProximal',-1,0],['LeftIndexIntermediate',0,1.5]);
  const result=estimateScale(source,target,match(source));
  assert.equal(result.scale,1.5);assert.equal(result.method,'boneMedian');
  assert.match(result.warnings.join(''),/指节/);
});

test('missing, degenerate, cyclic or irreconcilable samples keep translation at unit scale and warn',()=>{
  const source=rig(['Base',-1,0],['Bar',0,1],['Mast',0,2]);
  const flat=rig(['Base',-1,4],['Bar',0,4],['Mast',0,4]);
  const cycle=rig(['Base',1,0],['Bar',0,3],['Mast',0,6]);
  const conflict=rig(['Base',-1,0],['Bar',0,2],['Mast',0,100]);
  for(const [other,pairs] of [[source,[]],[source,[pair(1)]],[flat,match(source)],
    [cycle,match(source)],[conflict,match(source)]]){
    const r=estimateScale(source,other,pairs);
    assert.equal(r.scale,1);assert.equal(r.samples,0);assert.equal(r.method,'fallback');
    assert.match(r.warnings.join(''),/位移比例.*1/);
  }
});
