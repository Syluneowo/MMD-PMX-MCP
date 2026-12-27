// A file-only MCP run by default. With PMX_PID, also check a read-only
// snapshot of an already running Courier instance; never open any windows.
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {connect} from './client.mjs';
import {garment,alternateNames} from './garment.mjs';
import {courierMotion} from './motion.mjs';
import {makeVmd} from '../vmd.mjs';
import {overview} from './deformation-overview.mjs';

const folder=fileURLToPath(new URL('../local/deformation-'+Date.now()+'/',import.meta.url));
await mkdir(folder,{recursive:true});
console.log('Motion and cloth test folder',folder);
const {client,call}=await connect();
const report={};
const file=name=>join(folder,name);
try{
  const {pmx,vmd,pins}=garment();
  const path=file('Swatch.pmx'),motionPath=file('Swatch.vmd');
  await writeFile(path,pmx,{flag:'wx'});await writeFile(motionPath,vmd,{flag:'wx'});
  const {renamed,mappings}=alternateNames(vmd);
  const alternate=file('Alternate.vmd');
  await writeFile(alternate,renamed,{flag:'wx'});
  const incompatible=report.incompatible=await call('pmx_inspect_motion',{path,motionPath:alternate,section:'bones',unmatchedOnly:true});
  assert.equal(incompatible.motion.bones.unmatched,2);assert.equal(incompatible.total,2);
  const fixNames={path,motionPath:alternate,mappings};
  const plan=await call('pmx_remap_motion',fixNames);
  assert(!plan.applied&&plan.renamedKeys===6);
  const aligned=report.aligned=await call('pmx_remap_motion',{...fixNames,apply:true,planId:plan.planId,outputPath:file('Matched.vmd')});
  assert.deepEqual(await readFile(aligned.outputPath),vmd);assert.deepEqual(await readFile(alternate),renamed);
  const inspection=report.inspection=await call('pmx_inspect_motion',{path,motionPath:aligned.outputPath});
  assert.equal(inspection.motion.bones.matched,2);assert.equal(inspection.motion.geometryRange.end,48);
  const input={path,motionPath:aligned.outputPath,materials:[1,2],against:[0],limit:4};
  const weights=report.weights=await call('pmx_inspect_motion',{path,section:'weights',materials:input.materials});
  assert.equal(weights.selectedVertices,609);assert.equal(weights.items[0].qualifyingVertices,609);
  console.log('Matched',inspection.motion.bones.matched,'tracks, verified all VMD bytes and',weights.selectedVertices,'cloth weights');
  const scan=report.scan=await call('pmx_detect_motion_clipping',{...input,reportPath:file('motion.html'),csvPath:file('motion.csv')});
  assert.equal(scan.frames,49);assert.equal(scan.firstContact,7);
  assert.equal(scan.affectedFrames,35);assert.equal(scan.rows.findLast(r=>r.crossing).frame,41);
  assert.deepEqual(scan.events.map(e=>[e.a,e.b,e.start,e.end,e.peakFrame]),[[0,1,7,41,19],[0,2,16,32,24]]);
  const options={...input,pins,maxDisplacement:.8,margin:.05};
  const preview=await call('pmx_repair_clipping',{...options,reportPath:file('repair.html'),csvPath:file('repair.csv'),includeRows:false});
  assert(preview.improved&&preview.fullyCleared&&!preview.applied);
  assert(!preview.rows&&!preview.before.rows&&preview.before.eventCount===2&&preview.eventCount===0);
  const fixed=report.fixed=await call('pmx_repair_clipping',{...options,apply:true,planId:preview.planId,
    outputPath:file('Swatch-fixed.pmx')});
  assert(fixed.applied);assert.equal(fixed.before.total,scan.total);
  assert.equal(fixed.protectedVertices,pins.length);
  const check=await call('pmx_detect_motion_clipping',{...input,path:fixed.outputPath});
  assert.equal(check.total,0);
  console.log('Motion',scan.affectedFrames,'frames with crossings, triangle pairs',scan.total,'->',check.total);
  const fabric={...input,pins,wind:[6,0,-2],substeps:8,iterations:12,stretchCompliance:0};
  const cloth=report.cloth=await call('pmx_simulate_cloth',{...fabric,
    bakePath:file('Swatch-baked.pmx'),reportPath:file('cloth.html'),csvPath:file('cloth.csv')});
  assert(cloth.contactFrames>0&&cloth.peakTravel>.5&&cloth.peakStrain<.15);
  assert.equal(cloth.affectedFrames,0);assert.equal(cloth.pinCount,pins.length);
  const replay=await call('pmx_detect_motion_clipping',{...input,path:cloth.outputPath,motionPath:cloth.outputMotionPath,end:48});
  assert.equal(replay.total,0);assert.equal(replay.motion.morphTracks,49);
  const segment=report.segment=await call('pmx_simulate_cloth',{...fabric,simulationStart:0,start:16,end:32,
    reportPath:file('segment.html'),csvPath:file('segment.csv')});
  assert.deepEqual(segment.rows,cloth.rows.slice(16,33));
  assert.equal(segment.prerollFrames,16);
  const settled=await call('pmx_simulate_cloth',{...fabric,start:12,end:12,warmupFrames:3});
  assert.equal(settled.warmupFrames,3);assert.equal(settled.rows[0].frame,12);
  console.log('Cloth',cloth.particles,'vertices,',cloth.contactFrames,'contact frames, baked crossings',replay.total);
  for(const name of ['motion','repair','cloth','segment']){
    const html=await readFile(file(name+'.html'),'utf8');
    assert(!html.includes(folder)&&!html.includes('@@PAYLOAD@@')&&html.includes('"sequence"'));
    assert.equal((await readFile(file(name+'.csv'),'utf8')).trim().split('\n').length,name==='segment'?18:50);
  }
  assert.deepEqual(await readFile(path),pmx);assert.deepEqual(await readFile(motionPath),vmd);
  if(process.env.PMX_PID){
    const pid=Number(process.env.PMX_PID),status=await call('bridge_status');
    assert(status.pmx.some(p=>p.pid===pid&&p.connected));
    const info=await call('pmx_summary',{pid});
    assert(['Courier','BundleTest'].includes(info.name)&&info.counts.vertices===88000&&info.counts.triangles===161920);
    const original=await readFile(info.path);
    const source={pid,revision:info.revision,motionPath:file('Courier.vmd'),materials:[2],against:[3],limit:2};
    await writeFile(source.motionPath,makeVmd({...courierMotion().motion,morphs:[],camera:[]}),{flag:'wx'});
    const live=report.editor=await call('pmx_detect_motion_clipping',source);
    assert.equal(live.frames,150);assert.equal(live.motion.boneTracks,7);
    assert.equal(live.source.revision,info.revision);assert(live.total>0);
    const test=await call('pmx_repair_clipping',{...source,end:2,passes:1});
    assert.equal(test.applied,false);assert(test.total<=test.before.total);
    const sim=await call('pmx_simulate_cloth',{...source,materials:[6],end:2,substeps:2,iterations:3});
    assert.equal(sim.frames,3);assert(sim.particles>0);
    assert.equal((await call('pmx_summary',{pid})).revision,info.revision);
    assert.deepEqual(await readFile(info.path),original);
    console.log('Unchanged editor snapshot',live.motion.boneTracks,'tracks,',live.frames,'frames,',sim.particles,'cloth vertices');
  }
  const page=overview(report);
  const links=new Set([...page.matchAll(/href="([^"#]+)(?:#[^"]*)?"/g)].map(m=>m[1]));
  for(const name of links){
    assert.match(name,/^[a-z0-9_-]+\.(?:pmx|vmd|html|csv|json)$/i);
    if(name!=='results.json')assert((await stat(file(name))).size>0);
  }
  assert.equal(page.match(/href="motion\.html#frame=\d+"/g)?.length,scan.frames+1);
  await writeFile(file('index.html'),page,{flag:'wx'});
  report.passed=true;
  console.log('Open the offline overview',file('index.html'));
}finally{
  await client.close();
  await writeFile(file('results.json'),JSON.stringify(report,null,2));
}
