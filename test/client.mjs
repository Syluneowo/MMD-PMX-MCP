import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {fileURLToPath} from 'node:url';
export async function connect(){
  const client=new Client({name:'mmd-pmx-local-check',version:'1'});
  const transport=new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('../server.mjs',import.meta.url))],stderr:'inherit'});
  await client.connect(transport);
  async function call(name,args={}){
    const r=await client.callTool({name,arguments:args});
    if(r.isError)throw new Error(name+' '+r.content[0].text);
    if(r.content[0].type==='image')return r.content[0];
    return JSON.parse(r.content[0].text);
  }
  return {call,client};
}
