import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {readFile,writeFile,unlink,mkdir,rename,lstat} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {z} from 'zod';

const root=fileURLToPath(new URL('./local/jobs/',import.meta.url));
const worker=fileURLToPath(new URL('./worker.mjs',import.meta.url));
export const jobId=z.uuid();
const dir=id=>join(root,jobId.parse(id));
async function read(p){return JSON.parse(await readFile(p,'utf8'));}
export async function exists(p){
  try{await lstat(p);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}
}
const terminal=['done','failed','stopped'];
export async function status(id,kind){
  const s=await read(join(dir(id),'state.json'));
  if(s.jobId!==id || s.kind!==kind)throw new Error('任务类型或编号不匹配。');
  if(!terminal.includes(s.state) && s.worker){
    try{process.kill(s.worker,0);}catch(e){if(e.code==='ESRCH')return {...s,state:'failed',error:'工作进程已退出，请确认窗口及输出文件。'};}
  }
  return s;
}
export async function stop(id,kind){
  let s=await status(id,kind);
  if(!terminal.includes(s.state)){
    await writeFile(join(dir(id),'stop'),'stop',{flag:'wx'}).catch(e=>{if(e.code!=='EEXIST')throw e;});
    for(let i=0;i<25&&!terminal.includes(s.state);i++){await sleep(120);s=await status(id,kind);}
  }
  return {...s,stopRequested:true};
}
export async function start(kind,args){
  const id=randomUUID(), folder=dir(id);
  await mkdir(root,{recursive:true});await mkdir(folder);
  const initial={kind,jobId:id,started:new Date().toISOString(),state:'starting'};
  await writeFile(join(folder,'state.json'),JSON.stringify(initial),{flag:'wx'});
  await writeFile(join(folder,'request.json'),JSON.stringify(args),{flag:'wx'});
  const child=spawn(process.execPath,[worker,id],{cwd:folder,windowsHide:true,detached:true,stdio:'ignore'});
  await once(child,'spawn');child.unref();
  for(let i=0;i<25;i++){
    await sleep(130);
    const s=await status(id,kind);
    if(s.state!=='starting')return s;
    if(child.exitCode!==null)throw new Error('任务进程意外退出 '+id);
  }
  return status(id,kind);
}

export async function runJob(id,handlers){
  const folder=dir(id), file=join(folder,'state.json');
  const s=await read(file), args=await read(join(folder,'request.json'));
  if(s.state!=='starting'||s.jobId!==id||!Object.hasOwn(handlers,s.kind))throw new Error('Invalid job');
  const publish=async patch=>{
    Object.assign(s,patch,{updated:new Date().toISOString(),worker:process.pid});
    await writeFile(file+'.new',JSON.stringify(s,null,2));
    await rename(file+'.new',file);
  };
  const stopping=()=>exists(join(folder,'stop'));
  const lock=join(root,s.kind+'-'+z.int().positive().parse(args.pid)+'.lock');
  let owns=false;
  try{
    await publish({});
    try{await writeFile(lock,id,{flag:'wx'});owns=true;}
    catch(e){
      if(e.code!=='EEXIST')throw e;
      throw new Error('同一窗口已有任务。先检查 '+await readFile(lock,'utf8')+'，若进程已退出，再手动清理 '+lock);
    }
    const result=await handlers[s.kind](args,{publish,stopping,folder,id});
    await publish({state:'done',...result});
  }catch(e){await publish({state:'failed',error:String(e.message).slice(0,1500)});}
  finally{if(owns && await readFile(lock,'utf8')===id)await unlink(lock);}
}
