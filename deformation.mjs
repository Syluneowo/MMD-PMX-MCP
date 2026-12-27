import {Vector3} from 'three';
import {detectClipping} from './clipping.mjs';
import {verticesFor,fixedVertices,surface} from './surfaces.mjs';

const round=n=>Number(n.toFixed(7));
export function frameRange(options,animation,defaultEnd=0){
  const start=options.start,end=options.end??animation?.info.lastKey??defaultEnd;
  if(end<start||end-start>=1800)throw new Error('请按起止帧选择 1–1800 帧，包含首尾。');
  return {start,end,frames:end-start+1};
}

// Geometry is computed at full precision. Quantize only the optional replay,
// using a per-frame range so a large translation never erases small details.
export function recording(model,visible,count,enabled,copies=1){
  if(!enabled)return {add(){}};
  const ids=verticesFor(model,visible);
  if(ids.length*count*copies>8_000_000)throw new Error('回放合计超过 800 万个顶点帧，请缩小范围或省略 reportPath。');
  const coords=new Uint16Array(3*ids.length*count),bounds=[],segments=[];
  let offset=0;
  function add(positions,lines=[]){
    const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
    for(const i of ids)for(let k=0;k<3;k++){
      const x=positions[3*i+k];
      if(!Number.isFinite(x))throw new Error('顶点位置异常。');
      min[k]=Math.min(min[k],x);max[k]=Math.max(max[k],x);
    }
    bounds.push([...min,...max]);
    for(const i of ids)for(let k=0;k<3;k++)
      coords[offset++]=Math.round((positions[3*i+k]-min[k])*65535/(max[k]-min[k]||1));
    const data=Float32Array.from(lines);
    segments.push(Buffer.from(data.buffer).toString('base64'));
  }
  return {add,sequence:{coords,bounds,segments}};
}

// All motion diagnostics use inclusive frame numbers. The same material
// order drives detection, vertex packing and the client-side replay.
function scan(model,animation,options,base,record,repairFrame){
  const range=frameRange(options,animation);
  const rows=[],counts=new Map(),cache=new Map();
  let firstContact=null,worstFrame=null,peak=0,total=0,affectedFrames=0,omittedSegments=0;
  let visible,replay,samples=[];
  const segmentLimit=Math.min(12000,Math.floor(400000/range.frames));
  const selected=repairFrame&&new Set(options.materials);
  for(let frame=range.start;frame<=range.end;frame++){
    const positions=animation?animation.pose(frame,base):base;
    const seeds=repairFrame&&new Set();
    const onHit=repairFrame&&((a,i,b,j)=>{
      const first=3*(selected.has(a)?i:j);
      for(let k=first;k<first+3;k++)seeds.add(model.indices[k]);
    });
    let framePairs;
    const {result,lines,visible:draw}=detectClipping({...model,positions},{...options,cache,
      reportPath:record,segmentLimit,onHit,onPairs:pairs=>{framePairs=pairs;}});
    if(seeds?.size)repairFrame(positions,seeds);
    if(!visible){
      visible=draw;
      replay=recording(model,visible,range.frames,record,options.passes?2:1);
    }
    replay.add(positions,lines);
    omittedSegments+=result.omittedSegments||0;
    const {crossing,coplanar,degenerate}=result;
    const sample=result.samples[0];
    rows.push({frame,crossing,coplanar,degenerate,...(sample?{materials:[sample.a.material,sample.b.material],
      faces:[sample.a.face,sample.b.face]}:{})});
    if(!crossing&&!coplanar)continue;
    affectedFrames++;firstContact??=frame;total+=crossing;
    if(worstFrame===null||crossing>peak){peak=crossing;worstFrame=frame;samples=result.samples;}
    for(const p of framePairs){
      const key=p.a+'/'+p.b;
      if(!counts.has(key))counts.set(key,{a:p.a,b:p.b,nameA:p.nameA,nameB:p.nameB,firstFrame:frame,frames:0,peak:0});
      const item=counts.get(key);item.frames++;item.peak=Math.max(item.peak,p.crossing);
    }
  }
  const pairs=[...counts.values()].sort((a,b)=>b.frames-a.frames||b.peak-a.peak).slice(0,options.limit);
  return {result:{...range,firstContact,affectedFrames,worstFrame,peak,total,rows,pairs,samples,omittedSegments,
    motion:animation?.info},visible,sequence:replay.sequence};
}
export function scanMotion(model,animation,options){
  return scan(model,animation,options,model.positions,options.reportPath);
}

function neighbors(model,materials){
  const result=new Map();
  for(const id of materials){
    const m=model.materials[id];
    for(let i=m.first*3;i<3*(m.first+m.count);i+=3)for(let k=0;k<3;k++){
      const v=model.indices[i+k];
      if(!result.has(v))result.set(v,new Set());
      result.get(v).add(model.indices[i+(k+1)%3]).add(model.indices[i+(k+2)%3]);
    }
  }
  return result;
}

