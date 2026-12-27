import test from 'node:test';
import assert from 'node:assert/strict';
import {animator,parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {retargetMotion} from '../retarget.mjs';
import {advancedFixture} from './advanced-fixture.mjs';
import {stepContacts,stepMotion} from './step-motion.mjs';

const {source,target}=advancedFixture(),walk=stepMotion();
const parse=bytes=>parsePmx(bytes,{deform:true,skeleton:true});
const atlas=parse(target),id=name=>atlas.bones.findIndex(b=>b.englishName===name);
const center=id('Center'),left=id('LeftFoot'),right=id('RightFoot'),knee=id('LeftLeg');
const manual={footLock:'manual',footContacts:stepContacts};
const close=(a,b,label)=>assert.ok(Math.abs(a-b)<1e-4,label+' expected '+b+', got '+a);

function replay(options){
  const {result,vmd}=retargetMotion(parse(source),parse(target),parseMotion(walk),options);
  const clip=parseMotion(vmd),play=animator(atlas,clip),points=[];
  for(let frame=result.start;frame<=result.end;frame++){
    const state=play.updateSkeleton(frame);
    const point=index=>state[index].point.clone();
    points[frame]={center:point(center),left:point(left),right:point(right),knee:point(knee)};
  }
  return {points,clip,vmd,feet:result.feet,warnings:result.warnings};
}

const off=replay({footLock:'off'});
const horizontal=(p,q)=>Math.hypot(p.x-q.x,p.z-q.z);

test('zero lock strength leaves VMD bytes intact and half strength halves the slide throughout each plant',()=>{
  for(const mode of [manual,{footLock:'auto'}]){
    assert.deepEqual(replay({...mode,footStrength:0}).vmd,off.vmd);
    const {points}=replay({...mode,footStrength:.5});
    for(const {side,start,end} of stepContacts){
      for(let f=start;f<=end;f++){
        const drift=poses=>horizontal(poses[f][side],poses[start][side]);
        close(drift(points),drift(off.points)/2,mode.footLock+' '+side+' frame '+f);
      }
    }
  }
});

test('manual root shift caps bound exported Center motion and report unreachable plants',()=>{
  const errors=[];
  for(const cap of [0,.02,undefined]){
    const {feet,warnings,points}=replay(cap===undefined?manual:{...manual,maxRootShift:cap});
    const shift=Math.max(...points.map((p,f)=>p.center.distanceTo(off.points[f].center)));
    close(feet.maxRootShift,shift,'reported root correction');
    assert.ok(Number.isFinite(feet.shiftLimit)&&shift<=feet.shiftLimit+1e-4);
    // A manual plant anchors the ankle at its uncorrected position on touchdown.
    let error=0;
    for(const {side,start,end} of stepContacts){
      const anchor=off.points[start][side];
      for(let f=start;f<=end;f++)error=Math.max(error,points[f][side].distanceTo(anchor));
    }
    close(feet.maxError,error,'reported distance to landing');
    errors.push(error);
    if(cap===undefined){
      assert.ok(shift>.02&&error<1e-4);
      assert.ok(!warnings.some(w=>w.includes('feet.maxError')));
    }else{
      close(feet.shiftLimit,cap,'reported root correction limit');
      close(shift,cap,'walk should exhaust the specified budget');
      assert.ok(error>.01);
      assert.ok(warnings.some(w=>w.includes('feet.maxError')));
    }
  }
  assert.ok(errors[0]>errors[1]&&errors[1]>errors[2]);
});

const range={start:25,end:63};
const bounds=({side,start,end})=>({side,start,end});

test('an automatic excerpt cuts the first and last plants at absolute VMD frame boundaries',()=>{
  const {feet,clip,points}=replay({...range,footLock:'auto'});
  const expected=stepContacts.filter(c=>c.end>=range.start&&c.start<=range.end).map(c=>({
    side:c.side,start:Math.max(range.start,c.start),end:Math.min(range.end,c.end)
  }));
  assert.deepEqual(feet.contacts.map(bounds),expected);
  for(const keys of clip.bones.values())assert.deepEqual([keys[0].frame,keys.at(-1).frame],[range.start,range.end]);
  for(const {side,start,end} of expected)for(let f=start;f<=end;f++)
    close(points[f][side].distanceTo(points[start][side]),0,side+' contact at '+f);
});

test('a right-only manual plant preserves the other leg through double support and swing',()=>{
  const plant=stepContacts.find(c=>c.side==='right'&&c.start>=range.start&&c.end<=range.end);
  const {points,feet}=replay({...range,footLock:'manual',footContacts:[plant],footBlend:0});
  assert.deepEqual(feet.contacts.map(bounds),[plant]);
  for(let f=range.start;f<=range.end;f++){
    const before=off.points[f],after=points[f];
    // A shared Center correction can translate both legs. Compare relative poses.
    const shift=after.center.clone().sub(before.center);
    for(const joint of ['knee','left'])close(after[joint].clone().sub(shift).distanceTo(before[joint]),0,joint+' at '+f);
    const expected=f>=plant.start&&f<=plant.end?off.points[plant.start].right:before.right;
    close(after.right.distanceTo(expected),0,'right ankle at '+f);
  }
});
