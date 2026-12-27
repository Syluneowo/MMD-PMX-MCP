import test from 'node:test';
import assert from 'node:assert/strict';
import {simulateCloth} from '../cloth.mjs';
import {animator,parseMotion,maxMotionBytes} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {verticesFor} from '../surfaces.mjs';
import {tools} from '../tools.mjs';
import {makeVmd} from '../vmd.mjs';
import {garment} from './garment.mjs';

const parse=bytes=>parsePmx(bytes,{deform:true});
const options=args=>tools.get('pmx_simulate_cloth').schema.parse(args);
const replay=pair=>animator(parse(pair.output),parseMotion(pair.vmd));

test('inspection offsets and soft-body indices cover the corresponding file limits',()=>{
  const inspect=tools.get('pmx_inspect_motion').schema;
  assert.equal(inspect.parse({section:'ik',offset:1000001}).offset,1000001);
  assert.throws(()=>inspect.parse({section:'ik',offset:-1}));
  assert.equal(options({softBody:99999}).softBody,99999);
  assert.throws(()=>options({softBody:100000}));
});

// Simulate a panel with rotating pins and an approaching collision mesh.
// A single key can also hold exactly the same pose for a reference run.
function scene(){
  const {pmx,pins}=garment(true),model=parse(pmx);
  const settings=options({softBody:0,against:[0],substeps:3,iterations:6,
    gravity:[0,-15,0],wind:[6,0,-2],reportPath:'panel.html',bakePath:'panel.pmx'});
  function motionAt(frames){
    const bones=frames.flatMap(frame=>[
      {name:'Rail',frame,position:[.01*frame,0,0],quaternion:[0,Math.sin(.003*frame),0,Math.cos(.003*frame)]},
      {name:'Form',frame,position:[0,0,-.035*frame],quaternion:[0,0,0,1]}
    ]);
    return parseMotion(makeVmd({modelName:'Swatch',bones,morphs:[],camera:[]}));
  }
  const motion=motionAt([0,12,24]);
  function run(args,track=motion){
    return simulateCloth(model,animator(model,track),track,{...settings,...args});
  }
  return {model,run,pins,original:animator(model,motion),held:motionAt([12])};
}

test('baked reset keys and the final file size respect the motion reader limits',()=>{
  const {run,held}=scene();
  const last=run({start:999999,end:999999},held);
  const tracks=parseMotion(last.vmd),model=parse(last.output),animation=animator(model,tracks);
  assert.equal(tracks.last,1000000);
  const settings=options({softBody:0,start:999999});
  assert.throws(()=>simulateCloth(model,animation,tracks,settings),/999999/);
  assert.equal(simulateCloth(model,animation,tracks,{...settings,end:999999}).result.frames,1);
  // No need to allocate a full VMD to test rejection before concatenation.
  assert.throws(()=>run({start:1,end:1},{...held,raw:{length:maxMotionBytes-68}}),/64 MiB/);
});

