import test from 'node:test';
import assert from 'node:assert/strict';
import {matchSkeleton} from '../skeleton-match.mjs';

const bone=(name,englishName='',ik=false)=>({name,englishName,ik:ik?{}:null,parent:-1,position:[0,0,0]});
const rig=(...bones)=>({bones});
const names=(source,target,options={})=>matchSkeleton(source,target,{useGeometry:false,...options});
const links=match=>match.pairs.map(({source,target,method})=>[source,target,method]);

test('exact names win over aliases, then both English fields, normalization and humanoid roles are considered',()=>{
  const source=rig(bone('左腕'),bone('Joint','Handle'),bone('接続','Latch'),bone('Panel'),
    bone('Handle','Joint'),bone('Pivot','Dial'),bone('Grip','Knob'),bone(''),bone('   '));
  const target=rig(bone('Handle'),bone('Joint'),bone('Latch'),bone('上板','Panel'),
    bone('回転','Dial'),bone('kNoB'),bone('LeftUpperArm'),bone(''));
  const before=structuredClone([source,target]),result=names(source,target);
  assert.deepEqual(links(result),[[0,6,'role'],[1,1,'exact'],[2,2,'alias'],[3,3,'alias'],
    [4,0,'exact'],[5,4,'alias'],[6,5,'normalized']]);
  assert.deepEqual(result.unmatched,[7,8]);
  assert.deepEqual(result.ambiguous,[]);
  assert.ok(result.pairs.every(p=>p.confidence>0&&p.confidence<=1));
  assert.deepEqual([source,target],before);
});

test('one-to-many and many-to-one collisions reserve both ends before weaker stages',()=>{
  const source=rig(bone('Alpha','Beta'),bone('Echo','Beta'),bone('alpha'),
    bone('Spool'),bone('Spool'),bone('Pin'),bone('Tag'),bone('Missing'));
  const target=rig(bone('Gate','Alpha'),bone('Cable','Beta'),bone('Spool'),
    bone('Pin'),bone('Pin'),bone('Tag','Tag'));
  const result=names(source,target);
  assert.deepEqual(links(result),[[6,5,'exact']]);
  assert.deepEqual(result.ambiguous,[0,1,3,4,5]);
  assert.deepEqual(result.unmatched,[2,7]);
  assert.deepEqual(result.excluded,[]);
});

test('manual pairing and exclusions resolve duplicates by index before automatic matching',()=>{
  const source=rig(bone('Aux'),bone('Aux'),bone('Peg'),bone('Peg'),bone('Unseen'));
  const target=rig(bone('Aux'),bone('Aux'),bone('Peg'));
  const result=names(source,target,{overrides:[{source:1,target:0}],exclude:[4,2]});
  assert.deepEqual(links(result),[[0,1,'exact'],[1,0,'manual'],[3,2,'exact']]);
  assert.deepEqual(result.excluded,[2,4]);
  assert.deepEqual(result.ambiguous,[]);
  assert.deepEqual(result.unmatched,[]);
  assert.deepEqual(names(source,rig()).ambiguous,[0,1,2,3]);
  assert.deepEqual(names(rig(),target),{pairs:[],excluded:[],unmatched:[],ambiguous:[]});
});

test('ordinary and IK names are independent and conflicting side labels never cross',()=>{
  const source=rig(bone('Axis'),bone('Axis','',true),bone('左腕','Servo'),
    bone('Socket','RightHand'),bone('Drive','',true),bone('右腕','LeftUpperArm'));
  const target=rig(bone('Axis','',true),bone('Axis'),bone('右腕','Servo'),
    bone('Socket','LeftHand'),bone('Drive'));
  const result=names(source,target);
  assert.deepEqual(links(result),[[0,1,'exact'],[1,0,'exact']]);
  assert.deepEqual(result.unmatched,[2,3,4]);
  assert.deepEqual(result.ambiguous,[5]);
  for(const [i,j,reason] of [[0,0,/IK/],[2,2,/左右/],[3,3,/左右/],[5,2,/左右/]])
    assert.throws(()=>names(source,target,{overrides:[{source:i,target:j}]}),reason);
});

test('ambiguous English translations cannot substitute a different body part',()=>{
  const source=rig(bone('左腕','Pivot'),bone('胸','Neck'),bone('頭','Neck'));
  const target=rig(bone('左足','Pivot'),bone('首'),bone('頭','Head'));
  const result=names(source,target);
  assert.deepEqual(links(result),[[2,2,'exact']]);
  assert.deepEqual(result.ambiguous,[0,1]);
  const manual=names(source,target,{overrides:[{source:0,target:0}]});
  assert.deepEqual(links(manual),[[0,0,'manual'],[2,2,'exact']]);
});

test('invalid, duplicate or contradictory user indices are rejected before matching',()=>{
  const model=rig(bone('A'),bone('B')),entry={source:0,target:1};
  const invalid=[{overrides:null},{overrides:[null]},{exclude:0},{useGeometry:'false'},
    {overrides:[entry,{source:0,target:0}]},{overrides:[entry,{source:1,target:1}]},
    {exclude:[0,0]},{exclude:[0],overrides:[entry]}];
  for(const bad of [-1,2,1.5,'0',NaN,null,undefined]){
    invalid.push({exclude:[bad]},{overrides:[{...entry,source:bad}]},{overrides:[{...entry,target:bad}]});
  }
  for(const options of invalid)assert.throws(()=>names(model,model,options),/数组|索引|重复|排除/);
});

test('large shared alias groups remain unresolved without materializing every possible pair',()=>{
  const build=prefix=>({bones:Array.from({length:4096},(_,i)=>bone(prefix+i,'Shared'))});
  const result=names(build('One'),build('Two'));
  assert.equal(result.ambiguous.length,4096);
  assert.deepEqual(result.pairs,[]);
  assert.deepEqual(result.unmatched,[]);
});

test('geometry extends a matched parent chain but cannot consume disputed targets',()=>{
  const chain=(first,last,k)=>rig(bone('Root'),
    {...bone(first),parent:0,position:[0,k,0]},
    {...bone(last),parent:1,position:[k,k,0]});
  const source=chain('a113','a712',1),target=chain('b339','b912',2);
  assert.deepEqual(names(source,target).unmatched,[1,2]);
  const result=matchSkeleton(source,target);
  assert.deepEqual(links(result),[[0,0,'exact'],[1,1,'geometry'],[2,2,'geometry']]);
  assert.ok(result.pairs.every(p=>p.confidence>=0&&p.confidence<=1));
  source.bones.push(bone('First','b339'),bone('Second','b339'));
  const blocked=matchSkeleton(source,target);
  assert.deepEqual(links(blocked),[[0,0,'exact']]);
  assert.deepEqual(blocked.ambiguous,[3,4]);
  assert.deepEqual(blocked.unmatched,[1,2]);
});
