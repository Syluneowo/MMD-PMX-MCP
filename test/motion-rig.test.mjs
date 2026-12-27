import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectRig} from '../motion-rig.mjs';
import {applyIkOverrides} from '../ik-overrides.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {compactTarget} from './retarget-fixture.mjs';

const bone=(name,parent,y,extra)=>({name,parent,position:[0,y,0],bits:26,...extra});
const goal=(name,target,links)=>bone(name,-1,0,{bits:62,ik:{target,loops:12,angle:Math.fround(Math.PI/4),links}});
function rig(){
  return {name:'Study',bones:[
    bone('左足',-1,7),bone('左ひざ',0,4,{localAxes:{x:[0,1,0],z:[0,0,1]}}),
    bone('左足首',1,1),bone('左つま先',2,0),
    goal('左足ＩＫ',2,[{id:1,min:[Math.fround(-Math.PI/2),0,0],max:[0,0,0]},{id:0}]),
    goal('左つま先ＩＫ',3,[{id:2,min:[-1,-1,0],max:[1,1,0]}]),
    bone('右腕',-1,4),bone('右腕捩',6,3),bone('右ひじ',7,2),
    bone('右腕捩１',6,3.5,{bits:0x102,grant:{source:7,factor:.25}})
  ]};
}

test('summary and each page preserve model-wide stats and original PMX indices',()=>{
  const model=rig(),before=structuredClone(model);
  const stats={name:'Study',bones:10,twistChains:1,ikControllers:2,limitedLinks:2,legs:1,warnings:[]};
  assert.deepEqual(inspectRig(model),{...stats,section:'summary',total:0,offset:0,limit:50,nextOffset:null,items:[]});
  for(const section of ['twist','ik','legs']){
    const all=inspectRig(model,{section});
    assert.deepEqual(JSON.parse(JSON.stringify(all)),all);
    for(let offset=0;offset<=all.total+1;offset++){
      const page=inspectRig(model,{section,offset,limit:1});
      assert.deepEqual(page,{...stats,section,total:all.total,offset,limit:1,
        nextOffset:offset+1<all.total?offset+1:null,items:all.items.slice(offset,offset+1)});
    }
  }
  assert.deepEqual(model,before);
});

test('an IK page follows controller and link order with bone numbers ready for overrides',()=>{
  const model=rig();
  const {items,total}=inspectRig(model,{section:'ik'});
  assert.equal(total,3);
  assert.deepEqual(items[0],{controller:4,controllerName:'左足ＩＫ',target:2,targetName:'左足首',
    joint:1,jointName:'左ひざ',link:1,linkIndex:0,linkCount:2,loops:12,angleDegrees:45,
    limited:true,limitType:'hinge',hingeAxis:'x',minDegrees:[-90,0,0],maxDegrees:[0,0,0],
    hasLocalAxes:true,localAxesValid:true});
  assert.deepEqual(items.map(r=>[r.controller,r.linkIndex,r.link,r.limitType,r.hingeAxis]),[
    [4,0,1,'hinge','x'],[4,1,0,'free',null],[5,0,2,'range',null]
  ]);
  assert.equal(items[1].minDegrees,null);
  assert.equal(items[1].hasLocalAxes,false);
  assert.equal(items[1].localAxesValid,null);
  items[0].minDegrees[0]=0;
  assert.equal(model.bones[4].ik.links[0].min[0],Math.fround(-Math.PI/2));
  model.bones[5].ik.links=[
    {id:2,min:[0,0,0],max:[0,0,0]},
    {id:2,min:[0,Math.PI/2,0],max:[0,-Math.PI/2,0]},
    {id:2,min:[0,0,0],max:[0,0,Math.PI/4]}
  ];
  assert.deepEqual(inspectRig(model,{section:'ik',offset:2}).items.map(r=>[r.limitType,r.hingeAxis,r.maxDegrees]),[
    ['locked',null,[0,0,0]],['hinge','y',[0,-90,0]],['hinge','z',[0,0,45]]
  ]);
});

test('a reported controller and link address the same joint in a local-space override',()=>{
  const model=rig(),[knee]=inspectRig(model,{section:'ik',limit:1}).items;
  const patched=applyIkOverrides(model,'target',[{model:'target',controller:knee.controller,link:knee.link,
    min:knee.minDegrees,max:[15,0,0],space:'local'}]);
  const [edit,hip]=inspectRig(patched,{section:'ik'}).items;
  assert.deepEqual(edit,{...knee,maxDegrees:[15,0,0]});
  assert.equal(hip.joint,0);assert.equal(hip.limited,false);
  assert.deepEqual(inspectRig(model,{section:'ik'}).items[0],knee);
});

