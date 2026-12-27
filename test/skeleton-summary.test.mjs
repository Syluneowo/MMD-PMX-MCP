import test from 'node:test';
import assert from 'node:assert/strict';
import {skeletonSummary} from '../skeleton-summary.mjs';

const rig=(name,names)=>({name,bones:names.map(name=>({name}))});
function fixture(){
  const source=rig('Source',['軸','左腕','飾り','布','左腕','首','髪','右腕','右腕補助']);
  const target=rig('Target',['飾り','首','軸','左腕','右腕','左腕']);
  const pairs=[
    {source:0,target:2,method:'exact',confidence:1},
    {source:5,target:1,method:'manual',confidence:1},
    {source:7,target:4,method:'exact',confidence:1}
  ];
  const match={pairs,ambiguous:[1,4],unmatched:[2,6],excluded:[3,8]};
  const estimate={scale:1.25,method:'boneMedian',samples:2,warnings:['check scale']};
  return {source,target,match,estimate,read:options=>skeletonSummary(source,target,match,estimate,options)};
}

test('skeleton summary keeps global totals, methods and scale on a partial page',()=>{
  const {read}=fixture();
  const page=read({offset:1,limit:1});
  assert.deepEqual(page,{
    sourceName:'Source',targetName:'Target',sourceBones:9,targetBones:6,
    matched:3,ambiguous:2,unmatched:2,excluded:2,unusedTargets:3,methods:{exact:2,manual:1},
    estimatedScale:1.25,scaleMethod:'boneMedian',scaleSamples:2,warnings:['check scale'],
    section:'pairs',offset:1,limit:1,nextOffset:2,total:3,
    items:[{source:5,sourceName:'首',target:1,targetName:'首',method:'manual',confidence:1}]
  });
  const all=read();
  assert.equal(all.offset,0);assert.equal(all.limit,50);assert.equal(all.nextOffset,null);
  assert.deepEqual(all.items.map(r=>[r.source,r.target]),[[0,2],[5,1],[7,4]]);
  assert.deepEqual(JSON.parse(JSON.stringify(all)),all);
});

test('each unpaired section pages by original index and omits the opposite side',()=>{
  const {read,source,target}=fixture();
  for(const [section,indices] of Object.entries({ambiguous:[1,4],unmatched:[2,6],excluded:[3,8],unusedTargets:[0,3,5]})){
    const expected=indices.map(i=>section==='unusedTargets'?
      {target:i,targetName:target.bones[i].name}:{source:i,sourceName:source.bones[i].name});
    for(let offset=0;offset<=indices.length+1;offset++){
      const page=read({section,offset,limit:1});
      assert.equal(page.total,indices.length);
      assert.deepEqual(page.items,expected.slice(offset,offset+1));
      assert.equal(page.nextOffset,offset+1<indices.length?offset+1:null);
      assert.deepEqual(page.methods,{exact:2,manual:1});
    }
  }
});

test('long labels are shortened only for display without splitting a surrogate pair',()=>{
  const {source,target,match,estimate,read}=fixture();
  const prefix='骨'.repeat(119);
  source.bones[0].name=prefix+'🦴A';
  source.bones[5].name=prefix+'🦴B';
  target.bones[2].name='T'.repeat(121);
  target.name='T'.repeat(120);
  match.pairs[0].method='geometry';match.pairs[0].confidence=.81;
  const before=structuredClone({source,target,match,estimate});
  const page=read();
  assert.deepEqual(page.items.slice(0,2).map(r=>[r.source,r.sourceName,r.sourceNameTruncated]),
    [[0,prefix,true],[5,prefix,true]]);
  assert.equal(page.items[0].targetName,target.name);
  assert.equal(page.items[0].targetNameTruncated,true);
  assert.equal(page.items[0].confidence,.81);
  assert.ok(!('targetNameTruncated' in page));
  page.warnings.push('extra');
  assert.deepEqual({source,target,match,estimate},before);
});

test('empty mappings and fallback estimates stay usable',()=>{
  const empty=rig('Empty',[]);
  const match={pairs:[],unmatched:[],ambiguous:[],excluded:[]};
  const estimate={scale:1,method:'fallback',samples:0,warnings:['no samples']};
  for(const section of ['pairs','ambiguous','unmatched','excluded','unusedTargets']){
    const page=skeletonSummary(empty,empty,match,estimate,{section});
    assert.equal(page.total,0);assert.equal(page.nextOffset,null);
    assert.deepEqual(page.methods,{});assert.deepEqual(page.items,[]);
    assert.equal(page.scaleSamples,0);assert.deepEqual(page.warnings,estimate.warnings);
  }
});

test('invalid sections and invalid page bounds fail early',()=>{
  const {read}=fixture();
  for(const section of ['summary','__proto__','bones'])assert.throws(()=>read({section}),/section/);
  for(const options of [{offset:-1},{offset:.25},{limit:0},{limit:Infinity}])
    assert.throws(()=>read(options),/offset|limit/);
});
