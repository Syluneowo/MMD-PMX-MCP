import test from 'node:test';
import assert from 'node:assert/strict';
import {access,mkdtemp,readFile,readdir,realpath,rmdir,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {z} from 'zod';
import {registerCollisions} from '../collisions.mjs';
import {parseMotion} from '../motion.mjs';
import {advancedFixture} from './advanced-fixture.mjs';

const {source,target,motion}=advancedFixture();
const pid=123,revision='a'.repeat(64),editor={mode:'editor',pid,revision};
const absent=path=>assert.rejects(access(path),{code:'ENOENT'});

function editorTools(t){
  const tools=new Map(),snapshots=[];
  t.after(async()=>{
    for(const path of snapshots)await absent(dirname(path));
  });
  registerCollisions({
    pid:z.int().positive().optional(),revision:z.string().regex(/^[a-f0-9]{64}$/),
    file:z.string(),dest:z.string(),
    async activePmx(args,op){
      assert.equal(args.pid,pid);
      if(op==='summary')return {pid,revision};
      assert.equal(op,'export');
      assert.equal(args.revision,revision);
      snapshots.push(args.path);
      await writeFile(args.path,target,{flag:'wx'});
      return {pid,revision,bytes:target.length};
    },
    tool(name,description,fields,run){
      const schema=z.strictObject(fields);
      tools.set(name,async args=>run(schema.parse({pid,...args})));
    }
  });
  return {inspect:tools.get('pmx_inspect_rig'),retarget:tools.get('pmx_retarget_motion'),snapshots};
}

test('editor rig pages share the summary revision and reject stale reads before export',async t=>{
  const {inspect,snapshots}=editorTools(t);
  assert.equal(typeof inspect,'function','pmx_inspect_rig must be registered');
  const summary=await inspect();
  assert.deepEqual(summary.source,editor);
  assert.deepEqual([summary.section,summary.bones,summary.twistChains,summary.legs,summary.ikControllers,
    summary.limitedLinks,summary.items],['summary',33,4,2,2,2,[]]);
  for(const [section,key,expected] of [['legs','knee',20],['twist','start',9],['ik','link',11]]){
    const page=await inspect({revision,section,offset:1,limit:1});
    assert.deepEqual(page.source,editor);
    assert.equal(page.section,section);
    assert.deepEqual(page.items.map(item=>item[key]),[expected]);
  }
  await assert.rejects(inspect({revision:'b'.repeat(64)}),/revision/);
  assert.equal(snapshots.length,4);
});

test('editor plans survive fresh snapshots and bind twist strength and IK override angles',async t=>{
  const {retarget,snapshots}=editorTools(t);
  const dir=await mkdtemp(join(await realpath(tmpdir()),'pmx-advanced-editor-'));
  t.after(async()=>{
    for(const name of await readdir(dir))await unlink(join(dir,name));
    await rmdir(dir);
  });
  const sourcePath=join(dir,'source.pmx'),motionPath=join(dir,'source.vmd'),outputPath=join(dir,'atlas.vmd');
  await writeFile(sourcePath,source);
  await writeFile(motionPath,motion);
  const knee={model:'target',controller:31,link:12,min:[-100,0,0],max:[0,0,0],space:'model'};
  const opts={sourcePath,motionPath,footLock:'off',twistStrength:.7,ikOverrides:[knee]};
  const preview=await retarget(opts);
  assert.deepEqual(preview.source,editor);
  assert.equal(preview.applied,false);
  assert.match(preview.planId,/^[a-f0-9]{64}$/);
  assert.equal((await retarget({...opts,revision})).planId,preview.planId);
  assert.equal(new Set(snapshots).size,2);
  const apply={...opts,revision,apply:true,planId:preview.planId,outputPath};
  await assert.rejects(retarget({...apply,twistStrength:.6}),/planId/);
  await assert.rejects(retarget({...apply,ikOverrides:[{...knee,min:[-90,0,0]}]}),/planId/);
  await absent(outputPath);
  const result=await retarget(apply);
  assert.deepEqual(result.source,editor);
  assert.deepEqual([result.applied,result.planId],[true,preview.planId]);
  assert.equal(parseMotion(await readFile(outputPath)).name,'Atlas');
});
