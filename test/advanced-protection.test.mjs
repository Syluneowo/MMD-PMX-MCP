import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,realpath,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {invoke} from '../tools.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {advancedFixture} from './advanced-fixture.mjs';

const {source,target,motion}=advancedFixture();
const {bones}=parsePmx(target,{deform:true,skeleton:true});
function id(name){
  const index=bones.findIndex(b=>b.englishName===name);
  assert.notEqual(index,-1,name);
  return index;
}
const helper={bone:id('LeftArmTwist'),weight:.6};
const arm={start:id('LeftArm'),end:id('LeftForeArm'),helpers:[helper]};
const knee={model:'target',controller:id('LeftFootIK'),link:id('LeftLeg'),
  min:[-145,0,0],max:[0,0,0],space:'model'};
const left={side:'left',start:20,end:26},right={...left,side:'right'};
const manual=(...footContacts)=>({footLock:'manual',footContacts});
const twist=changes=>({twistChains:[{...arm,...changes}]});
const limit=changes=>({ikOverrides:[{...knee,...changes}]});

async function workspace(t,valid){
  const dir=await mkdtemp(join(await realpath(tmpdir()),'pmx-advanced-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}));
  const file=name=>join(dir,name);
  const inputs={'pilot.pmx':source,'atlas.pmx':target,'pilot.vmd':motion};
  for(const [name,data] of Object.entries(inputs))await writeFile(file(name),data);
  const run=options=>invoke('pmx_retarget_motion',{
    sourcePath:file('pilot.pmx'),path:file('atlas.pmx'),motionPath:file('pilot.vmd'),
    start:20,end:26,...options
  });
  const outputPath=file('result.vmd'),reportPath=file('result.html');
  async function checkFiles(label,...outputs){
    assert.deepEqual((await readdir(dir)).sort(),[...Object.keys(inputs),...outputs].sort(),label);
    for(const [name,data] of Object.entries(inputs))
      assert.ok(data.equals(await readFile(file(name))),name+' changed after '+label);
  }
  async function reject(options){
    // A report error must not mask a missing check in a plain preview.
    // Only confirmed exports can supply an output VMD and a plan ID.
    for(const request of options.apply?[options]:[options,{...options,reportPath}]){
      const label=JSON.stringify(request);
      await assert.rejects(run(request),Error,label);
      await checkFiles(label);
    }
  }
  // An unregistered option would make every negative case pass.
  const {planId,applied}=await run(valid);
  assert.equal(applied,false);
  await checkFiles('preview');
  return {run,reject,checkFiles,planId,outputPath,reportPath};
}

test('retarget rejects malformed or disabled twist and IK rules before writing a report',async t=>{
  const {reject}=await workspace(t,{twistMode:'auto',ikLimits:'auto',...twist(),...limit()});
  for(const options of [
    {twistMode:'manual'},{twistMode:'off',twistChains:[arm]},twist({helpers:[]}),
    twist({helpers:[{...helper,weight:0}]}),twist({helpers:[helper,{bone:id('LeftForeArmTwist'),weight:.41}]}),
    twist({helpers:[{...helper,weight:.2},{...helper,weight:.3}]}),
    {ikLimits:'manual'},{ikLimits:'legacy',ikOverrides:[knee]},{ikLimits:'off',ikOverrides:[knee]},
    limit({model:'both'}),limit({space:'world'}),limit({min:[-90,0]}),limit({max:[0,0,361]}),
    {ikOverrides:[knee,{...knee,min:[-90,0,0]}]}
  ])await reject(options);
});

test('retarget rejects invalid bone mappings and twist helpers outside the serial chain',async t=>{
  const {run,reject}=await workspace(t,twist());
  // Pilot and Atlas share the original joint indices. Only Atlas has
  // twist, grant and IK bones. The grant is a sibling of the twist driver.
  const pair={source:arm.start,target:arm.start};
  for(const options of [
    {overrides:[pair],exclude:[pair.source]},
    {overrides:[pair,{source:arm.end,target:pair.target}]},
    {overrides:[{source:arm.start,target:id('RightArm')}]},
    {overrides:[{source:knee.link,target:knee.controller}]},
    {...twist(),exclude:[arm.start]},{...twist(),exclude:[arm.end]},
    twist({start:bones.length}),twist({end:bones.length}),twist({end:arm.start}),
    twist({end:id('LeftHand')}), // Skips the elbow and forearm helper.
    ...[bones.length,arm.start,id('LeftArmTwist1'),id('RightArmTwist')].map(bone=>
      twist({helpers:[{...helper,bone}]}))
  ])await reject(options);
  // The hand has a VMD track, the toe does not. Either manual mapping
  // reserves the helper even though the two chain endpoints still match.
  for(const source of [id('LeftHand'),id('LeftToeBase')]){
    const overrides=[{source,target:helper.bone}];
    await run({twistMode:'off',overrides});
    await reject({...twist(),overrides});
  }
});

test('IK overrides must address a real link of the selected model and use available axes',async t=>{
  const {reject}=await workspace(t,limit());
  for(const change of [
    {model:'source'},{controller:bones.length},{link:bones.length},
    {controller:id('LeftFoot')},{link:id('LeftFoot')},{link:id('RightLeg')},{space:'local'}
  ])await reject(limit(change));
});

test('manual foot contacts must fit the sampled absolute frames and cannot overlap on one side',async t=>{
  const {reject}=await workspace(t,manual(left,right));
  for(const options of [
    {footLock:'left'},{footLock:'manual'},manual(),{footLock:'off',footContacts:[left]},
    {footLock:'auto',footContacts:[left]},manual({...left,side:'both'}),
    manual({...left,start:21.5}),manual({...left,start:24,end:23}),
    manual({...left,start:23},right,{...left,end:23}),
    manual({...left,start:19}),manual(left,{...right,end:27}),
    {start:55,end:undefined,...manual({...right,start:55,end:61})}
  ])await reject(options);
});

test('changing any approved mapping, twist share, IK angle or contact invalidates export without using either output',async t=>{
  const settings={...twist(),...limit(),...manual(left,right)};
  const {run,reject,checkFiles,planId,outputPath,reportPath}=await workspace(t,settings);
  const apply={...settings,apply:true,planId,outputPath,reportPath};
  for(const change of [
    {overrides:[{source:arm.start,target:arm.start}]},
    twist({helpers:[{...helper,weight:1}]}),limit({min:[-120,0,0]}),manual({...left,end:25},right)
  ]){
    // Each change must also succeed on its own to isolate stale approval.
    const preview=await run({...settings,...change});
    assert.notEqual(preview.planId,planId);
    await reject({...apply,...change});
  }
  const result=await run(apply);
  assert.equal(result.applied,true);
  assert.equal(result.planId,planId);
  assert.ok((await readFile(outputPath)).length>0);
  assert.ok((await readFile(reportPath)).length>0);
  await checkFiles('export','result.vmd','result.html');
});
