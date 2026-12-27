import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePmx} from '../pmx-reader.mjs';
import {parseMotion} from '../motion.mjs';
import {makeVmd} from '../vmd.mjs';
import {inspectMotion} from '../motion-inspection.mjs';
import {garment} from './garment.mjs';

function scene(soft=false){
  const {pmx,vmd}=garment(soft);
  return {model:parsePmx(pmx,{deform:true}),motion:parseMotion(vmd)};
}
function action(bones,morphs=[]){
  return parseMotion(makeVmd({modelName:'Study',camera:[],
    bones:bones.map(([name,frame])=>({name,frame,position:[1,0,0],quaternion:[0,0,0,1]})),
    morphs:morphs.map(([name,frame])=>({name,frame,weight:1}))}));
}
const inspect=(model,motion,section,options={})=>inspectMotion(model,motion,{section,...options}).result;

test('summary gives whole-model counts, VMD span and bind-pose material selection data',()=>{
  const {model,motion}=scene(),before=Buffer.from(model.raw),vmd=Buffer.from(motion.raw);
  const {result:r}=inspectMotion(model,motion);
  assert.equal(r.section,'summary');
  assert.equal(r.model.vertices,1769);
  assert.equal(r.model.triangles,3280);
  assert.equal(r.model.materials,3);
  assert.deepEqual(r.motion.bones,{tracks:2,matched:2,unmatched:0,ambiguous:0,nonGeometric:0});
  assert.deepEqual(r.motion.geometryRange,{start:0,end:48});
  assert.deepEqual(r.materials.map(m=>[m.index,m.triangles,m.vertices,m.sharedVertices]),
    [[0,2160,1160,0],[1,900,513,122],[2,220,218,122]]);
  assert.equal(r.materials[0].bounds.min[1],1);
  assert.equal(r.materials[0].bounds.max[1],5);
  const page=inspect(model,null,'materials',{filter:'ATi',limit:1});
  assert.equal(page.motion,null);
  assert.deepEqual(page.items,[r.materials[1]]);
  assert.equal(page.total,1);assert.equal(page.nextOffset,null);
  assert.deepEqual(model.raw,before);assert.deepEqual(motion.raw,vmd);
  assert.deepEqual(JSON.parse(JSON.stringify(r)),r);
});

test('corner reuse and three materials sharing one vertex count each owner once, including off-page owners',()=>{
  const {model}=scene();
  model.indices=Uint32Array.from([0,1,2,2,1,3, 0,4,5, 5,6,0]);
  model.materials=Array.from({length:10},(_,index)=>({index,name:'Part'+index,alpha:index?0:1,
    flags:index===2?0x40:0,first:[0,2,3][index]??4,count:[2,1,1][index]??0}));
  const r=inspect(model,null,'materials',{limit:4});
  assert.equal(r.total,10);assert.equal(r.nextOffset,4);
  assert.deepEqual(r.items.map(m=>[m.vertices,m.sharedVertices,m.triangleMesh]),
    [[4,1,true],[3,2,true],[3,2,false],[0,0,false]]);
  assert.equal(r.items[3].bounds,null);
  assert.equal(inspect(model,null,'summary').materials.length,8);
  assert.deepEqual(inspect(model,null,'materials',{offset:1,limit:1}).items,[r.items[1]]);
  const end=inspect(model,null,'materials',{offset:25});
  assert.deepEqual(end.items,[]);assert.equal(end.nextOffset,null);
});

test('a completely mismatched action returns diagnostics without constructing an animator',()=>{
  const {model}=scene(),motion=action([['form',4],['form',31]],[['Missing',2400]]);
  const r=inspect(model,motion,'bones',{filter:'FORM',unmatchedOnly:true});
  assert.equal(r.motion.firstKey,4);assert.equal(r.motion.lastKey,2400);
  assert.equal(r.motion.geometryRange,null);
  assert.equal(r.motion.bones.unmatched,1);assert.equal(r.motion.morphs.unmatched,1);
  assert.deepEqual(r.items,[{index:null,name:'form',status:'unmatched',keys:2,firstKey:4,lastKey:31}]);
  assert.ok(r.warnings.some(w=>w.includes('没有可驱动')));
  assert.ok(r.warnings.some(w=>w.includes('1800')));
});

