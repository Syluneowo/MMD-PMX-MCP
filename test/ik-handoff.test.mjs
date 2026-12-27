import test from 'node:test';
import assert from 'node:assert/strict';
import {animator,parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {retargetMotion} from '../retarget.mjs';
import {advancedFixture,serialFixture} from './advanced-fixture.mjs';
import {handoffMotion} from './handoff-motion.mjs';

const parse=bytes=>parsePmx(bytes,{deform:true,skeleton:true});
const {source,target}=advancedFixture(),relay=parse(serialFixture().target),atlas=parse(target);
const left='左足ＩＫ',right='右足ＩＫ',eps=1e-5;
const switches=new Map([[left,[0,16,25,32,41].map((frame,i)=>({frame,enabled:i%2===1}))],
  [right,[{frame:0,enabled:false}]]]);
const lock={footLock:'manual',footContacts:[{side:'left',start:18,end:38}],footBlend:0};

const input=handoffMotion(parse(source),relay);
const transfer=options=>retargetMotion(relay,atlas,parseMotion(input),{end:120,ikMode:'transfer',...options}).vmd;
const off=transfer({footLock:'off'}),output=parseMotion(transfer(lock));

test('a transfer records the actual drive sequence only on the matching report trace',()=>{
  const {result,diagnostics}=retargetMotion(relay,atlas,parseMotion(input),{ikMode:'transfer',...lock});
  assert.equal(result.ikTracks,2);
  assert.equal(result.feet.controllerFrames,12);
  assert.equal(result.feet.alignedFrames,12);
  assert.ok(!('ikEnabled' in result.feet.contacts[0]));
  assert.deepEqual(diagnostics.contacts[0].ikEnabled,Array.from({length:21},(_,i)=>i<7||i>=14));
  for(const track of output.switches.values())assert.deepEqual(track.map(k=>k.frame),[0,16,25,32,41,121]);
});

test('zero strength preserves the original slide and both IK switches',()=>{
  assert.ok(transfer({...lock,footStrength:0}).equals(off));
  const play=animator(atlas,parseMotion(off));
  const anchor=play.updateSkeleton(18)[13].point.clone();
  assert.ok(play.updateSkeleton(28)[13].point.distanceTo(anchor)>.25);
});

test('Relay to Atlas retains the IK target and the two switches inside the plant',()=>{
  assert.deepEqual([relay.bones.length,atlas.bones.length,output.name],[41,33,'Atlas']);
  assert.ok(output.bones.has(left));
  const play=animator(atlas,output),anchor=animator(atlas,parseMotion(off)).updateSkeleton(18)[13].point;
  // MMD may repeat a state on model frames where only another IK changed.
  for(const [name,keys] of switches){
    const track=output.switches.get(name);
    assert.ok(track?.length,name+' switch track');
    for(let frame=0;frame<=120;frame++){
      const enabled=rows=>rows.findLast(k=>k.frame<=frame)?.enabled??true;
      assert.equal(enabled(track),enabled(keys),name+' at '+frame);
    }
  }
  for(let frame=18;frame<=38;frame++){
    const s=play.updateSkeleton(frame);
    if(frame<25||frame>=32)assert.ok(s[31].point.distanceTo(anchor)<eps,'IK goal at '+frame);
  }
});

test('the knee moves continuously and the skinned sole stays flat through both handoffs',()=>{
  const play=animator(atlas,output);
  const sole=Array.from(atlas.skin.kind.keys()).filter(v=>atlas.skin.links[4*v]===13&&atlas.positions[3*v+1]===0);
  assert.ok(sole.length>=3);
  const base=play.pose(18).slice(),ankle=play.states[13].point.clone();
  let previous;
  for(let frame=18;frame<=38;frame++){
    const mesh=play.pose(frame),s=play.states;
    if(previous)assert.ok(s[12].local.angleTo(previous)<.2,'knee jump at '+frame);
    previous=s[12].local.clone();
    assert.ok(s[13].point.distanceTo(ankle)<eps,'ankle drift at '+frame);
    for(const v of sole){
      const i=3*v;
      assert.ok(Math.hypot(mesh[i]-base[i],mesh[i+1],mesh[i+2]-base[i+2])<eps,'sole at '+frame);
    }
  }
});

test('raw FK already matches the solved leg when the player enables or releases foot IK',()=>{
  const play=animator(atlas,output),raw=animator(atlas,output,{ik:false});
  for(let frame=18;frame<=38;frame++){
    const s=play.updateSkeleton(frame),fk=raw.updateSkeleton(frame);
    for(const id of [13,14,12,11]){
      const label=atlas.bones[id].name+' frame '+frame,error=fk[id].point.distanceTo(s[id].point);
      assert.ok(fk[id].translation.length()<eps,label+' unexpected joint translation');
      assert.ok(error<eps,label+' FK position error '+error);
      assert.ok(fk[id].world.angleTo(s[id].world)<eps,label+' FK rotation mismatch');
    }
  }
});
