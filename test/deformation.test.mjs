import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,realpath,rm,writeFile,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Vector3} from 'three';
import {tools,invoke} from '../tools.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {animator,curveAt,parseMotion} from '../motion.mjs';
import {makeVmd} from '../vmd.mjs';
import {scanMotion,repairClipping} from '../deformation.mjs';
import {simulateCloth} from '../cloth.mjs';
import {verticesFor} from '../surfaces.mjs';
import {garment} from './garment.mjs';

const parse=bytes=>parsePmx(bytes,{deform:true});
const options=(kind,args={})=>tools.get('pmx_'+kind).schema.parse(args);
const panel={materials:[1,2],against:[0]};
const repair=args=>options('repair_clipping',{...panel,maxDisplacement:.8,margin:.05,...args});
const cloth=args=>options('simulate_cloth',{...panel,...args});
const close=(x,y,eps=1e-5)=>assert(Math.abs(x-y)<eps,x+' differs from '+y);
function scene(soft=false){
  const {pmx,vmd,pins}=garment(soft),model=parse(pmx),motion=parseMotion(vmd);
  return {pmx,vmd,pins,model,motion,animation:animator(model,motion)};
}
async function workspace(t){
  const dir=await mkdtemp(join(await realpath(tmpdir()),'cloth-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const {pmx,vmd}=garment(),path=join(dir,'sample.pmx'),motionPath=join(dir,'sample.vmd');
  await writeFile(path,pmx);await writeFile(motionPath,vmd);
  return {dir,pmx,vmd,input:{path,motionPath,...panel}};
}
test('VMD per-axis cubic interpolation, sorted tracks, mismatches and malformed data',()=>{
  const {animation,model,vmd}=scene();
  assert.equal(animation.info.boneTracks,2);
  close(animation.pose(12)[0],model.positions[0]+.13);
  const curved=Buffer.from(vmd);
  // Destination Rail key at frame 24. At x=.5 this cubic gives y=.125.
  const at=54+111*3+47;
  for(const [i,v] of [0,0,127,0].entries())curved[at+i*4]=v;
  close(curveAt(curved.subarray(at),0,.5),.125);
  close(animator(model,parseMotion(curved)).pose(12)[0],model.positions[0]+.26*.125);
  const duplicate=Buffer.from(vmd);duplicate.writeUInt32LE(0,54+111*2+15);
  assert.throws(()=>parseMotion(duplicate),/重复/);
  const bad=Buffer.from(vmd);bad.writeFloatLE(NaN,54+19);
  assert.throws(()=>parseMotion(bad),/异常/);
  assert.throws(()=>parseMotion(vmd.subarray(0,-1)),/截断/);
  assert.throws(()=>parseMotion(Buffer.alloc(80)),/0002/);
  const other=makeVmd({modelName:'Other',bones:[],camera:[],morphs:[{name:'Missing',frame:0,weight:1}]});
  assert.throws(()=>animator(model,parseMotion(other)),/匹配/);
});
test('BDEF, SDEF and QDEF preserve the bind pose and invert blended rotation deltas',()=>{
  const {model}=scene(),{skin}=model;
  const root={name:'Form',position:[.1,.2,.3],quaternion:[0,0,Math.sin(.5),Math.cos(.5)]};
  const data=makeVmd({modelName:'Swatch',camera:[],morphs:[],bones:[
    {...root,frame:0,position:[0,0,0],quaternion:[0,0,0,1]},{...root,frame:10}
  ]});
  const animation=animator(model,parseMotion(data));
  for(const kind of [0,1,2,3,4]){
    skin.kind[0]=kind;skin.links.set([0,1,-1,-1]);skin.weights.set(kind?[.25,.75,0,0]:[1,0,0,0]);
    if(kind===3)skin.sdef.set(0,[[1,2,3],[.2,.4,.8],[-.1,0,.3]]);
    const bind=animation.pose(0);
    for(let i=0;i<3;i++)close(bind[i],model.positions[i]);
    const posed=animation.pose(10),expected=new Vector3(.13,.2,-.31);
    const delta=animation.toBind(0,expected.clone()),modified=model.positions.slice();
    delta.add(new Vector3().fromArray(modified)).toArray(modified);
    const after=animation.pose(10,modified);
    for(let i=0;i<3;i++)close(after[i]-posed[i],expected.getComponent(i));
  }
});
test('parent transforms, CCD and VMD IK switches update the requested chain',()=>{
  const {model,motion}=scene();
  model.bones[0].position=[0,0,0];model.bones[1].position=[1,0,0];model.bones[1].parent=0;
  model.bones.push({parent:-1,name:'Goal',position:[0,1,0],layer:1,bits:32,
    ik:{loops:4,angle:Math.PI,target:1,links:[{id:0}]}});
  const animation=animator(model,motion);
  animation.pose(0);close(animation.states[1].point.y,1);close(animation.states[1].point.x,0);
  motion.switches.set('Goal',[{frame:0,enabled:false}]);
  animation.pose(0);close(animation.states[1].point.x,1);
});
test('VMD scan visits every intermediate frame, including both endpoints, and locates the crossing',()=>{
  const {model,animation}=scene();
  const config=options('detect_motion_clipping',{motionPath:'test.vmd',...panel});
  const {result:r}=scanMotion(model,animation,config);
  assert.equal(r.frames,49);assert.equal(r.firstContact,7);assert.equal(r.affectedFrames,35);
  assert.equal(r.rows[0].crossing+r.rows[48].crossing,0);
  assert.equal(r.rows[24].crossing,201);assert.equal(r.pairs[0].firstFrame,7);
  assert(r.samples[0].a.vertices.length===3&&r.samples[0].points.length===2);
  assert.equal(r.rows.reduce((a,b)=>a+b.crossing,0),r.total);
  const section=scanMotion(model,animation,{...config,start:6,end:8}).result;
  assert.deepEqual(section.rows,r.rows.slice(6,9));
  assert.throws(()=>scanMotion(model,animation,{...config,end:1800}),/1800/);
  assert.throws(()=>scanMotion(model,animation,{...config,start:8,end:7}),/1800/);
});
test('motion repair protects pins and all bytes outside edited positions, then rescans the exported PMX',()=>{
  const {model,animation,pins,pmx,motion}=scene(),original=Buffer.from(pmx);
  const opts=repair({pins,apply:true});
  const {result:r,output}=repairClipping(model,animation,opts);
  assert(r.improved&&r.fullyCleared&&r.peakMove<=opts.maxDisplacement);
  assert.equal(r.protectedVertices,21);assert.equal(r.before.affectedFrames,35);
  assert(r.rows.every((row,i)=>row.crossing<=r.before.rows[i].crossing));
  const copy=parse(output),mask=Buffer.from(output);
  const subset=new Set(verticesFor(model,panel.materials));
  for(let i=0;i<model.skin.offsets.length;i++){
    if(!subset.has(i)||pins.includes(i))continue;
    const p=model.skin.offsets[i];pmx.copy(mask,p,p,p+12);
  }
  assert.deepEqual(mask,original);assert.deepEqual(pmx,original);
  assert.equal(scanMotion(copy,animator(copy,motion),opts).result.total,0);
  assert.throws(()=>repairClipping(model,animation,repair({pins:[1000]})),/固定点/);
});
test('an animated material can collapse and recover without changing replay vertex order',()=>{
  const {model,animation}=scene(),collapsed=animation.pose(24);
  const ids=verticesFor(model,[0]);
  for(const id of ids)collapsed.fill(0,3*id,3*id+3);
  const rig={pose:f=>f===1?collapsed:animation.pose(24),info:{lastKey:2}};
  const opts=options('detect_motion_clipping',{...panel,motionPath:'test.vmd',reportPath:'view.html'});
  const {result,sequence,visible}=scanMotion(model,rig,opts);
  assert.deepEqual(result.rows.map(r=>r.crossing),[201,0,201]);
  assert.equal(result.rows[1].degenerate,model.materials[0].count);
  assert.equal(sequence.coords.length,9*verticesFor(model,visible).length);
});
test('static repair respects trim boundaries and never exports unchanged or worse geometry',()=>{
  const {model,animation}=scene();
  assert.throws(()=>repairClipping(model,null,repair({apply:true})),/未验证/);
  assert.throws(()=>repairClipping(model,null,repair({end:2})),/motionPath/);
  model.positions=animation.pose(24);
  const {result:r}=repairClipping(model,null,repair({materials:[1]}));
  assert.equal(r.frames,1);assert(r.protectedVertices>0);
  assert(r.total<=r.before.total);
});
test('XPBD follows VMD pins, contacts the moving mesh, and baked morphs reproduce every solved particle',()=>{
  const {model,animation,motion,pins}=scene();
  const opts=cloth({pins,reportPath:'view.html',bakePath:'baked.pmx',wind:[6,0,-2],iterations:12,substeps:8,stretchCompliance:0});
  const {output,vmd,result:r,sequence,visible}=simulateCloth(model,animation,motion,opts);
  assert.equal(r.particles,609);assert.equal(r.pinCount,pins.length);assert.equal(r.affectedFrames,0);
  assert(r.contactFrames>20&&r.peakStrain<.15&&r.peakTravel>.5);
  assert(r.stretchConstraints>0&&r.bendConstraints>0);
  assert.deepEqual(vmd.subarray(0,motion.morphStart),motion.raw.subarray(0,motion.morphStart));
  const baked=parse(output),replay=animator(baked,parseMotion(vmd)),ids=verticesFor(model,visible);
  assert.equal(baked.morphs.length,49);assert.equal(replay.info.morphTracks,49);
  for(let f=0;f<r.frames;f++){
    const actual=replay.pose(f),base=animation.pose(f),b=sequence.bounds[f];
    for(const pin of pins)for(let k=0;k<3;k++)close(actual[3*pin+k],base[3*pin+k]);
    for(let i=0;i<r.particles;i++)for(let k=0;k<3;k++){
      const q=sequence.coords[(f*ids.length+i)*3+k];
      close(actual[3*ids[i]+k],b[k]+q*(b[k+3]-b[k])/65535,.00006);
    }
  }
  assert.deepEqual(replay.pose(49),animation.pose(49));
});
test('PMX 2.1 triangular soft bodies use stored pins, thickness and mass, reject ropes',()=>{
  const {model,animation,motion,pins,pmx}=scene(true);
  const opts=options('simulate_cloth',{softBody:0,against:[0],end:4,selfCollision:true});
  const {result:r}=simulateCloth(model,animation,motion,opts);
  assert.equal(r.pinCount,pins.length);assert.equal(r.softName,'Fabric');close(r.thickness,.045);close(r.mass,.6);
  assert.equal(r.materials[0],1);assert(r.peakTravel>0);
  assert.throws(()=>parse(pmx.subarray(0,-1)),/截断/);
  model.softMeshes[0].shape=1;
  assert.throws(()=>simulateCloth(model,animation,motion,opts),/绳索/);
});
test('free fall without a VMD, floor contacts, wind, fixed particles, self collision and reset keys',()=>{
  const {model}=scene();
  const opts=cloth({against:undefined,pins:[],floorY:.7,thickness:.1,wind:[8,0,0],
    bakePath:'new.pmx',start:5,end:15,substeps:2,iterations:4,selfCollision:true});
  const {output,vmd,result:r}=simulateCloth(model,null,null,opts);
  const play=animator(parse(output),parseMotion(vmd));
  assert.equal(r.pinCount,0);assert(r.contactFrames>0);assert(r.rows.at(-1).selfContacts>0);
  assert.deepEqual(play.pose(4),model.positions);assert.deepEqual(play.pose(16),model.positions);
  const pos=play.pose(15);assert(pos[0]>model.positions[0]);
  for(const id of verticesFor(model,panel.materials))assert(pos[3*id+1]>=.79999);
  const auto=simulateCloth(model,null,null,cloth({end:1})).result;
  assert(auto.pinCount>0&&auto.warnings.length);
  assert.throws(()=>simulateCloth(model,null,null,{...opts,pins:verticesFor(model,panel.materials)}),/自由顶点/);
});
test('repair MCP preview is bound to source bytes and parameters, paths are exclusive',async t=>{
  const {dir,input,pmx,vmd}=await workspace(t);
  const opts={...input,maxDisplacement:.8,margin:.05};
  const reportPath=join(dir,'review.html'),outputPath=join(dir,'fixed.pmx');
  const run=args=>invoke('pmx_repair_clipping',args);
  const preview=await run({...opts,reportPath});
  assert(!preview.applied&&preview.improved);assert.equal(preview.outputPath,undefined);
  const html=await readFile(reportPath,'utf8');
  assert(html.includes('"previous"')&&html.includes('id="compare"')&&!html.includes(dir));
  const apply={...opts,planId:preview.planId,apply:true,outputPath};
  await assert.rejects(run({...apply,margin:.06}),/planId/);
  const edit=Buffer.from(vmd);edit[30]=65;await writeFile(input.motionPath,edit);
  await assert.rejects(run(apply),/planId/);
  await assert.rejects(access(outputPath),/ENOENT/);
  await writeFile(input.motionPath,vmd);
  const result=await run(apply);
  assert(result.applied&&result.fullyCleared);
  await assert.rejects(run(apply),/存在/);
  await assert.rejects(run({...apply,outputPath:input.path}),/存在/);
  assert.deepEqual(await readFile(input.path),pmx);
});
test('cloth paired output collision, conflicting selectors and unsafe inputs leave files untouched',async t=>{
  const {dir,input}=await workspace(t);
  const bakePath=join(dir,'result.pmx'),companion=join(dir,'result.vmd');
  await writeFile(companion,'reserved');
  await assert.rejects(invoke('pmx_simulate_cloth',{...input,bakePath}),/存在/);
  await assert.rejects(access(bakePath),/ENOENT/);
  assert.equal(await readFile(companion,'utf8'),'reserved');
  await assert.rejects(invoke('pmx_simulate_cloth',{...input,softBody:0}),/materials/);
  await assert.rejects(invoke('pmx_repair_clipping',{...input,apply:true}),/planId/);
  await assert.rejects(invoke('pmx_repair_clipping',{...input,against:[1]}),/重叠/);
  await assert.rejects(invoke('pmx_detect_motion_clipping',{...input,motionPath:input.path}),/类型/);
  await assert.rejects(invoke('pmx_detect_motion_clipping',{...input,pid:1}),/pid/);
});
