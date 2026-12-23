// Live round-trip using independent windows and an original test mesh.
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {connect} from './client.mjs';
import {fixture} from './fixture.mjs';

const folder=fileURLToPath(new URL('../local/preview-'+Date.now()+'/',import.meta.url));
await mkdir(folder,{recursive:true});
const path=join(folder,'Courier.pmx'), original=fixture();
await writeFile(path,original,{flag:'wx'});
const {call,client}=await connect();
async function until(name,jobId,predicate){
  for(let i=0;i<90;i++){
    const s=await call(name,{jobId});
    if(s.state==='failed')throw new Error(s.error);
    if(predicate(s))return s;
    await sleep(800);
  }
  throw new Error('Timeout '+jobId);
}
let jobId;
try{
  const {pid,revision}=await call('pmx_open',{path,newInstance:true});
  jobId=(await call('pmx_sync_start',{pid,revision,minutes:3})).jobId;
  const synced=rev=>until('pmx_sync_status',jobId,s=>s.syncedRevision===rev && s.state==='watching');
  const first=await synced(revision);
  const edit=await call('pmx_edit',{pid,revision,section:'materials',index:0,changes:{diffuse:[0.7,0.14,0.24,1]}});
  const second=await synced(edit.revision);
  assert.notEqual(first.tag,second.tag);
  assert.equal(second.updates,2);
  assert.equal((await call('pmx_undo',{pid,revision:edit.revision})).revision,revision);
  const third=await synced(revision);
  const state=await call('mmd_state',{pid:third.mmdPid});
  assert.deepEqual(state.slots.slice(1),[third.tag]);
  assert.equal((await readFile(third.path))[9],0);
  assert.deepEqual(await readFile(path),original);
  const stopped=await call('pmx_sync_stop',{jobId});
  assert.equal(stopped.state,'stopped');
  jobId=undefined;
  const video=await call('mmd_export_video',{pid:third.mmdPid,path:join(folder,'check.mp4'),start:0,end:11,chunkFrames:6});
  const final=await until('mmd_video_status',video.jobId,s=>s.state==='done');
  assert.equal(final.stream.frames,12);
  assert.equal(final.segments,2);
  console.log({updates:third.updates,video:final});
}finally{
  if(jobId)await call('pmx_sync_stop',{jobId});
  await client.close();
}
