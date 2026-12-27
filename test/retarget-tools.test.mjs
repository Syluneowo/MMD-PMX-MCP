import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,realpath,rm,rmdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {connect} from './client.mjs';
import {retargetFixture} from './retarget-fixture.mjs';
import {parseMotion} from '../motion.mjs';

let client,call;
before(async()=>{({client,call}=await connect());});
after(async()=>{await client?.close();});

async function workspace(t){
  const dir=await mkdtemp(join(await realpath(tmpdir()),'pmx-retarget-'));
  const file=name=>join(dir,name);
  t.after(async()=>{
    for(const name of await readdir(dir))await rm(file(name),{force:true});
    await rmdir(dir);
  });
  const {source,target,motion}=retargetFixture();
  const sourcePath=file('source.pmx'),path=file('target.pmx'),motionPath=file('source.vmd');
  const inputs=[[sourcePath,source],[path,target],[motionPath,motion]];
  for(const [name,data] of inputs)await writeFile(name,data,{flag:'wx'});
  async function checkFiles(...outputs){
    assert.deepEqual((await readdir(dir)).sort(),[...inputs.map(([name])=>name),...outputs].map(p=>basename(p)).sort());
    for(const [name,data] of inputs)assert.deepEqual(await readFile(name),data,basename(name));
  }
  const match=opts=>call('pmx_match_skeleton',{sourcePath,path,...opts});
  const retarget=opts=>call('pmx_retarget_motion',{sourcePath,path,motionPath,...opts});
  const inspect=output=>call('pmx_inspect_motion',{path,motionPath:output,section:'bones',limit:100});
  return {file,dir,motion,match,retarget,inspect,checkFiles};
}

test('MCP advertises strict skeleton and retarget inputs with preview as the default',async t=>{
  const {tools}=await client.listTools();
  const match=tools.find(x=>x.name==='pmx_match_skeleton');
  const retarget=tools.find(x=>x.name==='pmx_retarget_motion');
  assert.equal(match.annotations.readOnlyHint,true);
  assert.equal(retarget.annotations.readOnlyHint,false);
  assert.equal(retarget.annotations.destructiveHint,false);
  assert.deepEqual(match.inputSchema.required,['sourcePath']);
  assert.deepEqual([...retarget.inputSchema.required].sort(),['motionPath','sourcePath']);
  assert.equal(match.inputSchema.properties.section.default,'pairs');
  assert.equal(retarget.inputSchema.properties.apply.default,false);
  assert.equal(retarget.inputSchema.properties.visibilityMode.default,'preserve');
  for(const tool of [match,retarget])assert.equal(tool.inputSchema.additionalProperties,false);
  const override=match.inputSchema.properties.overrides.items;
  assert.deepEqual([...override.required].sort(),['source','target']);
  assert.equal(override.additionalProperties,false);
  const ws=await workspace(t);
  await assert.rejects(ws.match({overrides:[{source:0,target:0,extra:true}]}),/extra/);
  await assert.rejects(ws.retarget({motionPath:undefined}),/motionPath/);
  await assert.rejects(ws.retarget({pid:1}),/pid/);
  await ws.checkFiles();
});

test('MCP skeleton pages cover unique pairs and distinguish manual and excluded bones',async t=>{
  const {match,checkFiles}=await workspace(t);
  const first=await match({limit:13});
  assert.equal(first.section,'pairs');
  assert.equal(first.matched,23);
  assert.equal(first.total,23);
  assert.ok(Math.abs(first.estimatedScale-1.5)<1e-5);
  assert.equal(first.items.length,13);
  assert.equal(first.nextOffset,13);
  const last=await match({section:'pairs',limit:13,offset:first.nextOffset});
  assert.equal(last.nextOffset,null);
  assert.equal(last.items.length,10);
  const pairs=[...first.items,...last.items];
  for(const key of ['source','target'])assert.equal(new Set(pairs.map(p=>p[key])).size,23);
  const [{source,target},skip]=pairs;
  const options={overrides:[{source,target}],exclude:[skip.source]};
  const changed=await match(options);
  assert.equal(changed.matched,22);
  assert.equal(changed.excluded,1);
  assert.equal(changed.items.find(p=>p.source===source).method,'manual');
  assert.ok(!changed.items.some(p=>p.source===skip.source));
  const excluded=await match({...options,section:'excluded'});
  assert.deepEqual(excluded.items.map(p=>p.source),[skip.source]);
  await assert.rejects(match({...options,exclude:[source]}),/排除/);
  await checkFiles();
});

