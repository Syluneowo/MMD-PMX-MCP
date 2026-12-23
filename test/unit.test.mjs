import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {readFile,mkdir} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {tools,invoke,validatePath} from '../tools.mjs';
import {connect} from './client.mjs';
import iconv from 'iconv-lite';
import {z} from 'zod';
import {vmdInput,makeVmd} from '../vmd.mjs';

import {checkScene} from '../sync.mjs';
import {verifyStream} from '../video.mjs';
test('preview can only retire its own slot on the original instance',()=>{
  const s={slots:['camera','MCP-1234567890'],instance:'one',accessories:[]};
  checkScene(s,'one',s.slots[1]);
  assert.throws(()=>checkScene(s,'two',s.slots[1]));
  assert.throws(()=>checkScene(s,'one','MCP-1234567891'));
  assert.throws(()=>checkScene({...s,slots:[...s.slots,'user model']},'one',s.slots[1]));
});
test('video stream verification checks count and fractional rate',()=>{
  const s={width:1920,height:900,codec_name:'rawvideo',nb_frames:'10',r_frame_rate:'5000000/83333'};
  assert.equal(verifyStream(s,10,60).frames,10);
  assert.throws(()=>verifyStream(s,9,60));
  assert.throws(()=>verifyStream(s,10,30));
  assert.throws(()=>verifyStream(undefined,10,60));
});
test('jobs reject paths and unknown frame rates before dispatch',async()=>{
  await assert.rejects(invoke('pmx_sync_stop',{jobId:'../not-an-id'}));
  await assert.rejects(invoke('mmd_video_status',{jobId:'../not-an-id'}));
  await assert.rejects(invoke('mmd_export_video',{path:'C:\\file.mp4',start:10,end:3}));
  await assert.rejects(invoke('mmd_export_video',{path:'C:\\file.mp4',end:3,fps:20}));
});

import {configure} from '../effects.mjs';
import {classify,assignments} from '../ray.mjs';
import {updateAssignments} from '../assignments.mjs';
import {courierMotion} from './motion.mjs';

test('tools expose default inputs as optional and reject generic shader paths',async()=>{
  assert.deepEqual(tools.get('pmx_ray_materials').spec.inputSchema.required,['revision','profile']);
  assert.deepEqual(tools.get('mmd_export_video').spec.inputSchema.required,['path','end']);
  await assert.rejects(invoke('mme_load',{profile:'C:\\test.x'}));
  await assert.rejects(invoke('mme_control',{menu:40001}));
  await assert.rejects(invoke('mme_prepare',{effect:'custom',path:'x.fx'}));
  await assert.rejects(invoke('mme_prepare',{effect:'ray',values:{arbitrary:1}}));
});

test('effect edits preserve the original code page, enforce limits and reject duplicate definitions',()=>{
  const sample=Buffer.from('// \x82\xa0\r\nfloat Extent\n<\n> = float( 0.002 );\nfloat Strength < > = float( 0.7 );\n#define MIX_TYPE  1\n','latin1');
  const p=configure('diffusion',sample,{Strength:0.34,MIX_TYPE:0});
  assert.equal(p.before.Strength,0.7);
  assert.equal(p.after.MIX_TYPE,0);
  assert.deepEqual(p.data.subarray(0,7),sample.subarray(0,7));
  assert.equal(configure('diffusion',p.data,{}).before.Strength,0.34);
  assert.throws(()=>configure('diffusion',sample,{Extent:1}));
  assert.throws(()=>configure('diffusion',sample,{MIX_TYPE:0.5}));
  assert.throws(()=>configure('diffusion',sample,{AA_QUALITY:2}));
  assert.throws(()=>configure('diffusion',Buffer.concat([sample,sample]),{}));
});
test('material classification, overrides and duplicate index rejection',()=>{
  const names=['髪','面部皮肤','金属','镜片','スカート布','发光','未命名'];
  const rows=names.map((name,index)=>({index,name,nameEn:''}));
  assert.deepEqual(rows.map(classify),['hair','skin','metal','glass','cloth','light','default']);
  assert.equal(assignments(rows,[{index:0,preset:'default'}])[0].preset,'default');
  assert.throws(()=>assignments(rows,[{index:0},{index:0}]));
  assert.throws(()=>assignments(rows,[{index:7}]));
});
test('EMM round-trip matches the Ray owner, preserves other sections and verifies each subset',()=>{
  const file=join(root,'test.emm'),spec={path:join(root,'model.pmx'),ray:join(root,'ray.x'),main:join(root,'main.fx'),base:join(root,'base.fx'),materials:[join(root,'skin.fx'),join(root,'eye.fx')]};
  const input=['[Info]','Version = 3','','[Object]','Acs1 = ray.x','Pmd2 = model.pmx','Pmd3 = other.pmx','[Effect]','Pmd2 = none','Pmd3 = other.fx','[Effect@MaterialMap]','Owner = Acs1','Pmd2.show = false','Pmd2[1] = old.fx','[Effect@PSSM1]','Pmd2 = shadow.fx',''].join('\r\n');
  const patched=updateAssignments(input,file,spec);
  assert(patched.includes('Pmd3 = other.fx') && patched.includes('Pmd2 = shadow.fx'));
  assert(!patched.includes('old.fx'));
  assert.equal(updateAssignments(patched,file,spec,true),patched);
  assert.throws(()=>updateAssignments(patched.replace('eye.fx','wrong.fx'),file,spec,true));
  assert.throws(()=>updateAssignments(input.replace('Owner = Acs1','Owner = Acs2'),file,spec));
  assert.throws(()=>updateAssignments(input.replace('other.pmx','model.pmx'),file,spec));
});
test('showcase motion has 150 camera frames and all model keys serialized',()=>{
  const {motion,camera}=courierMotion();
  assert.equal(make(motion).readUInt32LE(50),73);
  assert.equal(make(camera).readUInt32LE(58),150);
});

