import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {copyFile,mkdtemp,readFile,readdir,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {connect} from './client.mjs';
import {alternateNames,garment} from './garment.mjs';
import {makeVmd} from '../vmd.mjs';

let client,call;
before(async()=>{({client,call}=await connect());});
after(async()=>{await client?.close();});

async function workspace(t){
  const dir=await mkdtemp(join(await realpath(tmpdir()),'pmx-tracks-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}));
  const file=name=>join(dir,name);
  const {pmx,vmd}=garment(),{renamed,mappings}=alternateNames(vmd);
  const path=file('model.pmx'),motionPath=file('alternate.vmd');
  await writeFile(path,pmx);await writeFile(motionPath,renamed);
  const snapshot=async()=>Promise.all((await readdir(dir)).sort().map(async name=>[name,await readFile(file(name))]));
  async function reject(action,reason){
    const original=await snapshot();
    await assert.rejects(action(),reason);
    assert.deepEqual(await snapshot(),original);
  }
  const inspect=opts=>call('pmx_inspect_motion',{path,motionPath,...opts});
  const remap=opts=>call('pmx_remap_motion',{path,motionPath,mappings,...opts});
  return {file,path,motionPath,renamed,vmd,snapshot,reject,inspect,remap};
}

test('MCP inspection is read-only and enforces section-specific options',async t=>{
  const {snapshot,inspect,reject,file}=await workspace(t),original=await snapshot();
  const {tools}=await client.listTools();
  assert.equal(tools.find(t=>t.name==='pmx_inspect_motion').annotations.readOnlyHint,true);
  const page=await inspect({section:'bones',unmatchedOnly:true,limit:1});
  assert.equal(page.total,2);
  assert.equal(page.items[0].status,'unmatched');
  const weights=await inspect({section:'weights',materials:[1,2],pinWeight:.9});
  assert.equal(weights.selectedVertices,609);
  assert.deepEqual(await snapshot(),original);
  for(const [options,reason] of [
    [{section:'weights'},/materials/],
    [{section:'materials',pinWeight:.8},/weights/],
    [{section:'bones',materials:[1]},/weights/],
    [{section:'bones',unmatchedOnly:true,motionPath:undefined},/motionPath/],
    [{section:'summary',unmatchedOnly:true},/unmatchedOnly/],
    [{section:'unknown'},/section/],
    [{section:'bones',outputPath:file('unexpected.vmd')},/outputPath/]
  ])await reject(()=>inspect(options),reason);
});

test('PMX inspection compares and searches full names before shortening their display',async t=>{
  const {path,inspect}=await workspace(t);
  let bytes=await readFile(path);
  for(const [name,last] of [['Form','X'],['Rail','Y']]){
    const record=text=>{
      const label=Buffer.from(text,'utf16le'),size=Buffer.alloc(4);
      size.writeInt32LE(label.length);
      return Buffer.concat([size,label]);
    };
    const marker=record(name),pair=Buffer.concat([marker,marker]);
    // Form also names an earlier material. Rail also names a later display group.
    const local=name==='Form'?bytes.lastIndexOf(pair):bytes.indexOf(pair);
    assert.ok(local>=0);
    bytes=Buffer.concat([bytes.subarray(0,local),record('A'.repeat(300)+last),bytes.subarray(local+marker.length)]);
  }
  await writeFile(path,bytes);
  for(const [index,filter] of [[0,'x'],[1,'y']]){
    const r=await inspect({motionPath:undefined,section:'bones',filter});
    assert.equal(r.total,1);
    assert.equal(r.items[0].index,index);
    assert.equal(r.items[0].sameNameCount,1);
    assert.equal(r.items[0].nameTruncated,true);
    assert.equal(r.items[0].name.length,120);
    const weights=await inspect({motionPath:undefined,section:'weights',materials:[0,1,2],filter});
    assert.equal(weights.items[0].nameTruncated,true);
    assert.equal(weights.items[0].index,index);
    assert.equal(weights.items[0].name.length,120);
  }
});

test('MCP remap rejects missing confirmation, invalid extensions and occupied files without writing',async t=>{
  const {motionPath,file,snapshot,remap,reject}=await workspace(t);
  const outputPath=file('mapped.vmd'),occupied=file('reserved.vmd');
  await writeFile(occupied,'unrelated output');
  const original=await snapshot();
  const {planId,applied}=await remap({});
  assert.equal(applied,false);
  assert.deepEqual(await snapshot(),original);
  for(const opts of [{apply:true,outputPath},{apply:true,planId},{planId},{outputPath}])
    await reject(()=>remap(opts),/planId/);
  for(const target of [motionPath,occupied,file('wrong.pmx')])
    await reject(()=>remap({apply:true,planId,outputPath:target}),target.endsWith('.pmx')?/vmd/:/存在/);
});

test('MCP remap requires a new preview for a byte-identical copy of either input',async t=>{
  const {file,path,motionPath,vmd,remap,reject}=await workspace(t);
  const copy={path:file('copy.pmx'),motionPath:file('copy.vmd')},outputPath=file('mapped.vmd');
  await copyFile(path,copy.path);
  await copyFile(motionPath,copy.motionPath);
  const {planId}=await remap({});
  for(const input of [{path:copy.path},{motionPath:copy.motionPath}])
    await reject(()=>remap({...input,apply:true,planId,outputPath}),/planId/);
  const preview=await remap(copy);
  assert.notEqual(preview.planId,planId);
  await remap({...copy,apply:true,planId:preview.planId,outputPath});
  assert.deepEqual(await readFile(outputPath),vmd);
});

test('MCP remap rereads the source on apply and allows a fresh plan after a VMD edit',async t=>{
  const {motionPath,file,renamed,vmd,inspect,remap,reject}=await workspace(t);
  const outputPath=file('fixed.vmd'),preview=await remap({});
  const changed=Buffer.from(renamed);
  changed[30]=65;
  await writeFile(motionPath,changed);
  await reject(()=>remap({apply:true,planId:preview.planId,outputPath}),/planId/);
  const fresh=await remap({});
  assert.notEqual(fresh.planId,preview.planId);
  const result=await remap({apply:true,planId:fresh.planId,outputPath});
  assert.equal(result.applied,true);
  assert.equal(result.outputPath,outputPath);
  assert.deepEqual(await readFile(motionPath),changed);
  const expected=Buffer.from(vmd);expected[30]=65;
  assert.deepEqual(await readFile(outputPath),expected);
  assert.equal((await inspect({motionPath:outputPath})).motion.bones.matched,2);
  await reject(()=>remap({apply:true,planId:fresh.planId,outputPath}),/存在/);
});

test('MCP inspection includes visibility-only keys in the overall span and excludes them from the bone span',async t=>{
  const {motionPath,inspect}=await workspace(t);
  const bones=[15,28].map(frame=>({name:'Form',frame,position:[1,0,0],quaternion:[0,0,0,1]}));
  const base=makeVmd({modelName:'Swatch',bones,morphs:[],camera:[]});
  const tail=Buffer.alloc(4+2*9);
  tail.writeUInt32LE(2,0);
  // Two visibility records with no IK switches, deliberately out of order.
  tail.writeUInt32LE(2400,4);
  tail.writeUInt32LE(3,13);tail[17]=1;
  await writeFile(motionPath,Buffer.concat([base.subarray(0,-4),tail]));
  const {motion,items}=await inspect({section:'bones'});
  assert.deepEqual([motion.firstKey,motion.lastKey],[3,2400]);
  assert.deepEqual(motion.geometryRange,{start:15,end:28});
  assert.deepEqual([items[0].firstKey,items[0].lastKey],[15,28]);
  assert.equal(motion.ik.tracks,0);
});
