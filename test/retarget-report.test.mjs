import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePmx} from '../pmx-reader.mjs';
import {parseMotion} from '../motion.mjs';
import {makeVmd} from '../vmd.mjs';
import {retargetReport} from '../retarget-report.mjs';
import {garment} from './garment.mjs';

const {pmx,vmd}=garment();
const model=()=>parsePmx(pmx,{deform:true,skeleton:true});
const pair={source:0,target:0,method:'manual',confidence:1};
function action(name,scale){
  const bones=[0,20].map(frame=>({name,frame,position:[scale*frame,0,0],quaternion:[0,0,0,1]}));
  return parseMotion(makeVmd({modelName:'Action',camera:[],bones,morphs:[]}));
}
function payload(html){
  const match=html.match(/<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/);
  assert.ok(match);
  assert(!match[1].includes('<'));
  return JSON.parse(match[1]);
}

test('the same absolute frames drive two independent world-space skeletons',async()=>{
  const source=model(),target=model();
  source.bones[1].parent=0;
  target.bones[0].name='Root';
  const a=action('Form',1),b=action('Root',2);
  const html=await retargetReport(source,target,a,b,{pairs:[pair],scale:2,start:7,end:9});
  const r=payload(html);
  assert.deepEqual(r.frameNumbers,[7,8,9]);
  assert.deepEqual([r.start,r.end,r.step,r.scale],[7,9,1,2]);
  assert.deepEqual(r.source.bones[1],{index:1,name:'Rail',parent:0});
  assert.deepEqual(r.pairs,[pair]);
  for(const [i,f] of r.frameNumbers.entries()){
    assert.deepEqual(r.source.frames[i],[f,3,0,f,5.5,0]);
    assert.deepEqual(r.target.frames[i],[2*f,3,0,0,5.5,0]);
  }
  const single=payload(await retargetReport(source,target,a,b,{pairs:[pair],start:12,end:12}));
  assert.deepEqual(single.frameNumbers,[12]);assert.equal(single.step,1);
  assert.deepEqual(single.source.frames,[[12,3,0,12,5.5,0]]);
});

test('IK switches and mixed group morphs are evaluated without skinning vertices',async()=>{
  const source=model(),target=model(),a=action('Form',0);
  source.skin=target.skin=null;
  source.bones[0].position=[0,0,0];
  Object.assign(source.bones[1],{position:[1,0,0],parent:0});
  source.bones.push({name:'Goal',position:[0,1,0],layer:1,bits:32,parent:-1,
    ik:{target:1,loops:4,angle:Math.PI,links:[{id:0}]}});
  a.switches.set('Goal',[{frame:0,enabled:false},{frame:1,enabled:true}]);
  const raw=target.raw=Buffer.alloc(64);
  raw.writeFloatLE(50,4); // vertex 0
  raw.writeFloatLE(4,20);raw.writeFloatLE(1,44); // bone 0
  raw.writeFloatLE(1,52);raw.writeInt32LE(1,56);raw.writeFloatLE(.5,60);
  target.morphs=[['Vertex',1,0],['Bone',2,16],['Group',0,48]].map(([name,kind,start],i)=>
    ({name,kind,start,length:i===2?2:1}));
  const b=parseMotion(makeVmd({modelName:'Mixed',camera:[],bones:[],
    morphs:[{name:'Group',frame:0,weight:0},{name:'Group',frame:1,weight:.5}]}));
  const r=payload(await retargetReport(source,target,a,b,{pairs:[pair],end:1}));
  assert.deepEqual(r.source.frames.map(f=>f.slice(3,6)),[[1,0,0],[0,1,0]]);
  assert.deepEqual(r.target.frames.map(f=>f.slice(0,3)),[[0,3,0],[1,3,0]]);
});

test('sampling limits both frame count and combined bone count while retaining the last frame',async()=>{
  const source=model(),target=model(),motion=parseMotion(vmd);
  for(const end of [0xffffffff,606]){
    if(end===606)for(let i=0;i<1000;i++)source.bones.push({...source.bones[0],name:'Extra'+i});
    const r=payload(await retargetReport(source,target,motion,motion,{pairs:[pair],start:7,end}));
    const frames=r.frameNumbers;
    assert.equal(frames[0],7);assert.equal(frames.at(-1),end);
    assert(frames.length<=600&&frames.length*(source.bones.length+target.bones.length)<=600000);
    assert(r.step>1);
    for(let i=1;i<frames.length;i++)assert.equal(frames[i],Math.min(end,frames[i-1]+r.step));
    for(const side of [r.source,r.target]){
      assert.equal(side.frames.length,frames.length);
      assert(side.frames.every(f=>f.length===side.bones.length*3));
    }
  }
});

test('payload escapes script terminators and replacement strings and omits paths and extra fields',async()=>{
  const source=model(),target=model(),motion=parseMotion(vmd);
  source.name="</script><i>$& $' $$";
  target.name='C:\\private-only\\output.pmx';
  source.bones[1].name='\\\\private-only\\share';
  source.bones.push({...source.bones[0],name:'骨'.repeat(119)+'🎞'});
  const html=await retargetReport(source,target,motion,motion,{pairs:[{...pair,path:'private-only'}],
    ambiguous:[1],unmatched:[2],combined:[{source:2,target:0,path:'private-only'}],start:0,end:0});
  const r=payload(html);
  assert.equal(r.source.name,source.name);
  assert(!html.includes('private-only'));
  assert.deepEqual(r.pairs,[pair]);
  assert.deepEqual(r.ambiguous,[1]);assert.deepEqual(r.unmatched,[2]);
  assert.deepEqual(r.combined,[{source:2,target:0}]);
  assert.deepEqual(Object.keys(r.source).sort(),['bones','frames','name']);
  assert.equal(r.source.bones[2].name,'骨'.repeat(119));
});

test('invalid ranges and out-of-bounds correspondences never produce an unusable replay',async()=>{
  const source=model(),target=model(),motion=parseMotion(vmd);
  const report=opts=>retargetReport(source,target,motion,motion,{pairs:[pair],...opts});
  for(const options of [{start:-1},{start:7,end:6},{end:.5},{end:2**32}])
    await assert.rejects(report(options),/起止帧/);
  await assert.rejects(report({pairs:[{...pair,target:2}]}),/索引/);
  await assert.rejects(report({combined:[{source:0,target:2}]}),/索引/);
  await assert.rejects(report({excluded:[-1]}),/索引/);
  await assert.rejects(report({ambiguous:[-1]}),/索引/);
  await assert.rejects(report({scale:NaN}),/比例/);
});