test('MCP retarget preview exports a separate VMD and offline report that agree with target inspection',async t=>{
  const {dir,file,retarget,inspect,checkFiles}=await workspace(t);
  const preview=await retarget();
  assert.equal(preview.applied,false);
  assert.match(preview.planId,/^[a-f0-9]{64}$/);
  assert.equal(preview.outputPath,undefined);
  assert.equal(preview.matched,23);
  assert.ok(Math.abs(preview.scale-1.5)<1e-5);
  assert.deepEqual([preview.start,preview.end,preview.frames],[0,60,61]);
  assert.ok(preview.boneTracks>0);
  assert.ok(preview.boneKeys<=preview.boneTracks*preview.frames);
  await checkFiles();
  const outputPath=file('target.vmd'),reportPath=file('comparison.html');
  const result=await retarget({planId:preview.planId,apply:true,outputPath,reportPath});
  assert.equal(result.applied,true);
  assert.equal(result.outputPath,outputPath);
  assert.equal(result.reportPath,reportPath);
  for(const key of ['planId','boneKeys','boneTracks','start','end','frames','matched','scale'])
    assert.equal(result[key],preview[key],key);
  const html=await readFile(reportPath,'utf8');
  assert.ok(!html.includes('@@PAYLOAD@@')&&!html.includes(basename(dir)));
  const payload=html.match(/<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/);
  assert.ok(payload);
  const report=JSON.parse(payload[1]);
  assert.deepEqual([report.source.name,report.target.name],['Pilot','Scout']);
  assert.equal(report.pairs.length,result.matched);
  assert.deepEqual(report.frameNumbers,Array.from({length:61},(_,i)=>i));
  const page=await inspect(result.outputPath);
  assert.equal(page.total,result.boneTracks);
  assert.equal(page.motion.bones.matched,result.boneTracks);
  assert.equal(page.items.reduce((sum,b)=>sum+b.keys,0),result.boneKeys);
  // Simplification can drop interior keys while preserving both endpoints.
  for(const row of page.items)assert.deepEqual([row.firstKey,row.lastKey],[0,60],row.name);
  await checkFiles(outputPath,reportPath);
});

test('MCP requires an explicit preview before losing hidden frames on a target without IK',async t=>{
  const {file,motion,retarget,checkFiles}=await workspace(t);
  const motionPath=file('hidden.vmd'),outputPath=file('visible.vmd');
  // Hide at 54, then show again at 59. Scene keys survive a range cut.
  const rows=Buffer.alloc(22);
  rows.writeUInt32LE(2);rows.writeUInt32LE(54,4);rows.writeUInt32LE(59,13);rows[17]=1;
  const data=Buffer.concat([motion.subarray(0,-4),rows]);
  await writeFile(motionPath,data,{flag:'wx'});
  const args={motionPath,start:5,end:15};
  await assert.rejects(retarget(args),/第 54 帧.*visibilityMode/);
  const preview=await retarget({...args,visibilityMode:'drop'});
  assert.equal(preview.droppedVisibility,1);
  assert.ok(preview.warnings.some(x=>x.includes('visibilityMode')));
  const apply={...args,apply:true,planId:preview.planId,outputPath};
  await assert.rejects(retarget(apply),/planId/);
  await checkFiles(motionPath);
  const done=await retarget({...apply,visibilityMode:'drop'});
  assert.equal(done.ikTracks,0);
  const raw=await readFile(outputPath);
  assert.deepEqual(raw.subarray(parseMotion(raw).morphEnd),Buffer.alloc(16));
  assert.deepEqual(await readFile(motionPath),data);
  await checkFiles(motionPath,outputPath);
});

test('MCP local mode preserves rotations, scales translation and keeps absolute frame numbers',async t=>{
  const {file,motion,retarget,inspect,checkFiles}=await workspace(t);
  const options={scale:1.25,start:8,end:16,rotationMode:'local',ikMode:'transfer',morphMode:'drop'};
  const preview=await retarget(options);
  assert.deepEqual([preview.scale,preview.start,preview.end,preview.frames],[1.25,8,16,9]);
  const outputPath=file('segment.vmd'),confirm={...options,apply:true,planId:preview.planId,outputPath};
  await assert.rejects(retarget({...confirm,rotationMode:'pose'}),/planId/);
  await checkFiles();
  await retarget(confirm);
  const input=parseMotion(motion),output=parseMotion(await readFile(outputPath));
  const page=await inspect(outputPath);
  assert.ok(page.items.length);
  for(const row of page.items)assert.deepEqual([row.firstKey,row.lastKey],[8,16],row.name);
  for(const {frame,position} of output.bones.get('センター')){
    const expected=input.bones.get('Center')[frame].position.clone().multiplyScalar(options.scale);
    assert.ok(position.distanceTo(expected)<1e-5,'translation at frame '+frame);
  }
  for(const {frame,rotation} of output.bones.get('左ひじ')){
    const expected=input.bones.get('LeftForeArm')[frame].rotation;
    assert.ok(rotation.angleTo(expected)<1e-5,'rotation at frame '+frame);
  }
  await checkFiles(outputPath);
});
