import test from 'node:test';
import assert from 'node:assert/strict';
import {repairClipping,scanMotion} from '../deformation.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {animator,parseMotion} from '../motion.mjs';
import {garment} from './garment.mjs';

// Each row is a frame, each column a material against the same flat obstacle.
// A character represents one triangle, crossing (x), coplanar (c) or clear (.).
function scene(rows){
  const firstFrame=11,materials=[{index:0,name:'plane',first:0,count:1,alpha:1}];
  let faces=1;
  for(let i=0;i<rows[0].length;i++){
    const count=Math.max(...rows.map(row=>row[i].length));
    materials.push({index:i+1,name:'m'+(i+1),first:faces,count,alpha:1});
    faces+=count;
  }
  function pose(frame){
    const row=rows[frame-firstFrame],out=new Float32Array(faces*9);
    out.set([-6,-4,0,6,-4,0,0,6,0]);
    for(let i=0;i<row.length;i++){
      const {first,count}=materials[i+1];
      for(let j=0;j<count;j++){
        const marker=row[i][j],x=j%3*.6,z=marker==='c'?0:.25;
        out.set([x-.2,0,z,x+.2,0,z,x,.4,marker==='x'?-z:z],9*(first+j));
      }
    }
    return out;
  }
  const model={materials,indices:Uint32Array.from({length:3*faces},(_,i)=>i),positions:pose(firstFrame)};
  const animation={pose,info:{lastKey:firstFrame+rows.length-1}};
  return {model,animation,firstFrame};
}
function scan(rows,options={}){
  const {model,animation,firstFrame}=scene(rows);
  return scanMotion(model,animation,{start:firstFrame,materials:[0],limit:20,epsilon:1e-5,...options}).result;
}

test('events split per material pair on missed frames, retain absolute endpoints and per-frame counts',()=>{
  const rows=[['xx','.'],['x','x'],['.','x'],['x','.'],['.','.'],['x','x']];
  const r=scan(rows);
  assert.equal(r.eventCount,5);
  assert.deepEqual(r.events[0],{a:0,b:1,nameA:'plane',nameB:'m1',start:11,end:12,frames:2,
    peakFrame:11,peak:2,total:3,coplanar:0});
  assert.deepEqual(r.events.map(e=>[e.b,e.start,e.end,e.total]),[
    [1,11,12,3],[2,12,13,2],[1,14,14,1],[1,16,16,1],[2,16,16,1]
  ]);
  assert.equal(r.events.reduce((n,e)=>n+e.total,0),r.total);
  assert.deepEqual(r.pairs[0],{a:0,b:1,nameA:'plane',nameB:'m1',firstFrame:11,frames:4,peak:2});
  const clipped=scan(rows,{start:12,end:12});
  assert.equal(clipped.eventCount,2);
  assert(clipped.events.every(e=>e.start===12&&e.end===12&&e.peakFrame===12&&e.frames===1));
});

test('coplanar contacts are opt-in and break peak ties by area-overlap count, then earliest frame',()=>{
  const rows=[['cc'],['x'],['xc'],['xc'],['cc']];
  const mixed=scan(rows,{includeCoplanar:true});
  assert.deepEqual(mixed.events,[{a:0,b:1,nameA:'plane',nameB:'m1',start:11,end:15,frames:5,
    peakFrame:13,peak:1,total:3,coplanar:6}]);
  const strict=scan(rows);
  assert.deepEqual(strict.events,[{...mixed.events[0],start:12,end:14,frames:3,peakFrame:12,coplanar:0}]);
  const flat=[['c'],['ccc'],['cc']];
  assert.deepEqual(scan(flat,{includeCoplanar:true}).events,[{...mixed.events[0],end:13,frames:3,
    peakFrame:12,peak:0,total:0}]);
  assert.equal(scan(flat).eventCount,0);
  assert.deepEqual(scan(flat).events,[]);
});

test('limited event ranking prefers peak, cumulative crossings and duration with stable numeric ties',()=>{
  const rows=[
    ['x','xx','xx','xx','xxx','xx','xx'],
    ['x','x','x','x','.','.','.'],
    ['x','.','c','x','.','.','.'],
    ['x','.','.','.','.','.','.'],
    ['x','.','.','.','.','.','.']
  ];
  const opts={includeCoplanar:true},r=scan(rows,{...opts,limit:5});
  assert.equal(r.eventCount,7);
  assert.deepEqual(r.events.map(e=>e.b),[5,4,3,2,6]);
  assert.deepEqual(r.events,scan(rows,opts).events.slice(0,5));
  assert.equal(r.pairs[0].b,1);
});

