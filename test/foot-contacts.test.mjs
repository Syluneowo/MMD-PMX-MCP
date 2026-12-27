import test from 'node:test';
import assert from 'node:assert/strict';
import {detectContacts,contactWeight} from '../foot-contacts.mjs';

const samples=(n,position,start=0)=>Array.from({length:n},(_,i)=>({frame:start+i,ankle:position(i)}));
const vertical=(heights,start)=>samples(heights.length,i=>[0,heights[i],0],start);
const run=(start,end)=>({start,end});

test('a slow drift with IK jitter stays planted across scales and absolute frames',()=>{
  for(const legLength of [.08,1,8,100]){
    const input=samples(50,i=>[7+i*.003*legLength,-3+(i%2?.009:-.009)*legLength,5],200);
    for(const s of input){
      s.toe=[s.ankle[0],s.ankle[1]-.09*legLength,5+.19*legLength];
      Object.freeze(s.ankle);Object.freeze(s.toe);Object.freeze(s);
    }
    assert.deepEqual(detectContacts(Object.freeze(input),{legLength}),[run(200,249)]);
  }
});

test('the last grounded frame before lift and first settled frame after landing are both retained',()=>{
  const input=vertical([1,1,1,1.03,1.06,1.18,1.18,1.18,1.18,1.03,1,1,1],42);
  assert.deepEqual(detectContacts(input),[run(42,44),run(52,54)]);
  assert.deepEqual(detectContacts(input,{minFrames:4}),[]);
  assert.deepEqual(detectContacts(input.slice(5,9),{floor:1}),[]);
});

test('a few grounded frames set the floor despite a long aerial hold and a low outlier',()=>{
  const input=vertical([-5,.8,.8,.8,...Array(250).fill(1.25),.8,.8,.8]);
  assert.deepEqual(detectContacts(input),[run(1,3),run(254,256)]);
  assert.deepEqual(detectContacts(vertical([.3,.3,.3]),{floor:.8}),[]);
});

test('a fast step close to the floor splits stances, a brief stamp does not lock',()=>{
  for(const axis of [0,1,2]){
    const input=samples(11,i=>{
      const p=[0,0,0];
      p[axis]=[0,0,0,.03,.06,.07,.1,.13,0,0,0][i];
      return p;
    });
    assert.deepEqual(detectContacts(input,{floor:0}),[run(0,2),run(8,10)]);
  }
  const stomp=vertical([.2,.2,0,0,.2,.2]);
  assert.deepEqual(detectContacts(stomp),[]);
  assert.deepEqual(detectContacts(stomp,{minFrames:2}),[run(2,3)]);
  assert.deepEqual(detectContacts(vertical([.2,.2,.2,0,.2,.2,.2]),{floor:0}),[]);
  const shift=samples(6,i=>[i<3?0:.3,0,0]);
  assert.deepEqual(detectContacts(shift),[run(0,2),run(3,5)]);
  const twitch=vertical([0,0,0,.03,0,0,0]);
  assert.deepEqual(detectContacts(twitch),[run(0,2),run(4,6)]);
});

test('a moving toe excludes a pivot even with a stationary ankle, toe height has its own offset',()=>{
  const input=vertical(Array(9).fill(1));
  assert.deepEqual(detectContacts(input),[run(0,8)]);
  for(const s of input)s.toe=[0,.2,[0,0,0,.1,.2,.3,.4,.4,.4][s.frame]];
  assert.deepEqual(detectContacts(input),[run(0,2),run(6,8)]);
  delete input[1].toe;
  assert.deepEqual(detectContacts(input),[run(0,2),run(6,8)]);
});

test('speed and height limits are fractions of one leg and include the threshold',()=>{
  const input=samples(6,i=>[0,2.5,.25*i]);
  const options={legLength:8,floor:2,speed:1/32,height:1/16};
  assert.deepEqual(detectContacts(input,options),[run(0,5)]);
  assert.deepEqual(detectContacts(input,{...options,speed:.03}),[]);
  assert.deepEqual(detectContacts(input,{...options,height:.06}),[]);
  assert.deepEqual(detectContacts(vertical([1,1,1]),{speed:0,height:0}),[run(0,2)]);
  // Non-binary defaults can round up after subtracting a world-space offset.
  for(const legLength of [.1,1,8,100]){
    const edge=samples(12,i=>[4+i*.015*legLength,1+.04*legLength,1]);
    assert.deepEqual(detectContacts(edge,{legLength,floor:1}),[run(0,11)]);
  }
});

test('gaps break runs, short clips return no contacts and invalid samples fail explicitly',()=>{
  assert.deepEqual(detectContacts([]),[]);
  assert.deepEqual(detectContacts(vertical([0,0])),[]);
  assert.deepEqual(detectContacts(vertical([0]),{minFrames:1}),[run(0,0)]);
  const input=[...vertical([0,0,0]),...vertical([0,0,0],4)];
  assert.deepEqual(detectContacts(input),[run(0,2),run(4,6)]);
  for(const opts of [{legLength:0},{legLength:Infinity},{floor:NaN},{minFrames:1.5},{minFrames:0},{speed:-1},{height:NaN}])
    assert.throws(()=>detectContacts(input,opts),new RegExp(Object.keys(opts)[0]));
  for(const invalid of [[input[0],input[0]],[input[1],input[0]],vertical([0],-1),vertical([0],.5)])
    assert.throws(()=>detectContacts(invalid),/帧号/);
  for(const invalid of [vertical([NaN]),[{...input[0],toe:[1,2]}],[{...input[0],ankle:null}]])
    assert.throws(()=>detectContacts(invalid),/坐标/);
});

test('contact weights use a symmetric smoothstep outside the inclusive interval and support hard cuts',()=>{
  const weights=[1,.84375,.5,.15625,0,0];
  for(const [gap,weight] of weights.entries()){
    assert.equal(contactWeight(30-gap,30,36,4),weight);
    assert.equal(contactWeight(36+gap,30,36,4),weight);
  }
  for(let frame=28;frame<=38;frame++)
    assert.equal(contactWeight(frame,30,36,0),Number(frame>=30&&frame<=36));
  assert.equal(contactWeight(31,30,36,4),1);
  assert.equal(contactWeight(30,30,30,2),1);
});
