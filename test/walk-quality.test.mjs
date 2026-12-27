import test from 'node:test';
import assert from 'node:assert/strict';
import {animator,parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {retargetMotion} from '../retarget.mjs';
import {advancedFixture} from './advanced-fixture.mjs';
import {stepContacts,stepMotion} from './step-motion.mjs';

const parse=bytes=>parsePmx(bytes,{deform:true,skeleton:true});
const scale=9/6,eps=1e-4;

function replay(bytes,vmd){
  const model=parse(bytes),play=animator(model,parseMotion(vmd));
  const index=new Map(model.bones.map((b,i)=>[b.englishName,i]));
  // The two suits use rigid shoes. Locate the bottom ring in the bind mesh
  // so a raised toe or a heel below ground is visible even with a fixed ankle.
  function sole(side){
    const id=index.get(side+'Foot'),ys=[];
    for(const v of model.skin.kind.keys())
      if(model.skin.links[4*v]===id&&Math.abs(model.positions[3*v+1])<eps)ys.push(3*v+1);
    assert.ok(ys.length>=3,side+' sole');
    return ys;
  }
  const left=sole('Left'),right=sole('Right');
  const bone=name=>play.states[index.get(name)];
  const displacement=name=>bone(name).point.clone().sub(bone(name).pivot);
  return Array.from({length:121},(_,frame)=>{
    const vertices=play.pose(frame);
    function leg(side,ys){
      const heights=ys.map(i=>vertices[i]);
      return {ankle:displacement(side+'Foot'),toe:displacement(side+'ToeBase'),knee:bone(side+'Leg').local.clone(),
        low:Math.min(...heights),high:Math.max(...heights)};
    }
    return {root:displacement('Root'),center:displacement('Center'),left:leg('Left',left),right:leg('Right',right)};
  });
}

function checkPlants(pilot,locked,off){
  assert.equal(stepContacts.length,9);
  for(const {side,start,end} of stepContacts){
    // Subtracting each rig's bind pivot preserves stance width. The source
    // feet stay flat throughout this clip, so toe and ankle travel together.
    const expected=pilot[start][side].ankle.clone().multiplyScalar(scale);
    const origin=off[start][side].ankle;
    let slip=0;
    for(let frame=start;frame<=end;frame++){
      const {ankle,toe,low,high}=locked[frame][side],label=side+' at '+frame;
      const {x,z}=off[frame][side].ankle;
      slip=Math.max(slip,Math.hypot(x-origin.x,z-origin.z));
      assert.ok(Math.hypot(ankle.x-expected.x,ankle.z-expected.z)<eps,'footprint '+label);
      assert.ok(Math.abs(ankle.y)<eps,'ankle height '+label+' = '+ankle.y);
      assert.ok(low>-eps&&high<eps,'sole '+label+' spans '+low+' to '+high);
      assert.ok(toe.distanceTo(expected)<eps,'toe error '+label+' = '+toe.distanceTo(expected));
    }
    assert.ok(slip>.1,side+' at '+start+' did not slide with locking off');
  }
}

function checkSwings(locked){
  for(const side of ['left','right']){
    for(let frame=1;frame<locked.length;frame++){
      // Pilot peaks at 0.175 rad/frame. Leave room for different link
      // lengths while catching a snap into extension at toe-off.
      const step=locked[frame][side].knee.angleTo(locked[frame-1][side].knee);
      assert.ok(step<.24,side+' knee at '+frame+' moved '+step+' rad');
    }
    const contacts=stepContacts.filter(c=>c.side===side);
    for(let i=1;i<contacts.length;i++){
      const first=contacts[i-1].end+1,last=contacts[i].start-1;
      let peak=0;
      for(let frame=first;frame<=last;frame++){
        const {ankle,toe,low}=locked[frame][side];
        assert.ok(Math.min(ankle.y,toe.y,low)>.01,side+' dragging at '+frame);
        peak=Math.max(peak,low);
      }
      assert.ok(peak>.5,side+' low swing from '+first+' to '+last);
    }
  }
}

for(const rootTravel of [false,true]){
  test('Atlas follows Pilot with travel on '+(rootTravel?'Root':'Center'),()=>{
    const {source,target}=advancedFixture(),input=rootTravel?stepMotion({rootTravel:true}):stepMotion();
    function output(options){
      const {vmd}=retargetMotion(parse(source),parse(target),parseMotion(input),options);
      return replay(target,vmd);
    }
    const pilot=replay(source,input),locked=output(),off=output({footLock:'off'});
    assert.ok(Math.abs(locked.at(-1).center.z+27)<eps,'world travel');
    if(rootTravel)assert.ok(Math.abs(locked.at(-1).root.z+27)<eps,'root travel');
    checkPlants(pilot,locked,off);
    checkSwings(locked);
  });
}
