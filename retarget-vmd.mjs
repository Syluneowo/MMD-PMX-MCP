import iconv from 'iconv-lite';
import {maxMotionBytes} from './motion.mjs';

const maxKeys=500000;
const linear=[20,20,20,20,20,20,20,20,107,107,107,107,107,107,107,107];
const curves=Buffer.from([0,1,2,3].flatMap(i=>linear.slice(i).concat(Array(i).fill(0))));

function encodeName(name,width){
  if(typeof name==='string'&&name.length<=width&&name.trim()&&!name.includes('\0')){
    const bytes=iconv.encode(name,'cp932');
    if(bytes.length<=width&&iconv.decode(bytes,'cp932')===name)return bytes;
  }
}
export function canWriteVmdName(name,width=15){
  return !!encodeName(name,width);
}
function nameBytes(name,width){
  const bytes=encodeName(name,width);
  if(!bytes)throw new Error('VMD 轨道名无法在 '+width+' 个 CP932 字节内无损保存。');
  return bytes;
}
function checkFrame(frame){
  if(!Number.isInteger(frame)||frame<0||frame>0xffffffff)throw new Error('VMD 帧号无效。');
}
function checkSize(size){
  if(size>maxMotionBytes)throw new Error('重定向后的 VMD 将超过 64 MiB，请减少输出关键帧。');
}

// parseMotion has already validated all source records. Keep the exact scene
// bytes and the visibility of every model key, including keys with no IK.
function sourceSections(motion){
  const rows=[],byFrame=new Map();
  const {raw=Buffer.alloc(0),morphEnd=0}=motion??{};
  if(raw.length&&(!Number.isInteger(morphEnd)||morphEnd<58||morphEnd>raw.length))
    throw new Error('VMD 源动作缺少有效的表情区块结束位置。');
  let p=morphEnd,padding=0;
  for(const width of [61,28,9]){
    if(p===raw.length)padding+=4;
    else p+=4+width*raw.readUInt32LE(p);
  }
  const scene=raw.subarray(morphEnd,p);
  if(p<raw.length){
    const count=raw.readUInt32LE(p);p+=4;
    for(let i=0;i<count;i++){
      const row={frame:raw.readUInt32LE(p),visible:raw[p+4],count:0};
      rows.push(row);
      // For repeated visibility records, put the new IK on the final one.
      byFrame.set(row.frame,row);
      p+=9+21*raw.readUInt32LE(p+5);
    }
  }
  return {rows,byFrame,scene,padding,tail:raw.subarray(p)};
}

function writeTracks(out,p,keys,bone){
  p=out.writeUInt32LE(keys.length,p);
  const names=new Set();
  let last;
  function scalar(value){
    if(!Number.isFinite(value)||Math.abs(value)>1e6)throw new Error('VMD 关键帧数值异常。');
    p=out.writeFloatLE(value,p);
  }
  for(const key of [...keys].sort((a,b)=>a.frame-b.frame)){
    const {frame,name}=key;
    checkFrame(frame);
    if(frame!==last){names.clear();last=frame;}
    if(names.has(name))throw new Error('VMD 同一轨道存在重复帧。');
    names.add(name);
    nameBytes(name,15).copy(out,p);p+=15;
    p=out.writeUInt32LE(frame,p);
    if(!bone){scalar(key.weight);continue;}
    const {position,quaternion}=key;
    if(position?.length!==3||quaternion?.length!==4||!quaternion.every(Number.isFinite))
      throw new Error('VMD 骨骼位置或旋转四元数无效。');
    for(const x of position)scalar(x);
    const length=Math.hypot(...quaternion);
    if(!Number.isFinite(length)||length<1e-5)throw new Error('VMD 旋转四元数无效。');
    for(const x of quaternion)scalar(x/length);
    curves.copy(out,p);p+=64;
  }
  return p;
}

// The low-level writer also produces source fixtures. Keep its explicit
// sparse IK records and the order of same-frame visibility records intact.
export function writeRetargetVmd(motion,tracks){
  return encodeRetargetVmd(motion,tracks).vmd;
}