test('leg rows include toe and controller references and work on a parsed PMX skeleton',()=>{
  assert.deepEqual(inspectRig(rig(),{section:'legs'}).items,[{side:'left',length:6,
    hip:0,hipName:'左足',knee:1,kneeName:'左ひざ',ankle:2,ankleName:'左足首',toe:3,toeName:'左つま先',
    controller:4,controllerName:'左足ＩＫ'}]);
  const model=parsePmx(compactTarget(),{deform:true,skeleton:true}),raw=Buffer.from(model.raw);
  const page=inspectRig(model,{section:'legs',offset:1,limit:1});
  assert.equal(page.total,2);assert.equal(page.items[0].side,'right');
  assert.ok(Math.abs(page.items[0].length-9)<1e-6);
  assert.equal(page.items[0].controller,null);assert.equal(page.items[0].controllerName,null);
  assert.deepEqual(model.raw,raw);
});

test('serial twist helpers and grant followers keep separate counts and bounded previews',()=>{
  assert.deepEqual(inspectRig(rig(),{section:'twist'}).items,[{
    side:'right',segment:'UpperArm',start:6,startName:'右腕',end:8,endName:'右ひじ',
    helperCount:1,helpers:[{index:7,name:'右腕捩'}],followCount:1,
    follows:[{index:9,name:'右腕捩１',source:7,sourceName:'右腕捩',factor:.25}]
  }]);
  const bones=[bone('左腕',-1,0)];
  for(let i=1;i<=20;i++)bones.push(bone('左腕捩'+i,i-1,i));
  bones.push(bone('左ひじ',20,21));
  for(let i=1;i<=21;i++)bones.push(bone('左腕捩'+(20+i),0,1,{bits:0x102,grant:{source:1,factor:.5}}));
  const [row]=inspectRig({name:'Twists',bones},{section:'twist'}).items;
  assert.equal(row.helperCount,20);assert.equal(row.helpers.length,16);assert.ok(row.helpersTruncated);
  assert.equal(row.followCount,21);assert.equal(row.follows.length,16);assert.ok(row.followsTruncated);
});

test('long labels and many links stay bounded without splitting a surrogate or changing a label',()=>{
  const prefix='骨'.repeat(119),long=prefix+'🦴'+'x'.repeat(5000);
  const model={name:long,bones:[bone(long,-1,0),goal(long+'B',0,Array.from({length:1024},()=>({id:0})))]};
  const page=inspectRig(model,{section:'ik',offset:1000,limit:3});
  assert.equal(page.total,1024);assert.equal(page.nextOffset,1003);
  assert.equal(page.warnings.filter(w=>w.includes('重复关节')).length,1);
  assert.equal(page.name,prefix);assert.equal(page.nameTruncated,true);
  for(const key of ['controllerName','jointName','targetName']){
    assert.equal(page.items[2][key],prefix);assert.equal(page.items[2][key+'Truncated'],true);
  }
  assert.equal(model.bones[0].name,long);
});

test('invalid ranges, references and axes warn even when off the requested page',()=>{
  const model=rig();
  model.bones[1].localAxes.z=[0,1,0];
  model.bones[5].ik.target=999;
  model.bones[5].ik.links=[{id:-1,min:[0,1,0]},{id:43,min:[NaN,0,0],max:[0,0,0]}];
  model.bones.push(goal('Empty',3,[]));
  const {items,warnings,limitedLinks,ikControllers}=inspectRig(model,{section:'ik'});
  assert.equal(ikControllers,3);assert.equal(limitedLinks,1);
  assert.equal(items[0].hasLocalAxes,true);assert.equal(items[0].localAxesValid,false);
  assert.equal(items[2].joint,-1);assert.equal(items[2].jointName,null);
  assert.equal(items[2].targetName,null);assert.equal(items[3].limitType,'invalid');
  assert.equal(items[3].minDegrees,null);assert.equal(items[3].hingeAxis,null);
  for(const token of ['局部轴','目标','关节骨骼','上下限','没有链节'])assert.ok(warnings.some(w=>w.includes(token)));
  assert.deepEqual(inspectRig(model,{section:'ik',limit:1}).warnings,warnings);
  assert.deepEqual(inspectRig(model).warnings,warnings);
});

test('empty skeletons page cleanly and invalid requests fail before rig detection',()=>{
  const model={name:'Empty',bones:[]};
  for(const section of ['summary','twist','legs','ik']){
    const page=inspectRig(model,{section});
    assert.equal(page.total,0);assert.equal(page.nextOffset,null);assert.deepEqual(page.items,[]);
  }
  for(const options of [{section:'bones'},{offset:-1},{offset:.2},{limit:0},{limit:101},{limit:Infinity}])
    assert.throws(()=>inspectRig(model,options),/section|offset|limit/);
  for(const bad of [{},{bones:[null]},{bones:[goal('Invalid',0,null)]},{bones:[goal('Invalid',0,[null])]}])
    assert.throws(()=>inspectRig(bad),/PMX/);
});
