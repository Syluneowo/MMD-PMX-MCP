import test from 'node:test';
import assert from 'node:assert/strict';
import {manualTwists} from '../twist-rules.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {advancedFixture} from './advanced-fixture.mjs';

const bone=(name,parent,t,extra={})=>({name,parent,position:[7+3*t,-2+4*t,4+12*t],bits:0x1a,...extra});
const rig=()=>({bones:[
  bone('Hub',-1,0),bone('Middle',3,1),
  bone('RightKnee',0,.25,{englishName:'LeftArm'}),bone('Sleeve',2,.75,{bits:0x41a,axis:[-6,-8,-24]}),
  bone('Guide',1,1.5),bone('Stop',4,2,{bits:0})
]});
const one=(start,id,end,weight=1)=>({start,end,helpers:[{bone:id,weight}]});
const upper={start:0,end:1,helpers:[{bone:2,weight:.2},{bone:3,weight:.5}]};
const lower=one(1,4,5);

test('manual rules ignore role labels and keep parent order, adjacent chains and partial weights',()=>{
  const model=rig(),rules=[lower,upper];
  model.bones[2].position[2]+=.00001;
  model.bones.push(bone('Goal',-1,2,{ik:{target:5,links:[{id:1},{id:0}]}}));
  const before=structuredClone({model,rules});
  const result=manualTwists(model,rules);
  assert.deepEqual(result,[
    {start:1,end:5,helpers:[4],weights:[1]},
    {start:0,end:1,helpers:[2,3],weights:[.2,.5]}
  ]);
  result[1].helpers.reverse();
  result[1].weights.pop();
  assert.deepEqual({model,rules},before);
  assert.deepEqual(manualTwists(model),[]);
  assert.deepEqual(manualTwists(model,[]),[]);
});

test('parsed PMX fixed-axis helpers are accepted while their grant followers stay outside the chain',()=>{
  const model=parsePmx(advancedFixture().target,{deform:true,skeleton:true});
  assert.deepEqual(manualTwists(model,[one(8,23,9,.45),one(9,24,10)]),[
    {start:8,end:9,helpers:[23],weights:[.45]},
    {start:9,end:10,helpers:[24],weights:[1]}
  ]);
  assert.throws(()=>manualTwists(model,[one(8,27,9)]),/父子/);
});

test('helper count, finite positive shares, their sum and valid PMX indices are required',()=>{
  const model={bones:Array.from({length:19},(_,i)=>bone('b'+i,i-1,i))};
  const chain=n=>({start:0,end:n+1,helpers:Array.from({length:n},(_,i)=>({bone:i+1,weight:1/16}))});
  assert.equal(manualTwists(model,[chain(16)])[0].helpers.length,16);
  const ninths=chain(9);
  for(const h of ninths.helpers)h.weight=1/9;
  assert.deepEqual(manualTwists(model,[ninths])[0].weights,Array(9).fill(1/9));
  for(const rules of [null,{},[null],[chain(0)],[chain(17)],[one(0,1,2),one(0,1,2)]])
    assert.throws(()=>manualTwists(model,rules));
  for(const w of [0,-.01,1.01,NaN,Infinity,'1',null])
    assert.throws(()=>manualTwists(model,[one(0,1,2,w)]));
  const excess=chain(16);
  excess.helpers[15].weight+=.00001;
  assert.throws(()=>manualTwists(model,[excess]),/权重总和/);
  for(const id of [-1,19,.5,'1',NaN,null])for(const rule of [one(id,1,2),one(0,id,2),one(0,1,id)])
    assert.throws(()=>manualTwists(model,[rule]));
});

test('a fixed-axis endpoint can define a segment but cannot start a second one',()=>{
  const model=rig();
  Object.assign(model.bones[1],{bits:0x41a,axis:[0,1,0]});
  model.bones[2].name='腕'.repeat(7)+'1'; // Exactly 15 CP932 bytes.
  assert.equal(manualTwists(model,[upper]).length,1);
  assert.throws(()=>manualTwists(model,[upper,lower]),/twistChains\[1\].*固定轴/);
});

test('all intermediate bones must be listed in order and the entire ancestry must be valid',()=>{
  const model=rig();
  for(const rule of [one(0,2,1),one(0,3,1),one(0,2,0),one(0,4,1),
    {...upper,helpers:[...upper.helpers].reverse()}])
    assert.throws(()=>manualTwists(model,[rule]),/父子|循环/);
  for(const [i,parent] of [[0,1],[0,0],[0,99],[0,-2],[2,3],[3,0],[1,5]]){
    const m=rig();
    m.bones[i].parent=parent;
    assert.throws(()=>manualTwists(m,[upper]),/父子|循环/);
  }
  model.bones[0].parent=6;
  model.bones.push(bone('Root',6,-1));
  assert.throws(()=>manualTwists(model,[upper]),/循环/);
});

test('a start can drive only one chain and helpers cannot double as joints in either order',()=>{
  const model=rig();
  model.bones[3]=bone('Sleeve',2,.75);
  model.bones.push(bone('Branch',0,.5),bone('Tip',6,1),bone('Extra',2,.5),bone('Last',8,1));
  assert.throws(()=>manualTwists(model,[upper,one(0,6,7)]),/主骨.*重复/);
  for(const other of [one(2,8,9),one(3,1,4)]){
    assert.equal(manualTwists(model,[other]).length,1);
    for(const rules of [[upper,other],[other,upper]])
      assert.throws(()=>manualTwists(model,rules),/重叠/);
  }
  for(const id of [0,1])assert.throws(()=>manualTwists(model,[one(0,id,1)]),/重叠/);
});

test('only unique, writable, rotatable main and helper tracks may receive keys',()=>{
  for(const i of [0,2])for(const [change,reason] of [
    [{bits:0x18},/不可旋转/],[{bits:0x22},/IK/],[{ik:{}},/IK/],
    [{grant:{source:1,factor:.5}},/追加/],[{bits:0x102},/追加/],[{bits:0x202},/追加/],
    [{bits:0x2002},/外部亲骨/],[{name:'Guide'},/重名/],[{name:' '},/VMD/],
    [{name:'腕'.repeat(8)},/CP932/],[{name:'A\0B'},/VMD/],[{name:'🌐'},/CP932/]
  ]){
    const model=rig();
    Object.assign(model.bones[i],change);
    assert.throws(()=>manualTwists(model,[upper]),reason);
  }
  for(const ik of [{target:2,links:[]},{target:5,links:[{id:3}]}]){
    const model=rig();
    model.bones.push(bone('Goal',-1,2,{ik}));
    assert.throws(()=>manualTwists(model,[upper]),/IK/);
  }
});

test('a free main joint, a finite segment, in-segment pivots and parallel fixed axes are required',()=>{
  for(const [i,change,reason] of [
    [0,{axis:[3,4,12]},/固定轴/],[0,{bits:0x41a},/固定轴/],
    [1,{position:[7,-2,4]},/长度/],[0,{position:[Infinity,1,0]},/坐标/],
    [2,{position:bone('',0,-.2).position},/位置/],[3,{position:bone('',0,1.2).position},/位置/],
    [2,{position:[8,0,11]},/位置/],[2,{position:[7,NaN,4]},/位置/],
    ...[undefined,[0,0,0],[0,1,0],[3,4,12.1],[NaN,0,0]].map(axis=>[3,{axis},/固定轴/])
  ]){
    const model=rig();
    Object.assign(model.bones[i],change);
    assert.throws(()=>manualTwists(model,[upper]),reason);
  }
});
