// Validate the configured MCP server via the local Codex app-server RPC only.
// No inference request is sent. The temporary thread holds a tool connection.
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {readFile,writeFile,mkdir,mkdtemp} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {tools} from '../tools.mjs';
import {garment,alternateNames} from './garment.mjs';
import {retargetFixture} from './retarget-fixture.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const proc=spawn('codex.exe',['app-server','--listen','stdio://'],{cwd:root,stdio:['pipe','pipe','ignore'],windowsHide:true});
const outstanding=new Map();
let sequence=0;
function send(message){proc.stdin.write(JSON.stringify(message)+'\n');}
function rpc(method,params){
  return new Promise((resolve,reject)=>{
    const id=++sequence;
    const timer=setTimeout(()=>{outstanding.delete(id);reject(new Error('Timeout '+method));},44000);
    outstanding.set(id,msg=>{
      clearTimeout(timer);
      if(msg.error) reject(new Error(method+' '+msg.error.message.slice(0,450)));
      else resolve(msg.result);
    });
    send({id,method,params});
  });
}
const lines=createInterface({input:proc.stdout});
lines.on('line',line=>{
  let msg;
  try {msg=JSON.parse(line);} catch {return;}
  if (msg.method && msg.id!=null){send({id:msg.id,error:{code:-32601,message:'No interactive requests in this test'}});return;}
  if(outstanding.has(msg.id)) {outstanding.get(msg.id)(msg);outstanding.delete(msg.id);}
});
proc.on('exit',code=>{for(const fn of outstanding.values())fn({error:{message:'app-server ended '+code}});outstanding.clear();});
try{
  await rpc('initialize',{clientInfo:{name:'mmd_pmx_check',title:'MMD local MCP check',version:'1.0.0'},capabilities:{experimentalApi:true}});
  send({method:'initialized'});
  const {thread}=await rpc('thread/start',{cwd:root,ephemeral:true});
  const name='mmd_pmx';
  const inventory=await rpc('mcpServerStatus/list',{serverName:name,threadId:thread.id,detail:'toolsAndAuthOnly'});
  const bridge=inventory.data.find(s=>s.name===name);
  assert(bridge,'Missing server mmd_pmx');
  const names=Object.keys(bridge.tools);
  console.log('Discovered tools',names.length,names.join(' '));
  assert.deepEqual([...names].sort(),[...tools.keys()].sort(),'Codex tools differ from the current source');
  async function call(tool,args={}){
    const r=await rpc('mcpServer/tool/call',{threadId:thread.id,server:name,tool,arguments:args});
    if(r.isError)throw new Error(tool+' failed '+JSON.stringify(r.content).slice(0,400));
    return JSON.parse(r.content[0].text);
  }
  const status=await call('bridge_status');
  const mmd=status.mmd.filter(p=>p.connected&&(!process.env.MMD_PID||p.pid===Number(process.env.MMD_PID)));
  const pmx=status.pmx.filter(p=>p.connected&&(!process.env.PMX_PID||p.pid===Number(process.env.PMX_PID)));
  if(process.env.MMD_PID)assert.equal(mmd.length,1,'Specified MMD instance unavailable');
  if(process.env.PMX_PID)assert.equal(pmx.length,1,'Specified PMXEditor instance unavailable');
  const report={checkedAt:new Date().toISOString(),server:name,tools:names,connected:{mmd:mmd.length,pmx:pmx.length}};
  if(process.env.PMX_ADVANCED_CHECK==='1'){
    const {exerciseAdvanced}=await import('./advanced-live.mjs');
    report.advanced=await exerciseAdvanced(call);
  }
  if(process.env.PMX_RETARGET_CHECK==='1'){
    const {source,target,motion}=retargetFixture();
    await mkdir(join(root,'local'),{recursive:true});
    const dir=await mkdtemp(join(root,'local','codex-retarget-'));
    const pair={sourcePath:join(dir,'Pilot.pmx'),path:join(dir,'Scout.pmx')};
    const input={...pair,motionPath:join(dir,'Pilot.vmd')};
    await writeFile(pair.sourcePath,source);await writeFile(pair.path,target);await writeFile(input.motionPath,motion);
    const match=await call('pmx_match_skeleton',pair);
    assert.equal(match.matched,23);
    const plan=await call('pmx_retarget_motion',{...input,reportPath:join(dir,'Compare.html')});
    assert(!plan.applied);assert.equal(plan.scale,1.5);
    const done=await call('pmx_retarget_motion',{...input,apply:true,planId:plan.planId,outputPath:join(dir,'Scout.vmd')});
    assert(done.applied);
    const check=await call('pmx_inspect_motion',{path:pair.path,motionPath:done.outputPath,section:'bones',unmatchedOnly:true});
    assert.equal(check.total,0);assert.equal(check.motion.bones.matched,plan.boneTracks);
    assert.deepEqual(await readFile(pair.path),target);assert.deepEqual(await readFile(input.motionPath),motion);
    report.retarget={matched:match.matched,frames:done.frames,tracks:done.boneTracks,keys:done.boneKeys,scale:done.scale};
  }
  if(process.env.PMX_MOTION_CHECK==='1'){
    const {pmx,vmd}=garment();
    await mkdir(join(root,'local'),{recursive:true});
    const dir=await mkdtemp(join(root,'local','codex-motion-'));
    const input={path:join(dir,'Swatch.pmx'),motionPath:join(dir,'Swatch.vmd'),materials:[1,2],against:[0],limit:1};
    await writeFile(input.path,pmx);await writeFile(input.motionPath,vmd);
    const {renamed,mappings}=alternateNames(vmd);
    const alt=join(dir,'Alternate.vmd');await writeFile(alt,renamed);
    const check=await call('pmx_inspect_motion',{path:input.path,motionPath:alt,section:'bones',unmatchedOnly:true});
    const rules={path:input.path,motionPath:alt,mappings};
    const plan=await call('pmx_remap_motion',rules);
    assert.equal(check.total,2);assert.equal(plan.renamedKeys,6);assert(!plan.applied);
    const aligned=await call('pmx_remap_motion',{...rules,apply:true,planId:plan.planId,outputPath:join(dir,'Matched.vmd')});
    assert(aligned.applied);
    assert.deepEqual(await readFile(aligned.outputPath),vmd);
    assert.deepEqual(await readFile(alt),renamed);
    input.motionPath=aligned.outputPath;
    const scan=await call('pmx_detect_motion_clipping',{...input,includeRows:false,csvPath:join(dir,'Motion.csv')});
    assert.equal(scan.eventCount,2);assert.equal(scan.events.length,1);assert(!scan.rows);
    assert.equal((await readFile(scan.csvPath,'utf8')).trim().split('\n').length,scan.frames+1);
    const repair=await call('pmx_repair_clipping',{...input,maxDisplacement:.8,margin:.05});
    const cloth=await call('pmx_simulate_cloth',{...input,substeps:8,iterations:12,stretchCompliance:0,wind:[6,0,-2]});
    assert.equal(scan.affectedFrames,35);assert.equal(repair.before.total,scan.total);
    assert(repair.fullyCleared&&!repair.applied);assert(cloth.contactFrames>0&&!cloth.affectedFrames);
    report.motion={unmatched:check.total,remapKeys:plan.renamedKeys,frames:scan.frames,events:scan.eventCount,
      crossings:scan.total,remaining:repair.total,contactFrames:cloth.contactFrames};
  }
  if(mmd.length===1){
    const data=await call('mmd_state',{pid:mmd[0].pid});
    const effects=await call('mme_state',{pid:mmd[0].pid});
    report.mmd={slots:data.slots.length,frame:data.frame,mme:effects.enabled};
  }
  if(pmx.length===1){
    const data=await call('pmx_summary',{pid:pmx[0].pid});
    report.pmx={vertices:data.counts.vertices,triangles:data.counts.triangles,plugin:pmx[0].version};
    if(process.env.PMX_PID && pmx[0].version==='1.2.0'){
      const audit=await call('pmx_audit',{pid:pmx[0].pid,onlyProblems:true,limit:1});
      assert.equal(audit.revision,data.revision);
      assert.deepEqual(audit.counts,data.counts);
      report.pmx.audit={geometryErrors:audit.geometry.errors,textureIssues:audit.textures.matched};
    }
    if(process.env.PMX_PID && process.env.PMX_COLLISION_CHECK==='1'){
      assert(['Courier','BundleTest'].includes(data.name) && data.counts.vertices===88000);
      const source={pid:pmx[0].pid,revision:data.revision,limit:1};
      const scan=await call('pmx_detect_clipping',{...source,materials:[2],against:[3]});
      const sim=await call('pmx_simulate_collisions',{...source,frames:20,colliderMaterials:[3],
        probes:[{position:[0,23,0],size:[0.6,0,0]}]});
      assert.equal(scan.source.revision,data.revision);
      assert.equal(sim.source.revision,data.revision);
      assert(scan.crossing>0 && sim.contacts.some(c=>c.a===-2));
      report.pmx.collision={crossings:scan.crossing,firstContact:sim.firstContact};
    }
    if(process.env.RAY_PROFILE){
      const preview=await call('pmx_ray_materials',{pid:pmx[0].pid,revision:data.revision,profile:process.env.RAY_PROFILE});
      assert(!preview.applied);
      assert.equal(preview.plan.length,data.counts.materials);
      report.pmx.materials=preview.plan.length;
    }
  }
  console.log('Codex RPC OK',JSON.stringify(report));
  await mkdir(join(root,'local'),{recursive:true});
  await writeFile(join(root,'local','codex-check.json'),JSON.stringify(report,null,2));
}finally{
  proc.stdin.end();
  setTimeout(()=>{if(proc.exitCode===null)proc.kill()},2000).unref();
}
