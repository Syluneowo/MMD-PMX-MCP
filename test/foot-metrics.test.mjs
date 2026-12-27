import test from 'node:test';
import assert from 'node:assert/strict';
import {animator,parseMotion} from '../motion.mjs';
import {makeVmd} from '../vmd.mjs';
import {contactMetrics,footSample} from '../foot-metrics.mjs';

test('foot samples snapshot world points across skeleton seeks and support bone index zero',()=>{
  const model={morphs:[],bones:[
    {name:'Toe',parent:1,position:[1,0,3]},
    {name:'Ankle',parent:-1,position:[1,2,1]}
  ]};
  const bones=[0,1].map(frame=>({name:'Ankle',frame,position:[frame,0,0],quaternion:[0,0,0,1]}));
  const play=animator(model,parseMotion(makeVmd({modelName:'Foot',bones,morphs:[],camera:[]})));
  const leg={ankle:1,toe:0};
  const first=footSample(play.updateSkeleton(0),leg,0);
  const next=footSample(play.updateSkeleton(1),leg,1);
  assert.deepEqual(first,{frame:0,ankle:[1,2,1],toe:[1,0,3]});
  assert.deepEqual(next,{frame:1,ankle:[2,2,1],toe:[2,0,3]});
  next.ankle[0]=42;
  assert.deepEqual(footSample(play.states,{ankle:1,toe:null},1),{frame:1,ankle:[2,2,1]});
});

test('inclusive absolute frames use the contact origin, XZ travel and earliest tied peak',()=>{
  const samples=[
    {frame:16,ankle:[99,99,99]},
    {frame:17,ankle:[10,8,20],toe:[1,2,3]},
    {frame:18,ankle:[13,1,24],toe:[1,80,3]},
    {frame:19,ankle:[7,3,16],toe:[1,2,3]},
    {frame:20,ankle:[10,6,20],toe:[6,2,15]},
    {frame:21,ankle:[99,99,99]}
  ];
  const before=structuredClone(samples);
  assert.deepEqual(contactMetrics(samples,17,20),
    {peakDrift:5,travel:20,peakStep:10,heightRange:7,toeDrift:13,peakFrame:18});
  assert.deepEqual(samples,before);
});

test('a single frame or a pure lift has no horizontal drift, missing toe data stays unknown',()=>{
  const samples=[{frame:1,ankle:[0,3,0],toe:[0,2,1]},{frame:2,ankle:[0,7,0]},
    {frame:3,ankle:[0,4,0],toe:[9,0,0]}];
  const still={peakDrift:0,travel:0,peakStep:0,heightRange:0,toeDrift:0,peakFrame:1};
  assert.deepEqual(contactMetrics(samples,1,1),still);
  assert.deepEqual(contactMetrics(samples,1,3),{...still,heightRange:4,toeDrift:null});
  assert.deepEqual(contactMetrics(samples,2,2),{...still,peakFrame:2,toeDrift:null});
});

test('small windows only need their own samples and the base frame',()=>{
  const samples=[{frame:100,get ankle(){assert.fail('read earlier coordinates');}},
    {frame:101,ankle:[2,1,0]},{frame:102,ankle:[2,1,3]}];
  Object.defineProperty(samples,3,{get(){assert.fail('read later sample');}});
  assert.equal(contactMetrics(samples,101,102).peakDrift,3);
});

test('invalid frame bounds, missing samples, gaps and duplicates fail',()=>{
  const samples=[6,7,8].map(frame=>({frame,ankle:[0,0,0]}));
  for(const [start,end] of [[5,7],[6,9],[8,7],[6.5,7],[6,NaN],[6,Infinity],['6',7]])
    assert.throws(()=>contactMetrics(samples,start,end),/起止帧/);
  for(const input of [null,[],[{frame:-1}],{}])assert.throws(()=>contactMetrics(input,6,7),/起止帧/);
  for(const middle of [null,samples[0],samples[2],{frame:7.5}])
    assert.throws(()=>contactMetrics([samples[0],middle,samples[2]],6,8),/不连续/);
});

test('rejects invalid bone references, non-finite points and arithmetic overflow',()=>{
  const states=[{point:{x:1,y:2,z:3}},{point:{x:1,y:NaN,z:3}}];
  for(const leg of [null,{ankle:-1},{ankle:'0'},{ankle:0,toe:2},{ankle:0,toe:0.5}])
    assert.throws(()=>footSample(states,leg,0),/索引/);
  assert.throws(()=>footSample(states,{ankle:0,toe:1},0),/坐标/);
  for(const frame of [-1,0.5,NaN,0x100000000])
    assert.throws(()=>footSample(states,{ankle:0},frame),/帧号/);
  const first={frame:0,ankle:[0,0,0]};
  for(const bad of [[0,0],[0,,1],[Infinity,0,0],[0,NaN,0],[0,0,'0'],[1,2,3,4]]){
    assert.throws(()=>contactMetrics([{...first,ankle:bad}],0,0),/坐标/);
    assert.throws(()=>contactMetrics([first,{...first,frame:1,toe:bad}],0,1),/坐标/);
  }
  const huge=[0,1,0].map((x,frame)=>({frame,ankle:[x*Number.MAX_VALUE,0,0]}));
  assert.throws(()=>contactMetrics(huge,0,2),/有限数值/);
});
