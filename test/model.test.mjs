import test from 'node:test';
import assert from 'node:assert/strict';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdir,mkdtemp,readFile,readdir,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {invoke,tools,requirePlugin,validatePath} from '../tools.mjs';
import {registerModel} from '../model.mjs';
import {relativeTexture,scanTextures,texturePage,exportBundle} from '../textures.mjs';

const revision='a'.repeat(64);
const row=(index,changes)=>({section:'materials',index,changes});
async function workspace(t){
  const root=await mkdtemp(join(await realpath(tmpdir()),'mmd-pmx-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const source=join(root,'source'),directory=join(root,'output');
  await mkdir(join(source,'tex'),{recursive:true});
  const path=join(source,'模型.pmx');
  await writeFile(path,'source');
  await writeFile(join(source,'tex','a.png'),'albedo');
  await writeFile(join(source,'tex','b.spa'),'sphere');
  await writeFile(join(source,'tex','unused.png'),'unused');
  const model={pid:1,path,revision,pmxVersion:2,materials:[
    {index:0,texture:'tex/a.png',sphere:'tex\\b.spa',toon:'toon01.bmp'},
    {index:1,texture:'.\\tex\\A.png',toon:'toon01.bmp'}]};
  return {model,source,root,directory};
}

test('version gates support existing plugins and reject unknown or mismatched instances',()=>{
  const hello={pid:4,x64:true,version:'1.1.1'};
  requirePlugin(hello,4,'1.1.1');
  requirePlugin({...hello,version:'1.2.0'},4,'1.1.1');
  requirePlugin({...hello,version:'1.0.0'},4);
  assert.throws(()=>requirePlugin(hello,4,'1.2.0'),/1.2.0/);
  assert.throws(()=>requirePlugin(hello,3));
  assert.throws(()=>requirePlugin({...hello,x64:false},4));
  assert.throws(()=>requirePlugin({...hello,version:'1.99.9'},4));
});

test('batch schemas reject invalid targets, conflicting colors and unsafe paths before dispatch',async()=>{
  assert.deepEqual(tools.get('pmx_batch_edit').spec.inputSchema.required,['revision','edits']);
  assert.deepEqual(tools.get('pmx_export_bundle').spec.inputSchema.required,['revision','directory']);
  assert(tools.get('pmx_audit').spec.annotations.readOnlyHint);
  assert.equal(tools.get('pmx_batch_edit').schema.parse({revision,edits:[row(4,{alpha:0})]}).apply,false);
  for(const edits of [
    [],[row(2,{})],[row(1,{alpha:1.1})],[row(2,{alpha:0,diffuse:[0,0,0,1]})],
    [row(1,{edge:true}),row(1,{alpha:0.5})],[row(1,{texture:'..\\a.bmp'})],
    [row(1,{visible:true})],[row(1,{name:'a\0b'})],[{section:'bones',changes:{name:'x'}}],
    [{section:'model',index:0,changes:{name:'bad'}}],[{section:'morphs',index:1,changes:{comment:'bad'}}],
    Array.from({length:101},(_,i)=>row(i,{alpha:0})),
    Array.from({length:100},(_,i)=>row(i,{name:'头'.repeat(160),nameEn:'名'.repeat(160)}))
  ])await assert.rejects(invoke('pmx_batch_edit',{revision,edits,apply:true}));
  await assert.rejects(invoke('pmx_audit',{limit:200}));
  await assert.rejects(invoke('pmx_export_bundle',{directory:'C:\\output',apply:true}));
});

test('batch verifies replacement files against a pinned editor and revision',async t=>{
  const {model}=await workspace(t);
  const calls=[];
  let run;
  registerModel({pid:null,revision:null,tool(name,description,schema,fn){if(name==='pmx_batch_edit')run=fn;},
    activePmx:async (args,op)=>{calls.push(op);return op==='summary'?model:args;}});
  const replace=(texture,rev=revision)=>run({edits:[row(0,{texture})],revision:rev,apply:true});
  await assert.rejects(replace('missing.png'),/不可用/);
  await assert.rejects(replace('tex/a.png','b'.repeat(64)),/revision/);
  assert.deepEqual(calls,['summary','summary']);
  const result=await replace('tex/a.png');
  assert.equal(result.pid,model.pid);
  assert.equal(result.edits[0].changes.texture,'tex\\a.png');
  assert.deepEqual(calls,['summary','summary','summary','batch']);
});

test('only relative texture files are supported, including sphere maps and nested names',async()=>{
  assert.equal(relativeTexture('./材质/内层/sky.SPH'),'材质\\内层\\sky.SPH');
  for(const s of ['', '.', '../x.png','\\x.png','C:X.png','D:/x.png','//host/share/x.png','tex//a.png',
    'tex\\..\\a.png','foo.\\a.bmp','tex\\CON.png','com¹.bmp','aux .dds','tex\\x.txt:other.bmp',
    'tex\\x.png ','model.pmx','fx.fx','evil.dll','a\0.bmp','a'.repeat(241)+'.png'])assert.throws(()=>relativeTexture(s));
  for(const path of ['C:\\lpt².pmx','C:\\conout$.pmx','C:\\Nul .pmx'])
    await assert.rejects(validatePath(path,['.pmx'],true),/本地/);
});

test('audit groups shared refs, counts local Toon overrides and paginates problems',async t=>{
  const {model,source}=await workspace(t);
  const scan=await scanTextures(model);
  assert.deepEqual(scan.stats,{total:3,ready:2,builtin:1,missing:0,blocked:0,bytes:12});
  assert.equal(scan.entries[0].useCount,2);
  assert.equal(texturePage(scan,{onlyProblems:true}).matched,0);
  await writeFile(join(source,'toon01.bmp'),'custom');
  await writeFile(join(source,'empty.png'),'');
  model.materials.push({index:2,texture:'empty.png',sphere:'../bad.sph',toon:'toon11.bmp'});
  const next=await scanTextures(model);
  assert.equal(next.stats.ready,3);
  assert.equal(next.stats.builtin,0);
  const filtered=texturePage(next,{onlyProblems:true,limit:2});
  assert.equal(filtered.matched,3);
  assert.equal(filtered.nextOffset,2);
  assert.deepEqual(filtered.items.map(s=>s.status),['blocked','blocked']);
  assert.equal(texturePage(next,{onlyProblems:true,offset:2}).items[0].status,'missing');
  const ordinary=await scanTextures({...model,materials:[{index:0,texture:'toon02.bmp',toon:'toon02.bmp'}]});
  assert.equal(ordinary.stats.missing,1);
});

test('junctions and non-local model roots block texture access',async t=>{
  const {model,source,root}=await workspace(t);
  await symlink(root,join(source,'outside'),'junction');
  model.materials=[{index:0,texture:'outside/source/tex/a.png'}];
  assert.equal((await scanTextures(model)).stats.blocked,1);
  model.materials=[{index:1,texture:'tex/a.png'}];
  for(const path of [null,'','\\\\host\\dir\\model.pmx'])
    assert.equal((await scanTextures({...model,path})).stats.blocked,1);
});

test('bundle previews without writes and publishes only verified referenced files and snapshot',async t=>{
  const {model,directory,source,root}=await workspace(t);
  const options={directory,revision,mmdCompatible:true};
  const preview=await exportBundle(model,options,assert.fail);
  assert(preview.ready && !preview.applied);
  assert.deepEqual(await readdir(root),['source']);
  const save=async args=>{
    assert.equal(args.pid,model.pid);
    assert.equal(args.revision,model.revision);
    assert.equal(args.mmdCompatible,true);
    await writeFile(args.path,'snapshot',{flag:'wx'});
    return {bytes:8,revision};
  };
  options.apply=true;
  const result=await exportBundle(model,options,save);
  assert(result.applied);
  assert.equal(result.verifiedTextures,2);
  assert.equal(result.path,join(directory,'模型.pmx'));
  assert.equal(await readFile(result.path,'utf8'),'snapshot');
  assert.deepEqual((await readdir(join(directory,'tex'))).sort(),['a.png','b.spa']);
  assert.equal(await readFile(join(directory,'tex','a.png'),'utf8'),'albedo');
  assert.equal(await readFile(join(source,'模型.pmx'),'utf8'),'source');
  await assert.rejects(exportBundle(model,options,assert.fail),/已存在/);
  assert.equal(await readFile(result.path,'utf8'),'snapshot');
});

test('bundle rejects invalid inputs and rolls back partial exports without touching a competing directory',async t=>{
  const {model,directory,root}=await workspace(t);
  const options={directory,revision,apply:true};
  await assert.rejects(exportBundle({...model,revision:'bad'},options,assert.fail),/revision/);
  await assert.rejects(exportBundle({...model,pmxVersion:2.1},{...options,mmdCompatible:true},assert.fail),/2.0/);
  await assert.rejects(exportBundle(model,{...options,directory:root+'\\..\\bad'},assert.fail),/本地/);
  const bad={...model,materials:[{index:1,texture:'missing.png'}]};
  assert.equal((await exportBundle(bad,{...options,apply:false},assert.fail)).ready,false);
  await assert.rejects(exportBundle(bad,options,assert.fail),/pmx_audit/);
  await assert.rejects(exportBundle(model,options,async()=>{throw new Error('Model changed');}),/Model changed/);
  await assert.rejects(exportBundle(model,options,async ({path})=>{
    await writeFile(path,'short');
    return {revision,bytes:80};
  }),/校验失败/);
  assert.deepEqual(await readdir(root),['source']);
  await assert.rejects(exportBundle(model,options,async ({path})=>{
    await mkdir(directory);
    await writeFile(join(directory,'keep.txt'),'other');
    await writeFile(path,'x');
    return {revision,bytes:1};
  }),/已存在/);
  assert.equal(await readFile(join(directory,'keep.txt'),'utf8'),'other');
  assert.deepEqual((await readdir(root)).sort(),['output','source']);
});

test('bundle rechecks both source metadata and staged content after exporting the PMX',async t=>{
  const {model,directory,root,source}=await workspace(t);
  for(const tamperSource of [false,true]){
    await assert.rejects(exportBundle(model,{directory,revision,apply:true},async ({path})=>{
      await writeFile(path,'model');
      const base=tamperSource?source:dirname(path);
      await writeFile(join(base,'tex','a.png'),tamperSource?'replaced':'xxxxxx');
      return {revision,bytes:5};
    }),tamperSource?/已变动/:/贴图副本校验失败/);
    assert.deepEqual(await readdir(root),['source']);
  }
});
