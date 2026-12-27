import test from 'node:test';
import assert from 'node:assert/strict';
import iconv from 'iconv-lite';
import {parsePmx} from '../pmx-reader.mjs';
import {animator,parseMotion} from '../motion.mjs';
import {makeVmd} from '../vmd.mjs';
import {remapMotion} from '../remap-motion.mjs';

const bytes=(...values)=>Buffer.from(values);
function int(value){const data=Buffer.alloc(4);data.writeUInt32LE(value);return data;}
function str(text){const data=Buffer.from(text);return Buffer.concat([int(data.length),data]);}
const boneName='右'.repeat(7)+'A',ikName='足'.repeat(10);

// Original minimal PMX with real one-byte indices, morph and IK records.
function rig(name='Compass',extra=[]){
  const bones=[['East'],['West'],['Stay'],[boneName],[ikName,true],['Goal',true],...extra];
  const fields=[Buffer.from('PMX '),bytes(0,0,0,64),bytes(8,1,0,1,1,1,1,1,1),
    str(name),str(''),str(''),str(''),int(0),int(0),int(0),int(0),int(bones.length)];
  for(const [label,ik] of bones){
    fields.push(str(label),str(''),Buffer.alloc(12),bytes(255),int(0),bytes(ik?62:30,0),Buffer.alloc(12));
    if(ik)fields.push(bytes(1),int(4),bytes(0,0,0,63),int(1),bytes(0,0));
  }
  fields.push(int(1),str('両目'),str(''),bytes(4,1),int(0),int(0),int(0),int(0));
  return parsePmx(Buffer.concat(fields),{deform:true});
}

function study(){
  const bones=['East','West','Stay','East'].map((name,i)=>({
    name,frame:4*i,position:[i,4-i,2*i],quaternion:[0,0,.5,1]}));
  const morphs=['East','Stay','East'].map((name,i)=>({name,frame:2*i,weight:i/2}));
  const data=makeVmd({modelName:'Original',bones,morphs,camera:[]});
  const body=data.subarray(0,-16);
  body[54+2*111+12]=99; // nonzero padding on an untouched name
  body[54+47]=11; // a custom interpolation byte
  const blocks=[body];
  for(const size of [61,28,9])blocks.push(int(1),Buffer.alloc(size,size));
  blocks.push(int(2));
  const switches=[];
  let offset=Buffer.concat(blocks).length;
  for(const frame of [15,2]){
    blocks.push(int(frame),bytes(frame%2),int(2));
    offset+=9;switches.push(offset);
    for(const label of ['East','Stay']){
      const field=Buffer.alloc(20);field.write(label);
      blocks.push(field,bytes(frame%2));offset+=21;
    }
  }
  const motion=parseMotion(Buffer.concat(blocks));
  return {motion,switches};
}
const map=(from,to,type='bone')=>({type,from,to});
function apply(model,motion,mappings){
  const preview=remapMotion(model,motion,{mappings});
  assert.equal('vmd' in preview,false);
  assert.equal(preview.result.applied,false);
  assert.match(preview.result.planId,/^[\da-f]{64}$/);
  const output=remapMotion(model,motion,{mappings,planId:preview.result.planId,apply:true});
  assert.deepEqual(output.result,{...preview.result,applied:true});
  return output;
}