test('pre-rolled motion matches a continuous solve and exports only the requested interval',()=>{
  const {model,run,pins,original}=scene();
  const full=run({start:4,end:12,warmupFrames:3});
  const part=run({simulationStart:4,start:9,end:12,warmupFrames:3});
  const {result:r,sequence}=part;
  assert.equal(r.simulationStart,4);assert.equal(r.prerollFrames,5);assert.equal(r.warmupFrames,3);
  assert.equal(r.frames,4);assert.equal(r.bakedMorphs,4);
  assert.deepEqual(r.rows,full.result.rows.slice(5));
  assert(full.result.firstContact!==null&&full.result.firstContact<r.start);
  assert.equal(r.firstContact,r.rows.find(row=>row.contacts).frame);
  assert.equal(r.contactFrames,r.rows.filter(row=>row.contacts).length);
  assert.equal(r.peakContacts,Math.max(...r.rows.map(row=>row.contacts)));
  assert.equal(r.peakTravel,Math.max(...r.rows.map(row=>row.maxTravel)));
  assert.equal(r.peakStrain,Math.max(...r.rows.map(row=>row.maxStrain)));
  assert.equal(r.affectedFrames,r.rows.filter(row=>row.crossing).length);
  assert.deepEqual(sequence.bounds,full.sequence.bounds.slice(5));
  assert.deepEqual(sequence.segments,full.sequence.segments.slice(5));
  const ids=verticesFor(model,part.visible);
  assert.deepEqual(sequence.coords,full.sequence.coords.slice(5*ids.length*3));
  const whole=replay(full),clip=replay(part);
  assert.deepEqual([...parseMotion(part.vmd).morphs.keys()],['Cloth_9','Cloth_10','Cloth_11','Cloth_12']);
  for(const f of [4,8,13])assert.deepEqual(clip.pose(f),original.pose(f));
  for(let f=r.start;f<=r.end;f++){
    const positions=clip.pose(f),base=original.pose(f);
    assert.deepEqual(positions,whole.pose(f));
    for(const id of pins)for(let k=0;k<3;k++)assert.equal(positions[3*id+k],base[3*id+k]);
    const b=sequence.bounds[f-r.start];
    for(let i=0;i<r.particles;i++)for(let k=0;k<3;k++){
      const q=sequence.coords[3*((f-r.start)*ids.length+i)+k];
      const value=b[k]+q*(b[k+3]-b[k])/65535;
      assert(Math.abs(positions[3*ids[i]+k]-value)<.00006);
    }
  }
});

test('warm-up holds the initial animated mesh, excludes earlier contacts and bakes the settled pose',()=>{
  const {run,held}=scene();
  const baseline=run({start:11,end:12},held);
  const warm=run({start:12,end:12,warmupFrames:1});
  assert(baseline.result.rows[0].crossing>0&&baseline.result.rows[1].contacts>0);
  assert.deepEqual(warm.result.rows,[{...baseline.result.rows[1],contacts:0}]);
  assert.equal(warm.result.contactFrames,0);assert.equal(warm.result.firstContact,null);
  assert.equal(warm.result.affectedFrames,0);
  assert.deepEqual(warm.sequence.segments,['']);
  assert.deepEqual(warm.sequence.bounds,baseline.sequence.bounds.slice(1));
  assert.deepEqual(warm.sequence.coords,baseline.sequence.coords.slice(-warm.sequence.coords.length));
  assert.deepEqual(replay(warm).pose(12),replay(baseline).pose(12));
});

// A free triangle falls by 0.1, 0.2, 0.3 ... units per frame without drag.
function fall(args){
  const model={softMeshes:[],materials:[{index:0,first:0,count:1}],indices:[0,1,2],
    positions:new Float32Array([0,1,0,1,1,0,0,0,0])};
  const base=options({materials:[0],pins:[],substeps:1,iterations:1,damping:0,gravity:[0,-90,0]});
  return simulateCloth(model,null,null,{...base,...args}).result;
}

test('static warm-up preserves velocity, and omitting both controls keeps the initial pose',()=>{
  const window={start:100,end:101};
  const cold=fall(window),warm=fall({...window,warmupFrames:2}),early=fall({...window,simulationStart:98});
  assert.equal(cold.simulationStart,100);assert.equal(cold.prerollFrames,0);assert.equal(cold.warmupFrames,0);
  assert.deepEqual(cold.rows.map(row=>row.maxTravel),[0,.1]);
  assert.deepEqual(warm.rows.map(row=>row.maxTravel),[.3,.6]);
  assert.deepEqual(early.rows,warm.rows);
});

test('simulationStart and warmupFrames share the inclusive 1800 frame budget',()=>{
  for(const simulationStart of [-1,1.5,4])
    assert.throws(()=>fall({start:3,end:3,simulationStart}),/simulationStart/);
  for(const warmupFrames of [-1,1.5,301])
    assert.throws(()=>fall({warmupFrames}),/warmupFrames/);
  const max={simulationStart:0,warmupFrames:300,start:1499,end:1499,gravity:[0,0,0]};
  assert.equal(fall(max).frames,1);
  assert.throws(()=>fall({...max,end:1500}),/1800/);
});

