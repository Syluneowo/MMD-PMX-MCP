import {parentPort,workerData} from 'node:worker_threads';
import {open} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {parsePmx,maxModelBytes} from './pmx-reader.mjs';

async function read(path,limit,format){
  const f=await open(path,'r');
  try{
    const info=await f.stat();
    if(!info.isFile()||info.size>limit)throw new Error('只支持 '+limit/1048576+' MiB 以内的 '+format+' 文件。');
    return await f.readFile();
  }finally{await f.close();}
}
async function deformModel(model,kind,options){
  const {parseMotion,animator,maxMotionBytes}=await import('./motion.mjs');
  const motion=options.motionPath?parseMotion(await read(options.motionPath,maxMotionBytes,'VMD'),{
    allowSwitchesOnly:kind==='inspection'||kind==='remap'
  }):null;
  // Inspection must work even if playback would reject every track.
  if(kind==='inspection')return (await import('./motion-inspection.mjs')).inspectMotion(model,motion,options);
  if(kind==='remap')return (await import('./remap-motion.mjs')).remapMotion(model,motion,options);
  const animation=motion?animator(model,motion,options):null;
  if(kind==='cloth')return (await import('./cloth.mjs')).simulateCloth(model,animation,motion,options);
  const {scanMotion,repairClipping}=await import('./deformation.mjs');
  if(kind==='motion')return scanMotion(model,animation,options);
  // Bind the preview to the exact model, motion and parameters. Output
  // locations, visualization and sample limits do not change the solution.
  const {apply,planId,reportPath,motionPath,limit,...settings}=options;
  // v2 changes which vertices may move. Never accept a pre-fix preview.
  const digest=createHash('sha256').update('repair-v2').update(JSON.stringify(settings))
    .update(String(model.raw.length)+':').update(model.raw).update(motion?.raw??'').digest('hex');
  if(apply&&planId!==digest)throw new Error('模型、动作、修复参数或算法版本已变更，请重新预演并使用新的 planId。');
  const data=repairClipping(model,animation,options);
  if(data.output)parsePmx(data.output,{deform:true});
  Object.assign(data.result,{planId:digest,applied:apply});
  return data;
}
try{
  const {path,kind,options}=workerData;
  const deform=['inspection','remap','motion','repair','cloth'].includes(kind);
  const model=parsePmx(await read(path,maxModelBytes,'PMX'),{deform,inspectNames:kind==='inspection'});
  const data=deform?await deformModel(model,kind,options):
    kind==='clipping'?(await import('./clipping.mjs')).detectClipping(model,options):
    await (await import('./simulation.mjs')).simulate(model,options);
  const result={kind,name:model.name,pmxVersion:model.version,...data.result};
  let html;
  if(options.reportPath)html=await (await import('./collision-report.mjs')).report(model,kind,data,options);
  parentPort.postMessage({result,html,output:data.output,vmd:data.vmd});
}catch(e){parentPort.postMessage({error:String(e.message||e).slice(0,1200)});}
