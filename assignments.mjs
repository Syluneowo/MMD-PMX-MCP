import {fileURLToPath} from 'node:url';
import {join,resolve,dirname} from 'node:path';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import iconv from 'iconv-lite';
import {desktop} from './ipc.mjs';

function section(lines,key){
  const start=lines.indexOf('['+key+']');
  if(start===-1 || lines.lastIndexOf(lines[start])!==start)throw new Error('未知或重复的 MMEffect 区段 '+key);
  let end=start+1;
  while(end<lines.length&&!lines[end].startsWith('['))end++;
  return {start:start+1,end};
}
function entries(lines,key){
  const {start,end}=section(lines,key);
  return lines.slice(start,end).map(s=>/^([^=]+?)\s*=\s*(.*?)\s*$/.exec(s)).filter(Boolean).map(m=>[m[1],m[2]]);
}
function locate(lines,file,pattern,path){
  const absolute=v=>resolve(dirname(file),v).toLowerCase();
  const list=entries(lines,'Object').filter(([k,v])=>pattern.test(k)&&absolute(v)===absolute(path));
  if(list.length!==1)throw new Error('无法唯一定位 MMEffect 对象 '+path);
  return list[0][0];
}
function targets(lines,file,spec){
  if(!entries(lines,'Info').some(([k,v])=>k==='Version'&&v==='3'))throw new Error('仅支持 MMEffect 版本 3 配置。');
  const model=locate(lines,file,/^Pmd\d+$/,spec.path);
  const ray=locate(lines,file,/^Acs\d+$/,spec.ray);
  const edits=[
    {key:'Effect',object:model,values:[[model,spec.main]]},
    {key:'Effect@MaterialMap',object:model,values:[[model,spec.base],...spec.materials.map((v,i)=>[model+'['+i+']',v])]}
  ];
  if(spec.sky){
    const sky=locate(lines,file,/^Pmd\d+$/,spec.sky);
    edits.push({key:'Effect@EnvLightMap',object:sky,values:[[sky,spec.lighting]]});
  }
  for(const e of edits.slice(1)){
    if(!entries(lines,e.key).some(([k,v])=>k==='Owner' && v===ray))throw new Error('当前光照或材质贴图不属于指定的 Ray 副本。');
  }
  return edits;
}
export function updateAssignments(text,file,spec,verify=false){
  const lines=text.split(/\r?\n/);
  for(const {key,object,values} of targets(lines,file,spec)){
    if(verify){
      const items=new Map(entries(lines,key));
      for(const [k,v] of values){
        const raw=items.get(k);
        if(!raw || resolve(dirname(file),raw).toLowerCase()!==v.toLowerCase() || items.get(k+'.show')==='false')
          throw new Error('MMEffect 未确认 '+key+' '+k);
      }
      continue;
    }
    const {start,end}=section(lines,key);
    // Replace just this model's assignments. Keep owner, other models and shadow passes.
    const own=new RegExp('^'+object+'(?:\\[\\d+\\])?(?:\\.show)?\\s*=');
    const others=lines.slice(start,end).filter(l=>!own.test(l)&&l.trim());
    const replacement=values.map(([k,v])=>{
      if(/[\r\n\0]/.test(v)||v.length>248)throw new Error('特效路径无效或过长。');
      return k+' = '+v;
    });
    lines.splice(start,end-start,...others,...replacement,'');
  }
  return lines.join('\r\n');
}
function decode(raw,enc){
  const text=iconv.decode(raw,enc);
  if(!iconv.encode(text,enc).equals(raw))throw new Error('无法无损读取 MME 配置。');
  return text;
}
export async function applyAssignments(pid,instance,codePage,spec){
  const id=randomUUID();
  const dir=fileURLToPath(new URL('./local/assignments/'+id+'/',import.meta.url));
  await mkdir(dir,{recursive:true});
  const before=join(dir,'before.emm'),applied=join(dir,'applied.emm'),after=join(dir,'after.emm');
  const command=(path,load=false)=>desktop({op:'assignments',pid,instance,path,load});
  const enc=codePage===65001?'utf8':'cp'+codePage;
  await command(before);
  const input=decode(await readFile(before),enc);
  const output=updateAssignments(input,before,spec);
  const bytes=iconv.encode(output,enc);
  if(decode(bytes,enc)!==output)throw new Error('请使用当前系统代码页能表示的路径。');
  await writeFile(applied,bytes,{flag:'wx'});
  await command(applied,true);
  await command(after);
  updateAssignments(decode(await readFile(after),enc),after,spec,true);
  return {before,applied,after,verified:spec.materials.length,environment:!!spec.sky};
}