// MMD reads model keys as snapshots of the controller panel. In particular,
// baking a switched source must not leave empty IK rows between populated
// ones. Retarget callers supply all target names, even always-on controllers.
export function encodeRetargetVmd(motion,{modelName,bones=[],morphs=[],switches=new Map(),visibilityMode='preserve'},ikNames){
  if(!Array.isArray(bones)||!Array.isArray(morphs)||!(switches instanceof Map))
    throw new Error('VMD 重定向轨道格式无效。');
  if(bones.length>maxKeys||morphs.length>maxKeys)throw new Error('VMD 骨骼或表情关键帧数量超限。');
  if(ikNames!==undefined&&!(ikNames instanceof Set))throw new Error('目标 IK 名单无效。');
  if(!['preserve','drop'].includes(visibilityMode))throw new Error('visibilityMode 需为 preserve 或 drop。');
  const {rows:original,byFrame,scene,padding,tail}=sourceSections(motion);
  // Only the last visibility state at a timestamp can be displayed. Writing
  // the full IK panel twice would duplicate every named switch at that time.
  const complete=!!ikNames?.size;
  const rows=ikNames?[...byFrame.values()]:original;
  // A source model frame often just toggles IK. On a fully FK rig these
  // would become zero-controller rows, which some MMD builds cannot load.
  let droppedVisibility=0;
  if(ikNames?.size===0||visibilityMode==='drop'){
    let first=Infinity;
    for(const row of byFrame.values())if(!row.visible){
      first=Math.min(first,row.frame);droppedVisibility++;
    }
    if(droppedVisibility&&visibilityMode==='preserve')
      throw new Error('目标没有 IK，无法安全写入第 '+first+' 帧起的模型隐藏记录。若确认舍弃显隐，请用 visibilityMode="drop" 重新预演。');
    // Regenerate all required switches from the retargeted tracks. A model
    // key does not have to carry over just because an IK switch occurred.
    rows.length=0;byFrame.clear();
  }
  let ikKeys=0;
  for(const [name,keys] of switches){
    if(ikNames&&!ikNames.has(name))throw new Error('IK 开关不在目标控制器名单中。');
    if(!Array.isArray(keys))throw new Error('VMD IK 轨道格式无效。');
    if(keys.length>maxKeys)throw new Error('VMD IK 关键帧数量超限。');
    ikKeys+=keys.length;
  }
  if(!bones.length&&!morphs.length&&!ikKeys)throw new Error('没有可写入 VMD 的模型动作轨道。');
  const base=58+111*bones.length+23*morphs.length+scene.length+padding+4+tail.length;
  checkSize(base+21*ikKeys+9*rows.length);

  // Count first, then write directly into a single output buffer. The per-frame
  // cursor avoids making a second object for every individual switch key.
  for(const keys of switches.values()){
    const seen=new Set();
    for(const {frame,enabled} of keys){
      checkFrame(frame);
      if(typeof enabled!=='boolean')throw new Error('VMD IK 开关值无效。');
      if(seen.has(frame))throw new Error('VMD 同一 IK 轨道存在重复帧。');
      seen.add(frame);
      let row=byFrame.get(frame);
      if(!row){
        if(rows.length>=maxKeys)throw new Error('VMD 显隐与 IK 关键帧数量超限。');
        row={frame,count:0};rows.push(row);byFrame.set(frame,row);
      }
      if(++row.count>16384)throw new Error('VMD 同一帧的 IK 开关数量超限。');
    }
  }
  if(complete&&rows.length&&ikNames.size>16384)throw new Error('VMD 同一帧的 IK 开关数量超限。');
  const count=complete?rows.length*ikNames.size:ikKeys;
  const size=base+9*rows.length+21*count;
  checkSize(size);
  // One state and cursor per controller, never rows × controllers objects.
  const panel=complete&&rows.length?[...ikNames].map(name=>({
    bytes:nameBytes(name,20),enabled:true,cursor:0,
    keys:[...(switches.get(name)??[])].sort((a,b)=>a.frame-b.frame)
  })):null;
  const out=Buffer.alloc(size);
  out.write('Vocaloid Motion Data 0002');
  (encodeName(modelName,20)??Buffer.from('Retarget')).copy(out,30);
  let p=writeTracks(out,50,bones,true);
  p=writeTracks(out,p,morphs,false);
  scene.copy(out,p);p+=scene.length+padding;
  p=out.writeUInt32LE(rows.length,p);
  let visible=1;
  for(const row of rows.sort((a,b)=>a.frame-b.frame)){
    visible=row.visible??visible;
    p=out.writeUInt32LE(row.frame,p);
    out[p++]=visible;
    p=out.writeUInt32LE(panel?.length??row.count,p);
    if(panel){
      for(const c of panel){
        if(c.keys[c.cursor]?.frame===row.frame)c.enabled=c.keys[c.cursor++].enabled;
        c.bytes.copy(out,p);out[p+20]=Number(c.enabled);p+=21;
      }
    }else{
      row.cursor=p;p+=21*row.count;
    }
  }
  if(!panel)for(const [name,keys] of switches){
    const bytes=nameBytes(name,20);
    for(const {frame,enabled} of keys){
      const row=byFrame.get(frame);
      bytes.copy(out,row.cursor);
      out[row.cursor+20]=Number(enabled);
      row.cursor+=21;
    }
  }
  tail.copy(out,p);
  return {vmd:out,ikTracks:panel?.length??switches.size,droppedVisibility};
}
