// File-only stdio demonstration. The original rigs, motions and report stay
// together for offline viewing, with a fresh directory for each run.
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,readdir,writeFile} from 'node:fs/promises';
import {basename,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {connect} from './client.mjs';
import {retargetFixture,compactTarget} from './retarget-fixture.mjs';

const local=fileURLToPath(new URL('../local/',import.meta.url));
await mkdir(local,{recursive:true});
const folder=await mkdtemp(join(local,'retarget-'));
const file=name=>join(folder,name);
const sourcePath=file('Pilot.pmx'),path=file('Scout.pmx'),motionPath=file('Pilot.vmd');
const reportPath=file('Compare.html'),outputPath=file('Scout.vmd');
const {source,target,motion}=retargetFixture();
const inputs=[[sourcePath,source],[path,target],[motionPath,motion]];
const results={passed:false};
console.log('Retarget test folder',folder);

function checkReport(html,preview){
  assert(!html.includes('@@PAYLOAD@@')&&!html.includes(basename(folder)));
  const script=html.match(/<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/);
  assert.ok(script,'Missing comparison data');
  const data=JSON.parse(script[1]);
  assert.deepEqual([data.source.name,data.target.name],['Pilot','Scout']);
  assert.equal(data.pairs.length,preview.matched);
  assert.equal(data.scale,preview.scale);
  assert.deepEqual(data.frameNumbers,Array.from({length:preview.frames},(_,i)=>preview.start+i));
  for(const rig of [data.source,data.target]){
    assert.equal(rig.frames.length,preview.frames);
    assert(rig.frames.every(row=>row.length===rig.bones.length*3&&row.every(Number.isFinite)));
  }
  // The mid-wave travel verifies that both sides contain animated positions.
  function travel(rig,name){
    const bone=rig.bones.find(b=>b.name===name);
    assert.ok(bone,name);
    const x=3*bone.index;
    return rig.frames[30][x]-rig.frames[0][x];
  }
  const dx=travel(data.source,'Center');
  assert(Math.abs(dx-.62)<1e-5);
  assert(Math.abs(travel(data.target,'センター')-dx*preview.scale)<1e-5);
}

let client;
try{
  for(const [name,data] of inputs)await writeFile(name,data,{flag:'wx'});
  const connection=await connect();
  client=connection.client;
  const {call}=connection;
  const match=results.match=await call('pmx_match_skeleton',{sourcePath,path});
  assert.equal(match.matched,23);
  assert(Math.abs(match.estimatedScale-1.5)<1e-5);

  const input={sourcePath,path,motionPath};
  const preview=results.preview=await call('pmx_retarget_motion',{...input,reportPath});
  assert.equal(preview.applied,false);
  assert.match(preview.planId,/^[a-f0-9]{64}$/);
  assert.equal(preview.reportPath,reportPath);
  assert.equal(preview.outputPath,undefined);
  assert.equal(preview.matched,match.matched);
  assert(Math.abs(preview.scale-1.5)<1e-5);
  assert.deepEqual([preview.start,preview.end,preview.frames],[0,60,61]);
  assert(preview.boneTracks>0);
  assert.equal(preview.sampledKeys,preview.boneTracks*preview.frames);
  assert(preview.boneKeys>0&&preview.boneKeys<preview.sampledKeys);
  const dense=await call('pmx_retarget_motion',{...input,simplify:false});
  assert.equal(dense.boneKeys,preview.sampledKeys);
  assert.notEqual(dense.planId,preview.planId);
  assert.deepEqual((await readdir(folder)).sort(),['Compare.html','Pilot.pmx','Pilot.vmd','Scout.pmx']);
  const html=await readFile(reportPath,'utf8');
  checkReport(html,preview);

  const exported=results.exported=await call('pmx_retarget_motion',{...input,apply:true,planId:preview.planId,outputPath});
  assert.equal(exported.applied,true);
  assert.equal(exported.outputPath,outputPath);
  for(const key of ['planId','matched','scale','start','end','frames','boneKeys','boneTracks'])
    assert.equal(exported[key],preview[key],key);
  const page=results.inspection=await call('pmx_inspect_motion',{path,motionPath:outputPath,section:'bones',limit:100});
  assert.equal(page.motion.name,'Scout');
  assert.equal(page.motion.bones.matched,exported.boneTracks);
  assert.equal(page.total,exported.boneTracks);
  assert.equal(page.items.reduce((n,b)=>n+b.keys,0),exported.boneKeys);
  assert(page.items.some(b=>b.name==='センター'));
  for(const b of page.items){
    assert.deepEqual([b.status,b.firstKey,b.lastKey],['matched',0,60],b.name);
    assert(b.keys>=2&&b.keys<=61);
  }
  for(const [name,data] of inputs)assert.deepEqual(await readFile(name),data,basename(name));
  assert.equal(await readFile(reportPath,'utf8'),html,'Preview report changed during export');
  const rover=compactTarget(),compact={...input,path:file('Rover.pmx'),strict:true};
  await writeFile(compact.path,rover,{flag:'wx'});
  const plan=await call('pmx_retarget_motion',{...compact,reportPath:file('Compact.html')});
  assert.deepEqual(plan.methods,{role:21});
  assert.equal(plan.droppedBones,0);
  assert.deepEqual(plan.combinedControls,[{source:1,target:0}]);
  results.compact=await call('pmx_retarget_motion',{...compact,planId:plan.planId,apply:true,outputPath:file('Rover.vmd')});
  const inspection=await call('pmx_inspect_motion',{path:compact.path,motionPath:results.compact.outputPath,section:'bones',unmatchedOnly:true});
  assert.equal(inspection.total,0);
  assert.equal(inspection.motion.bones.matched,plan.boneTracks);
  assert.deepEqual(await readFile(compact.path),rover);
  console.log('Compact rig',plan.matched,'bones, combined controls',plan.combinedControlCount,'unmatched tracks',inspection.total);
  results.passed=true;
  console.log('Matched',match.matched,'bones, verified',page.total,'tracks and',exported.boneKeys,'keys');
  console.log('Open the offline comparison',reportPath);
}finally{
  await client?.close();
  await writeFile(file('results.json'),JSON.stringify(results,null,2),{flag:'wx'});
}
