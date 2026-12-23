// Live test. Always opens an independent MMD scene, no existing PMM is modified.
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {connect} from './client.mjs';
import {fixture} from './fixture.mjs';
import {courierMotion} from './motion.mjs';

const dir=resolve('local','ray-'+Date.now());
await mkdir(dir,{recursive:true});
const {client,call}=await connect();
try{
  const path=join(dir,'Courier.pmx');
  await writeFile(path,fixture(),{flag:'wx'});
  const source=await call('pmx_open',{path,newInstance:true});
  assert.equal(source.counts.vertices,88000);
  const copy=await call('mme_prepare',{effect:'ray'});
  const {profile}=copy;
  const patch={profile,values:{SUN_SHADOW_QUALITY:2}};
  const preview=await call('mme_parameters',patch);
  assert(!preview.applied);
  const saved=await call('mme_parameters',{...patch,apply:true,revision:preview.revision});
  assert.equal(saved.after.SUN_SHADOW_QUALITY,2);
  assert.equal((await call('mme_parameters',{profile})).before.SUN_SHADOW_QUALITY,2);
  const args={pid:source.pid,revision:source.revision,profile,overrides:[{index:5,preset:'amber'}]};
  const draft=await call('pmx_ray_materials',args);
  assert(!draft.applied);
  assert.equal(draft.plan.length,7);
  const {scene}=await call('pmx_ray_materials',{...args,apply:true,path:draft.path});
  assert.equal(scene.assignments.verified,7);
  assert(scene.assignments.environment);
  assert.deepEqual(await readFile(path),fixture());
  const {pid,slot}=scene;
  const motion=courierMotion();
  for(const [key,expectedSlot] of [['motion',slot],['camera',0]]){
    const dest=join(dir,key+'.vmd');
    await call('vmd_create',{path:dest,...motion[key]});
    await call('mmd_select',{pid,slot:expectedSlot});
    const result=await call('mmd_load',{pid,path:dest,expectedSlot});
    assert.equal(result.state.dialogs.length,0);
  }
  assert.equal(Number((await call('mmd_seek',{pid,frame:74})).camera.distance),27.5);
  await call('mmd_seek',{pid,frame:0});
  const {jobId}=await call('mmd_export_video',{pid,path:join(dir,'Courier-Ray.mp4'),start:0,end:149,chunkFrames:75});
  let result;
  for(let i=0;i<200;i++){
    result=await call('mmd_video_status',{jobId});
    if(['failed','done'].includes(result.state))break;
    await sleep(1000);
  }
  assert.equal(result.state,'done',result.error);
  assert.equal(result.stream.frames,150);
  assert.equal(result.segments,2);
  console.log(JSON.stringify({dir,scene,video:result},null,2));
}finally{await client.close();}
