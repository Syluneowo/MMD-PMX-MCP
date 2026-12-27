import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePmx} from '../pmx-reader.mjs';
import {parseMotion} from '../motion.mjs';
import {makeVmd} from '../vmd.mjs';
import {retargetMorphs} from '../retarget-morphs.mjs';
import {writeRetargetVmd} from '../retarget-vmd.mjs';

// A PMX with empty geometry and bilingual morph records.
function model(...rows){
  const int=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
  const out=[Buffer.from('PMX '),Buffer.of(0,0,0,64,8,1,0,1,1,1,1,1,1),Buffer.alloc(36),int(rows.length)];
  for(const [name,en='',kind=1] of rows){
    for(const text of [name,en])out.push(int(Buffer.byteLength(text)),Buffer.from(text));
    out.push(Buffer.of(4,kind),int(0));
  }
  return parsePmx(Buffer.concat([...out,Buffer.alloc(12)]),{deform:true,skeleton:true});
}
const motion=(...rows)=>parseMotion(makeVmd({modelName:'Study',camera:[],
  bones:[{name:'Blink',frame:0,position:[1,0,0],quaternion:[0,0,0,1]}],
  morphs:rows.map(([name,frame=0,weight=1])=>({name,frame,weight}))}));

test('primary names win over aliases and both PMX fields support NFKC and case folding',()=>{
  const src=model(['Open','Ah'],['笑い','ＳＭＩＬＥ'],['Blink'],['Joy','Happy'],['花','Flower'],['AA']);
  const dst=model(['Open'],['口','open'],['笑顔','smile'],['まばたき','BLINK'],['happy'],['桜','flower'],['ａａ']);
  const vmd=motion(['Open'],['笑い'],['Blink'],['Joy'],['FLOWER'],['AA']);
  const before=Buffer.from(vmd.raw);
  const r=retargetMorphs(src,dst,vmd);
  assert.equal(r.matched,6);assert.deepEqual(r.warnings,[]);assert.deepEqual(r.dropped,[]);
  const replay=parseMotion(writeRetargetVmd(vmd,{modelName:'Target',morphs:r.morphs}));
  assert.deepEqual([...replay.morphs.keys()],['Open','笑顔','まばたき','happy','桜','ａａ']);
  assert.deepEqual(vmd.raw,before);assert.deepEqual(vmd.bones,parseMotion(before).bones);
});

test('missing, ambiguous, incompatible and unwritable names cannot hijack other tracks',()=>{
  const limit='左'.repeat(7)+'A';
  const src=model(['Dup'],['Dup'],['Twin'],['Eyes'],['Kind'],['Wide'],['Loss'],['OK'],['A','Shared'],['B','Shared']);
  const dst=model(['Dup'],['Same','Twin'],['Same'],['Left','eyes'],['Right','Eyes'],['Kind','',2],
    [limit+'B','Wide'],['🙂','Loss'],[limit,'OK'],['Smile','Shared'],['Missing']);
  const vmd=motion(['Dup'],['Twin'],['Eyes'],['Kind'],['Wide'],['Loss'],['Missing'],['A'],['OK']);
  const r=retargetMorphs(src,dst,vmd);
  assert.deepEqual(r.morphs,[{name:limit,frame:0,weight:1}]);assert.equal(r.matched,1);
  assert.deepEqual(r.dropped,['Dup','Twin','Eyes','Kind','Wide','Loss','Missing','A']);
  for(const reason of ['重名','类型','CP932'])assert.ok(r.warnings.some(w=>w.includes(reason)));
});

test('a target claimed twice is skipped in both orders, even for disjoint source frames',()=>{
  const src=model(['One'],['Two']),dst=model(['One','Two']);
  for(const [a,b] of [['One','Two'],['Two','One']]){
    const r=retargetMorphs(src,dst,motion([a,0],[b,4]));
    assert.equal(r.matched,0);assert.deepEqual(r.morphs,[]);assert.deepEqual(r.dropped,[a,b]);
    assert.ok(r.warnings.some(w=>w.includes('冲突')));
  }
});

test('clipping preserves absolute frames and interpolates only missing boundaries without clamping',()=>{
  const m=model(['Blink']),vmd=motion(['Blink',2,-.5],['Blink',8,1.25],['Blink',14,.25]);
  const keys=structuredClone(vmd.morphs);
  function clip(start,end){
    return retargetMorphs(m,m,vmd,{start,end}).morphs.map(({frame,weight})=>[frame,weight]);
  }
  assert.deepEqual(clip(4,11),[[4,-.5+1.75*(2/6)],[8,1.25],[11,.75]]);
  assert.deepEqual(clip(2,14),[[2,-.5],[8,1.25],[14,.25]]);
  assert.deepEqual(clip(0,1),[[0,-.5],[1,-.5]]);
  assert.deepEqual(clip(18,20),[[18,.25],[20,.25]]);
  assert.deepEqual(clip(11,11),[[11,.75]]);
  assert.deepEqual(clip(8,8),[[8,1.25]]);
  assert.deepEqual(vmd.morphs,keys);
});

test('drop lists all source tracks and empty motions produce no morph diagnostics',()=>{
  const m=model(['Blink']),vmd=motion(['Blink'],['Missing']);
  const empty={morphs:[],matched:0,dropped:[],warnings:[]};
  assert.deepEqual(retargetMorphs(m,m,motion()),empty);
  assert.deepEqual(retargetMorphs(m,m,vmd,{morphMode:'drop'}),{...empty,dropped:['Blink','Missing']});
  assert.throws(()=>retargetMorphs(m,m,vmd,{morphMode:'all'}),/morphMode/);
  for(const [start,end] of [[-1,1],[1.5,2],[2,1],[2,2**32]])
    assert.throws(()=>retargetMorphs(m,m,vmd,{start,end}),/区间/);
});
