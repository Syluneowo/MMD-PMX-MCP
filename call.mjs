// A small stdio MCP client for terminal diagnostics or a session whose tool list
// predates installation. Reads JSON arguments from a single parameter or stdin.
import {connect} from './test/client.mjs';
import {writeFile} from 'node:fs/promises';
const [name='bridge_status',raw,output]=process.argv.slice(2);
async function input() {
  if(raw!=='-') return raw||'{}';
  let msg='';process.stdin.setEncoding('utf8');
  for await(const chunk of process.stdin) msg+=chunk;
  return msg.replace(/^\uFEFF/,'');
}
const args=JSON.parse(await input());
const {client,call}=await connect();
try{
  if(name==='--list')console.log(JSON.stringify((await client.listTools()).tools,null,2));
  else {
    const data=await call(name,args);
    if(data.type==='image'){
      if(!output || !/\.jpg$/i.test(output))throw new Error('Pass a new .jpg output path after the JSON argument.');
      await writeFile(output,Buffer.from(data.data,'base64'),{flag:'wx'});
      console.log(output);
    }else console.log(JSON.stringify(data,null,2));
  }
}finally{await client.close()}
