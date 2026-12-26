import {parentPort,workerData} from 'node:worker_threads';
import {open} from 'node:fs/promises';
import {parsePmx,maxModelBytes} from './pmx-reader.mjs';

async function readModel(path){
  const f=await open(path,'r');
  try{
    const info=await f.stat();
    if(!info.isFile()||info.size>maxModelBytes)throw new Error('只支持 256 MiB 以内的 PMX 文件。');
    return parsePmx(await f.readFile());
  }finally{await f.close();}
}
try{
  const {path,kind,options}=workerData;
  const model=await readModel(path);
  const data=kind==='clipping'?(await import('./clipping.mjs')).detectClipping(model,options):
    await (await import('./simulation.mjs')).simulate(model,options);
  const result={kind,name:model.name,pmxVersion:model.version,...data.result};
  let html;
  if(options.reportPath)html=await (await import('./collision-report.mjs')).report(model,kind,data,options);
  parentPort.postMessage({result,html});
}catch(e){parentPort.postMessage({error:String(e.message||e).slice(0,1200)});}
