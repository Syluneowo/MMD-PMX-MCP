import test from 'node:test';
import assert from 'node:assert/strict';
import {retargetPlan} from '../retarget-plan.mjs';

const input=text=>({raw:Buffer.from(text)});
const source=input('ab'),target=input('cd'),motion=input('ef');
const options={
  sourcePath:'source.pmx',targetSource:{mode:'file',path:'target.pmx'},motionPath:'motion.vmd',
  overrides:[{source:1,target:2},{source:3,target:4}],exclude:[7],useGeometry:true,
  scale:1.25,rotationMode:'local',ikMode:'bake',morphMode:'copy',start:0,end:48,strict:true
};
const plan=changes=>retargetPlan(source,target,motion,{...options,...changes});

test('retarget plan is stable across key order, display choices and export locations',()=>{
  const planId=plan({reportPath:'review.html',section:'summary',offset:5,limit:20,includeRows:false});
  assert.match(planId,/^[a-f0-9]{64}$/);
  const reordered=Object.fromEntries(Object.entries(options).reverse());
  reordered.overrides=options.overrides.map(({source,target})=>({target,source}));
  const applied=retargetPlan(source,target,motion,{...reordered,planId,apply:true,
    outputPath:'result.vmd',section:'bones',offset:0,limit:50,reportPath:'result.html'});
  assert.equal(applied,planId);
  assert.equal(plan({apply:false,planId:'ignored'}),planId);
});

test('retarget plan binds each raw input with distinct boundaries and roles',()=>{
  const apply={...options,apply:true,planId:plan()};
  for(const args of [
    [input('ac'),target,motion],[source,input('ce'),motion],[source,target,input('eg')],
    [target,source,motion],[input('a'),input('bcd'),motion],[source,input('c'),input('def')]
  ])assert.throws(()=>retargetPlan(...args,apply),/planId/);
  assert.equal(retargetPlan(input('ab'),input('cd'),input('ef'),apply),apply.planId);
  assert.throws(()=>retargetPlan(source,target,{},options),/原始字节/);
});

test('retarget plan binds file and editor identities independently of model bytes',()=>{
  const editor={mode:'editor',pid:12,revision:'a'.repeat(64)};
  const apply={apply:true,planId:plan()};
  for(const change of [
    {sourcePath:'other.pmx'},{motionPath:'other.vmd'},
    {targetSource:{mode:'file',path:'other.pmx'}},{targetSource:editor}
  ])assert.throws(()=>plan({...apply,...change}),/planId/);
  const planId=plan({targetSource:editor});
  for(const targetSource of [{...editor,pid:13},{...editor,revision:'b'.repeat(64)}])
    assert.throws(()=>plan({apply:true,planId,targetSource}),/planId/);
  assert.equal(plan({apply:true,planId,targetSource:{...editor,path:'snapshot.pmx'}}),planId);
});

test('retarget apply requires the previewed computation settings, including ordered rules',()=>{
  const apply={apply:true,planId:plan()};
  for(const change of [
    {overrides:options.overrides.toReversed()},{overrides:[{source:1,target:3}]},
    {exclude:[8]},{useGeometry:false},{scale:1},{rotationMode:'world'},{ikMode:'transfer'},
    {morphMode:'drop'},{visibilityMode:'drop'},{start:1},{end:49},{strict:false},{extraSetting:{enabled:true}}
  ])assert.throws(()=>plan({...apply,...change}),/planId/);
  assert.throws(()=>plan({apply:true}),/planId/);
  assert.throws(()=>plan({...apply,apply:'true'}),/apply/);
});
