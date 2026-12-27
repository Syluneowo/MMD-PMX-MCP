import fs from 'node:fs/promises';

// A successful wx open only proves ownership at the time of creation.
// Don't follow a replacement symlink or delete a file with a different ID.
async function owns({path,id}){
  const current=await fs.lstat(path,{bigint:true});
  return id?.ino && current.isFile() && current.dev===id.dev && current.ino===id.ino;
}

async function rollback(created,cause){
  const failed=new Set();
  for(const file of created){
    try{await file.handle.close();}catch{failed.add(file.path);}
    try{
      if(await owns(file))await fs.unlink(file.path);
      else failed.add(file.path);
    }catch(e){if(e.code!=='ENOENT')failed.add(file.path);}
  }
  if(failed.size)throw new Error('输出回滚未完成，请检查被替换或无法清理的文件 '+[...failed].join('、')+
    '。'+(cause?.message??cause),{cause});
  throw cause;
}

// Reserve the entire set before writing the first byte. Track the handle
// before stat so it can still be closed if reading the file ID fails.
export async function writeOutputs(entries,signal){
  const created=[];
  try{
    for(const [path,content] of entries){
      signal?.throwIfAborted();
      const file={path,content,handle:await fs.open(path,'wx')};
      created.push(file);
      file.id=await file.handle.stat({bigint:true});
    }
    for(const {handle,content} of created)await handle.writeFile(content,{signal});
    for(const file of created){
      await file.handle.close();
      if(file.id.ino&&!await owns(file))throw new Error('输出文件已被替换 '+file.path);
    }
    signal?.throwIfAborted();
  }catch(e){await rollback(created,e);}
}
