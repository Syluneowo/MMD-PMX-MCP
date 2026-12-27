import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePmx} from '../pmx-reader.mjs';
import {garment} from './garment.mjs';

const skeleton={deform:true,skeleton:true};
const labels={
  bone:' 上腕'.repeat(100)+'左🦴 ',boneEn:'Shoulder'.repeat(80)+'.L ',
  morph:'表情'.repeat(150)+'右',morphEn:'Blink'.repeat(120)+'.R'
};

// Independent bone and morph index widths, with a bone morph and display
// group after the optional flags so any cursor drift is observable.
function rig({encoding='utf8',width=1,names=labels}={}){
  const out=Buffer.alloc(1024+Object.values(names).reduce((n,s)=>n+Buffer.byteLength(s,encoding),0));
  let p=0;
  const bytes=b=>{p+=b.copy(out,p);};
  const byte=(...v)=>bytes(Buffer.from(v));
  const int=(v,size=4)=>{p=out.writeIntLE(v,p,size);};
  const bone=v=>int(v,width);
  const f=(...v)=>{for(const x of v)p=out.writeFloatLE(x,p);};
  const str=s=>{const b=Buffer.from(s,encoding);int(b.length);bytes(b);};
  bytes(Buffer.from('PMX '));f(2);byte(8,encoding==='utf8'?1:0,0,1,2,4,width,2,1);
  str('Rig');str('');str('');str('');
  int(0);int(0);int(0);int(0);
  int(3);
  str(names.bone);str(names.boneEn);f(1,-2,3);bone(-1);int(0);byte(31,0);bone(1);
  str('起点');str('');f(-2,3,-4);bone(0);int(5);byte(0x3e,0x2f);
  const tail=p;
  f(-.5,-1.25,2);bone(0);f(.5);f(0,0,-1);
  const axes=p;
  f(0,0,-1,0,1,0);int(17);
  bone(2);int(7);f(.25);int(1);bone(0);byte(1);f(-1,-2,-3,1,2,3);
  str('');str('Tip.R');f(1,0,-1);bone(0);int(0);byte(31,0);bone(-1);
  int(2);
  str(names.morph);str(names.morphEn);byte(2,2);int(1);
  const offset=p;
  bone(2);f(-1,2,-3,0,0,0,1);
  str('微笑');str('');byte(4,1);int(0);
  int(1);str('表示');str('Display');byte(0);int(2);byte(0);bone(2);byte(1);int(0,2);
  int(1);str('球');str('Sphere');bone(1);byte(0,255,255,0);
  f(1,0,0,1,-2,3,0,0,0,1,0,0,0,.5);byte(1);
  int(0);
  return {data:out.subarray(0,p),offset,tail,axes};
}

for(const encoding of ['utf8','utf16le'])test('skeleton preserves both labels, signed tails and PMX axes in '+encoding,()=>{
  for(const width of [1,2,4]){
    const {data,offset}=rig({encoding,width}),original=Buffer.from(data);
    const m=parsePmx(data,skeleton),[root,ik,tip]=m.bones;
    assert.equal(m.layout.encoding,encoding);
    assert.deepEqual(root,{name:labels.bone,englishName:labels.boneEn,position:[1,-2,3],
      parent:-1,layer:0,bits:31,tailIndex:1});
    assert.deepEqual(ik,{name:'起点',englishName:'',position:[-2,3,-4],parent:0,layer:5,bits:0x2f3e,
      tailOffset:[-.5,-1.25,2],grant:{source:0,factor:.5},axis:[0,0,-1],localAxes:{x:[0,0,-1],z:[0,1,0]},
      ik:{target:2,loops:7,angle:.25,links:[{id:0,min:[-1,-2,-3],max:[1,2,3]}]}});
    assert.equal(tip.tailIndex,-1);assert.equal(tip.name,'');assert.equal(tip.englishName,'Tip.R');
    assert.deepEqual(m.morphs,[
      {name:labels.morph,englishName:labels.morphEn,kind:2,length:1,start:offset},
      {name:'微笑',englishName:'',kind:1,length:0,start:m.layout.nodeStart}
    ]);
    assert.equal(m.raw.readIntLE(offset,width),2);assert.equal(m.layout.nodeCount,1);
    assert.equal(m.bodies[0].bone,1);assert.deepEqual(m.bodies[0].position,[1,-2,3]);
    assert.deepEqual(data,original);
  }
});

test('skeleton data is opt-in and does not change inspection, playback or PMX 2.1 soft bodies',()=>{
  const {data}=rig();
  assert.deepEqual(parsePmx(data,{skeleton:true}),parsePmx(data));
  const legacy=parsePmx(data,{deform:true}),inspection=parsePmx(data,{deform:true,inspectNames:true});
  assert.equal(legacy.bones[0].name,labels.bone.slice(0,120));
  assert.equal(legacy.morphs[0].name,labels.morph.slice(0,120));
  assert.equal(inspection.bones[0].name,labels.bone);
  assert.equal(inspection.morphs[0].name,labels.morph);
  for(const raw of [data,garment(true).pmx]){
    const expected=parsePmx(raw,{deform:true,inspectNames:true});
    const actual=parsePmx(raw,{...skeleton,inspectNames:true});
    actual.bones=actual.bones.map(({englishName,tailIndex,tailOffset,localAxes,...bone})=>bone);
    actual.morphs=actual.morphs.map(({englishName,...morph})=>morph);
    assert.deepEqual(actual,expected);
  }
});

test('skeleton name limits apply to encoded bytes and identify the offending field',()=>{
  const fits='名'.repeat(32768);
  const {data}=rig({encoding:'utf16le',names:{...labels,boneEn:fits}});
  assert.equal(parsePmx(data,skeleton).bones[0].englishName,fits);
  for(const [key,pattern] of [['bone',/骨骼名称.*64 KiB/],['boneEn',/骨骼英文名称.*64 KiB/],
    ['morph',/表情名称.*64 KiB/],['morphEn',/表情英文名称.*64 KiB/]]){
    const {data}=rig({encoding:'utf16le',names:{...labels,[key]:fits+'字'}});
    assert.throws(()=>parsePmx(data,skeleton),pattern);
    assert.doesNotThrow(()=>parsePmx(data,{deform:true,inspectNames:true}));
  }
});

test('invalid skeleton vectors, odd UTF-16 names and truncated axis blocks fail before misalignment',()=>{
  const {data,tail,axes}=rig({encoding:'utf16le'});
  for(const at of [tail,axes,axes+20]){
    const broken=Buffer.from(data);broken.writeFloatLE(NaN,at);
    assert.throws(()=>parsePmx(broken,skeleton),/坐标/);
    assert.doesNotThrow(()=>parsePmx(broken,{deform:true}));
  }
  assert.throws(()=>parsePmx(data.subarray(0,axes+23),skeleton),/截断/);
  data.writeInt32LE(3,data.indexOf(Buffer.from(labels.morphEn,'utf16le'))-4);
  assert.throws(()=>parsePmx(data,skeleton),/UTF-16/);
});