test('swap two bones and rename same-spelled morph and IK tracks without touching any other bytes',()=>{
  const model=rig(),{motion,switches}=study(),source=Buffer.from(motion.raw),pmx=Buffer.from(model.raw);
  const mappings=[map('West','East'),map('East','West'),map('East','両目','morph'),map('East',ikName,'ik')];
  const {result,vmd}=apply(model,motion,mappings);
  assert.equal(result.renamedKeys,7);
  assert.deepEqual(result.changes.map(c=>[c.type,c.index,c.keys]),[['bone',0,1],['bone',1,2],['morph',0,2],['ik',4,2]]);
  const after=parseMotion(vmd);
  assert.deepEqual(after.bones.get('East'),motion.bones.get('West'));
  assert.deepEqual(after.bones.get('West'),motion.bones.get('East'));
  assert.deepEqual(after.morphs.get('両目'),motion.morphs.get('East'));
  assert.deepEqual(after.switches.get(ikName),motion.switches.get('East'));
  const restored=Buffer.from(vmd);
  for(const i of [0,1,3]){
    const p=54+i*111;
    source.copy(restored,p,p,p+15);
  }
  for(const i of [0,2]){
    const p=motion.morphStart+4+i*23;
    source.copy(restored,p,p,p+15);
  }
  for(const p of switches)source.copy(restored,p,p,p+20);
  assert.deepEqual(restored,source);
  assert.deepEqual(motion.raw,source);assert.deepEqual(model.raw,pmx);
});

test('map a missing bone to an exact 15-byte CP932 target and leave equal names in other namespaces alone',()=>{
  const model=rig(),{motion}=study();
  const source=Buffer.from(motion.raw);
  source.write('Lost',54);
  const original=parseMotion(source);
  const {vmd}=apply(model,original,[map('Lost',boneName)]);
  assert.deepEqual(vmd.subarray(54,69),iconv.encode(boneName,'cp932'));
  assert.deepEqual(vmd.subarray(69),source.subarray(69));
  const after=parseMotion(vmd);
  assert.deepEqual(after.bones.get(boneName),original.bones.get('Lost'));
  assert.deepEqual(after.morphs,original.morphs);
  assert.deepEqual(after.switches,original.switches);
});

test('renaming a decoded private-use source clears its full field without re-encoding it',()=>{
  const model=rig('Compass',[['X']]),raw=Buffer.from(study().motion.raw);
  raw.fill(0x41,54,69);
  raw.set([0xf0,0x40,0],54);
  const motion=parseMotion(raw),source='\uE000';
  assert(motion.bones.has(source));
  const {vmd}=apply(model,motion,[map(source,'X')]);
  const expected=Buffer.from(raw);
  expected.fill(0,54,69);expected[54]=88;
  assert.deepEqual(vmd,expected);
  assert.throws(()=>remapMotion(model,motion,{mappings:[map('\uFFFD','X')]}),/无损/);
});

test('a stale preview cannot be applied to changed PMX bytes, VMD curves or rules',()=>{
  const model=rig(),{motion}=study(),mappings=[map('East',boneName)];
  const {result:{planId}}=remapMotion(model,motion,{mappings});
  const options={mappings,apply:true,planId};
  const edited=Buffer.from(motion.raw);edited[54+47]++;
  assert.throws(()=>remapMotion(rig('Changed'),motion,options),/planId/);
  assert.throws(()=>remapMotion(model,parseMotion(edited),options),/planId/);
  assert.throws(()=>remapMotion(model,motion,{...options,mappings:[map('West',boneName)]}),/planId/);
  assert.throws(()=>remapMotion(model,motion,{mappings,apply:true}),/planId/);
  assert.throws(()=>remapMotion(model,motion,{mappings,apply:'true',planId}),/apply/);
});

test('reject implicit merges, occupied destinations, duplicate rules and invalid names',()=>{
  const model=rig(),{motion}=study(),original=Buffer.from(motion.raw);
  const cases=[
    [[],/映射/],
    [[map('East','West')],/覆盖/],
    [[map('East',boneName),map('West',boneName)],/合并/],
    [[map('East',boneName),map('East','West')],/重复/],
    [[map('East','East')],/同名/],
    [[map('east',boneName)],/来源/],
    [[map('East','両目')],/PMX 目标/],
    [[map('East','West','ik')],/PMX 目标/],
    [[map('East','Goal','morph')],/PMX 目标/],
    [[map('East','Goal','other')],/类型/],
    [[map('East','左'.repeat(8))],/15 个 CP932/],
    [[map('East',ikName+'a','ik')],/20 个 CP932/],
    [[map('East','🧵')],/无损/],
    [[map('East','A\0B')],/空字符/],
    [[map('East',' ')],/为空/]
  ];
  for(const [mappings,reason] of cases)assert.throws(()=>remapMotion(model,motion,{mappings}),reason);
  assert.deepEqual(motion.raw,original);
});

