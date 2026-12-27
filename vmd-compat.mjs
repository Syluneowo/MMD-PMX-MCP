import fs from 'node:fs/promises';
import {maxMotionBytes} from './motion.mjs';

const signature=Buffer.from('Vocaloid Motion Data 0002');

// A camera VMD need not contain model tracks, so parseMotion is too strict
// for this check. Skip fixed-width records and scan only model key headers.
async function scan(file,size){
  if(size<signature.length)return;
  const chunk=Buffer.allocUnsafe(64*1024);
  let base=0,end=0;
  function truncated(){throw new Error('VMD 0002 区块截断，已取消投递。请检查文件是否完整。');}
  async function refill(at,need){
    if(at+need>size)truncated();
    base=end=at;
    const stop=Math.min(size,at+chunk.length);
    while(end<at+need){
      const {bytesRead}=await file.read(chunk,end-base,stop-end,end);
      if(!bytesRead)truncated();
      end+=bytesRead;
    }
  }
  await refill(0,signature.length);
  if(!chunk.subarray(0,signature.length).equals(signature))return; // Older headers use a different layout.
  let at=50;
  // Bones and morphs precede the optional camera, light and self-shadow blocks.
  for(const width of [111,23,61,28,9]){
    if(at+4>end)await refill(at,4);
    at+=4+width*chunk.readUInt32LE(at-base);
    if(at>size)truncated();
    if(at===size&&width!==111)return;
  }
  if(at+4>end)await refill(at,4);
  const rows=chunk.readUInt32LE(at-base);
  at+=4;
  if(rows>500000)throw new Error('VMD 显隐与 IK 关键帧数量超限，已取消投递。');
  const start=at;
  for(let i=0;i<rows;i++){
    if(at+9>end)await refill(at,9);
    const frame=chunk.readUInt32LE(at-base),count=chunk.readUInt32LE(at-base+5);
    if(!count)throw new Error('VMD 第 '+frame+' 帧的显隐记录含 0 个 IK 开关，可能导致 MMD 退出，已取消投递。'+
      '请用 pmx_retarget_motion 按目标模型重新重定向后再载入。');
    if(count>16384)throw new Error('VMD 第 '+frame+' 帧的 IK 开关数量超限，已取消投递。');
    at+=9+21*count;
    if(at>size)truncated();
    if(at-start>maxMotionBytes)throw new Error('VMD 显隐与 IK 区块超过 64 MiB，已取消投递。');
  }
}

export async function checkMmdVmd(path){
  const file=await fs.open(path,'r');
  try{
    const before=await file.stat();
    await scan(file,before.size);
    const after=await file.stat();
    if(before.size!==after.size||before.mtimeMs!==after.mtimeMs)
      throw new Error('VMD 在检查时已变化，已取消投递。请重新读取。');
  }finally{await file.close();}
}
