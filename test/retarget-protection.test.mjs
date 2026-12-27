import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFile,mkdtemp,readFile,readdir,realpath,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {invoke} from '../tools.mjs';
import {parseMotion} from '../motion.mjs';
import {garment} from './garment.mjs';

async function workspace(t){
  const dir=await mkdtemp(join(await realpath(tmpdir()),'pmx-retarget-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}));
  const file=name=>join(dir,name);
  const {pmx,vmd}=garment();
  const input={sourcePath:file('source.pmx'),path:file('target.pmx'),motionPath:file('source.vmd')};
  await writeFile(input.sourcePath,pmx);
  await writeFile(input.path,pmx);
  await writeFile(input.motionPath,vmd);
  const outputs={outputPath:file('result.vmd'),reportPath:file('result.html')};
  const run=(options,signal)=>invoke('pmx_retarget_motion',{...input,...options},signal);
  const snapshot=async()=>Promise.all((await readdir(dir)).sort().map(async name=>[name,await readFile(file(name))]));
  async function reject(options,reason,signal){
    const before=await snapshot();
    await assert.rejects(run(options,signal),reason);
    assert.deepEqual(await snapshot(),before);
  }
  return {file,input,outputs,run,reject,snapshot};
}

test('retarget requires an explicit confirmation, current plan and new VMD path',async t=>{
  const {file,input,outputs,run,reject,snapshot}=await workspace(t);
  const before=await snapshot(),{applied,planId}=await run();
  assert.equal(applied,false);
  assert.match(planId,/^[0-9a-f]{64}$/);
  assert.deepEqual(await snapshot(),before);
  const {outputPath,reportPath}=outputs;
  for(const opts of [{planId},{outputPath},{apply:true,planId},{apply:true,outputPath}])
    await reject({...opts,reportPath},/planId/);
  const apply={apply:true,planId,...outputs};
  await reject({...apply,planId:'invalid'},/planId/);
  await reject({...apply,apply:'true'},/apply/);
  await reject({...apply,scale:-1},/scale|比例/);
  await reject({...apply,sourcePath:input.motionPath},/pmx/i);
  await reject({...apply,path:input.motionPath},/pmx/i);
  await reject({...apply,motionPath:input.sourcePath},/vmd/i);
  await reject({...apply,outputPath:file('wrong.pmx')},/vmd/i);
  await reject({...apply,reportPath:file('wrong.txt')},/html/i);
});

test('an occupied VMD or HTML preserves every input and prevents the other output',async t=>{
  const {file,input,outputs,run,reject}=await workspace(t);
  const occupied=file('reserved.vmd'),reportPath=file('reserved.html');
  await writeFile(occupied,'unrelated VMD');
  await writeFile(reportPath,'unrelated report');
  const {planId}=await run();
  const apply={apply:true,planId,...outputs};
  for(const outputPath of [input.motionPath,occupied])await reject({...apply,outputPath},/存在|EEXIST/);
  await reject({reportPath},/存在|EEXIST/);
  await reject({...apply,reportPath},/存在|EEXIST/);
});

test('retarget binds the preview to all three paths, their bytes and the sampling settings',async t=>{
  const {file,input,outputs,run,reject}=await workspace(t);
  const settings={scale:1,start:20,end:26};
  const {planId}=await run(settings);
  const apply={...settings,apply:true,planId,...outputs};
  for(const change of [{scale:1.25},{start:21},{end:27}])await reject({...apply,...change},/planId/);
  for(const [key,path] of Object.entries(input)){
    const copy=file(key+(key==='motionPath'?'.vmd':'.pmx'));
    await copyFile(path,copy);
    await reject({...apply,[key]:copy},/planId/);

    // Alter only a PMX comment or a VMD coordinate. Both remain valid files.
    const original=await readFile(path),changed=Buffer.from(original);
    if(key==='motionPath')changed.writeFloatLE(.25,54+2*111+15+4);
    else{
      const at=changed.indexOf(Buffer.from('Original motion and cloth test','utf16le'));
      assert.notEqual(at,-1);
      changed[at]=65;
    }
    await writeFile(path,changed);
    await reject(apply,/planId/);
    await writeFile(path,original);
  }
  assert.equal((await run(settings)).planId,planId);
});

test('retarget cancellation before and during computation leaves both paths free for retry',async t=>{
  const {file,outputs,run,reject,snapshot}=await workspace(t);
  const before=await snapshot(),{planId}=await run();
  const apply={apply:true,planId,...outputs};
  await reject(apply,{name:'AbortError'},AbortSignal.abort());
  const controller=new AbortController();
  const cancel=worker=>worker.once('online',()=>controller.abort());
  process.once('worker',cancel);
  try{await reject(apply,{name:'AbortError'},controller.signal);}
  finally{process.off('worker',cancel);}
  assert(controller.signal.aborted);
  const result=await run(apply);
  assert.equal(result.applied,true);
  assert.equal(result.planId,planId);
  assert(parseMotion(await readFile(outputs.outputPath)).bones.size>0);
  assert.match(await readFile(outputs.reportPath,'utf8'),/<html\b/i);
  for(const [name,bytes] of before)assert.deepEqual(await readFile(file(name)),bytes);
  await reject(apply,/存在|EEXIST/);
});
