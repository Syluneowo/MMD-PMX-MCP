import {createHash} from 'node:crypto';
import iconv from 'iconv-lite';

function checkName(name){
  if(typeof name!=='string'||!name.trim()||name.includes('\0'))throw new Error('VMD 轨道名称不能为空或包含空字符。');
  if(name.includes('\uFFFD'))throw new Error('VMD 名称含解码替换字符，无法无损识别。');
}
function encodedName(name,width){
  checkName(name);
  const bytes=iconv.encode(name,'cp932');
  if(bytes.length>width||iconv.decode(bytes,'cp932')!==name)
    throw new Error('名称无法在 '+width+' 个 CP932 字节内无损保存 '+name);
  const padded=Buffer.alloc(width);
  bytes.copy(padded);
  return padded;
}

function targets(model,type){
  const ids=new Map();
  const items=type==='morph'?model.morphs:model.bones;
  items.forEach((item,i)=>{
    if(type==='ik'&&!item.ik)return;
    ids.set(item.name,ids.has(item.name)?-1:i);
  });
  return ids;
}

// parseMotion has validated the record counts and lengths. Read names from
// the original bytes throughout so cycles and swaps are order-independent.
// Keep the original ordering, padding outside renamed fields and all curves.
function patchNames(motion,groups){
  const {raw,morphStart,morphEnd,morphCount}=motion;
  const vmd=Buffer.from(raw);
  function patch(group,at){
    const label=iconv.decode(raw.subarray(at,at+group.width),'cp932').split('\0')[0];
    const change=group.edits.get(label);
    if(!change)return;
    change.bytes.copy(vmd,at);
    change.remaining--;
  }
  const bone=groups.get('bone'),morph=groups.get('morph'),ik=groups.get('ik');
  if(bone)for(let i=0,n=raw.readUInt32LE(50);i<n;i++)patch(bone,54+111*i);
  if(morph)for(let i=0;i<morphCount;i++)patch(morph,morphStart+4+23*i);
  if(ik){
    // Camera, light and self-shadow blocks precede visibility/IK frames.
    let p=morphEnd;
    for(const width of [61,28,9])p+=4+width*raw.readUInt32LE(p);
    const frames=raw.readUInt32LE(p);p+=4;
    for(let i=0;i<frames;i++){
      p+=5; // frame and model visibility
      const n=raw.readUInt32LE(p);p+=4;
      for(let j=0;j<n;j++,p+=21)patch(ik,p);
    }
  }
  for(const {edits} of groups.values())for(const change of edits.values()){
    if(change.remaining)throw new Error('VMD 名称字段与关键帧数量不一致。');
  }
  return vmd;
}

export function remapMotion(model,motion,{mappings,apply=false,planId,source,motionPath}){
  if(!motion?.raw)throw new Error('改名需要原始 VMD 动作。');
  if(!Array.isArray(mappings)||!mappings.length)throw new Error('请提供 VMD 轨道名称映射。');
  if(typeof apply!=='boolean')throw new Error('apply 必须是布尔值。');
  const rules=mappings.map(({type,from,to})=>[type,from,to]);
  // Use the resolved file path or editor identity, never the temporary snapshot path.
  const inputs=[source?.mode,source?.path,source?.pid,source?.revision,motionPath];
  const digest=createHash('sha256').update('remap-v2\0').update(JSON.stringify([inputs,rules])).update('\0')
    .update(String(model.raw.length)+':').update(model.raw).update(motion.raw).digest('hex');
  if(apply&&planId!==digest)throw new Error('来源、模型、动作或映射已变化，请先预演并使用对应的 planId。');
  const groups=new Map(),changes=[];
  let renamedKeys=0;
  for(const [type,from,to] of rules){
    if(!['bone','morph','ik'].includes(type))throw new Error('VMD 轨道类型无效。');
    const width=type==='ik'?20:15;
    // Match the name decoded from the original record. Some valid CP932
    // private-use characters decode but cannot be encoded by iconv-lite.
    checkName(from);
    const bytes=encodedName(to,width);
    if(from===to)throw new Error('来源与目标同名，无需改名 '+from);
    if(!groups.has(type)){
      const tracks=type==='bone'?motion.bones:type==='morph'?motion.morphs:motion.switches;
      groups.set(type,{tracks,width,ids:targets(model,type),edits:new Map(),destinations:new Set()});
    }
    const {tracks,ids,edits,destinations}=groups.get(type);
    if(edits.has(from))throw new Error('重复映射同一来源轨道 '+from);
    if(destinations.has(to))throw new Error('不允许合并多条轨道到 '+to);
    if(!tracks.has(from))throw new Error('找不到指定类型的 VMD 来源轨道 '+from);
    const index=ids.get(to);
    if(index===undefined)throw new Error('找不到指定类型的 PMX 目标 '+to);
    if(index<0)throw new Error('PMX 目标重名，无法唯一匹配 '+to);
    const keys=tracks.get(from).length;
    edits.set(from,{bytes,remaining:keys});destinations.add(to);
    changes.push({type,from,to,index,keys});renamedKeys+=keys;
  }
  for(const {tracks,edits,destinations} of groups.values())for(const name of destinations){
    if(tracks.has(name)&&!edits.has(name))throw new Error('不允许覆盖未改名的已有 VMD 轨道 '+name);
  }
  const result={planId:digest,applied:apply,changes,renamedKeys};
  return apply?{result,vmd:patchNames(motion,groups)}:{result};
}
