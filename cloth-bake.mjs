import iconv from 'iconv-lite';
import {makeVmd} from './vmd.mjs';
import {parsePmx} from './pmx-reader.mjs';
import {parseMotion,maxMotionBytes} from './motion.mjs';

function int(x){
  const out=Buffer.alloc(4);out.writeInt32LE(x);return out;
}

// PMX applies vertex morphs before skinning. The solver has already mapped
// each frame's displacement back to that space using this frame's pose.
export function bakeCloth(model,motion,ids,frames,start){
  const {raw,morphs,layout}=model;
  const {morphStart,nodeStart,nodeEnd,nodeCount,encoding,vertex,morph}=layout;
  const end=morphs.length+frames.length;
  if(end>Math.min(100000,2**(8*morph-1)))throw new Error('表情索引宽度不足，请缩短烘焙帧范围或扩大 PMX 表情索引宽度。');
  const text=s=>{const bytes=Buffer.from(s,encoding);return Buffer.concat([int(bytes.length),bytes]);};
  const label=s=>Buffer.concat([text(s),text(s)]);
  const names=new Set([...morphs.map(m=>m.name),...(motion?.morphs.keys()??[])]);
  const blocks=[],keys=[],group=[label('Cloth bake'),Buffer.from([0]),int(frames.length)];
  for(let i=0;i<frames.length;i++){
    const frame=start+i,name='Cloth_'+frame;
    if(names.has(name))throw new Error('烘焙表情名称冲突 '+name);
    const offsets=frames[i],buf=Buffer.alloc(ids.length*(vertex+12));
    let p=0,count=0;
    for(let j=0;j<ids.length;j++){
      if(!offsets[3*j]&&!offsets[3*j+1]&&!offsets[3*j+2])continue;
      p=buf.writeUIntLE(ids[j],p,vertex);
      for(let k=0;k<3;k++){
        const v=offsets[3*j+k];
        if(!Number.isFinite(v))throw new Error('烘焙顶点偏移无效。');
        p=buf.writeFloatLE(v,p);
      }
      count++;
    }
    blocks.push(label(name),Buffer.from([4,1]),int(count),buf.subarray(0,p));
    const entry=Buffer.alloc(1+morph);entry[0]=1;entry.writeIntLE(morphs.length+i,1,morph);
    group.push(entry);
    if(frame)keys.push({name,frame:frame-1,weight:0});
    keys.push({name,frame,weight:1},{name,frame:frame+1,weight:0});
  }
  const output=Buffer.concat([raw.subarray(0,morphStart),int(end),raw.subarray(morphStart+4,nodeStart),
    ...blocks,int(nodeCount+1),raw.subarray(nodeStart+4,nodeEnd),...group,raw.subarray(nodeEnd)]);
  const encoded=iconv.encode(model.name,'cp932');
  const modelName=model.name&&!model.name.includes('\0')&&encoded.length<=20&&iconv.decode(encoded,'cp932')===model.name?
    model.name:'Cloth';
  let vmd=makeVmd({modelName,morphs:keys,bones:[],camera:[]});
  if(motion){
    // Preserve the source VMD header, bone curves, existing morph records,
    // camera, lights, shadows and IK switches exactly as supplied.
    const {raw,morphStart,morphEnd,morphCount}=motion;
    if(raw.length+23*keys.length>maxMotionBytes)
      throw new Error('烘焙后的 VMD 将超过 64 MiB，无法复查，请缩短动作或烘焙区间。');
    vmd=Buffer.concat([raw.subarray(0,morphStart),int(morphCount+keys.length),raw.subarray(morphStart+4,morphEnd),
      vmd.subarray(58,58+23*keys.length),raw.subarray(morphEnd)]);
  }
  parsePmx(output,{deform:true});parseMotion(vmd);
  return {output,vmd};
}