const make=args=>makeVmd(z.strictObject(vmdInput).parse(args));
const root=fileURLToPath(new URL('../',import.meta.url));
const key={frame:0,target:[0,12,0],distance:-35,rotationDegrees:[0,30,0],fov:42};
const bone={frame:30,name:'センター',position:[2.5,0,0],quaternion:[0,0,0,0.25]};
test('VMD 0002 camera offsets, degree conversion and reserved sections',()=>{
 const v=make({camera:[{...key,frame:30},key]});
 assert.equal(v.length,74+2*61);
 assert.equal(v.subarray(0,25).toString(),'Vocaloid Motion Data 0002');
 assert.equal(iconv.decode(v.subarray(30,50),'cp932').replace(/\0/g,''),'カメラ・照明');
 assert.equal(v.readUInt32LE(58),2);
 assert.equal(v.readUInt32LE(62),0);
 assert.equal(v.readFloatLE(66),-35);
 assert(Math.abs(v.readFloatLE(86)-Math.PI/6)<1e-6);
 assert.equal(v.readUInt32LE(118),42);
 assert.equal(v.readUInt32LE(123),30);
 assert.deepEqual(v.subarray(-12),Buffer.alloc(12));
});
test('VMD bone and morph records preserve Shift-JIS and normalize quaternions',()=>{
 const v=make({modelName:'Test',bones:[bone],morphs:[{frame:3,name:'笑い',weight:0.75}]});
 assert.equal(v.length,74+111+23);
 assert.equal(v.readUInt32LE(50),1);
 assert.equal(iconv.decode(v.subarray(54,69),'cp932').replace(/\0/g,''),bone.name);
 assert.equal(v.readUInt32LE(69),30);
 assert.equal(v.readFloatLE(73),2.5);
 assert.equal(v.readFloatLE(97),1);
 assert.equal(v.readUInt32LE(165),1);
 assert.equal(v.readFloatLE(188),0.75);
});
test('reject invalid keyframes, conflicting types, and lossy strings',()=>{
 for(const args of [{},{camera:[key,key]},{camera:[key],modelName:'a'},{modelName:'x',bones:[bone,bone]},
   {modelName:'x',bones:[{...bone,quaternion:[0,0,0,0]}]},{modelName:'x',bones:[{...bone,name:'1234567890123456'}]},
   {modelName:'🌱',bones:[bone]},{camera:[{...key,frame:-2}]}])assert.throws(()=>make(args));
});
test('fail closed on non-asset paths and reserved devices',async()=>{
 for(const p of ['relative.pmx','C:\\CON.pmx','C:\\test\\a.pmx:extra','C:\\a\\..\\b.pmx','C:\\a.exe','C:\\nul.txt.pmx',
   '\\\\server\\a\\b.pmx','\\\\?\\C:\\a.pmx','C:\\x?.pmx','C:\\x \\test.pmx']){
   await assert.rejects(validatePath(p,['.pmx'],true),/本地|类型/);
 }
});
test('VMD output never replaces existing files',async()=>{
 const dir=join(root,'local');await mkdir(dir,{recursive:true});
 const path=join(dir,'test-'+randomUUID()+'.vmd');
 await invoke('vmd_create',{path,camera:[key]});
 const saved=await readFile(path);
 await assert.rejects(invoke('vmd_create',{path,camera:[{...key,frame:3}]}),/EEXIST/);
 assert.deepEqual(await readFile(path),saved);
});
test('strict schemas, no generic code or desktop commands',async()=>{
 for(const [name,args] of [['shell',{}],['bridge_status',{op:'anything'}],['pmx_edit',{section:'model',changes:{name:'unsafe'}}],
    ['pmx_edit',{revision:'a'.repeat(64),section:'materials',changes:{name:'no index'}}],
    ['pmx_edit',{revision:'a'.repeat(64),section:'model',changes:{command:'invalid'}}],
    ['mmd_view',{view:'raw'}],['mmd_seek',{frame:-1}],['mmd_model_prompt',{token:'',accept:true}]]){
   await assert.rejects(invoke(name,args));
 }
});
test('MCP stdio discovery and error replies without launching any applications',async()=>{
 const {client}=await connect();
 try {
   const list=(await client.listTools()).tools;
   assert.equal(list.length,tools.size);
   assert(list.every(t=>t.inputSchema.type==='object'&&t.inputSchema.additionalProperties===false));
   assert(list.find(t=>t.name==='pmx_summary').annotations.readOnlyHint);
   const invalid=await client.callTool({name:'mmd_load',arguments:{path:'x',arbitraryKey:true}});
   assert.equal(invalid.isError,true);
   const unknown=await client.callTool({name:'shell',arguments:{}});
   assert.equal(unknown.isError,true);
 }finally{await client.close()}
});