test('track diagnostics separate ambiguous, unweighted and missing tracks before paging',()=>{
  const {model}=scene();
  model.bones.push({...model.bones[0]},{...model.bones[1],name:'Idle'});
  const vmd=action([['Form',0],['Rail',5],['Idle',10],['Absent',41],['Rail',22]]);
  const r=inspect(model,vmd,'bones',{unmatchedOnly:true,limit:2});
  assert.deepEqual(r.motion.bones,{tracks:4,matched:1,nonGeometric:1,ambiguous:1,unmatched:1});
  assert.deepEqual(r.motion.geometryRange,{start:5,end:22});
  assert.equal(r.total,3);assert.equal(r.nextOffset,2);
  assert.deepEqual(r.items.map(v=>v.status),['ambiguous','nonGeometric']);
  assert.deepEqual(r.items[0].indices,[0,2]);assert.equal(r.items[1].index,3);
  const page=inspect(model,vmd,'bones',{unmatchedOnly:true,offset:2,limit:2});
  assert.equal(page.items[0].name,'Absent');assert.equal(page.nextOffset,null);
  const pmx=inspect(model,null,'bones',{filter:'orm'});
  assert.deepEqual(pmx.items.map(v=>[v.index,v.status,v.sameNameCount]),[[0,'model',2],[2,'model',2]]);
});

test('parent, grant and IK dependencies drive weighted descendants and use global bone indices',()=>{
  const {model}=scene(),base=model.bones[1];
  model.bones.push(...['Parent','Grant','Goal','Goal'].map(name=>({...base,name})));
  base.parent=2;model.bones[2].grant={source:3,factor:.3};model.bones[2].bits|=0x100;
  model.bones[4].ik={target:1,angle:1,loops:6,links:[{id:2}]};
  const vmd=action([['Parent',2],['Grant',3],['Goal',5]]);
  vmd.switches.set('Goal',[{frame:4,enabled:true}]);
  const r=inspect(model,vmd,'ik');
  assert.equal(r.motion.bones.matched,2);assert.equal(r.motion.bones.ambiguous,1);
  assert.equal(r.motion.ik.matched,1);assert.equal(r.items[0].index,4);
  assert.equal(r.items[0].target,1);assert.equal(inspect(model,null,'ik').total,1);
  model.bones[5].ik=model.bones[4].ik;
  assert.deepEqual(inspect(model,vmd,'ik').items[0].indices,[4,5]);
});

test('nested groups resolve real vertex and bone offsets, skip UV-only and empty morphs',()=>{
  const {model}=scene();
  // Two terminal offsets and four groups with one child each, 4-byte indices.
  const raw=Buffer.alloc(80);
  raw.writeFloatLE(1,4);raw.writeFloatLE(.25,20);raw.writeFloatLE(1,44);
  for(const [p,child] of [[48,0],[56,2],[64,4],[72,7]]){
    raw.writeInt32LE(child,p);raw.writeFloatLE(1,p+4);
  }
  model.raw=raw;
  model.morphs=[['Slide',1,0],['Lift',2,16],['Group',0,48],['Nested',0,56],
    ['UV',3,0],['OnlyUV',0,64],['Empty',1,0],['Cycle',0,72]]
    .map(([name,kind,start])=>({name,kind,start,length:name==='Empty'?0:1}));
  const vmd=action([],model.morphs.map((m,i)=>[m.name,i]));
  const r=inspect(model,vmd,'morphs',{unmatchedOnly:true});
  assert.equal(r.motion.morphs.matched,4);
  assert.deepEqual(r.items.map(v=>v.name),['UV','OnlyUV','Empty','Cycle']);
  assert.ok(r.warnings.some(w=>w.includes('循环')));
  assert.deepEqual(r.motion.geometryRange,{start:0,end:3});
  assert.equal(inspect(model,null,'morphs',{filter:'nested'}).items[0].geometry,true);
});

test('a group at the depth limit can still drive geometry when addressed directly',()=>{
  const {model}=scene();
  const raw=Buffer.alloc(17*8+16);
  model.raw=raw;
  model.morphs=Array.from({length:17},(_,i)=>{
    raw.writeInt32LE(i+1,i*8);raw.writeFloatLE(1,i*8+4);
    return {name:'Group'+i,kind:0,start:i*8,length:1};
  });
  raw.writeFloatLE(1,17*8+4);
  model.morphs.push({name:'Leaf',kind:1,start:17*8,length:1});
  for(const names of [['Group0','Group1'],['Group1','Group0']]){
    const vmd=action([],names.map((name,i)=>[name,i]));
    const r=inspect(model,vmd,'morphs',{unmatchedOnly:true});
    assert.deepEqual(r.items.map(v=>v.name),['Group0']);
  }
});

test('PMX 2.1 soft body inventory lists material and pin counts without exposing pin arrays',()=>{
  const {model}=scene(true);
  const page=inspect(model,null,'softBodies',{filter:'FAB'});
  assert.equal(page.model.softBodies,1);assert.equal(page.model.version,2.1);
  const [s]=page.items;
  assert.equal(s.materialName,'Satin');assert.equal(s.material,1);assert.equal(s.pins,21);
  assert.equal(s.triangleMesh,true);
  model.softMeshes[0].shape=1;
  assert.equal(inspect(model,null,'softBodies').items[0].triangleMesh,false);
});
