// Validate the configured MCP server via the local Codex app-server RPC only.
// No inference request is sent. The temporary thread holds a tool connection.
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {writeFile,mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const root=fileURLToPath(new URL('../',import.meta.url));
const proc=spawn('codex.exe',['app-server','--listen','stdio://'],{cwd:root,stdio:['pipe','pipe','ignore'],windowsHide:true});
const outstanding=new Map();
let sequence=0;
function send(message){proc.stdin.write(JSON.stringify(message)+'\n');}
function rpc(method,params){
  return new Promise((resolve,reject)=>{
    const id=++sequence;
    const timer=setTimeout(()=>{outstanding.delete(id);reject(new Error('Timeout '+method));},44000);
    outstanding.set(id,msg=>{
      clearTimeout(timer);
      if(msg.error) reject(new Error(method+' '+msg.error.message.slice(0,450)));
      else resolve(msg.result);
    });
    send({id,method,params});
  });
}
const lines=createInterface({input:proc.stdout});
lines.on('line',line=>{
  let msg;
  try {msg=JSON.parse(line);} catch {return;}
  if (msg.method && msg.id!=null){send({id:msg.id,error:{code:-32601,message:'No interactive requests in this test'}});return;}
  if(outstanding.has(msg.id)) {outstanding.get(msg.id)(msg);outstanding.delete(msg.id);}
});
proc.on('exit',code=>{for(const fn of outstanding.values())fn({error:{message:'app-server ended '+code}});outstanding.clear();});
try{
  await rpc('initialize',{clientInfo:{name:'mmd_pmx_check',title:'MMD local MCP check',version:'1.0.0'},capabilities:{experimentalApi:true}});
  send({method:'initialized'});
  const {thread}=await rpc('thread/start',{cwd:root,ephemeral:true});
  const name='mmd_pmx';
  const inventory=await rpc('mcpServerStatus/list',{serverName:name,threadId:thread.id,detail:'toolsAndAuthOnly'});
  const bridge=inventory.data.find(s=>s.name===name);
  assert(bridge,'Missing server mmd_pmx');
  const names=Object.keys(bridge.tools);
  console.log('Discovered tools',names.length,names.join(' '));
  assert(names.includes('bridge_status'));
  async function call(tool,args={}){
    const r=await rpc('mcpServer/tool/call',{threadId:thread.id,server:name,tool,arguments:args});
    if(r.isError)throw new Error(tool+' failed '+JSON.stringify(r.content).slice(0,400));
    return JSON.parse(r.content[0].text);
  }
  const status=await call('bridge_status');
  const mmd=status.mmd.filter(p=>p.connected);
  const pmx=status.pmx.filter(p=>p.connected);
  const report={checkedAt:new Date().toISOString(),server:name,tools:names,connected:{mmd:mmd.length,pmx:pmx.length}};
  if(mmd.length===1){
    const data=await call('mmd_state',{pid:mmd[0].pid});
    report.mmd={slots:data.slots.length,frame:data.frame};
  }
  if(pmx.length===1){
    const data=await call('pmx_summary',{pid:pmx[0].pid});
    report.pmx={vertices:data.counts.vertices,triangles:data.counts.triangles};
  }
  console.log('Codex RPC OK',JSON.stringify(report));
  await mkdir(join(root,'local'),{recursive:true});
  await writeFile(join(root,'local','codex-check.json'),JSON.stringify(report,null,2));
}finally{
  proc.stdin.end();
  setTimeout(()=>{if(proc.exitCode===null)proc.kill()},2000).unref();
}
