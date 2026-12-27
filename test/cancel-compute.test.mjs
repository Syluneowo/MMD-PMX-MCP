import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,realpath,rm,rmdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {alternateNames,garment} from './garment.mjs';

test('cancelling a running remap over MCP leaves its output path free for retry',async t=>{
  const dir=await mkdtemp(join(await realpath(tmpdir()),'pmx-cancel-'));
  const path=join(dir,'model.pmx'),motionPath=join(dir,'alternate.vmd'),outputPath=join(dir,'aligned.vmd');
  t.after(async()=>{
    for(const file of [path,motionPath,outputPath])await rm(file,{force:true});
    await rmdir(dir);
  });
  const {pmx,vmd}=garment(),{renamed,mappings}=alternateNames(vmd);
  await writeFile(path,pmx);await writeFile(motionPath,renamed);

  // Exercise the real request queue and SDK cancellation with a local transport.
  const [local,remote]=InMemoryTransport.createLinkedPair(),connect=Server.prototype.connect;
  t.mock.method(Server.prototype,'connect',function(){return connect.call(this,remote);});
  await import('../server.mjs');
  const client=new Client({name:'cancel-check',version:'1'});
  t.after(()=>client.close());
  await client.connect(local);
  const name='pmx_remap_motion',args={path,motionPath,mappings};
  const preview=await client.callTool({name,arguments:args});
  assert.ok(!preview.isError,preview.content[0].text);
  const {planId}=JSON.parse(preview.content[0].text);
  const request={name,arguments:{...args,apply:true,planId,outputPath}};

  // Cancel after worker startup, before its first result, regardless of CPU speed.
  const controller=new AbortController();
  const cancel=worker=>worker.once('online',()=>controller.abort(new Error('cancel remap')));
  process.once('worker',cancel);
  try{
    await assert.rejects(client.callTool(request,undefined,{signal:controller.signal}),/cancel remap/);
  }finally{process.off('worker',cancel);}
  // This queued request cannot complete until the cancelled job has cleaned up.
  const check=await client.callTool({name:'pmx_inspect_motion',arguments:{path}});
  assert.ok(!check.isError,check.content[0].text);
  assert.deepEqual((await readdir(dir)).sort(),['alternate.vmd','model.pmx']);
  const retry=await client.callTool(request);
  assert.ok(!retry.isError,retry.content[0].text);
  assert.deepEqual(await readFile(outputPath),vmd);
});