test('event counts survive sparse long motions and the static 100-pair output cap',()=>{
  const rows=Array.from({length:1800},(_,i)=>[i===1799?'xx':i%2?'x':'.']);
  const r=scan(rows,{limit:2});
  assert.equal(r.eventCount,900);
  assert.deepEqual(r.events.map(e=>e.start),[1810,12]);
  const many=scan([Array(101).fill('x'),[...Array(100).fill('.'),'x']],{limit:1});
  assert.equal(many.eventCount,101);
  assert.equal(many.events[0].b,101);
  assert.equal(many.events[0].frames,2);
});

test('recording keeps draw-vertex offsets and complete counts for ranked material pairs only',()=>{
  const {model,animation,firstFrame}=scene([['x','xc'],['.','.'],['.','xx']]);
  const opts={start:firstFrame,materials:[0],limit:1,epsilon:1e-5,includeCoplanar:true};
  assert.equal(scanMotion(model,animation,opts).sequence,undefined);
  const {sequence,result}=scanMotion(model,animation,{...opts,reportPath:true});
  assert.equal(result.events[0].b,2);
  assert.deepEqual(sequence.ranges,[{'0/2':[2,8]},{},{'0/2':[0,4]}]);
  assert.deepEqual(sequence.pairCounts,[{'0/2':[1,1]},{},{'0/2':[2,0]}]);
  assert.deepEqual(sequence.omittedSegments,[0,0,0]);
});

test('the replay segment cap drops empty ranges without overstating the geometry drawn',()=>{
  const {model,animation,firstFrame}=scene([['x'.repeat(12001),'x']]);
  const {sequence,result}=scanMotion(model,animation,{start:firstFrame,materials:[0],limit:2,epsilon:1e-5,reportPath:true});
  assert.equal(result.eventCount,2);
  assert.equal(result.omittedSegments,2);
  assert.deepEqual(sequence.omittedSegments,[2]);
  assert.deepEqual(sequence.ranges,[{'0/1':[0,24000]}]);
  assert.deepEqual(sequence.pairCounts,[{'0/1':[12001,0]}]);
});

test('self-contact runs split when the posed material collapses and recovers',()=>{
  const {model,animation,firstFrame}=scene([['x'],['x'],['x']]);
  model.materials=[{...model.materials[0],count:2}];
  const pose=animation.pose;
  animation.pose=f=>f===12?pose(f).fill(0):pose(f);
  const {sequence,result}=scanMotion(model,animation,{start:firstFrame,includeSelf:true,limit:5,epsilon:1e-5,reportPath:true});
  assert.deepEqual(result.events.map(e=>[e.a,e.b,e.start,e.end]),[[0,0,11,11],[0,0,13,13]]);
  assert.deepEqual(sequence.ranges,[{'0/0':[0,2]},{},{'0/0':[0,2]}]);
});

test('repair comparison retains the union of event pairs even when the top pair changes',()=>{
  const {model}=scene([['xx','x']]);
  model.skin={normals:new Float32Array(model.positions.length)};
  const {result,sequence,previous}=repairClipping(model,null,{start:0,materials:[1,2],against:[0],limit:1,
    epsilon:1e-5,reportPath:true,pins:[9,10,11],margin:.05,maxDisplacement:.8,smoothing:0,passes:2});
  assert.equal(result.before.eventCount,2);
  assert.equal(result.before.events[0].b,1);
  assert.equal(result.eventCount,1);
  assert.equal(result.events[0].b,2);
  assert.deepEqual(previous.ranges,[{'0/1':[0,4],'0/2':[4,2]}]);
  assert.deepEqual(previous.pairCounts,[{'0/1':[2,0],'0/2':[1,0]}]);
  assert.deepEqual(sequence.ranges,[{'0/2':[0,2]}]);
  assert.deepEqual(sequence.pairCounts,[{'0/2':[1,0]}]);
});

test('VMD repair exposes matching before/after events with and without in-memory replay',()=>{
  const {pmx,vmd,pins}=garment(),model=parsePmx(pmx,{deform:true}),animation=animator(model,parseMotion(vmd));
  const opts={start:0,materials:[1,2],against:[0],epsilon:1e-5,limit:5,pins,margin:.05,
    maxDisplacement:.8,smoothing:.35,passes:3};
  const original=scanMotion(model,animation,opts).result;
  assert(original.eventCount>0);
  for(const reportPath of [false,true]){
    const {result}=repairClipping(model,animation,{...opts,reportPath});
    assert.equal(result.before.eventCount,original.eventCount);
    assert.deepEqual(result.before.events,original.events);
    assert.equal(result.total,0);
    assert.equal(result.eventCount,0);
    assert.deepEqual(result.events,[]);
  }
});
