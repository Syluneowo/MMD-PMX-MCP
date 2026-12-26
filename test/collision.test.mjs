import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parsePmx} from '../pmx-reader.mjs';
import {detectClipping} from '../clipping.mjs';
import {invoke,tools} from '../tools.mjs';
import {connect} from './client.mjs';
import {fixture} from './fixture.mjs';

const horizontal=[[-2,0,-2],[2,0,-2],[0,0,2]];
const vertical=[[0,-1,0],[0,1,0],[0,0,1]];
const origin=[0,0,0];
const scan=(model,options={})=>detectClipping(model,{epsilon:1e-5,includeSelf:true,limit:10,...options}).result;

// Small, generated PMX with independent material ranges, variable-width indices
// and optional physical objects. No installed software or model files needed.
function pmx({version=2,name='Test',size=1,triangles=[horizontal,vertical],bodies=[],joints=[],utf16=false}={}){
  const out=Buffer.alloc(65536);
  let p=0;
  const byte=(...v)=>{for(const x of v)p=out.writeUInt8(x,p);};
  const int=(x,n=4)=>{p=out.writeIntLE(x,p,n);};
  const f=(...v)=>{for(const x of v)p=out.writeFloatLE(x,p);};
  const str=s=>{const b=Buffer.from(s,utf16?'utf16le':'utf8');int(b.length);p+=b.copy(out,p);};
  p+=out.write('PMX ');f(version);byte(8,utf16?0:1,0,size,size,size,size,size,size);
  str(name);str('');str('');str('');
  int(3*triangles.length);
  for(const tri of triangles)for(const v of tri){
    f(...v,0,1,0,0,0);byte(0);int(0,size);f(1);
  }
  int(3*triangles.length);
  for(let i=0;i<triangles.length*3;i++)p=out.writeUIntLE(i,p,size);
  int(0);int(triangles.length);
  for(let i=0;i<triangles.length;i++){
    str('材质'+i);str('');f(1,1,1,1);p+=28;byte(1);p+=20;
    int(-1,size);int(-1,size);byte(0,1,0);str('');int(3);
  }
  int(1);str('Root');str('');f(0,0,0);int(-1,size);int(0);byte(0,0);f(0,1,0);
  int(0);int(0);int(bodies.length);
  for(const [i,b] of bodies.entries()){
    str('B'+i);str('');int(0,size);byte(b.group??0);p=out.writeUInt16LE(b.mask??65535,p);
    byte(b.shape??0);
    f(...(b.size??[0.5,0,0]),...b.position,...(b.rotation??origin),1,0,0,b.restitution??0,0.5);
    byte(b.mode??1);
  }
  int(joints.length);
  for(const j of joints){
    str('link');str('');byte(j.kind??0);int(j.a,size);int(j.b,size);
    f(...j.anchor,...origin,...origin,...origin,...origin,...origin,...origin,1,1,1);
  }
  if(version>2)int(0);
  return out.subarray(0,p);
}
async function workspace(t,options){
  const folder=await mkdtemp(join(await realpath(tmpdir()),'pmx-collision-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const path=join(folder,'model.pmx');
  await writeFile(path,pmx(options));
  return {path,reportPath:join(folder,'report.html')};
}
const simulate=(path,opts={})=>invoke('pmx_simulate_collisions',{path,frames:30,...opts});

test('PMX parser handles real-sized fixture, UTF-16LE, PMX 2.1, unsigned face indices and physics masks',()=>{
  const large=parsePmx(fixture());
  assert.equal(large.positions.length,88000*3);
  assert.equal(large.indices.length,161920*3);
  assert.equal(large.materials[6].name,'ribbon');
  assert.equal(large.bodies.length,0);
  for(const size of [1,2,4]){
    const m=parsePmx(pmx({version:2.1,size,utf16:true,triangles:Array(46).fill(horizontal),
      bodies:[{position:origin,group:15,mask:65519}]}));
    assert.equal(m.indices.at(-1),137);assert.equal(m.materials[1].name,'材质1');
    assert.equal(m.bodies[0].mask,65519);assert.equal(m.bodies[0].group,15);
    assert.equal(m.softBodies,0);
  }
});
test('malformed PMX headers, oversized counts, invalid indices and truncation fail closed',()=>{
  const model=pmx();
  for(const n of [0,8,16,25,60,model.length-1])assert.throws(()=>parsePmx(model.subarray(0,n)),/PMX/);
  for(const [offset,value] of [[0,0],[11,3],[17,0xff],[40,0x7f],[17+20+4+6*38+4,99]]){
    const data=Buffer.from(model);data[offset]=value;
    assert.throws(()=>parsePmx(data),/PMX/);
  }
});
test('scan reports a true intersection segment exactly once with the original material, face and vertex IDs',()=>{
  const m=parsePmx(pmx());
  const r=scan(m,{includeSelf:false});
  assert.equal(r.crossing,1);assert.equal(r.affectedPairs,1);
  assert.deepEqual(r.samples[0].a,{material:0,face:0,vertices:[0,1,2]});
  assert.deepEqual(r.samples[0].b,{material:1,face:1,vertices:[3,4,5]});
  assert.deepEqual(r.samples[0].points.sort((a,b)=>a[2]-b[2]),[[0,0,0],[0,0,1]]);
  assert.equal(scan(m,{materials:[1],against:[0]}).crossing,1);
  assert.equal(scan(m,{materials:[0,1],against:[1,0]}).crossing,1);
  assert.throws(()=>scan(m,{materials:[9]}),/越界/);
});
test('a shared seam, a tangent vertex, separated triangles with overlapping boxes and tiny noise are not crossings',()=>{
  for(const other of [
    [[-2,0,-2],[2,0,-2],[0,1,0]],[[0,0,0],[1,1,0],[0,1,1]],
    [[1,-1,1],[1,1,1],[1,0,2]],[[0,-1e-6,0],[0,1e-6,0],[0,0,1]]
  ])assert.equal(scan(parsePmx(pmx({triangles:[horizontal,other]}))).crossing,0);
});
test('coplanar area is opt-in and separate from touching edges',()=>{
  const inner=[[-.3,0,-.3],[.3,0,-.3],[0,0,.3]];
  const neighbor=[[-2,0,-2],[2,0,-2],[0,0,-4]];
  const m=parsePmx(pmx({triangles:[horizontal,inner.reverse(),neighbor]}));
  assert.equal(scan(m).coplanar,0);
  const result=scan(m,{includeCoplanar:true});
  assert.equal(result.coplanar,1);
  assert.equal(result.crossing,0);
  assert.equal(result.samples[0].type,'coplanar');
});
test('BVH self scan with multiple leaves visits each unordered pair once and respects hidden and degenerate faces',()=>{
  const m=parsePmx(pmx({triangles:[...Array(12).fill(horizontal),...Array(12).fill(vertical),[origin,origin,origin]]}));
  m.materials=[{...m.materials[0],count:25}];
  const r=scan(m,{limit:2});
  assert.equal(r.crossing,144);assert.equal(r.degenerate,1);assert.equal(r.samples.length,2);
  assert.throws(()=>scan(m,{includeSelf:false}),/没有可比较/);
  m.materials[0].alpha=0;
  assert.throws(()=>scan(m),/没有可比较/);
  assert.equal(scan(m,{includeHidden:true}).crossing,144);
});
test('Bullet gravity, ground height and sphere, box, capsule dimensions give correct resting heights',async t=>{
  const {path}=await workspace(t);
  const probes=[
    {position:[-4,6,0],size:[1,0,0],restitution:0},
    {shape:'box',position:[0,6,0],size:[0.5,0.75,1],restitution:0},
    {shape:'capsule',position:[4,6,0],size:[0.5,1,0],restitution:0}
  ];
  const r=await simulate(path,{probes,floorY:1,frames:90,substeps:8});
  assert.equal(r.pairCount,3);assert(r.firstContact>=8&&r.firstContact<=10);
  assert(r.peakImpulse>0 && r.contactFrames>0);
  const after=r.samples.at(-1).bodies;
  [2,1.75,2].forEach((y,i)=>assert(Math.abs(after[i].position[1]-y)<0.02));
  assert(r.contacts.every(c=>c.a===-1 && c.deepestFrame>=c.firstFrame));
});
test('Bullet resolves impacts on selected static mesh triangles, ignoring unselected surfaces',async t=>{
  const {path}=await workspace(t);
  const probes=[{position:[0.35,3,-0.5],size:[0.2,0,0],restitution:0}];
  const a=await simulate(path,{colliderMaterials:[0],probes,substeps:8});
  const b=await simulate(path,{colliderMaterials:[1],probes,substeps:8});
  assert.equal(a.triangleCount,1);assert.equal(a.contacts[0].a,-2);
  assert(a.samples.at(-1).bodies[0].position[1]>0.17);
  assert.equal(b.firstContact,null);assert(b.samples.at(-1).bodies[0].position[1]<0);
});
test('PMX group masks apply on both sides, including group 15, and elasticity changes the direction of travel',async t=>{
  for(const block of [-1,0,1]){
    const {path}=await workspace(t,{bodies:[
      {mode:0,group:15,mask:block===0?65531:65535,position:origin,restitution:1},
      {group:2,mask:block===1?32767:65535,position:[-3,0,0],restitution:1}
    ]});
    const r=await simulate(path,{gravity:origin,velocities:[{body:1,velocity:[6,0,0]}]});
    assert.equal(r.pairCount,block===-1?1:0);
    const final=r.samples.at(-1).bodies[0];
    if(block===-1)assert(final.velocity[0]<0 && final.position[0]<-1);
    else assert(final.position[0]>2.9);
  }
});
test('spring joint keeps a rotated anchor attached, unsupported joints are counted',async t=>{
  const {path}=await workspace(t,{version:2.1,bodies:[
    {mode:0,position:[0,4,0],rotation:[.2,.1,.4]},{position:[0,2,0]}
  ],joints:[{a:0,b:1,anchor:[0,3,0]},{a:-1,b:0,kind:5,anchor:origin}]});
  const r=await simulate(path,{velocities:[{body:1,velocity:[2,0,0]}]});
  assert.equal(r.constraints,1);
  assert.deepEqual(r.ignoredJoints,[1]);
  assert(r.warnings.length>0);
  assert(Math.abs(r.samples.at(-1).bodies[0].position[1]-2)<0.05);
});
test('PMX 2.1 plain 6DOF and point anchors hold in gravity and report mode 2 approximation',async t=>{
  for(const kind of [1,2]){
    const {path}=await workspace(t,{version:2.1,bodies:[
      {mode:0,position:[0,4,0]},{mode:2,position:[0,2,0]}
    ],joints:[{kind,a:0,b:1,anchor:[0,3,0]}]});
    const r=await simulate(path);
    assert.equal(r.constraints,1);
    assert.equal(r.ignoredJointCount,0);
    assert(r.warnings.some(w=>w.includes('模式 2')));
    assert(Math.abs(r.samples.at(-1).bodies[0].position[1]-2)<0.05);
  }
});
test('invalid scopes, mixed sources, no movable objects and invalid physics inputs never report a clean simulation',async t=>{
  const {path}=await workspace(t);
  await assert.rejects(simulate(path),/没有可运动/);
  await assert.rejects(simulate(path,{pid:4}),/同时/);
  await assert.rejects(simulate(path,{substeps:0}));
  await assert.rejects(simulate(path,{frames:601}));
  await assert.rejects(simulate(path,{probes:[{position:origin,size:[0,0,0]}]}),/尺寸/);
  await assert.rejects(simulate(path,{probes:[{position:origin,size:[1,0,0]}],colliderMaterials:[15]}),/材质/);
  await assert.rejects(invoke('pmx_detect_clipping',{path,against:[1]}),/materials/);
  await assert.rejects(invoke('pmx_detect_clipping',{path,materials:[1,1]}));
  await assert.rejects(invoke('pmx_detect_clipping',{path,reportPath:path}),/类型/);
  assert.equal(tools.get('pmx_simulate_collisions').spec.inputSchema.properties.frames.default,90);
});
test('stdio renders exclusive offline reports, treats model text as inert data, and preserves the PMX',async t=>{
  const injected='</script><script>window.bad=1</script>';
  const {path,reportPath}=await workspace(t,{name:injected});
  const before=await readFile(path);
  const {client,call}=await connect();
  try{
    const scan=await call('pmx_detect_clipping',{path,reportPath});
    assert.equal(scan.crossing,1);
    const html=await readFile(reportPath,'utf8');
    assert(!html.includes(injected) && !html.includes(path));
    const data=JSON.parse(html.match(/<script id="data" type="application\/json">(.+?)<\/script>/s)[1]);
    assert.equal(data.name,injected);
    assert.equal(Buffer.from(data.segments,'base64').length,24);
    await assert.rejects(call('pmx_detect_clipping',{path,reportPath}),/已存在/);
    assert.equal(await readFile(reportPath,'utf8'),html);
    const sim=await call('pmx_simulate_collisions',{path,frames:30,floorY:0,probes:[{position:[0,3,0],size:[.5,0,0]}]});
    assert.equal(sim.pairCount,1);
    assert.deepEqual(await readFile(path),before);
  }finally{await client.close();}
});
