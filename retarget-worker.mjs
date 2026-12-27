import {parentPort,workerData} from 'node:worker_threads';
import {open} from 'node:fs/promises';
import {parsePmx,maxModelBytes} from './pmx-reader.mjs';
import {parseMotion,maxMotionBytes} from './motion.mjs';

async function read(path,limit,format){
  const file=await open(path,'r');
  try{
    const info=await file.stat();
    if(!info.isFile()||!info.size||info.size>limit)
      throw new Error('只支持 '+limit/1048576+' MiB 以内的非空 '+format+' 文件。');
    // Keep the allocation bounded even if the input grows during the read.
    const bytes=Buffer.allocUnsafe(info.size);
    let offset=0;
    while(offset<bytes.length){
      const {bytesRead}=await file.read(bytes,offset,bytes.length-offset,offset);
      if(!bytesRead)break;
      offset+=bytesRead;
    }
    const after=await file.stat();
    if(offset!==info.size||after.size!==info.size||after.mtimeMs!==info.mtimeMs)
      throw new Error(format+' 文件在读取时已变化，请重新读取。');
    return bytes;
  }finally{await file.close();}
}

try{
  const {kind,path,options}=workerData;
  if(!['match','retarget','rig'].includes(kind))throw new Error('未知的骨架分析任务。');
  if(kind==='retarget'&&!options.motionPath)throw new Error('动作重定向需要 motionPath。');
  const skeleton={deform:true,skeleton:true};
  const source=kind==='rig'?null:parsePmx(await read(options.sourcePath,maxModelBytes,'源 PMX'),skeleton);
  const target=parsePmx(await read(path,maxModelBytes,'目标 PMX'),skeleton);
  const {matchModels,retargetMotion}=await import('./retarget.mjs');
  let result,html,vmd;
  if(kind==='rig'){
    const {inspectRig}=await import('./motion-rig.mjs');
    result=inspectRig(target,options);
  }else if(kind==='match'){
    result=await matchModels(source,target,options);
  }else{
    const motion=parseMotion(await read(options.motionPath,maxMotionBytes,'VMD'));
    const data=await retargetMotion(source,target,motion,options);
    result=data.result;
    if(options.reportPath){
      const {retargetReport}=await import('./retarget-report.mjs');
      html=await retargetReport(data.source,data.target,motion,parseMotion(data.vmd),{
        ...data.match,combined:data.combined,scale:result.scale,start:result.start,end:result.end,
        ikLimits:result.ikLimits,diagnostics:data.diagnostics
      });
    }
    if(options.apply)vmd=data.vmd;
  }
  // The VMD writer uses a dedicated buffer. Never transfer a shared pool.
  const transfer=vmd&&vmd.byteLength===vmd.buffer.byteLength?[vmd.buffer]:[];
  parentPort.postMessage({result,html,vmd},transfer);
}catch(e){parentPort.postMessage({error:String(e?.message??e).slice(0,1200)});}
