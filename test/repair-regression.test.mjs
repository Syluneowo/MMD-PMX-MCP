import test from 'node:test';
import assert from 'node:assert/strict';
import {detectClipping} from '../clipping.mjs';
import {repairClipping,scanMotion} from '../deformation.mjs';

const plane=[[-6,-4,0],[6,-4,0],[0,6,0]];
const fold=[[-.3,-.3,.2],[.3,-.3,.2],[0,.3,-.2]];
const options={start:0,limit:10,epsilon:1e-5,materials:[1],against:[0],smoothing:.35,
  margin:.04,maxDisplacement:.5,passes:3};

// Independent triangles, grouped by material. Use a packed position-only
// buffer to check the exact Float32 bytes written by the repair solver.
function mesh(...groups){
  const positions=Float32Array.from(groups.flat(3));
  const indices=Uint32Array.from({length:positions.length/3},(_,i)=>i);
  let first=0;
  const materials=groups.map((faces,index)=>{
    const m={index,name:'m'+index,first,count:faces.length,alpha:1,flags:0};
    first+=faces.length;
    return m;
  });
  const skin={normals:new Float32Array(positions.length),offsets:indices.map(i=>12*i)};
  return {positions,indices,materials,skin,raw:Buffer.from(positions.buffer)};
}

test('smoothing and projection stay on connected faces regardless of index buffer order',()=>{
  for(const z of [.25,-.05])for(const reverse of [false,true]){
    const loose=[[-2,.4,z],[-1,.4,z],[-1.5,.9,z]];
    const model=mesh([plane],reverse?[loose,fold]:[fold,loose]);
    const offset=reverse?3:6;
    const {result,output}=repairClipping(model,null,{...options,apply:true,smoothing:z<0?0:.35});
    assert.equal(result.before.total,1);
    assert.equal(result.total,0);
    const block=bytes=>bytes.subarray(12*offset,12*(offset+3));
    assert.deepEqual(block(output),block(model.raw));
  }
});

test('motion ranks material pairs across all frames before truncating the summary',()=>{
  const model=mesh([plane],...Array.from({length:101},()=>[fold]));
  const opts={start:0,limit:1,epsilon:1e-5,materials:[0],includeSelf:false};
  const one=detectClipping(model,opts).result;
  assert.equal(one.affectedPairs,101);
  assert.equal(one.pairs.length,100);
  const last=model.positions.slice();
  // Only the final material remains in contact on frame 1.
  for(let i=11;i<last.length-9;i+=3)last[i]+=1;
  const animation={pose:f=>f?last:model.positions,info:{lastKey:1}};
  const {result}=scanMotion(model,animation,opts);
  assert.equal(result.total,102);
  assert.deepEqual(result.pairs,[{a:0,b:101,nameA:'m0',nameB:'m101',frames:2,firstFrame:0,peak:1}]);
});

test('maxDisplacement bounds the stored Float32 positions even far from the origin',()=>{
  for(const origin of [1e6,-1e6]){
    const model=mesh([plane],[fold]);
    for(let i=2;i<model.positions.length;i+=3)model.positions[i]+=origin;
    model.positions[17]=origin-.0625;
    // One representable step here is .0625. Rounding .1 to .125 is unsafe.
    const opts={...options,smoothing:0,margin:.075,maxDisplacement:.1,apply:true};
    const {result,output}=repairClipping(model,null,opts);
    assert.equal(result.total,0);
    assert.equal(output.readFloatLE(17*4),origin);
    assert.equal(result.peakMove,.0625);
    // With a tighter budget, even one step is forbidden.
    assert.throws(()=>repairClipping(model,null,{...opts,maxDisplacement:.05}),/未验证/);
  }
});