test('target uniqueness is scoped to the requested track type and IK uses the real PMX index',()=>{
  const {motion}=study();
  const ordinary=rig('Compass',[['Goal']]);
  const ik=[map('East','Goal','ik')];
  assert.equal(apply(ordinary,motion,ik).result.changes[0].index,5);
  assert.throws(()=>remapMotion(ordinary,motion,{mappings:[map('East','Goal')]}),/重名/);
  assert.throws(()=>remapMotion(rig('Compass',[['Goal',true]]),motion,{mappings:ik}),/重名/);
});

function emptyHeader(){
  const header=Buffer.alloc(58); // includes empty bone and morph counts
  header.write('Vocaloid Motion Data 0002');
  header.write('Compass',30);
  return header;
}

test('an explicit inspection parse accepts IK-only keys, preserves them on remap and keeps playback strict',()=>{
  const header=emptyHeader(),field=Buffer.alloc(20);
  field.write('Unknown');
  const raw=Buffer.concat([header,int(0),int(0),int(0),int(2),
    int(12),bytes(1),int(1),field,bytes(0),
    int(3),bytes(0),int(1),field,bytes(1)]);
  const options={allowSwitchesOnly:true},model=rig();
  assert.throws(()=>parseMotion(raw),/没有骨骼/);
  assert.throws(()=>parseMotion(raw,{allowSwitchesOnly:'true'}),/没有骨骼/);
  const input=parseMotion(raw,options);
  assert.equal(input.bones.size+input.morphs.size,0);
  assert.equal(input.first,3);assert.equal(input.last,12);
  const {vmd,result}=apply(model,input,[map('Unknown',ikName,'ik')]);
  assert.equal(result.renamedKeys,2);
  const expected=Buffer.from(raw);
  for(const offset of [83,113])iconv.encode(ikName,'cp932').copy(expected,offset);
  assert.deepEqual(vmd,expected);
  const output=parseMotion(vmd,options);
  assert.deepEqual(output.switches.get(ikName),[{frame:3,enabled:true},{frame:12,enabled:false}]);
  assert.throws(()=>parseMotion(vmd),/没有骨骼/);
  assert.throws(()=>animator(model,output),/没有匹配/);
});

test('camera, visibility and empty switch names never qualify as an IK-only motion',()=>{
  const header=emptyHeader();
  const camera=Buffer.concat([header,int(1),Buffer.alloc(61),int(0),int(0),int(0)]);
  const visible=Buffer.concat([header,int(0),int(0),int(0),int(1),int(5),bytes(1),int(0)]);
  const unnamed=Buffer.concat([visible.subarray(0,-4),int(1),Buffer.alloc(20),bytes(1)]);
  for(const raw of [camera,visible,unnamed]){
    assert.throws(()=>parseMotion(raw,{allowSwitchesOnly:true}),/没有骨骼/);
  }
});

test('model range includes visibility-only keys and excludes camera, light and shadow keys',()=>{
  const data=makeVmd({modelName:'Compass',camera:[],morphs:[{name:'East',frame:6,weight:1}],
    bones:[{name:'West',frame:10,position:[1,0,0],quaternion:[0,0,0,1]}]});
  const parsed=parseMotion(data);
  assert.deepEqual([parsed.first,parsed.last],[6,10]);
  const blocks=[data.subarray(0,-16)];
  for(const size of [61,28,9])blocks.push(int(2),int(0),Buffer.alloc(size-4),int(40),Buffer.alloc(size-4));
  blocks.push(int(2),int(20),bytes(1),int(0),int(2),bytes(0),int(0));
  const mixed=parseMotion(Buffer.concat(blocks));
  assert.deepEqual([mixed.first,mixed.last],[2,20]);
});
