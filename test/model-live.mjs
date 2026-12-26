// Opt-in round trip. Only create independent test windows and generated assets.
import assert from 'node:assert/strict';
import {mkdir,readFile,readdir,rename,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {connect} from './client.mjs';
import {fixture} from './fixture.mjs';

function bitmap(b,g,r){
  const data=Buffer.alloc(70);
  data.write('BM');data.writeUInt32LE(data.length,2);data.writeUInt32LE(54,10);
  data.writeUInt32LE(40,14);data.writeInt32LE(2,18);data.writeInt32LE(2,22);
  data.writeUInt16LE(1,26);data.writeUInt16LE(24,28);data.writeUInt32LE(16,34);
  for(const pos of [54,57,62,65])data.set([b,g,r],pos);
  return data;
}
const work=fileURLToPath(new URL('../local/model-'+Date.now()+'/',import.meta.url));
const source=join(work,'source'),directory=join(work,'bundle');
const path=join(source,'Courier.pmx'),tex=join(source,'tex');
await mkdir(tex,{recursive:true});
const original=fixture();
await writeFile(path,original,{flag:'wx'});
for(const [file,bgr] of [['color.bmp',[160,190,250]],['ramp.bmp',[245,245,245]],['unused.bmp',[0,0,0]]])
  await writeFile(join(tex,file),bitmap(...bgr),{flag:'wx'});
const {client,call}=await connect();
const report={work};
console.log('Model test folder',work);
try{
  const {pid,revision,counts}=await call('pmx_open',{path,newInstance:true});
  report.pid=pid;
  const run=(name,a={})=>call(name,{pid,...a});
  const audit=await run('pmx_audit');
  assert.equal(audit.revision,revision);
  assert.equal(audit.counts.vertices,88000);
  assert.equal(audit.counts.triangles,161920);
  assert.equal(audit.geometry.errors,0);
  assert.equal(audit.geometry.warnings,0);
  assert(Math.abs(audit.geometry.bounds.size[1]-19.75)<1e-4);
  assert.equal(audit.textures.builtin,1);
  report.initial={counts,geometry:audit.geometry};
  console.log('Audit',pid,counts);
  const checkRevision=async rev=>assert.equal((await run('pmx_summary')).revision,rev);
  const edit=(edits,apply=false)=>run('pmx_batch_edit',{revision,edits,apply});
  const material=(index,changes)=>({section:'materials',index,changes});
  const first=material(0,{alpha:0.625,texture:'tex/color.bmp'});
  await assert.rejects(edit([first,material(1000,{edge:false})],true),/Index out of range/);
  await assert.rejects(edit([material(0,{texture:'absent.bmp'})],true),/不可用/);
  await checkRevision(revision);
  const duplicate=await edit([{section:'bones',index:1,changes:{name:'頭'}}],true);
  const warning=(await run('pmx_audit')).geometry.issues.bonesDuplicateName;
  assert.deepEqual(warning.examples,[2]);
  assert.equal(warning.count,1);
  assert.equal((await run('pmx_undo',{revision:duplicate.revision})).revision,revision);
  const edits=[
    {section:'model',changes:{name:'BundleTest',nameEn:'BundleTest'}},first,
    material(1,{edge:false,texture:'tex\\color.bmp'}),material(2,{toon:'tex\\ramp.bmp'}),
    {section:'bones',index:1,changes:{visible:false}},
    {section:'morphs',index:0,changes:{name:'Rise'}}
  ];
  const before=(await run('pmx_list',{section:'materials'})).items;
  const preview=await edit(edits);
  assert(!preview.applied && preview.changed);
  assert.equal(preview.plan.length,edits.length);
  assert.equal(preview.plan[1].before.alpha,1);
  assert.equal(preview.plan[1].after.alpha,0.625);
  await checkRevision(revision);
  const changed=await edit(edits,true);
  assert(changed.applied && changed.model.undoAvailable);
  assert.deepEqual(changed.plan,preview.plan);
  const rev=changed.revision;
  console.log('Batch preview and apply',changed.plan);
  try{
    await assert.rejects(edit(edits,true),/变化|Model changed/);
    await assert.rejects(run('pmx_export_bundle',{revision,directory,apply:true}),/变化/);
    const bundle=(apply=false)=>run('pmx_export_bundle',{revision:rev,directory,mmdCompatible:true,apply});
    const after=(await run('pmx_list',{section:'materials'})).items;
    assert.deepEqual(after[0].diffuse,[...before[0].diffuse.slice(0,3),0.625]);
    assert.equal(after[1].edge,false);
    assert.equal(after[2].toon,'tex\\ramp.bmp');
    const color=join(tex,'color.bmp');
    await rename(color,color+'.hold');
    try{
      const missing=await run('pmx_audit',{onlyProblems:true});
      assert.equal(missing.textures.missing,1);
      assert.equal(missing.textures.items[0].useCount,2);
      assert(!(await bundle()).ready);
      await assert.rejects(bundle(true),/pmx_audit/);
    }finally{await rename(color+'.hold',color);}
    const plan=await bundle();
    assert(plan.ready && !plan.applied);
    assert.deepEqual(await readdir(work),['source']);
    const result=await bundle(true);
    assert(result.applied);
    assert.equal(result.verifiedTextures,2);
    report.bundle=result;
    console.log('Bundle verified',result.path,result.verifiedTextures);
    await checkRevision(rev);
    await assert.rejects(bundle(true),/已存在/);
    assert.deepEqual((await readdir(join(directory,'tex'))).sort(),['color.bmp','ramp.bmp']);
    for(const file of ['color.bmp','ramp.bmp'])
      assert.deepEqual(await readFile(join(directory,'tex',file)),await readFile(join(tex,file)));
    assert.equal((await readFile(result.path))[9],0);
  }finally{
    const current=await run('pmx_summary');
    if(current.revision===rev && current.undoAvailable)await run('pmx_undo',{revision:rev});
  }
  await checkRevision(revision);
  assert.deepEqual(await readFile(path),original);
  report.undoAndSourceVerified=true;
  const copy=await call('pmx_open',{path:report.bundle.path,newInstance:true});
  report.copyPid=copy.pid;
  assert.equal(copy.name,'BundleTest');
  assert.deepEqual(copy.counts,counts);
  const checked=await call('pmx_audit',{pid:copy.pid});
  assert.equal(checked.textures.root,directory);
  assert.equal(checked.textures.ready,2);
  assert.equal(checked.textures.missing+checked.textures.blocked,0);
  const list=async section=>(await call('pmx_list',{pid:copy.pid,section})).items;
  assert.equal((await list('morphs'))[0].name,'Rise');
  assert.equal((await list('bones'))[1].visible,false);
  assert.equal((await list('materials'))[0].diffuse[3],0.625);
  const scene=await call('mmd_open',{newInstance:true});
  report.mmdPid=scene.pid;
  const loaded=await call('mmd_load',{pid:scene.pid,path:report.bundle.path,confirmModel:true});
  assert.equal(loaded.result,'model_added');
  assert.equal(loaded.state.selectedName,copy.name);
  report.passed=true;
  console.log('PMXEditor and MMD reopened the bundle',copy.pid,scene.pid,loaded.state.slots);
}finally{
  await client.close();
  await writeFile(join(work,'report.json'),JSON.stringify(report,null,2));
}
