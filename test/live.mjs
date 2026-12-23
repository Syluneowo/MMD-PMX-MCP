// Explicit, opt-in integration test. Only uses newly launched windows unless the
// maintainer supplies a matching empty/test scene and a pinned sample revision.
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {join,dirname} from 'node:path';
import {connect} from './client.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const config=JSON.parse(await readFile(join(root,'settings.json'),'utf8'));
const sample=join(dirname(config.mmd),'mme','AutoLuminous4','Samples','Sample5.pmx');
async function digest(path){return createHash('sha256').update(await readFile(path)).digest('hex');}
const before=await digest(sample);
assert.equal(before,'042a832f32fbabe6204642aacac1a3d95778df2a65ab8ea3f14a7e4deb1a1b44');
const work=join(root,'local','test-'+Date.now());
await mkdir(work,{recursive:true});
const {client,call}=await connect();
const report={work};
function good(label,value=true){report[label]=value;console.log(label,JSON.stringify(value));}
try{
  const tools=(await client.listTools()).tools;
  good('toolCount',tools.length);
  const p=process.env.MMD_TEST_PMX_PID?Number(process.env.MMD_TEST_PMX_PID):(await call('pmx_open',{path:sample,newInstance:true})).pid;
  const m=process.env.MMD_TEST_MMD_PID?Number(process.env.MMD_TEST_MMD_PID):(await call('mmd_open',{newInstance:true})).pid;
  const status=await call('bridge_status');
  assert(status.mmd.some(a=>a.pid===m&&a.connected));
  assert(status.pmx.some(a=>a.pid===p&&a.connected));
  good('connected',{pmx:p,mmd:m});
  const summary=()=>call('pmx_summary',{pid:p});
  const state=()=>call('mmd_state',{pid:m});
  const initial=await summary();
  if(process.env.MMD_TEST_PMX_PID)assert.equal(initial.revision,process.env.MMD_TEST_REV);
  assert.equal(initial.path.toLowerCase(),sample.toLowerCase());
  assert.equal(initial.counts.vertices,10320);
  const scene=await state();
  assert(scene.enabled&&scene.frame===0 && scene.slots.slice(1).every(x=>x===initial.name));
  good('original',initial.counts);
  const sections=['vertices','bones','materials','morphs','bodies','joints'];
  for(const section of sections){
    const page=await call('pmx_list',{pid:p,section,limit:1});
    assert.equal(page.total,initial.counts[section]);
    assert.equal(page.revision,initial.revision);
  }
  good('sections',sections);
  const rev=initial.revision;
  const selected=await call('pmx_select',{pid:p,revision:rev,section:'bones',index:0});
  assert.deepEqual(selected.selection.bones,[0]);
  good('selected',selected.selection);
  const preview=await call('pmx_preview',{pid:p});
  const jpg=Buffer.from(preview.data,'base64');
  assert.equal(jpg.readUInt16BE(0),0xffd8);
  await writeFile(join(work,'view.jpg'),jpg);
  good('previewBytes',jpg.length);
  const changed=await call('pmx_edit',{pid:p,revision:rev,section:'model',changes:{name:'CodexSample',nameEn:'CodexSample'}});
  try{
    assert.equal(changed.name,'CodexSample');
    assert.notEqual(changed.revision,rev);
    await assert.rejects(call('pmx_edit',{pid:p,revision:rev,section:'model',changes:{name:'stale'}}),/Model changed/);
    good('staleBlocked');
    const copyPath=join(work,'CodexSample.pmx');
    const result=await call('pmx_to_mmd',{pmxPid:p,mmdPid:m,path:copyPath,revision:changed.revision,confirmModel:true});
    good('transfer',result);
    assert.equal(result.delivery.result,'model_added');
    assert.equal(result.delivery.state.selectedName,'CodexSample');
    assert.equal(result.delivery.state.slots.length,scene.slots.length+1);
    const bytes=await readFile(copyPath);
    assert.equal(bytes.subarray(0,4).toString(),'PMX ');
    const at=9+bytes[8];
    assert.equal(bytes.subarray(at+4,at+4+bytes.readUInt32LE(at)).toString(bytes[9]===0?'utf16le':'utf8'),'CodexSample');
    await assert.rejects(call('pmx_export_copy',{pid:p,path:copyPath,revision:changed.revision}));
    assert.deepEqual(await readFile(copyPath),bytes);
    good('duplicateBlocked');
  }finally{
    const live=await summary();
    if(live.revision===changed.revision && live.undoAvailable){
      const restored=await call('pmx_undo',{pid:p,revision:live.revision});
      assert.equal(restored.revision,initial.revision);
      good('undoRestored');
    }
  }
  const originalCopy=await call('pmx_export_copy',{pid:p,revision:rev,path:join(work,'original.pmx')});
  assert(originalCopy.bytes>1024);
  assert.equal((await call('mmd_seek',{pid:m,frame:37})).frame,37);
  assert.equal((await call('mmd_select',{pid:m,slot:0})).selectedSlot,0);
  const right=await call('mmd_view',{pid:m,view:'right'});
  assert.equal(Number(right.camera.rotation[1]),-90);
  await call('mmd_view',{pid:m,view:'front'});
  assert.equal((await call('mmd_seek',{pid:m,frame:0})).frame,0);
  good('seekSelectView');
  good('sourceUnchanged',await digest(sample)===before);
  assert.equal(report.sourceUnchanged,true);
  good('passed');
}finally{
  await client.close();
  await writeFile(join(work,'report.json'),JSON.stringify(report,null,2));
  console.log('Report folder',work);
}
