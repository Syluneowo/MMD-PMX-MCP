import {z} from 'zod';
import {randomBytes,createHash} from 'node:crypto';
import {dirname,join} from 'node:path';
import {readFile,unlink} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {pmxCall,desktop,choose} from './ipc.mjs';
import {jobId,start,status,stop} from './jobs.mjs';

export function registerSync({tool,pid,checkPmx,revision}){
  tool('pmx_sync_start','将当前已保存过的 PMX 2.0 模型单向同步到新开的专用 MMD 预览窗口。每次更新重载模型，不保留动作。请勿在预览窗口编辑或保存工程。返回任务编号。',
    {pid,revision,intervalMs:z.int().min(750).max(60000).default(1800),minutes:z.int().min(1).max(480).default(60)},async a=>{
      const id=await choose('pmx',a.pid);
      if((await checkPmx(id)).version!=='1.1.1')throw new Error('请另开使用 1.1.1 插件的 PMXEditor。');
      const source=await pmxCall(id,{op:'summary'});
      if(!source.path||source.revision!==a.revision||source.pmxVersion!==2)throw new Error('需从有路径的 PMX 2.0 读取最新 revision。');
      return start('sync',{...a,pid:id,path:source.path});
    });
  tool('pmx_sync_status','查看同步任务、最近一次版本、预览文件和窗口 PID。',{jobId},a=>status(a.jobId,'sync'),true);
  tool('pmx_sync_stop','停止预览刷新。保留最后一次模型副本和窗口。若仍在刷新，等当前操作结束再停止。',{jobId},a=>stop(a.jobId,'sync'));
}
const digest=async file=>createHash('sha256').update(await readFile(file)).digest('hex');
export function checkScene(state,instance,tag){
  if(state.instance!==instance || state.slots.length!==(tag?2:1) || (tag && state.slots[1]!==tag) || state.accessories.length)
    throw new Error('专用预览窗口或场景已改变，同步终止。');
}
export async function sync(a,{publish,stopping}){
  const {invoke,validatePath}=await import('./tools.mjs');
  const get=()=>pmxCall(a.pid,{op:'summary'});
  const initial=await get();
  if(initial.path!==a.path||initial.revision!==a.revision)throw new Error('源模型已变化，请重新读版本。');
  const {pid,instance}=await invoke('mmd_open',{newInstance:true});
  const state=()=>desktop({pid,op:'state'});
  const until=Date.now()+a.minutes*60000;
  let last,updates=0,paused=false;
  await publish({state:'waiting',pmxPid:a.pid,mmdPid:pid,instance,updates,until:new Date(until).toISOString()});
  do{
    if(await stopping())break;
    const current=await state();
    checkScene(current,instance,last?.tag);
    if(current.playing || current.dialogs.length || !current.enabled){
      if(!paused)await publish({state:'paused'});
      paused=true;
    }else{
      const source=await get();
      if(source.path!==a.path || source.pmxVersion!==2)throw new Error('PMXEditor 已切换模型或格式。');
      if(source.revision!==last?.revision){
        const tag='MCP-'+randomBytes(5).toString('hex');
        const path=await validatePath(join(dirname(a.path),tag+'.pmx'),['.pmx'],true);
        await publish({state:'refreshing',pending:path});
        await pmxCall(a.pid,{op:'export',revision:source.revision,path,previewTag:tag});
        const hash=await digest(path);
        checkScene(await state(),instance,last?.tag);
        const loaded=await invoke('mmd_load',{pid,path,confirmModel:true});
        if(loaded.result!=='model_added'||loaded.state.instance!==instance||loaded.state.slots.at(-1)!==tag)
          throw new Error('MMD 未确认预览载入，未删除旧槽位。请检查窗口。');
        const result=last?await desktop({pid,op:'retire',instance,old:last.tag,next:tag}):loaded.state;
        checkScene(result,instance,tag);
        let retained;
        if(last){
          try{if(await digest(last.path)===last.hash)await unlink(last.path);else retained=last.path;}
          catch(e){if(e.code!=='ENOENT')retained=last.path;}
        }
        last={path,hash,tag,revision:source.revision};
        await publish({state:'watching',updates:++updates,path,tag,pending:null,syncedRevision:source.revision,retained});
      }else if(paused)await publish({state:'watching'});
      paused=false;
    }
    for(let ms=0;ms<a.intervalMs && !await stopping();ms+=250)await sleep(Math.min(250,a.intervalMs-ms));
  }while(Date.now()<until);
  return {state:'stopped',reason:Date.now()>=until?'timeout':'requested'};
}
