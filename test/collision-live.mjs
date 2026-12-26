// Reuse only an explicitly pinned Courier window. No application launches or UI changes.
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {connect} from './client.mjs';
import {fixture} from './fixture.mjs';

const folder=fileURLToPath(new URL('../local/collision-'+Date.now()+'/',import.meta.url));
await mkdir(folder,{recursive:true});
const {client,call}=await connect();
const report={folder};
console.log('Collision test folder',folder);
try{
  const source={};
  let original,path;
  if(process.env.PMX_PID){
    const pid=Number(process.env.PMX_PID);
    const live=await call('bridge_status');
    assert(live.pmx.some(p=>p.pid===pid&&p.connected));
    const model=await call('pmx_summary',{pid});
    assert(['Courier','BundleTest'].includes(model.name) && model.counts.vertices===88000 && model.counts.triangles===161920,
      'Only supply a PID for the generated Courier fixture');
    source.pid=pid;source.revision=model.revision;
    path=model.path;original=await readFile(path);
    await assert.rejects(call('pmx_detect_clipping',{pid,revision:'0'.repeat(64)}),/revision/);
  }else{
    path=source.path=join(folder,'Courier.pmx');
    original=fixture();await writeFile(path,original,{flag:'wx'});
  }
  const scan=await call('pmx_detect_clipping',{...source,reportPath:join(folder,'clipping.html'),limit:4});
  assert.equal(scan.triangles,161920);
  assert(scan.crossing>0&&scan.affectedPairs>0);
  assert.equal(scan.omittedSegments,0);
  report.scan=scan;
  const pair=scan.pairs.find(p=>p.a===2 && p.b===3);
  assert(pair);
  const check=await call('pmx_detect_clipping',{path,materials:[2],against:[3],limit:1});
  assert.equal(check.crossing,pair.crossing);
  assert.equal(check.checkedPairs,1);
  console.log('Surface crossings',scan.crossing,'material pairs',scan.affectedPairs,'skin/hair',pair.crossing);
  const probes=[
    {shape:'sphere',size:[0.85,0,0],position:[-2,23,0]},
    {shape:'box',size:[0.63,0.63,0.63],position:[0,25,0],rotation:[0.2,0.35,0.1]},
    {shape:'capsule',size:[0.55,1.4,0],position:[1.8,26,0],rotation:[0.15,0,0.15]}
  ];
  const sim=await call('pmx_simulate_collisions',{...source,probes,frames:90,substeps:8,
    floorY:-0.2,colliderMaterials:[0,1,2,3,4,5,6],reportPath:join(folder,'simulation.html')});
  assert.equal(sim.triangleCount,scan.triangles);
  assert(sim.firstContact>0 && sim.contactFrames>0 && sim.peakImpulse>0);
  for(let i=0;i<3;i++)assert(sim.contacts.some(c=>c.a===-2&&c.b===sim.modelBodies+i));
  for(let i=0;i<3;i++)assert(sim.contacts.some(c=>c.a===-1&&c.b===sim.modelBodies+i));
  assert.equal(sim.samples.at(-1).frame,90);
  console.log('Bullet',sim.firstContact,sim.contactFrames,sim.pairCount);
  report.simulation=sim;
  if(process.env.PMX_RIG_FILE){
    const rig=await call('pmx_simulate_collisions',{path:process.env.PMX_RIG_FILE,frames:90,
      velocities:[{body:4,velocity:[8,0,0]}],trackBodies:[0,4],sampleEvery:3,reportPath:join(folder,'chain.html')});
    assert.equal(rig.modelBodies,5);assert.equal(rig.constraints,4);
    assert.equal(rig.ignoredJointCount,0);
    assert.deepEqual(rig.samples[0].bodies[0].position,rig.samples.at(-1).bodies[0].position);
    assert(rig.samples.some(s=>Math.abs(s.bodies[1].position[0])>0.1));
    report.rig=rig;
    console.log('Constrained chain',rig.modelBodies,rig.constraints);
  }
  if(source.pid)assert.equal((await call('pmx_summary',{pid:source.pid})).revision,source.revision);
  assert.deepEqual(await readFile(path),original);
  report.sourceUnchanged=true;
  for(const file of ['clipping.html','simulation.html']){
    const html=await readFile(join(folder,file),'utf8');
    assert(html.includes('data:text/javascript;base64,') && !html.includes('@@PAYLOAD@@'));
    assert(!html.includes(folder) && !html.includes(path));
  }
  report.passed=true;
  console.log('Validated snapshots and reports');
}finally{
  await client.close();
  await writeFile(join(folder,'results.json'),JSON.stringify(report,null,2));
}
