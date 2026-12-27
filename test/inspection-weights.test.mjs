import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectMotion} from '../motion-inspection.mjs';
import {simulateCloth} from '../cloth.mjs';
import {parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {garment} from './garment.mjs';

// The first two panels share vertices 2 and 3. Vertex 1 repeats bone 0
// in two slots. The last panel is the only one directly weighted to Root.
function panel(){
  const slots=[
    [[0,.9],[1,.1]],[[0,.45],[2,.1],[0,.45]],[[1,.93],[2,.07]],
    [[2,.98],[1,.02]],[[3,.5],[4,.5]],[[5,1]],[[5,1]]
  ];
  const links=new Int32Array(28).fill(-1),weights=new Float32Array(28);
  slots.forEach((row,v)=>row.forEach(([id,w],k)=>{links[4*v+k]=id;weights[4*v+k]=w;}));
  return {
    name:'Panel',version:2,bodies:[],joints:[],softMeshes:[],morphs:[],
    positions:new Float32Array([0,2,0,1,2,0,0,1,0,1,1,0,0,0,0,1,0,0,1,-1,0]),
    indices:Uint32Array.from([0,1,2,2,1,3,3,2,4,4,5,6]),
    materials:[[0,2],[2,1],[3,1]].map(([first,count],index)=>({index,first,count,flags:0})),
    bones:['Rail A','Rail B','Rail C','Tie','Tie','Root'].map((name,i)=>({name,parent:i===5?-1:5})),
    skin:{links,weights}
  };
}
const inspect=(model,options={})=>inspectMotion(model,null,{section:'weights',materials:[0,1],...options}).result;
const pinCount=(model,materials,pinWeight,index=0)=>simulateCloth(model,null,null,{
  materials,pinBones:[index],pinWeight,start:0,end:0,substeps:1,iterations:1,gravity:[0,0,0],wind:[0,0,0]
}).result.bonePinCount;

test('direct weight inventory counts unique vertices and sums repeated bone slots like cloth pinning',()=>{
  const model=panel(),before=structuredClone(model),r=inspect(model);
  assert.equal(r.selectedVertices,5);assert.equal(r.pinWeight,.9);assert.deepEqual(r.materials,[0,1]);
  assert.deepEqual(r.items,[
    {index:0,name:'Rail A',vertices:2,qualifyingVertices:2,maxWeight:.9},
    {index:1,name:'Rail B',vertices:3,qualifyingVertices:1,maxWeight:.93},
    {index:2,name:'Rail C',vertices:3,qualifyingVertices:1,maxWeight:.98},
    {index:3,name:'Tie',vertices:1,qualifyingVertices:0,maxWeight:.5},
    {index:4,name:'Tie',vertices:1,qualifyingVertices:0,maxWeight:.5}
  ]);
  assert.deepEqual(model,before);
  for(const row of r.items.filter(row=>row.qualifyingVertices)){
    assert.equal(row.qualifyingVertices,pinCount(model,r.materials,r.pinWeight,row.index));
  }
});

test('weights sort by qualifying count, coverage and index before filtering and paging',()=>{
  const model=panel(),r=inspect(model,{materials:[1,0],pinWeight:1});
  assert.deepEqual(r.items.map(row=>row.index),[1,2,0,3,4]);
  assert(r.items.every(row=>row.qualifyingVertices===0));
  const first=inspect(model,{filter:'RAiL',offset:1,limit:1});
  assert.equal(first.total,3);assert.equal(first.nextOffset,2);assert.equal(first.items[0].index,1);
  assert.equal(first.selectedVertices,5);
  const last=inspect(model,{filter:'rail',offset:first.nextOffset,limit:1});
  assert.equal(last.items[0].index,2);assert.equal(last.nextOffset,null);
  const subset=inspect(model,{materials:[1],filter:'Tie',pinWeight:.5});
  assert.equal(subset.selectedVertices,3);
  assert.deepEqual(subset.items.map(row=>[row.index,row.qualifyingVertices]),[[3,1],[4,1]]);
});

test('inspecting an original PMX and VMD keeps motion diagnostics and source bytes intact',()=>{
  const {pmx,vmd}=garment(),model=parsePmx(pmx,{deform:true}),motion=parseMotion(vmd);
  const originalPmx=Buffer.from(pmx),originalVmd=Buffer.from(vmd);
  const summary=inspectMotion(model,motion).result;
  const r=inspectMotion(model,motion,{section:'weights',materials:[1,2]}).result;
  assert.deepEqual(r.motion,summary.motion);assert.deepEqual(r.model,summary.model);
  assert.equal(r.selectedVertices,609);
  assert.deepEqual(r.items,[{index:1,name:'Rail',vertices:609,qualifyingVertices:609,maxWeight:1}]);
  assert.deepEqual(pmx,originalPmx);assert.deepEqual(vmd,originalVmd);
});

test('weight inspection rejects missing, duplicate and non-triangle selections or invalid thresholds',()=>{
  const model=panel();
  for(const materials of [undefined,[],[0,0],[1.5]])assert.throws(()=>inspect(model,{materials}),/materials/);
  for(const pinWeight of [0,-.01,1.01,NaN])assert.throws(()=>inspect(model,{pinWeight}),/pinWeight/);
  assert.throws(()=>inspect(model,{materials:[3]}),/三角面/);
  model.materials[1].flags=0x40;
  assert.throws(()=>inspect(model),/三角面/);
});

test('duplicate slots agree with the solver at full and fractional float32 thresholds',()=>{
  for(const [weights,pinWeight,expected] of [
    [[.01,.21,.78,0],1,1],[[.02,.78,0,.2],.8,1],
    [[.02,.77999,0,.20001],.8,0],[[.7999999523162842,0,0,.2000000476837158],.8,0]
  ]){
    const model=panel();
    model.skin.links.set([0,0,0,1,1,1,1,1]);
    model.skin.weights.set(weights);
    const r=inspect(model,{pinWeight,filter:'Rail A'}),[row]=r.items;
    assert.equal(row.vertices,1);assert.equal(row.qualifyingVertices,expected);
    const solve=()=>pinCount(model,r.materials,pinWeight);
    if(expected){
      assert.equal(row.maxWeight,pinWeight);
      assert.equal(solve(),expected);
    }else{
      assert(row.maxWeight<pinWeight);
      assert.throws(solve,/没有达到 pinWeight/);
    }
  }
});

test('BDEF2 and SDEF second weights use the precision of the stored first slot',()=>{
  // Replace the swatch's first BDEF1 record. It has no extra UVs and
  // uses four-byte bone indices. All other fabric vertices stay on Rail.
  const {pmx}=garment(),at=parsePmx(pmx,{deform:true}).skin.offsets[0]+32;
  const materials=[1,2];
  for(const kind of [1,3]){
    function read(first,left=1,right=0){
      const record=Buffer.alloc(kind===3?49:13);
      record[0]=kind;record.writeInt32LE(left,1);record.writeInt32LE(right,5);
      record.writeFloatLE(first,9);
      return parsePmx(Buffer.concat([pmx.subarray(0,at),record,pmx.subarray(at+5)]),{deform:true});
    }
    for(const [first,pinWeight] of [[.8,.2],[.99,.01],[.09,.91]]){
      const model=read(first);
      const {items}=inspect(model,{materials,pinWeight,filter:'Form'});
      assert.deepEqual(items,[{index:0,name:'Form',vertices:1,qualifyingVertices:1,maxWeight:pinWeight}]);
      assert.equal(pinCount(model,materials,pinWeight),1);
    }
    // A first slot one float32 step above 0.8 leaves less than 0.2.
    const below=read(.8000000715255737);
    const [row]=inspect(below,{materials,pinWeight:.2,filter:'Form'}).items;
    assert.equal(row.qualifyingVertices,0);assert(row.maxWeight<.2);
    assert.throws(()=>pinCount(below,materials,.2),/没有达到 pinWeight/);
    const zero=read(1);
    assert.equal(inspect(zero,{materials,pinWeight:1e-100,filter:'Form'}).total,0);
    assert.throws(()=>pinCount(zero,materials,1e-100),/没有达到 pinWeight/);
    assert.equal(pinCount(read(.8,0,0),materials,1),1);
  }
});

test('equal PMX direct and derived weights report the same maximum in either order',()=>{
  for(const swap of [false,true]){
    const model=panel(),a=swap?4:0,b=4-a;
    model.skin.kind=new Uint8Array(7).fill(1);
    model.skin.links.set([1,0,-1,-1],a);
    model.skin.weights.set([.8,1-Math.fround(.8),0,0],a);
    model.skin.links.set([0,1,-1,-1],b);
    model.skin.weights.set([1-Math.fround(.8),.8,0,0],b);
    const [row]=inspect(model,{pinWeight:.2,filter:'Rail A'}).items;
    assert.equal(row.qualifyingVertices,1);
    assert.equal(row.maxWeight,.2);
  }
});

test('static cloth and weight inspection validate all nonzero slots in the selection',()=>{
  for(const [index,weight] of [[0,-.2],[8,.1],[-1,.1],[1,NaN]]){
    const model=panel();
    model.skin.links.set([0,index,1,-1]);
    model.skin.weights.set([.9,weight,.1,0]);
    assert.throws(()=>inspect(model),/顶点权重或骨骼引用无效，索引 0/);
    assert.throws(()=>pinCount(model,[0,1],.9),/顶点权重或骨骼引用无效，索引 0/);
  }
  const model=panel();
  model.skin.links[2]=8; // A zero-weight padding slot needs no bone.
  assert.equal(pinCount(model,[0,1],.9),2);
  assert.equal(inspect(model,{filter:'Rail A'}).items[0].qualifyingVertices,2);
});
