import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePmx} from '../pmx-reader.mjs';
import {animator,parseMotion} from '../motion.mjs';
import {retargetSwitches} from '../retarget-ik.mjs';
import {retargetMotion} from '../retarget.mjs';
import {writeRetargetVmd} from '../retarget-vmd.mjs';

const bytes=(...values)=>Buffer.from(values);
function int(n){const b=Buffer.alloc(4);b.writeInt32LE(n);return b;}
function floats(...xs){const b=Buffer.alloc(4*xs.length);xs.forEach((x,i)=>b.writeFloatLE(x,4*i));return b;}
function text(s){const b=Buffer.from(s);return Buffer.concat([int(b.length),b]);}

// The tip vertex rests at (1,0,0) and moves to (0,1,0) with IK enabled.
function rig(...goals){
  const data=[Buffer.from('PMX '),floats(2),bytes(8,1,0,1,1,1,1,1,1),text('Lever'),text(''),text(''),text(''),
    int(1),floats(1,0,0,0,1,0,0,0),bytes(0,1),floats(1),int(0),int(0),int(0),int(2+goals.length)];
  for(const [name,parent,x,y,ik] of [['Pivot',-1,0,0],['Tip',0,1,0],...goals.map(name=>[name,-1,0,1,true])]){
    data.push(text(name),text(''),floats(x,y,0),bytes(parent),int(0),bytes(ik?62:30,0),floats(0,0,0));
    if(ik)data.push(bytes(1),int(4),floats(Math.PI/4),int(1),bytes(0,0));
  }
  data.push(int(0),int(0),int(0),int(0));
  return parsePmx(Buffer.concat(data),{deform:true,skeleton:true});
}
const on=frame=>({frame,enabled:true}),off=frame=>({frame,enabled:false});
const pair=(source=2,target=2)=>({source,target});
const clip={ikMode:'transfer',start:5,end:10};
function motion(switches=new Map()){
  const bones=[{name:'Pivot',frame:0,position:[0,0,0],quaternion:[0,0,0,1]}];
  return parseMotion(writeRetargetVmd(null,{modelName:'Lever',bones,switches}));
}

test('controller-only motion plays on an FK target and on a renamed IK chain, including disabled spans',()=>{
  const source=rig('Old'),input=parseMotion(writeRetargetVmd(null,{
    modelName:'Lever',
    bones:[0,8].map(frame=>({name:'Old',frame,position:[frame/8,-frame/8,0],quaternion:[0,0,0,1]})),
    switches:new Map([['Old',[off(2),on(5)]]])
  }));
  const reference=animator(source,input);
  for(const [target,options,track] of [
    [rig(),{},'Pivot'],
    [rig('Goal'),{ikMode:'bake'},'Pivot'],
    [rig('Goal'),{ikMode:'transfer',overrides:[pair()]},'Goal']
  ]){
    const {vmd,result}=retargetMotion(source,target,input,{...options,strict:true});
    assert.equal(result.droppedBones,0);
    const output=parseMotion(vmd),actual=animator(target,output);
    assert.deepEqual([...output.bones.keys()],[track]);
    for(let frame=0;frame<=8;frame++){
      const expected=reference.pose(frame),observed=actual.pose(frame);
      for(let i=0;i<3;i++)assert.ok(Math.abs(observed[i]-expected[i])<1e-5,track+' frame '+frame);
    }
  }
});

test('bake disables every target IK inside the clip and restores it on both sides',()=>{
  const source=rig('Old'),target=rig('Goal','Extra'),input=motion(new Map([['Old',[on(6)]]]));
  const {switches}=retargetSwitches(source,target,input,[pair()],{start:5,end:10});
  assert.deepEqual([...switches.keys()],['Goal','Extra']);
  for(const keys of switches.values())assert.deepEqual(keys,[on(4),off(5),on(11)]);
  const replay=animator(target,motion(switches));
  for(const frame of [4,5,10,11,7,0]){
    const [x,y]=replay.pose(frame),disabled=frame>=5&&frame<=10;
    assert.ok(Math.abs(x-Number(disabled))<1e-6&&Math.abs(y-Number(!disabled))<1e-6);
  }
  const single=retargetSwitches(source,target,input,[],{start:0,end:0});
  assert.deepEqual(single.switches.get('Goal'),[off(0),on(1)]);
  assert.equal(retargetSwitches(source,rig(),input,[],clip).switches.size,0);
});

test('transfer samples the held switch at start, preserves changes and silences unpaired targets',()=>{
  const source=rig('Old','Lost'),name='足'.repeat(10),target=rig('Lost',name,'Other');
  const input=motion(new Map([['Old',[off(2),off(6),on(7),on(8),off(10),on(14)]],['Lost',[on(6)]]]));
  const before=structuredClone(input.switches),bytesBefore=Buffer.from(input.raw);
  const {switches,warnings}=retargetSwitches(source,target,input,[pair(2,3),pair(0,4),pair(3,1)],clip);
  assert.deepEqual(switches.get(name),[on(4),off(5),on(7),off(10),on(11)]);
  for(const key of ['Lost','Other'])assert.deepEqual(switches.get(key),[on(4),off(5),on(11)]);
  assert.equal(switches.size,3);
  assert.deepEqual(motion(switches).switches,switches);
  assert.equal(warnings.length,2);
  assert.deepEqual(input.switches,before);
  assert.deepEqual(input.raw,bytesBefore);
});

test('transfer respects keys on either endpoint and emits no redundant enable or reset',()=>{
  const source=rig('Pivot'),target=rig('Tip');
  for(const [keys,expected] of [
    [[],undefined],[[off(1),on(5),on(10),off(11)],undefined],
    [[off(5),on(10)],[on(4),off(5),on(10)]],
    [[off(8),on(9)],[off(8),on(9)]],
    [[off(10)],[off(10),on(11)]]
  ]){
    const input=motion(keys.length?new Map([['Pivot',keys]]):undefined);
    const {switches,warnings}=retargetSwitches(source,target,input,[pair()],clip);
    assert.deepEqual(switches.get('Tip'),expected);
    assert.deepEqual(warnings,[]);
  }
});

test('ambiguous IK names, conflicting mappings and invalid targets fail before export',()=>{
  const source=rig('A','B'),target=rig('C','D'),input=motion();
  const run=(from,to,pairs=[pair()],options=clip)=>retargetSwitches(from,to,input,pairs,options);
  assert.throws(()=>run(rig('A','A'),target),/源 IK.*重名/);
  assert.throws(()=>run(source,rig('D','D'),[],{start:0,end:1}),/目标 IK.*重名/);
  for(const other of [pair(),pair(3,2),pair(2,3)])assert.throws(()=>run(source,target,[pair(),other]),/冲突/);
  assert.throws(()=>run(source,target,[pair(8,2)]),/索引/);
  for(const name of ['',' ','a\0b','a\nb','\ufffd']){
    assert.throws(()=>run(rig(name),target),/源 IK.*名称无效/);
    assert.throws(()=>run(source,rig(name)),/目标 IK.*名称无效/);
  }
  for(const name of ['足'.repeat(10)+'A','🦋'])assert.throws(()=>run(source,rig(name)),/20 个 CP932/);
  assert.throws(()=>run(source,target,[],{...clip,ikMode:'unknown'}),/ikMode/);
  for(const opt of [{start:-1},{start:5.5},{end:4},{end:0x100000000}])
    assert.throws(()=>run(source,target,[],{...clip,...opt}),/起止帧/);
  assert.throws(()=>run(source,target,[],{start:0,end:0xffffffff}),/恢复 IK/);
});
