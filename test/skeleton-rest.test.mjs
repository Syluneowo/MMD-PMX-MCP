import test from 'node:test';
import assert from 'node:assert/strict';
import {Quaternion,Vector3} from 'three';
import {restCorrections} from '../skeleton-rest.mjs';

const bone=(parent,position,name='',extra={})=>({name,parent,position,bits:0,...extra});
const same=n=>Array.from({length:n},(_,i)=>({source:i,target:i}));
const segment=position=>({bones:[bone(-1,[0,0,0]),bone(0,position)]});
const unit=p=>new Vector3().fromArray(p).normalize();
function aligns(q,from,to){
  assert(q instanceof Quaternion);
  assert(Math.abs(q.length()-1)<1e-12);
  assert(unit(from).applyQuaternion(q).distanceTo(unit(to))<1e-10);
}

test('rest corrections postmultiply the source world orientation and leave tips to the caller',()=>{
  const source={bones:[bone(-1,[2,3,4]),bone(0,[5,3,4],'',{tailOffset:[0,3,0]})]};
  const target={bones:[bone(2,[1,2,7],'',{tailIndex:1}),bone(0,[7,2,7]),bone(-1,[1,2,1])]};
  const pairs=[{source:1,target:0},{source:0,target:2}],before=structuredClone({source,target,pairs});
  const result=restCorrections(source,target,pairs);
  assert.deepEqual([...result.keys()],[2]);
  const q=result.get(2),world=new Quaternion().setFromAxisAngle(unit([1,2,-3]),.87);
  aligns(q,[0,0,1],[1,0,0]);
  aligns(world.clone().multiply(q),[0,0,1],unit([1,0,0]).applyQuaternion(world).toArray());
  assert.deepEqual({source,target,pairs},before);
});

test('unmapped helpers pass through, even a reverse-ordered PMX-length chain',()=>{
  const last=32767;
  const source={bones:Array.from({length:last+1},(_,i)=>bone(i===last?-1:i+1,[0,i,0]))};
  const target={bones:[bone(-1,[1,1,1]),bone(0,[5,5,5]),bone(1,[2,1,1])]};
  const result=restCorrections(source,target,[{source:last,target:0},{source:0,target:2}]);
  assert.equal(result.size,1);
  aligns(result.get(0),[1,0,0],[0,-1,0]);
});

test('the spine follows the neck over shoulders regardless of pair order or English-only roles',()=>{
  const source={bones:[bone(-1,[0,0,0]),bone(0,[1,0,0]),bone(0,[-1,0,0]),bone(0,[0,2,0])]};
  const target={bones:[bone(-1,[0,0,0],'A',{englishName:'Chest'}),
    bone(0,[1,-2,0],'B',{englishName:'LeftShoulder'}),bone(0,[-1,-2,0],'C',{englishName:'RightShoulder'}),
    bone(0,[0,1,1],'D',{englishName:'Neck'})]};
  for(const pairs of [same(4),same(4).reverse()]){
    const result=restCorrections(source,target,pairs);
    assert.equal(result.size,1);
    aligns(result.get(0),[0,1,1],[0,1,0]);
  }
});

test('unranked siblings use a length-independent mean and cancelling branches have no swing',()=>{
  const source={bones:[bone(-1,[0,0,0]),bone(0,[-4,-4,0]),bone(0,[1,-1,0])]};
  const target={bones:[bone(-1,[0,0,0]),bone(0,[-1,0,-1]),bone(0,[5,0,-5])]};
  aligns(restCorrections(source,target,same(3)).get(0),[0,0,-1],[0,-1,0]);
  target.bones[2].position=[1,0,1];
  assert.equal(restCorrections(source,target,same(3)).size,0);
});

test('arm and leg chains follow the next joint over a mapped side branch',()=>{
  for(const [base,joint] of [['左腕','左ひじ'],['右足','右ひざ']]){
    const source={bones:[bone(-1,[0,0,0],base),bone(0,[1,0,0],joint),bone(0,[0,1,0])]};
    const target={bones:[bone(-1,[0,0,0]),bone(0,[1,-1,0]),bone(0,[-1,0,0])]};
    aligns(restCorrections(source,target,same(3)).get(0),[1,-1,0],[1,0,0]);
  }
});

test('exact and almost opposite vectors stay finite, while zero-length segments are omitted',()=>{
  const target=segment([-1,0,0]);
  for(const e of [0,1e-5]){
    const result=restCorrections(segment([1,e,0]),target,same(2));
    aligns(result.get(0),[-1,0,0],[1,e,0]);
  }
  const from=[-1+1e-11,-2,-3],to=[1,2,3];
  aligns(restCorrections(segment(to),segment(from),same(2)).get(0),from,to);
  const zero=segment([0,0,0]);
  assert.equal(restCorrections(target,zero,same(2)).size,0);
  assert.equal(restCorrections(zero,target,same(2)).size,0);
});

test('IK controllers and differing mapped parents cannot supply a direction',()=>{
  const source={bones:[bone(-1,[0,0,0]),bone(0,[0,1,0]),bone(1,[0,2,0])]};
  const target=structuredClone(source);
  target.bones[1].ik={target:2};
  assert.equal(restCorrections(source,target,same(3)).size,0);
  delete target.bones[1].ik;
  source.bones[1].bits=0x20;
  assert.equal(restCorrections(source,target,same(3).filter(p=>p.source!==1)).size,0);
  source.bones[1].bits=0;
  target.bones[2].parent=0;
  assert.deepEqual([...restCorrections(source,target,same(3)).keys()],[0]);
});
