import test from 'node:test';
import assert from 'node:assert/strict';
import {geometryPairs} from '../skeleton-geometry.mjs';

const bone=(name,parent,position,fields={})=>({name,parent,position,bits:0,...fields});
const rig=(...bones)=>({bones});
const anchor=(source,target=source)=>({source,target,method:'manual',confidence:1});
const links=rows=>rows.map(({source,target})=>[source,target]);
const base=[anchor(0),anchor(1)];
const branch=(...children)=>rig(bone('Root',-1,[0,0,0]),bone('Joint',0,[0,1,0]),...children);
const leaf=(name,fields={})=>bone(name,1,[1,1,0],fields);

test('coincident forks use child directions despite reordered indices, translation and scale',()=>{
  const source=rig(bone('A0',-1,[0,0,0]),bone('A1',0,[0,1,0]),bone('A2',1,[1,1,0]),
    bone('A3',0,[0,1,0]),bone('A4',3,[0,1,1]));
  const target=rig(bone('B0',4,[12,5,6]),bone('B1',2,[10,5,6]),bone('B2',-1,[10,3,6]),
    bone('B3',1,[10,5,8.1]),bone('B4',2,[10,5,6]));
  const pairs=[anchor(0,2)],available=[4,3,2,1],before=structuredClone([source,target,pairs,available]);
  const rows=geometryPairs(source,target,pairs,available);
  assert.deepEqual(links(rows),[[1,4],[2,0],[3,1],[4,3]]);
  assert.ok(rows.every(row=>row.confidence>0&&row.confidence<.88));
  assert.ok(rows[0].confidence>rows[2].confidence);
  assert.deepEqual([source,target,pairs,available],before);
  assert.deepEqual(geometryPairs(source,target,[],available),[]);
  assert.deepEqual(links(geometryPairs(source,target,pairs,[2,3,4])),[[3,1],[4,3]]);
});

test('a lone leaf needs a reference segment and cannot cross an unmatched parent',()=>{
  const a=branch(leaf('A2')),b=branch(leaf('B2'));
  assert.deepEqual(geometryPairs(a,b,[anchor(0)],[2]),[]);
  assert.deepEqual(links(geometryPairs(a,b,base,[2])),[[2,2]]);
  a.bones.pop();b.bones.pop();
  assert.deepEqual(geometryPairs(a,b,[anchor(0)],[1]),[]);
  a.bones.push(bone('X',0,[0,0,2]));b.bones.push(bone('Y',0,[0,0,2]));
  assert.deepEqual(links(geometryPairs(a,b,[anchor(0),anchor(2)],[1])),[[1,1]]);
});

test('a deeper anchor can use its newly paired parent regardless of supplied anchor order',()=>{
  const chain=prefix=>({bones:[0,1,2,3].map(i=>bone(prefix+i,i-1,[0,i,0]))});
  for(const pairs of [[anchor(0),anchor(2)],[anchor(2),anchor(0)]])
    assert.deepEqual(links(geometryPairs(chain('A'),chain('B'),pairs,[1,3])),[[1,1],[3,3]]);
});

test('both ends must have exactly one eligible partner, including repeated names and manual reservations',()=>{
  const one=branch(leaf('One')),many=branch(leaf('Two'),leaf('Three'));
  assert.deepEqual(geometryPairs(one,many,base,[2]),[]);
  assert.deepEqual(geometryPairs(many,one,base,[2,3]),[]);
  assert.deepEqual(links(geometryPairs(one,many,base,[2],new Set([2]))),[[2,3]]);
  assert.deepEqual(geometryPairs(one,many,base,[2],new Set([2,3])),[]);
  const duplicate=branch(leaf('Same'),bone('Same',1,[-1,1,0]));
  assert.deepEqual(geometryPairs(one,duplicate,base,[2]),[]);
  assert.deepEqual(geometryPairs(duplicate,one,base,[2,3]),[]);
  const reserved=branch(leaf('Reserved'),leaf('Free'));
  assert.deepEqual(links(geometryPairs(reserved,duplicate,[...base,anchor(2,3)],[2,3])),[[3,2]]);
  assert.deepEqual(geometryPairs(one,many,[...base,anchor(1,2)],[2]),[]);
});

