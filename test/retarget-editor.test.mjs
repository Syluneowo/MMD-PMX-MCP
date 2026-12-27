import test from 'node:test';
import assert from 'node:assert/strict';
import {access,mkdtemp,readFile,readdir,realpath,rmdir,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {z} from 'zod';
import {registerCollisions} from '../collisions.mjs';
import {parseMotion} from '../motion.mjs';
import {garment} from './garment.mjs';

const revision='a'.repeat(64),changed='b'.repeat(64);
const absent=path=>assert.rejects(access(path),{code:'ENOENT'});

async function workspace(t){
  const dir=await mkdtemp(join(await realpath(tmpdir()),'pmx-retarget-editor-'));
  const snapshots=[];
  t.after(async()=>{
    for(const name of await readdir(dir))await unlink(join(dir,name));
    await rmdir(dir);
    for(const path of snapshots)await absent(dirname(path));
  });
  const sourcePath=join(dir,'source.pmx'),motionPath=join(dir,'source.vmd'),outputPath=join(dir,'result.vmd');
  const {pmx,vmd}=garment(),target=Buffer.from(pmx);
  // Give the editor model a distinct name without changing the skeleton.
  const at=target.indexOf(Buffer.from('Swatch','utf16le'));
  assert.notEqual(at,-1);
  target.write('Editor',at,'utf16le');
  await writeFile(sourcePath,pmx);
  await writeFile(motionPath,vmd);

  const editor={pid:123,revision,changeAfterExport:false};
  async function activePmx(args,op){
    assert.equal(args.pid,editor.pid);
    const info={pid:editor.pid,revision:editor.revision};
    if(op==='summary')return info;
    assert.equal(op,'export');
    assert.equal(args.revision,info.revision);
    snapshots.push(args.path);
    await writeFile(args.path,target,{flag:'wx'});
    if(editor.changeAfterExport)editor.revision=changed;
    return {...info,bytes:target.length};
  }
  const tools=new Map();
  registerCollisions({
    pid:z.int().positive().optional(),revision:z.string().regex(/^[a-f0-9]{64}$/),
    file:z.string(),dest:z.string(),activePmx,
    tool(name,description,fields,run){
      const schema=z.strictObject(fields);
      tools.set(name,async args=>run(schema.parse(args)));
    }
  });
  const match=()=>tools.get('pmx_match_skeleton')({pid:editor.pid,sourcePath});
  const retarget=opts=>tools.get('pmx_retarget_motion')({pid:editor.pid,sourcePath,motionPath,...opts});
  return {editor,match,retarget,snapshots,outputPath};
}

test('editor matching and retargeting keep one plan across distinct temporary snapshots',async t=>{
  const {editor,match,retarget,snapshots,outputPath}=await workspace(t);
  const source={mode:'editor',pid:editor.pid,revision};
  const pairs=await match();
  assert.deepEqual(pairs.source,source);
  assert.deepEqual([pairs.sourceName,pairs.targetName,pairs.matched],['Swatch','Editor',2]);
  const preview=await retarget();
  assert.deepEqual(preview.source,source);
  assert.equal(preview.applied,false);
  assert.match(preview.planId,/^[a-f0-9]{64}$/);
  assert.equal((await retarget({revision})).planId,preview.planId);
  await absent(outputPath);
  const result=await retarget({apply:true,revision,planId:preview.planId,outputPath});
  assert.equal(result.applied,true);
  assert.equal(result.planId,preview.planId);
  assert.deepEqual(result.source,source);
  assert.equal(result.outputPath,outputPath);
  assert(parseMotion(await readFile(outputPath)).bones.size>0);
  assert.equal(new Set(snapshots).size,4);
});

test('editor apply rejects missing or stale revisions and binds the plan even when PMX bytes are identical',async t=>{
  const {editor,retarget,snapshots,outputPath}=await workspace(t);
  const {planId}=await retarget();
  const apply={apply:true,planId,outputPath};
  await assert.rejects(retarget(apply),/revision/);
  editor.revision=changed;
  await assert.rejects(retarget({...apply,revision}),/revision/);
  assert.equal(snapshots.length,1);
  await assert.rejects(retarget({...apply,revision:changed}),/planId/);
  await absent(outputPath);
  assert.notEqual((await retarget()).planId,planId);
});

test('an editor change after snapshot export blocks VMD publication',async t=>{
  const {editor,retarget,outputPath}=await workspace(t);
  const {planId}=await retarget();
  editor.changeAfterExport=true;
  await assert.rejects(retarget({apply:true,planId,revision,outputPath}),/revision/);
  assert.equal(editor.revision,changed);
  await absent(outputPath);
});