// PMX stores Float32 coordinates. Rounding an already clamped target can
// exceed the displacement budget. In that case search along the same ray,
// testing the actual stored position and keeping the last safe fraction.
function storeBounded(base,offset,origin,target,maxDisplacement,tmp){
  target.toArray(base,offset);
  if(tmp.fromArray(base,offset).distanceTo(origin)<=maxDisplacement)return;
  let lo=0,hi=1;
  for(let step=0;step<24;step++){
    const t=(lo+hi)/2;
    tmp.lerpVectors(origin,target,t).toArray(base,offset);
    if(tmp.fromArray(base,offset).distanceTo(origin)<=maxDisplacement)lo=t;
    else hi=t;
  }
  tmp.lerpVectors(origin,target,lo).toArray(base,offset);
}

export function repairClipping(model,animation,options){
  const {materials,against,pins,margin,maxDisplacement,smoothing,passes}=options;
  if(!animation&&(options.start||options.end))throw new Error('逐帧修复需要 motionPath。');
  const ids=verticesFor(model,materials),set=new Set(ids);
  if(pins?.some(i=>!set.has(i)))throw new Error('固定点必须属于待修复材质。');
  const fixed=fixedVertices(model,materials,pins);
  const movable=ids.filter(i=>!fixed.has(i));
  if(!movable.length)throw new Error('没有可移动顶点。跨材质共享顶点和指定固定点均会保留。');
  const collider=surface(model,against,options.side),adj=neighbors(model,materials);
  const config={...options,includeSelf:false,includeHidden:true,includeCoplanar:false};
  const original=model.positions,base=original.slice(),p=new Vector3(),d=new Vector3(),tmp=new Vector3();
  const delta=new Float32Array(base.length);
  let touched=false;
  // Start on triangles that actually cut the obstacle. Grow only through
  // nearby vertices needing projection, leaving disconnected details alone.
  function accumulate(posed,seeds){
    collider.update(posed);
    for(const i of seeds){
      p.fromArray(posed,3*i);
      const hit=collider.closest(p,maxDisplacement+margin);
      if(!hit||hit.signed>=margin||hit.distance>Math.abs(hit.signed)+margin*2)continue;
      for(const j of adj.get(i))seeds.add(j);
      if(fixed.has(i))continue;
      d.copy(hit.direction).multiplyScalar(margin-hit.signed);
      if(animation)animation.toBind(i,d);
      // Retain the strongest required correction per vertex across poses.
      if(d.lengthSq()>tmp.fromArray(delta,3*i).lengthSq()){
        d.toArray(delta,3*i);touched=true;
      }
    }
  }
  const before=scan(model,animation,config,original,options.reportPath,accumulate);
  let best=original,score=before.result,trial=score,iterations=0;
  for(let pass=0;pass<passes&&trial.total;pass++){
    iterations++;
    if(!touched)break;
    for(const i of movable){
      d.fromArray(delta,3*i);
      if(smoothing){
        const ns=adj.get(i);
        tmp.set(0,0,0);
        for(const j of ns){tmp.x+=delta[3*j];tmp.y+=delta[3*j+1];tmp.z+=delta[3*j+2];}
        tmp.divideScalar(ns.size);
        // Spread a displacement into the next ring without weakening a
        // correction that is required to clear the collision surface.
        if(tmp.lengthSq()>d.lengthSq())d.lerp(tmp,smoothing);
      }
      if(!d.lengthSq())continue;
      p.fromArray(original,3*i);
      d.add(tmp.fromArray(base,3*i).sub(p)).clampLength(0,maxDisplacement).add(p);
      storeBounded(base,3*i,p,d,maxDisplacement,tmp);
    }
    touched=false;delta.fill(0);
    trial=scan(model,animation,config,base,false,pass+1<passes?accumulate:null).result;
    if(trial.total<score.total && trial.rows.every((r,i)=>{
      const initial=before.result.rows[i];
      return r.crossing<=initial.crossing&&r.degenerate<=initial.degenerate;
    })){
      best=base.slice();score=trial;
    }
  }
  const after=options.reportPath?scan(model,animation,config,best,true):{result:score};
  const changed=[];
  let peakMove=0;
  for(const i of movable){
    const length=p.fromArray(best,3*i).distanceTo(tmp.fromArray(original,3*i));
    if(length>0){changed.push(i);peakMove=Math.max(peakMove,length);}
  }
  const improved=changed.length>0&&score.total<before.result.total;
  const result={...after.result,before:{total:before.result.total,peak:before.result.peak,affectedFrames:before.result.affectedFrames,
    rows:before.result.rows},improved,fullyCleared:score.total===0,iterations,
    changedVertices:changed.length,examples:changed.slice(0,options.limit),peakMove:round(peakMove),
    protectedVertices:ids.length-movable.length};
  if(!improved&&score.total)result.warning='未找到逐帧不恶化的修复，请检查法线方向、固定点和最大位移。';
  let output;
  if(options.apply){
    if(!improved)throw new Error('未验证到改善，未写入 PMX。');
    // Preserve every other PMX field, including authored normals, bone
    // weights, morphs, display groups and extension data, byte for byte.
    output=Buffer.from(model.raw);
    for(const v of changed)for(let k=0;k<3;k++)output.writeFloatLE(best[3*v+k],model.skin.offsets[v]+4*k);
  }
  return {result,output,visible:before.visible,sequence:after.sequence,previous:before.sequence};
}
