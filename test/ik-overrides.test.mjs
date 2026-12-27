import test from 'node:test';
import assert from 'node:assert/strict';
import {applyIkOverrides} from '../ik-overrides.mjs';

function fixture(){
  return {raw:Buffer.from('original PMX bytes'),positions:new Float32Array(3),bones:[
    {name:'Root',parent:-1},
    {name:'Hip',parent:0},
    {name:'Knee',parent:7,localAxes:{x:[0,0,-1],z:[1,0,0]}},
    {name:'Foot',parent:2},
    {name:'Goal',parent:0,ik:{target:3,loops:8,angle:.5,links:[
      {id:2,min:[-1,0,0],max:[0,0,0]},{id:1}
    ]}},
    {name:'Other goal',parent:-1,ik:{target:3,links:[{id:2}]}},
    {name:'Unrelated',parent:0},
    {name:'Helper',parent:1}
  ]};
}
const patch=changes=>({model:'source',controller:4,link:2,min:[-90,0,0],max:[0,0,0],space:'model',...changes});
function freeze(value){
  if(value&&typeof value==='object'&&!ArrayBuffer.isView(value)){
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

test('IK overrides copy only the requested chain and preserve wrapped angles and PMX bytes',()=>{
  const model=freeze(fixture()),before=structuredClone(model);
  const rows=freeze([patch({min:[170,-360,0],max:[-170,360,90],space:'local'})]);
  const out=applyIkOverrides(model,'source',rows);
  assert.notEqual(out,model);
  assert.notEqual(out.bones,model.bones);
  assert.equal(out.raw,model.raw);
  assert.equal(out.positions,model.positions);
  for(const [i,b] of model.bones.entries())if(i!==4)assert.equal(out.bones[i],b);
  const original=model.bones[4],edited=out.bones[4];
  assert.notEqual(edited,original);
  assert.notEqual(edited.ik,original.ik);
  assert.notEqual(edited.ik.links,original.ik.links);
  assert.equal(edited.ik.links[1],original.ik.links[1]);
  assert.deepEqual(edited.ik,{target:3,angle:.5,loops:8,links:[
    {id:2,min:[170*Math.PI/180,-2*Math.PI,0],max:[-170*Math.PI/180,2*Math.PI,Math.PI/2],space:'local'},
    {id:1}
  ]});
  assert.equal(applyIkOverrides(out,'source',rows),out);
  assert.deepEqual(applyIkOverrides(model,'source',rows),out);
  assert.deepEqual(structuredClone(model),before);
});

test('source and target can override the same IDs independently, including shared links and skipped parents',()=>{
  const model=fixture();
  const rows=[patch(),patch({model:'target',min:[0,-45,0]}),
    patch({link:1,min:[0,0,0]}),patch({controller:5,max:[90,0,0]})];
  const source=applyIkOverrides(model,'source',rows),target=applyIkOverrides(model,'target',rows);
  const [knee,hip]=source.bones[4].ik.links;
  assert.deepEqual(knee.min,[-Math.PI/2,0,0]);
  assert.deepEqual(hip,{id:1,min:[0,0,0],max:[0,0,0],space:'model'});
  assert.deepEqual(source.bones[5].ik.links[0].max,[Math.PI/2,0,0]);
  assert.deepEqual(target.bones[4].ik.links[0].min,[0,-Math.PI/4,0]);
  assert.equal(target.bones[5],model.bones[5]);
  assert.equal(target.bones[4].ik.links[1],model.bones[4].ik.links[1]);
  rows[0].max[0]=1;
  assert.deepEqual(knee.max,[0,0,0]);
});

test('empty and unrelated overrides leave the model untouched and skip irrelevant validation',()=>{
  const model=fixture();
  model.bones[5].ik.target=99;
  assert.equal(applyIkOverrides(model,'source'),model);
  assert.equal(applyIkOverrides(model,'source',[]),model);
  assert.equal(applyIkOverrides(model,'source',[patch({model:'target',link:100})]),model);
  assert.equal(applyIkOverrides(model,'source',[patch()]).bones[5],model.bones[5]);
});

test('a root at bone zero is a valid link even when the chain omits intermediate joints',()=>{
  const model=fixture();
  model.bones[4].ik.links=[{id:0}];
  const out=applyIkOverrides(model,'source',[patch({link:0})]);
  assert.deepEqual(out.bones[4].ik.links,[{id:0,min:[-Math.PI/2,0,0],max:[0,0,0],space:'model'}]);
});

test('invalid IK addresses, duplicates and invalid limit spaces are rejected without partial mutation',()=>{
  const model=freeze(fixture()),before=structuredClone(model);
  const apply=rows=>applyIkOverrides(model,'source',rows);
  assert.throws(()=>applyIkOverrides(model,'both',[]),/side/);
  assert.throws(()=>applyIkOverrides({},'source',[patch()]),/骨骼数据/);
  assert.throws(()=>apply({}),/数组/);
  assert.throws(()=>apply([patch({model:'other'})]),/model/);
  for(const key of ['controller','link'])for(const id of [-1,8,1.5,'2',NaN,undefined])
    assert.throws(()=>apply([patch({[key]:id})]),/索引/);
  assert.throws(()=>apply([patch({controller:1})]),/IK 链/);
  assert.throws(()=>apply([patch({link:0})]),/不在 IK 链/);
  assert.throws(()=>apply([patch(),patch({space:'local'})]),/重复/);
  assert.throws(()=>apply([patch({space:'world'})]),/坐标系/);
  assert.throws(()=>apply([patch(),patch({link:1,space:'local'})]),/source IK 控制骨 4 的链骨 1.*局部轴/);
  assert.deepEqual(structuredClone(model),before);
});

test('IK angles require three finite numbers in degrees on each side of the interval',()=>{
  for(const key of ['min','max'])for(const values of [
    undefined,null,{},[0,0],[0,0,0,0],new Array(3),[NaN,0,0],[0,Infinity,0],[0,0,'1'],[-360.01,0,0],[0,0,361]
  ])assert.throws(()=>applyIkOverrides(fixture(),'source',[patch({[key]:values})]),new RegExp(key));
});

test('IK links must occur once and be strict parent ancestors of a valid effector',()=>{
  for(const [change,error] of [
    [b=>{b[4].ik.links.push({id:2});},/重复/],
    [b=>{b[4].ik.links[1].id=99;},/索引/],
    [b=>{b[4].ik.target=-1;},/目标索引/],
    [b=>{b[4].ik.target=2;},/祖先/],
    [b=>{b[3].parent=6;b[3].grant={source:2,factor:1};},/祖先/],
    [b=>{b[3].parent=100;},/父骨索引/],
    [b=>{b[2].parent=3;},/循环/],
    [b=>{b[0].parent=1;},/循环/],
    [b=>{b[2].localAxes.z=[0,0,5];},/局部轴/]
  ]){
    const model=fixture();
    change(model.bones);
    assert.throws(()=>applyIkOverrides(freeze(model),'source',[patch({space:'local'})]),error);
  }
});
