import test from 'node:test';
import assert from 'node:assert/strict';
import {contactSchedule} from '../foot-anchors.mjs';

const samples=(first,n)=>Array.from({length:n},(_,i)=>({frame:first+i,ankle:[i+1,3-i,-2*i]}));
const run=(start,end)=>({start,end});

test('an absolute contact holds the original 3D target ankle and scales the full smoothstep',()=>{
  const input=samples(300,11);
  input[4].toe=[-4,1,5];
  const schedule=contactSchedule(input,[run(304,306)],{blend:4,strength:.8});
  const expected=[0,5/32,.5,27/32,1,1,1,27/32,.5,5/32,0];
  assert.deepEqual(schedule,expected.map(w=>w?{goal:[5,-1,-8],weight:.8*w,contact:0}:null));
  // A solver modifying a goal must not feed back into the next frame or input.
  schedule[1].goal[1]=100;
  assert.deepEqual(input[4].ankle,[5,-1,-8]);
  assert.deepEqual(schedule[4].goal,[5,-1,-8]);
});

test('zero strength and empty contacts release the foot, zero blend locks inclusive frames only',()=>{
  const first=0xffffffff-4,input=samples(first,5),contacts=[run(first,first),run(first+2,first+3)];
  assert.deepEqual(contactSchedule([],[]),[]);
  assert.deepEqual(contactSchedule(input,[]),Array(5).fill(null));
  assert.deepEqual(contactSchedule(input,contacts,{blend:30,strength:0}),Array(5).fill(null));
  assert.deepEqual(contactSchedule(input,contacts,{blend:0}),[
    {goal:input[0].ankle,weight:1,contact:0},null,
    {goal:input[2].ankle,weight:1,contact:1},{goal:input[2].ankle,weight:1,contact:1},null
  ]);
});

test('short swings release both anchors at the midpoint while outer fades keep their width',()=>{
  for(const [count,middle] of [
    [0,[]],[1,[0]],[2,[0,0]],[3,[.5,0,.5]],[4,[.5,0,0,.5]]
  ]){
    const input=samples(40,11+count),contacts=[run(43,44),run(45+count,47+count)];
    const schedule=contactSchedule(input,contacts,{blend:4,strength:.5});
    const weights=[5/32,.5,27/32,1,1,...middle,1,1,1,27/32,.5,5/32];
    assert.deepEqual(schedule,weights.map((w,i)=>{
      const contact=i<5+count/2?0:1;
      return w?{goal:input[contacts[contact].start-40].ankle,weight:.5*w,contact}:null;
    }));
  }
});

test('a long swing stays free beyond the requested fades and adjacent plants retain priority',()=>{
  const input=samples(0,13),contacts=[run(0,1),run(10,10),run(11,12)];
  const schedule=contactSchedule(input,contacts,{blend:2});
  assert.deepEqual(schedule.map(s=>s?.weight??0),[1,1,.5,0,0,0,0,0,0,.5,1,1,1]);
  assert.deepEqual(schedule.map(s=>s?.contact??null),[0,0,0,null,null,null,null,null,null,1,1,2,2]);
  assert.deepEqual(schedule[10].goal,input[10].ankle);
  assert.deepEqual(schedule[11].goal,input[11].ankle);
});

test('invalid coordinates, discontinuities, ambiguous intervals and invalid options fail early',()=>{
  const input=samples(10,6),contacts=[run(11,13)];
  for(const options of [{blend:-1},{blend:1.5},{blend:Infinity},{strength:NaN},{strength:-.1},{strength:1.1}])
    assert.throws(()=>contactSchedule(input,contacts,options),new RegExp(Object.keys(options)[0]));
  for(const c of [[run(10,12),run(12,13)],[run(13,14),run(10,11)],[run(12,11)],[run(9,11)],
    [run(11,16)],[run(11.5,12)],[run(12,NaN)]])
    assert.throws(()=>contactSchedule(input,c),/区间/);
  assert.throws(()=>contactSchedule([],contacts),/区间/);
  for(const frame of [10,12,NaN,Infinity,11.5])
    assert.throws(()=>contactSchedule([input[0],{...input[1],frame}],[]),/帧号/);
  for(const point of [{ankle:[1,2]},{ankle:[1,NaN,3]},{ankle:[1,,3]},{toe:[Infinity,1,2]}])
    assert.throws(()=>contactSchedule([{...input[0],...point}],[run(10,10)]),/坐标/);
});
