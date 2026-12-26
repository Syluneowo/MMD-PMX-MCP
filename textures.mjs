import {win32 as path} from 'node:path';
import {constants,copyFile,lstat,mkdir,mkdtemp,realpath,rename,rm} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import {invalidPart,validatePath} from './paths.mjs';

const extensions=new Set(['.png','.bmp','.jpg','.jpeg','.tga','.dds','.sph','.spa']);
export const channels=['texture','sphere','toon'];

// Model strings are data. Never resolve a drive, UNC path or parent supplied by a material.
export function relativeTexture(value){
  const parts=value.split(/[\\/]/);
  if(parts[0]==='.')parts.shift();
  const name=parts.join('\\');
  if(!name || name.length>240 || parts.some(invalidPart))throw new Error('贴图必须使用模型目录内的相对路径。');
  if(!extensions.has(path.extname(name).toLowerCase()))throw new Error('不支持的贴图扩展名。');
  return name;
}

async function inspect(root,name){
  const source=path.join(root,name);
  if(source.length>248)throw new Error('贴图路径过长。');
  let current=root,info;
  for(const part of name.split('\\')){
    current=path.join(current,part);
    info=await lstat(current);
    if(info.isSymbolicLink())throw new Error('贴图路径包含链接或目录联接。');
  }
  if(!info.isFile() || !info.size)throw new Error('贴图为空或不是普通文件。');
  const resolved=await realpath(source);
  if(resolved.toLowerCase()!==source.toLowerCase())throw new Error('贴图路径指向其他位置。');
  return {source,bytes:info.size,mtime:info.mtimeMs,ino:info.ino};
}

// Only referenced files are considered. Do not enumerate sibling files or texture directories.
export async function scanTextures(model){
  const refs=new Map(),files=[];
  let root,reason;
  try{
    if(!model.path)throw new Error('请先保存模型，以确定贴图目录。');
    root=path.dirname(await validatePath(model.path,['.pmx','.pmd'],true));
  }catch(e){reason=e.message;}
  for(const material of model.materials){
    for(const slot of channels){
      const raw=material[slot];
      if(!raw)continue;
      let name=raw,error;
      try{name=relativeTexture(raw);}catch(e){error=e.message;}
      const key=(error?'invalid:':'')+name.toLowerCase();
      if(!refs.has(key))refs.set(key,{name,uses:[],error});
      refs.get(key).uses.push({material:material.index,slot});
    }
  }
  const stats={total:refs.size,ready:0,builtin:0,missing:0,blocked:0,bytes:0};
  const entries=[];
  for(const {name,uses,error} of refs.values()){
    const row={reference:name.slice(0,240),uses:uses.slice(0,16),useCount:uses.length};
    const shared=/^toon(0[1-9]|10)\.bmp$/i.test(name) && uses.every(u=>u.slot==='toon');
    if(error || !root){
      row.status='blocked';row.reason=error||reason;
    }else{
      try{
        const file=await inspect(root,name);
        row.status='ready';row.bytes=file.bytes;
        stats.bytes+=file.bytes;
        files.push({...file,name});
      }catch(e){
        if(e.code==='ENOENT')row.status=shared?'builtin':'missing';
        else {row.status='blocked';row.reason=e.code||e.message;}
      }
    }
    stats[row.status]++;
    entries.push(row);
  }
  return {root,reason,stats,files,entries};
}

const problem=row=>row.status==='missing'||row.status==='blocked';
export function texturePage(scan,{offset=0,limit=25,onlyProblems=false}={}){
  const rows=onlyProblems?scan.entries.filter(problem):scan.entries;
  return {...scan.stats,root:scan.root,reason:scan.reason,matched:rows.length,offset,
    items:rows.slice(offset,offset+limit),nextOffset:offset+limit<rows.length?offset+limit:null};
}

async function digest(file){
  const hash=createHash('sha256');
  for await(const chunk of createReadStream(file))hash.update(chunk);
  return hash.digest('hex');
}
async function checkSource(root,file){
  const current=await inspect(root,file.name);
  if(current.ino!==file.ino || current.mtime!==file.mtime || current.bytes!==file.bytes)
    throw new Error('打包时贴图已变动，请重新检查。');
}
async function copyTexture(root,folder,file){
  const target=path.join(folder,file.name);
  await mkdir(path.dirname(target),{recursive:true});
  await checkSource(root,file);
  const hash=await digest(file.source);
  await copyFile(file.source,target,constants.COPYFILE_EXCL);
  return hash;
}
async function requireAbsent(directory){
  try{await lstat(directory);}catch(e){if(e.code==='ENOENT')return;throw e;}
  throw new Error('目标目录已存在，请指定一个新目录。');
}

// Stage beside the destination on the same volume. The plugin checks the revision
// again after all copies, immediately before serializing the in-memory model.
export async function exportBundle(model,options,exportPmx){
  if(model.revision!==options.revision)throw new Error('模型已变化，请重新读取 revision。');
  if(!model.path)throw new Error('请先保存模型，以确定贴图目录。');
  if(options.mmdCompatible && model.pmxVersion!==2)throw new Error('MMD 兼容导出需要 PMX 2.0。');
  const directory=await validatePath(options.directory,null,true);
  await requireAbsent(directory);
  const scan=await scanTextures(model);
  if(!scan.root)throw new Error(scan.reason);
  const filename=path.parse(model.path).name+'.pmx';
  const output=path.join(directory,filename);
  const parent=path.dirname(directory);
  const longest=Math.max(directory.length,path.join(parent,'.mcp-XXXXXX').length);
  if([filename,...scan.files.map(f=>f.name)].some(name=>longest+1+name.length>248))
    throw new Error('打包后的文件路径过长，请选择较短的输出目录。');
  const ready=!scan.stats.blocked && !scan.stats.missing;
  const result={applied:false,ready,revision:model.revision,directory,path:output,mmdCompatible:options.mmdCompatible,
    textures:texturePage(scan,{onlyProblems:!ready})};
  if(!options.apply)return result;
  if(!ready)throw new Error('存在缺失或受限贴图，请先用 pmx_audit 检查并修复。');
  const stage=await mkdtemp(path.join(parent,'.mcp-'));
  try{
    const target=path.join(stage,filename);
    const hashes=new Map();
    for(const file of scan.files)hashes.set(file.name,await copyTexture(scan.root,stage,file));
    const saved=await exportPmx({pid:model.pid,revision:model.revision,path:target,mmdCompatible:options.mmdCompatible});
    const info=await lstat(target);
    if(!info.isFile() || !info.size || info.size!==saved.bytes || saved.revision!==model.revision)
      throw new Error('PMX 副本校验失败。');
    // The model revision does not cover external files. Recheck these separately.
    for(const file of scan.files){
      await checkSource(scan.root,file);
      const copy=await inspect(stage,file.name);
      if(await digest(copy.source)!==hashes.get(file.name))throw new Error('贴图副本校验失败。');
    }
    await requireAbsent(directory);
    await rename(stage,directory);
    return {...result,applied:true,bytes:saved.bytes,verifiedTextures:scan.files.length};
  }catch(e){
    if(path.dirname(stage)===parent && /^\.mcp-[a-zA-Z0-9]{6}$/.test(path.basename(stage))){
      try{await rm(stage,{recursive:true,force:true});}
      catch{throw new Error(e.message+' 临时目录未能清理：'+stage);}
    }
    throw e;
  }
}