// Vertex 5 is shared with the trim. Only the trim uses bone 3.
function panelPins(args,firstVertex){
  const influences=[
    [[2,1]],[[0,.9],[2,.1]],[[0,.45],[1,.45],[2,.1]],[[0,.5],[1,.399],[2,.101]],
    [[2,1]],[[0,1]],[[3,1]],[[3,1]]
  ];
  if(firstVertex)influences[0]=firstVertex;
  const links=new Int32Array(32).fill(-1),weights=new Float32Array(32);
  influences.forEach((row,i)=>row.forEach(([bone,w],k)=>{
    links[4*i+k]=bone;weights[4*i+k]=w;
  }));
  const model={
    positions:new Float32Array([0,2,0,1,2,0,0,1,0,1,1,0,0,0,0,1,0,0,1,-1,0,2,0,0]),
    indices:[0,1,2,2,1,3,2,3,4,4,3,5,5,6,7],bones:[{},{},{},{}],skin:{links,weights},
    materials:[{index:0,first:0,count:4},{index:1,first:4,count:1}],
    softMeshes:[{material:0,pins:[4],anchors:[{vertex:3}],config:[0,.1],stiffness:[1,1]}]
  };
  const selector=args.softBody===undefined?{materials:[0]}:{softBody:args.softBody};
  const base=options({...selector,end:0});
  return simulateCloth(model,null,null,{...base,warmupFrames:1,...args}).result;
}

test('bone pins sum selected weights at PMX precision and preserve shared, explicit and soft-body pins',()=>{
  const rule={pinBones:[0,1]};
  const byWeight=panelPins(rule);
  assert.equal(byWeight.bonePinCount,3);
  assert.deepEqual(byWeight.pinExamples,[1,2,5]);
  assert.deepEqual(panelPins({pinBones:[0]}).pinExamples,[1,5]);
  assert.deepEqual(panelPins({...rule,pinWeight:1}).pinExamples,[5]);
  const merged=panelPins({...rule,pins:[1,4]});
  assert.equal(merged.bonePinCount,3);assert.equal(merged.pinCount,4);
  assert.deepEqual(merged.pinExamples,[1,2,4,5]);
  assert.deepEqual(panelPins({...rule,softBody:0}).pinExamples,[1,2,3,4,5]);
  assert.deepEqual(panelPins({...rule,softBody:0,pins:[]}).pinExamples,[1,2,3,5]);
  const automatic=panelPins({});
  assert.equal(automatic.bonePinCount,0);
  assert.deepEqual(automatic.pinExamples,[0,1,5]);
});

test('invalid bone rules and rules matching only other materials fail before warm-up',()=>{
  for(const pinBones of [[],[-1],[0,4]])assert.throws(()=>panelPins({pinBones}),/pinBones/);
  for(const pinWeight of [0,-1,1.01,NaN])
    assert.throws(()=>panelPins({pinBones:[0],pinWeight}),/pinWeight/);
  assert.throws(()=>panelPins({pinBones:[3],pins:[0]}),/没有达到 pinWeight/);
});

test('joint bone selection allows PMX rounding across positive slots only',()=>{
  const all=panelPins({pinBones:[0,1,3],pinWeight:1},[[0,.01],[1,.21],[3,.78]]);
  assert.deepEqual(all.pinExamples,[0,5]);
  const selected=slots=>panelPins({pinBones:[0,1],pinWeight:.8},slots).pinExamples.includes(0);
  assert(selected([[0,.02],[1,.78],[2,.2]]));
  assert(!selected([[0,.02],[1,.77999],[2,.20001]]));
  assert(!selected([[0,.7999999523162842],[1,0],[2,.2000000476837158]]));
});