test('side labels, English roles, helpers, IK and append flags veto an otherwise exact fit',()=>{
  for(const [a,b] of [
    [leaf('左甲'),leaf('右乙')],
    [leaf('A',{englishName:'LeftHand'}),leaf('B',{englishName:'LeftForeArm'})],
    [leaf('左腕',{englishName:'RightUpperArm'}),leaf('B')],
    [leaf('A',{englishName:'LeftArmTwist'}),leaf('B')],
    [leaf('A'),leaf('補助')],
    [leaf('A',{ik:{target:1,links:[]}}),leaf('B')],
    [leaf('A'),leaf('B',{bits:0x20})],
    [leaf('A'),leaf('B',{bits:0x100,grant:{source:0,factor:.5}})]
  ])assert.deepEqual(geometryPairs(branch(a),branch(b),base,[2]),[]);
});

test('geometrically identical controllers must refer to the same anchored bones in order',()=>{
  const control=(target,id)=>branch(leaf('Drive',{bits:32,ik:{target,links:[{id}]}}));
  const a=control(1,0);
  assert.deepEqual(links(geometryPairs(a,control(1,0),base,[2])),[[2,2]]);
  assert.deepEqual(geometryPairs(a,control(0,1),base,[2]),[]);
  const grant=source=>branch(leaf('Roll',{bits:0x100,grant:{source,factor:.5}}));
  assert.deepEqual(geometryPairs(grant(0),grant(1),base,[2]),[]);
  assert.deepEqual(geometryPairs(grant(2),grant(2),base,[2]),[]);
});

test('relative length, direction, mirrored near-vertical segments and inconsistent subtrees are rejected',()=>{
  const a=branch(leaf('A'));
  for(const position of [[0,1,0],[1.8,1,0],[.8,1.6,0],[-1,1,0],[NaN,1,0]])
    assert.deepEqual(geometryPairs(a,branch(bone('B',1,position)),base,[2]),[]);
  const vertical=x=>branch(bone('Stem',1,[x,2,0]));
  assert.deepEqual(geometryPairs(vertical(.08),vertical(-.08),base,[2]),[]);
  const b=branch(leaf('B'),bone('C',2,[1,2,0]));
  assert.deepEqual(geometryPairs(a,b,base,[2]),[]);
  a.bones.push(bone('D',2,[1,1,1]));
  assert.deepEqual(geometryPairs(a,b,base,[2,3]),[]);
  b.bones[3].position=[1,1,1];
  assert.deepEqual(links(geometryPairs(a,b,base,[2,3])),[[2,2],[3,3]]);
});

test('invalid parent references and cycles cannot seed geometry, dense fans do not hide other anchors',()=>{
  const a=branch(leaf('A')),b=branch(leaf('B'));
  for(const parent of [1,2,99,-2]){
    b.bones[1].parent=parent;
    assert.deepEqual(geometryPairs(a,b,base,[2]),[]);
  }
  b.bones[1].parent=0;
  for(let i=0;i<2048;i++){
    a.bones.push(bone('X'+i,0,[i+1,1,0]));
    b.bones.push(bone('Y'+i,0,[i+1,1,0]));
  }
  const ids=a.bones.map((_,i)=>i).slice(2);
  assert.deepEqual(links(geometryPairs(a,b,base,ids)),[[2,2]]);
});

test('long single-child chains propagate iteratively',()=>{
  const count=6000;
  const model=prefix=>({bones:Array.from({length:count},(_,i)=>bone(prefix+i,i-1,[0,i,0]))});
  const ids=Array.from({length:count-1},(_,i)=>i+1);
  const rows=geometryPairs(model('A'),model('B'),[anchor(0)],ids);
  assert.equal(rows.length,count-1);
  assert.deepEqual(links(rows.slice(-1)),[[count-1,count-1]]);
});
