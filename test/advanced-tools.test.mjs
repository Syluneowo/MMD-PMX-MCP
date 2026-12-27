import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,realpath,rm,rmdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {connect} from './client.mjs';
import {advancedFixture} from './advanced-fixture.mjs';
import {retargetFixture} from './retarget-fixture.mjs';
import {animator,parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';

let client,call;
before(async()=>{({client,call}=await connect());});
after(async()=>{await client?.close();});

async function workspace(t,fixture=advancedFixture){
  const dir=await mkdtemp(join(await realpath(tmpdir()),'pmx-advanced-'));
  const file=name=>join(dir,name);
  t.after(async()=>{
    for(const name of await readdir(dir))await rm(file(name),{force:true});
    await rmdir(dir);
  });
  const {source,target,motion}=fixture();
  const sourcePath=file('source.pmx'),path=file('target.pmx'),motionPath=file('source.vmd');
  const inputs=[[sourcePath,source],[path,target],[motionPath,motion]];
  for(const [name,data] of inputs)await writeFile(name,data,{flag:'wx'});
  async function checkFiles(...outputs){
    const expected=[...inputs.map(([name])=>name),...outputs].map(p=>basename(p)).sort();
    assert.deepEqual((await readdir(dir)).sort(),expected);
    for(const [name,data] of inputs)assert.deepEqual(await readFile(name),data,basename(name));
  }
  const inspect=opts=>call('pmx_inspect_rig',{path,...opts});
  const retarget=opts=>call('pmx_retarget_motion',{sourcePath,path,motionPath,...opts});
  return {file,target,inspect,retarget,checkFiles};
}

test('MCP advertises read-only rig inspection and strict retarget controls',async()=>{
  const {tools}=await client.listTools();
  const rig=tools.find(x=>x.name==='pmx_inspect_rig');
  const motion=tools.find(x=>x.name==='pmx_retarget_motion');
  assert.ok(rig,'missing pmx_inspect_rig');
  assert.ok(motion,'missing pmx_retarget_motion');
  assert.equal(rig.annotations.readOnlyHint,true);
  assert.equal(rig.annotations.destructiveHint,false);
  for(const tool of [rig,motion])assert.equal(tool.inputSchema.additionalProperties,false);
  const r=rig.inputSchema.properties,m=motion.inputSchema.properties;
  assert.deepEqual([r.path.type,r.pid.type,r.revision.type],['string','integer','string']);
  assert.deepEqual(r.section.enum,['summary','twist','ik','legs']);
  assert.equal(r.section.default,'summary');
  assert.deepEqual([r.offset.minimum,r.offset.default,r.limit.minimum,r.limit.maximum],[0,0,1,100]);
  assert.equal(m.apply.default,false);
  for(const [field,values] of [
    ['twistMode',['auto','off']],['ikLimits',['auto','legacy','off']],['footLock',['auto','manual','off']]
  ]){
    assert.deepEqual(m[field].enum,values,field);
    assert.equal(m[field].default,'auto',field);
  }
  const contact=m.footContacts.items;
  assert.equal(contact.additionalProperties,false);
  assert.deepEqual([...contact.required].sort(),['end','side','start']);
  assert.deepEqual(contact.properties.side.enum,['left','right']);
  assert.deepEqual([m.footBlend.type,m.footBlend.minimum,m.footBlend.maximum],['integer',0,30]);
  assert.deepEqual([m.footStrength.minimum,m.footStrength.maximum],[0,1]);
});

test('MCP rig inspection leaves a plain PMX intact and rejects mixed sources or invalid pages',async t=>{
  const {inspect,checkFiles,file}=await workspace(t,retargetFixture);
  const r=await inspect();
  assert.deepEqual([r.section,r.bones,r.twistChains,r.ikControllers,r.limitedLinks,r.legs],['summary',23,0,0,0,2]);
  const empty=await inspect({section:'ik',limit:100});
  assert.deepEqual([empty.total,empty.items,empty.nextOffset],[0,[],null]);
  for(const [opts,reason] of [
    [{pid:1},/pid/],[{revision:'a'.repeat(64)},/revision/],[{section:'bones'},/section/],
    [{limit:0},/limit/],[{limit:101},/limit/],[{offset:-1},/offset/],[{outputPath:file('copy.pmx')},/outputPath/]
  ])await assert.rejects(inspect(opts),reason);
  await checkFiles();
});

test('MCP rig pages expose Atlas twist chains, legs and per-link IK limits in degrees',async t=>{
  const {inspect,checkFiles}=await workspace(t);
  const r=await inspect();
  assert.deepEqual([r.name,r.section,r.total,r.items,r.nextOffset],['Atlas','summary',0,[],null]);
  assert.deepEqual([r.bones,r.twistChains,r.ikControllers,r.limitedLinks,r.legs],[33,4,2,2,2]);
  const twists=await inspect({section:'twist'});
  assert.equal(twists.total,4);
  assert.deepEqual(twists.items.map(x=>[x.start,x.end]),[[8,9],[9,10],[16,17],[17,18]]);
  for(const [i,{helpers,follows}] of twists.items.entries()){
    assert.deepEqual(helpers.map(b=>b.index),[23+i]);
    assert.deepEqual(follows.map(b=>[b.index,b.source,b.factor]),[[27+i,23+i,.5]]);
  }
  const legs=await inspect({section:'legs'});
  assert.equal(legs.total,2);
  assert.deepEqual(legs.items.map(x=>[x.side,x.hip,x.knee,x.ankle,x.controller]),
    [['left',11,12,13,31],['right',19,20,21,32]]);
  const first=await inspect({section:'ik',limit:3});
  assert.deepEqual([first.section,first.total,first.offset,first.limit,first.items.length,first.nextOffset],
    ['ik',4,0,3,3,3]);
  const last=await inspect({section:'ik',offset:first.nextOffset,limit:3});
  assert.deepEqual([last.total,last.offset,last.items.length,last.nextOffset],[4,3,1,null]);
  const rows=[...first.items,...last.items];
  assert.deepEqual(rows.map(x=>[x.controller,x.link,x.linkIndex]),[[31,12,0],[31,11,1],[32,20,0],[32,19,1]]);
  for(const {link,hingeAxis,minDegrees,maxDegrees} of rows){
    if(link===12||link===20){
      assert.equal(hingeAxis,'x');
      assert.ok(Math.abs(minDegrees[0]+2.6*180/Math.PI)<.001);
      assert.deepEqual(minDegrees.slice(1),[0,0]);
      assert.deepEqual(maxDegrees,[0,0,0]);
    }else assert.deepEqual([hingeAxis,minDegrees,maxDegrees],[null,null,null]);
  }
  await checkFiles();
});

test('MCP accepts inspected twist and IK bone IDs as retarget rules',async t=>{
  const {inspect,retarget,checkFiles}=await workspace(t);
  const [arm]=(await inspect({section:'twist',limit:1})).items;
  const [knee]=(await inspect({section:'ik',limit:1})).items;
  const twist=bone=>({start:arm.start,end:arm.end,helpers:[{bone,weight:.6}]});
  const rule={model:'target',controller:knee.controller,link:knee.link,min:knee.minDegrees,max:knee.maxDegrees};
  const options={start:20,end:26,twistChains:[twist(arm.helpers[0].index)],ikOverrides:[rule]};
  const preview=await retarget(options);
  assert.equal(preview.applied,false);
  assert.match(preview.planId,/^[a-f0-9]{64}$/);
  // linkIndex counts rows within a controller. The grant follower sits on
  // a separate branch and already receives rotation from the serial helper.
  await assert.rejects(retarget({...options,ikOverrides:[{...rule,link:knee.linkIndex}]}),/IK/);
  await assert.rejects(retarget({...options,twistChains:[twist(arm.follows[0].index)]}),/twistChains/);
  await checkFiles();
});

const contact={side:'left',start:18,end:40};
const manual={twistMode:'auto',ikLimits:'auto',footLock:'manual',footContacts:[contact],footBlend:0,footStrength:1};

test('MCP rejects invalid foot contacts and bounds before writing any files',async t=>{
  const {retarget,checkFiles}=await workspace(t);
  for(const [opts,reason] of [
    [{footStrength:1.1},/footStrength/],[{footBlend:-1},/footBlend/],[{footBlend:1.5},/footBlend/],
    [{footLock:'off'},/footContacts/],[{footContacts:[]},/footContacts/],
    [{footContacts:[{...contact,extra:true}]},/extra/],[{footContacts:[{...contact,end:17}]},/end/],
    [{footContacts:[contact,{side:'left',start:40,end:50}]},/start/]
  ])await assert.rejects(retarget({...manual,...opts}),reason);
  await checkFiles();
});

test('MCP defaults to auto and accepts a fresh export with the advanced corrections disabled',async t=>{
  const {retarget,checkFiles,file}=await workspace(t);
  const defaults=await retarget();
  const auto=await retarget({twistMode:'auto',ikLimits:'auto',footLock:'auto'});
  assert.equal(defaults.planId,auto.planId);
  const off={twistMode:'off',ikLimits:'off',footLock:'off'};
  const preview=await retarget(off);
  assert.notEqual(preview.planId,auto.planId);
  await checkFiles();
  const outputPath=file('off.vmd');
  await retarget({...off,apply:true,planId:preview.planId,outputPath});
  const {bones}=parseMotion(await readFile(outputPath));
  assert.ok(bones.has('左腕')&&bones.has('右腕'));
  assert.ok(![...bones.keys()].some(name=>name.includes('捩')));
  await checkFiles(outputPath);
});

test('MCP binds advanced motion settings to the preview before exporting Atlas VMD',async t=>{
  const {retarget,checkFiles,file,target}=await workspace(t);
  const preview=await retarget(manual);
  assert.equal(preview.applied,false);
  assert.match(preview.planId,/^[a-f0-9]{64}$/);
  assert.deepEqual([preview.start,preview.end,preview.frames,preview.ikTracks],[0,60,61,2]);
  await checkFiles();
  const outputPath=file('atlas.vmd'),confirm={...manual,apply:true,outputPath,planId:preview.planId};
  for(const changed of [
    {footStrength:.5},{footBlend:3},{footContacts:[{...contact,end:39}]},{footContacts:[{...contact,side:'right'}]},
    {footLock:'off',footContacts:[]},{twistMode:'off'},{ikLimits:'legacy'}
  ])await assert.rejects(retarget({...confirm,...changed}),/planId/,JSON.stringify(changed));
  await checkFiles();
  const result=await retarget(confirm);
  assert.equal(result.applied,true);
  assert.equal(result.outputPath,outputPath);
  for(const key of ['planId','boneTracks','boneKeys','ikTracks','bytes'])assert.equal(result[key],preview[key],key);
  const output=parseMotion(await readFile(outputPath));
  assert.equal(output.name,'Atlas');
  assert.equal(output.bones.size,result.boneTracks);
  assert.equal(output.raw.length,result.bytes);
  for(const side of ['左','右']){
    assert.deepEqual(output.switches.get(side+'足ＩＫ'),[{frame:0,enabled:false},{frame:61,enabled:true}]);
    for(const name of [side+'腕捩',side+'手捩']){
      assert.ok(output.bones.get(name)?.some(k=>Math.abs(k.rotation.w)<.999999),name);
      assert.ok(!output.bones.has(name+'1'),'grant follower '+name);
    }
  }
  // The same source pose drives both legs. Only the manually selected ankle should stay planted.
  const replay=animator(parsePmx(target,{deform:true,skeleton:true}),output);
  const drift=id=>{
    const origin=replay.updateSkeleton(contact.start)[id].point.clone();
    let peak=0;
    for(let frame=contact.start;frame<=contact.end;frame++){
      const point=replay.updateSkeleton(frame)[id].point;
      peak=Math.max(peak,Math.hypot(point.x-origin.x,point.z-origin.z));
    }
    return peak;
  };
  const left=drift(13),right=drift(21);
  assert.ok(right>.2,'expected free right ankle, drift '+right);
  assert.ok(left<.005,'left ankle slipped by '+left);
  await checkFiles(outputPath);
});
