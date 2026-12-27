import test from 'node:test';
import assert from 'node:assert/strict';
import {animator,parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {retargetMotion} from '../retarget.mjs';
import {courierPair} from './retarget-courier.mjs';

test('uniform scaling replays 88,000 skinned vertices without inventing idle tracks',()=>{
  const {source,target,motion}=courierPair();
  const parse=data=>parsePmx(data,{deform:true,skeleton:true});
  const a=parse(source),b=parse(target),input=parseMotion(motion);
  const {result,vmd}=retargetMotion(a,b,input,{strict:true});
  assert.equal(a.positions.length,88000*3);
  assert.equal(result.matched,67);
  assert.equal(result.scale,1.25);
  assert.deepEqual([result.start,result.end],[0,149]);
  const output=parseMotion(vmd);
  assert.deepEqual([...output.bones.keys()].sort(),[...input.bones.keys()].sort());
  const original=animator(a,input),converted=animator(b,output);
  for(const frame of [0,6,15,32,45,79,111,149]){
    const x=original.pose(frame),y=converted.pose(frame);
    let worst=0;
    for(let i=0;i<x.length;i++)worst=Math.max(worst,Math.abs(x[i]*1.25-y[i]));
    assert.ok(worst<1e-5,'frame '+frame+' maximum coordinate error '+worst);
  }
});
