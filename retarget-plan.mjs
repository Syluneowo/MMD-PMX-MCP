import {createHash} from 'node:crypto';

// Object key order is incidental, but the order of rules in arrays is part
// of the preview. Only sort JSON objects, including those nested in arrays.
function orderedKeys(key,value){
  if(value===null||typeof value!=='object'||Array.isArray(value))return value;
  return Object.fromEntries(Object.keys(value).sort().map(k=>[k,value[k]]));
}

export function retargetPlan(source,target,motion,options){
  // Include new computation options by default. Presentation and destination
  // settings may change when confirming a preview.
  const {sourcePath,targetSource,motionPath,apply=false,planId,preview,dryRun,
    outputPath,reportPath,csvPath,outputMotionPath,bakePath,
    offset,limit,section,filter,unmatchedOnly,includeRows,...settings}=options;
  if(typeof apply!=='boolean')throw new Error('apply 必须是布尔值。');
  // An editor export gets a different snapshot path on every call.
  const identity=targetSource?.mode==='editor'
    ?['editor',targetSource.pid,targetSource.revision]
    :[targetSource?.mode,targetSource?.path];
  const header=JSON.stringify([sourcePath,identity,motionPath,settings],orderedKeys);
  const hash=createHash('sha256').update('retarget-v1\0').update(header).update('\0');
  for(const raw of [source?.raw,target?.raw,motion?.raw]){
    if(!(raw instanceof Uint8Array)||!raw.byteLength)
      throw new Error('重定向预演需要源模型、目标模型和 VMD 动作的原始字节。');
    hash.update(raw.byteLength+':').update(raw);
  }
  const digest=hash.digest('hex');
  if(apply&&planId!==digest)
    throw new Error('重定向来源、模型、动作或参数已变化，请重新预演并使用对应的 planId。');
  return digest;
}
