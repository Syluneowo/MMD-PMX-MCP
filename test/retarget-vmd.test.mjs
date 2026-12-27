import test from 'node:test';
import assert from 'node:assert/strict';
import {makeVmd} from '../vmd.mjs';
import {parseMotion} from '../motion.mjs';
import {canWriteVmdName,writeRetargetVmd} from '../retarget-vmd.mjs';

const bone=(frame,name='腕')=>({name,frame,position:[frame,-2,.5],quaternion:[0,1,0,2]});
const morph=(frame,name='目')=>({name,frame,weight:-.25});
const toggle=(frame,enabled=true)=>({frame,enabled});
const target={modelName:'先'.repeat(10),bones:[bone(10),bone(4,'右'.repeat(7)+'A'),bone(4)],
  morphs:[morph(9),morph(1,'腕')],camera:[]};
const source=makeVmd({modelName:'Input',bones:[bone(0,'Old')],morphs:[morph(1,'Old')],camera:[]}).subarray(0,-16);
function u32(n){const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;}
function visibility(rows){
  const parts=[u32(rows.length)];
  for(const [frame,visible,...keys] of rows){
    parts.push(u32(frame),Buffer.of(visible),u32(keys.length));
    for(const [key,enabled] of keys){
      const name=Buffer.alloc(20);name.write(key);
      parts.push(name,Buffer.of(enabled));
    }
  }
  return Buffer.concat(parts);
}
const scene=[Buffer.concat([u32(2),Buffer.alloc(122,11)]),Buffer.concat([u32(3),Buffer.alloc(84,52)]),
  Buffer.concat([u32(1),Buffer.alloc(9,99)])];

test('retarget writer agrees byte for byte with makeVmd on unsorted model keys and does not mutate them',()=>{
  const before=structuredClone(target);
  const out=writeRetargetVmd(null,target);
  assert.deepEqual(out,makeVmd(target));
  assert.deepEqual(target,before);
  const motion=parseMotion(out);
  assert.equal(motion.name,target.modelName);
  assert.equal(motion.bones.get('右'.repeat(7)+'A')[0].frame,4);
  assert.equal(motion.morphs.get('目')[0].weight,-.25);
});

test('retarget preserves scene, every visibility record and trailing bytes, replacing only model tracks',()=>{
  const tail=Buffer.from([255,19,3,0,88,99]);
  const old=visibility([[20,1],[15,1,['OldIK',0]],[8,0],[6,0,['Left',1],['Right',0]],[15,0]]);
  const raw=Buffer.concat([source,...scene,old,tail]),original=Buffer.from(raw);
  const input=parseMotion(raw);
  const switches=new Map([['Left',[toggle(16),toggle(2),toggle(15,false)]],
    ['Toe',[toggle(22,false),toggle(7),toggle(15)]]]);
  const before=structuredClone(switches);
  const out=writeRetargetVmd(input,{...target,switches});
  const expected=visibility([[2,1,['Left',1]],[6,0],[7,0,['Toe',1]],[8,0],[15,1],
    [15,0,['Left',0],['Toe',1]],[16,0,['Left',1]],[20,1],[22,1,['Toe',0]]]);
  const body=makeVmd(target).subarray(0,-16);
  assert.deepEqual(out,Buffer.concat([body,...scene,expected,tail]));
  assert.deepEqual(writeRetargetVmd(input,target),Buffer.concat([body,...scene,
    visibility([[6,0],[8,0],[15,1],[15,0],[20,1]]),tail]));
  assert.deepEqual(parseMotion(out).switches.get('Left'),[toggle(2),toggle(15,false),toggle(16)]);
  assert.deepEqual(raw,original);
  assert.deepEqual(switches,before);
});

test('retarget inserts omitted scene counts before the visibility section of short VMD files',()=>{
  for(let i=0;i<=3;i++){
    const preserved=scene.slice(0,i);
    const input=parseMotion(Buffer.concat([source,...preserved]));
    const out=writeRetargetVmd(input,{morphs:[morph(10)],switches:new Map([['IK',[toggle(5)]]])});
    const motion=parseMotion(out);
    assert.deepEqual(out.subarray(motion.morphEnd),Buffer.concat([...preserved,
      Buffer.alloc(4*(3-i)),visibility([[5,1,['IK',1]]])]));
  }
});

test('retarget permits IK-only output and falls back for an invalid model label only',()=>{
  const ik='足'.repeat(10),switches=new Map([[ik,[toggle(0xffffffff,false)]]]);
  assert.equal(canWriteVmdName(ik),false);
  assert.equal(canWriteVmdName(ik,20),true);
  assert.equal(canWriteVmdName('右'.repeat(7)+'A'),true);
  for(const modelName of [undefined,'','  ','A\0B','🧵','足'.repeat(11)]){
    const out=writeRetargetVmd(null,{modelName,switches});
    const motion=parseMotion(out,{allowSwitchesOnly:true});
    assert.equal(motion.name,'Retarget');
    assert.deepEqual(motion.switches,switches);
  }
  const write=options=>writeRetargetVmd(null,options);
  for(const name of ['',' ','A\0B','🧵','\u00a5','足'.repeat(11)]){
    assert.equal(canWriteVmdName(name,20),false);
    assert.throws(()=>write({bones:[bone(0,name)]}),/15.*CP932/);
    assert.throws(()=>write({morphs:[morph(0,name)]}),/15.*CP932/);
    assert.throws(()=>write({switches:new Map([[name,[toggle(0)]]])}),/20.*CP932/);
  }
  assert.throws(()=>write({bones:[bone(0,'足'.repeat(8))]}),/15.*CP932/);
});

test('retarget rejects duplicate keys, invalid numbers, switches and empty output',()=>{
  const write=options=>writeRetargetVmd(null,options);
  assert.throws(()=>write({}),/没有/);
  assert.throws(()=>write({bones:[bone(4),bone(6),bone(4)]}),/重复/);
  assert.throws(()=>write({morphs:[morph(1),morph(1)]}),/重复/);
  const ik=keys=>write({switches:new Map([['IK',keys]])});
  assert.throws(()=>ik([toggle(1),toggle(1,false)]),/重复/);
  assert.throws(()=>ik([toggle(1,0)]),/开关/);
  for(const frame of [-1,.1,NaN,0x100000000]){
    assert.throws(()=>ik([toggle(frame)]),/帧号/);
    assert.throws(()=>write({morphs:[morph(frame)]}),/帧号/);
  }
  for(const quaternion of [[0,0,0,0],[0,1,0,NaN],[0,1,0]]){
    assert.throws(()=>write({bones:[{...bone(0),quaternion}]}),/四元数/);
  }
  assert.throws(()=>write({bones:[{...bone(0),position:[0,1,Infinity]}]}),/数值/);
  assert.throws(()=>write({morphs:[{...morph(1),weight:1e7}]}),/数值/);
});

test('retarget enforces record and byte limits before serializing oversized tracks',()=>{
  const write=options=>writeRetargetVmd(null,options);
  const tooMany=new Array(500001);
  assert.throws(()=>write({bones:tooMany}),/超限/);
  assert.throws(()=>write({morphs:tooMany}),/超限/);
  assert.throws(()=>write({switches:new Map([['IK',tooMany]])}),/超限/);
  const shared=[toggle(0)],crowded=new Map();
  for(let i=0;i<=16384;i++)crowded.set('IK'+i,shared);
  assert.throws(()=>write({switches:crowded}),/同一帧.*超限/);
  const keys=new Array(500000);
  assert.throws(()=>write({bones:keys,morphs:keys,switches:new Map([['IK',new Array(5200)]])}),/64 MiB/);
});
