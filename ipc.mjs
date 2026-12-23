import {spawn} from 'node:child_process';
import {createConnection} from 'node:net';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';

const program = fileURLToPath(new URL('./bin/Desktop.exe', import.meta.url));
function decode(line) {
  const result=JSON.parse(line.replace(/^\uFEFF/, ''));
  if (result.error) throw new Error(result.error);
  return result;
}

export function desktop(command) {
  return new Promise((resolve,reject)=>{
    const proc=spawn(program, [], {windowsHide:true, timeout:18000, stdio:['pipe','pipe','pipe']});
    let stdout='', stderr='';
    proc.stdout.setEncoding('utf8').on('data', chunk=>{stdout+=chunk;});
    proc.stderr.setEncoding('utf8').on('data', chunk=>{stderr+=chunk;});
    proc.on('error',reject);
    proc.stdin.on('error',reject);
    proc.on('close',code=>{
      if(code!==0) return reject(new Error('Desktop adapter exited '+code+': '+stderr.slice(0,500)));
      try {resolve(decode(stdout));} catch(e) {reject(e);}
    });
    proc.stdin.end(JSON.stringify(command)+'\n');
  });
}

export async function choose(app,pid) {
  const live=await desktop({op:'instances',app});
  const selected=live.filter(p=>!pid || p.pid===pid);
  if (selected.length!==1) throw new Error('Expected exactly one '+app+' instance. Check bridge_status, pass a pid or launch the app. Available: '+live.map(p=>p.pid).join(', '));
  return selected[0].pid;
}

async function exchange(pid, payload) {
  return new Promise((resolve,reject)=>{
    const sock=createConnection('\\\\.\\pipe\\Codex.PmxEditor.v1.'+pid);
    let response='', finished=false;
    const finish=(err,value)=>{
      if(finished) return;
      finished=true;
      sock.destroy();
      if(err) reject(err);
      else resolve(value);
    };
    sock.setEncoding('utf8');
    sock.setTimeout(payload.op==='ping'?1600:24000,()=>finish(new Error('PMXEditor timeout. Read the current state before retrying.')));
    sock.on('error',finish);
    sock.on('close',()=>finish(new Error('PMXEditor pipe closed without a response')));
    sock.on('connect',()=>sock.write(JSON.stringify(payload)+'\n'));
    sock.on('data',chunk=>{
      response+=chunk;
      if(response.length>4194304) return finish(new Error('Response too large'));
      const end=response.indexOf('\n');
      if(end<0)return;
      try{finish(null, decode(response.slice(0,end)));} catch(e) {finish(e);}
    });
  });
}

export async function pmxCall(pid,payload) {
  // Retry only a busy or not-yet-created endpoint, never an operation already sent.
  for(let i=0; ;i++){
    try {return await exchange(pid,payload);}
    catch(e) {
      if(i>=4 || !['ENOENT','EBUSY','ECONNREFUSED'].includes(e.code))throw e;
      await sleep(65*(i+1));
    }
  }
}
