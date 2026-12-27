import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {writeOutputs} from '../output-files.mjs';

async function workspace(t){
  const dir=await fs.mkdtemp(join(tmpdir(),'pmx-outputs-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:3}));
  const file=name=>join(dir,name);
  const names=async()=>(await fs.readdir(dir)).sort();
  return {file,names,pmx:file('a.pmx'),vmd:file('a.vmd'),html:file('a.html'),csv:file('a.csv')};
}

test('a successful export preserves binary and UTF-8 data',async t=>{
  const {pmx,vmd,html,csv}=await workspace(t);
  const entries=[[pmx,Buffer.from([0,255])],[vmd,Uint8Array.of(128,0)],[html,'报告'],[csv,'\ufeff1,2\r\n']];
  await writeOutputs(entries);
  for(const [path,data] of entries)assert.deepEqual(await fs.readFile(path),Buffer.from(data));
});

test('a late conflict leaves no partial set and never writes the first file',async t=>{
  const {names,pmx,vmd,html,csv}=await workspace(t);
  await fs.writeFile(csv,'existing');
  async function* first(){assert.fail('wrote before reserving all outputs');}
  await assert.rejects(writeOutputs([[pmx,first()],[vmd,'motion'],[html,'report'],[csv,'data']]),{code:'EEXIST'});
  assert.deepEqual(await names(),['a.csv']);
  assert.equal(await fs.readFile(csv,'utf8'),'existing');
});

test('an already cancelled request stops before opening any output',async t=>{
  const {names,pmx}=await workspace(t);
  const open=t.mock.method(fs,'open');
  await assert.rejects(writeOutputs([[pmx,'model']],AbortSignal.abort()),{name:'AbortError'});
  assert.equal(open.mock.callCount(),0);
  assert.deepEqual(await names(),[]);
});

test('cancellation during a write removes complete, partial and reserved files',async t=>{
  const {names,pmx,vmd,html,csv}=await workspace(t);
  const controller=new AbortController();
  async function* motion(){
    yield Buffer.from('part');
    assert.equal(await fs.readFile(vmd,'utf8'),'part');
    controller.abort();
    yield Buffer.from('tail');
  }
  await assert.rejects(writeOutputs([[pmx,'model'],[vmd,motion()],[html,'report'],[csv,'data']],
    controller.signal),{name:'AbortError'});
  assert(controller.signal.aborted);
  assert.deepEqual(await names(),[]);
});

test('cancellation during the final ownership check rolls back closed files',async t=>{
  const {names,pmx,vmd}=await workspace(t);
  const controller=new AbortController(),lstat=fs.lstat;
  t.mock.method(fs,'lstat',async (path,options)=>{
    const info=await lstat(path,options);
    if(path===vmd)controller.abort();
    return info;
  });
  await assert.rejects(writeOutputs([[pmx,'model'],[vmd,'motion']],controller.signal),{name:'AbortError'});
  assert.deepEqual(await names(),[]);
});

test('rollback preserves an external replacement and reports its path',async t=>{
  const {file,names,pmx,vmd,csv}=await workspace(t);
  const controller=new AbortController();
  async function* motion(){
    await fs.rename(pmx,file('moved.pmx'));
    await fs.writeFile(pmx,'external',{flag:'wx'});
    controller.abort();
    yield Buffer.from('tail');
  }
  await assert.rejects(writeOutputs([[pmx,'model'],[vmd,motion()],[csv,'data']],controller.signal),
    e=>e.cause?.name==='AbortError'&&e.message.includes(pmx));
  assert.deepEqual(await names(),['a.pmx','moved.pmx']);
  assert.equal(await fs.readFile(pmx,'utf8'),'external');
});

test('a failed unlink is reported alongside the write error and cleanup continues',async t=>{
  const {names,pmx,vmd,csv}=await workspace(t);
  const unlink=fs.unlink;
  t.mock.method(fs,'unlink',async path=>{
    if(path===vmd)throw Object.assign(new Error('locked'),{code:'EPERM'});
    await unlink(path);
  });
  async function* fail(){throw new Error('write failed');}
  await assert.rejects(writeOutputs([[pmx,'model'],[vmd,'motion'],[csv,fail()]]),
    e=>e.cause?.message==='write failed'&&e.message.includes(vmd)&&e.message.includes('write failed'));
  assert.deepEqual(await names(),['a.vmd']);
});
