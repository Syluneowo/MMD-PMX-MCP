import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {makeVmd} from '../vmd.mjs';
import {checkMmdVmd} from '../vmd-compat.mjs';
import {invoke} from '../tools.mjs';

function u32(n){const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;}
const model=makeVmd({modelName:'Test',camera:[],
  bones:[{name:'Head',frame:0,position:[0,0,0],quaternion:[0,0,0,1]}],
  morphs:[{name:'Smile',frame:1,weight:.5}]});
const camera=makeVmd({bones:[],morphs:[],camera:[
  {frame:1,distance:-8,target:[0,1,2],rotationDegrees:[1,2,3],fov:45,perspective:true}
]});
const prefix=model.subarray(0,-4);
const panel=(frame,visible,count)=>Buffer.concat([u32(frame),Buffer.of(visible),u32(count)]);
const ik=Buffer.alloc(21);
ik.write('FootIK');ik[20]=1;
const row=frame=>Buffer.concat([panel(frame,1,1),ik]);
const clip=(...rows)=>Buffer.concat([prefix,u32(rows.length),...rows]);

async function workspace(t){
  const dir=await fs.mkdtemp(join(await fs.realpath(tmpdir()),'mmd-vmd-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:3}));
  const path=join(dir,'test.VMD');
  async function check(data){
    await fs.writeFile(path,data);
    await checkMmdVmd(path);
  }
  return {path,check};
}

test('VMD preflight accepts empty model sections, omitted optional blocks, camera clips and older headers',async t=>{
  const {check}=await workspace(t);
  await check(model);
  await check(camera);
  for(const n of [4,8,12,16])await check(model.subarray(0,-n));
  const old=Buffer.alloc(60);
  old.write('Vocaloid Motion Data file');
  old.writeUInt32LE(0xffffffff,50); // Not a bone count in the older layout.
  await check(old);
  await check(Buffer.concat([clip(row(5),row(9)),Buffer.of(7,0,0)]));
});

test('visible and hidden model keys with zero switches are rejected, including in mixed panels',async t=>{
  const {check,path}=await workspace(t);
  for(const visible of [0,1]){
    const bytes=clip(panel(37,visible,0));
    await assert.rejects(check(bytes),/第 37 帧.*0 个 IK.*pmx_retarget_motion/);
    assert.deepEqual(await fs.readFile(path),bytes);
  }
  const scene=Buffer.concat([camera.subarray(0,-12),u32(1),Buffer.alloc(28),u32(1),Buffer.alloc(9)]);
  const mixed=Buffer.concat([scene,u32(3),row(8),panel(123,1,0),row(124)]);
  await assert.rejects(check(mixed),/第 123 帧.*0 个 IK/);
  assert.deepEqual(await fs.readFile(path),mixed);
});

test('the scanner handles headers beyond its read window and unsigned frame numbers',async t=>{
  const {check}=await workspace(t);
  const rows=Array.from({length:2500},(_,i)=>row(i));
  await check(clip(...rows));
  await assert.rejects(check(clip(...rows,panel(0xffffffff,1,0))),/4294967295.*0 个 IK/);
});

test('truncated VMD 0002 records and excessive counts fail before any large allocation',async t=>{
  const {check}=await workspace(t);
  for(const data of [
    model.subarray(0,30),model.subarray(0,55),model.subarray(0,-1),clip(row(7)).subarray(0,-1),
    clip(panel(5,1,0)).subarray(0,-1),Buffer.concat([model.subarray(0,50),u32(0xffffffff)])
  ])await assert.rejects(check(data),/截断/);
  await assert.rejects(check(Buffer.concat([prefix,u32(0xffffffff)])),/超限/);
  await assert.rejects(check(clip(panel(18,1,0xffffffff))),/超限/);
});

test('fixed-size blocks are skipped even in large files, with bounded reads and cleanup',async t=>{
  const count=800000,offset=54+111*count;
  const header=Buffer.concat([model.subarray(0,50),u32(count)]);
  const tail=Buffer.concat([Buffer.alloc(16),u32(1),panel(44,1,0)]);
  let bytes=0,closed=false;
  const size=offset+tail.length;
  t.mock.method(fs,'open',async (_,mode)=>{
    assert.equal(mode,'r');
    return {
      stat:async()=>({size,mtimeMs:1}),
      read:async (buffer,start,length,at)=>{
        assert.ok(buffer.length<=65536);
        bytes+=length;
        const data=at<offset?header:tail;
        const pos=at<offset?at:at-offset;
        buffer.fill(0,start,start+length);
        if(pos<data.length)data.copy(buffer,start,pos,pos+length);
        return {bytesRead:length};
      },
      close:async()=>{closed=true;}
    };
  });
  await assert.rejects(checkMmdVmd('virtual.vmd'),/第 44 帧.*0 个 IK/);
  assert.ok(bytes<131072);
  assert.ok(closed);
});

test('short reads are completed and a change during inspection prevents delivery',async t=>{
  const data=clip(row(2),row(3));
  let time=0;
  t.mock.method(fs,'open',async()=>({
    stat:async()=>({size:data.length,mtimeMs:time++}),
    read:async (buffer,start,length,at)=>({
      bytesRead:data.copy(buffer,start,at,at+Math.min(length,3))
    }),
    close:async()=>{}
  }));
  await assert.rejects(checkMmdVmd('virtual.vmd'),/检查时已变化/);
});

test('mmd_load catches an unsafe uppercase VMD path before any desktop call',{skip:process.platform!=='win32'},async t=>{
  const {path}=await workspace(t);
  const spawn=t.mock.method(childProcess,'spawn',()=>{throw new Error('desktop stub');});
  syncBuiltinESMExports();
  t.after(()=>{spawn.mock.restore();syncBuiltinESMExports();});
  const load=()=>invoke('mmd_load',{path,expectedSlot:1});
  await fs.writeFile(path,clip(row(1),panel(6,0,0)));
  await assert.rejects(load(),/第 6 帧.*pmx_retarget_motion/);
  assert.equal(spawn.mock.callCount(),0);
  await fs.writeFile(path,model);
  await assert.rejects(load(),/desktop stub/);
  assert.equal(spawn.mock.callCount(),1);
});
