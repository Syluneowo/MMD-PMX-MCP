// Structural preflight works even when the VMD has no matching tracks.
// Material selection stays with the caller.
import {verticesFor} from './surfaces.mjs';
import {pinThreshold,displayWeight,vertexWeights} from './pin-weight.mjs';

function triangleMesh(m){
  return !!m&&m.count>0&&!(m.flags&0xc0);
}

function materialRows({materials,positions,indices}){
  const rows=materials.map(m=>({index:m.index,name:m.name,triangles:m.count,
    triangleMesh:triangleMesh(m),alpha:m.alpha,vertices:0,sharedVertices:0,bounds:null}));
  // PMX material ranges are contiguous. A positive stamp is the sole owner
  // plus one. A negative stamp records the latest owner after a shared use.
  // Repeated corners, including a third or later owner, count once per owner.
  const seen=new Int16Array(positions.length/3);
  for(const m of materials){
    const row=rows[m.index],stamp=m.index+1;
    for(let i=3*m.first;i<3*(m.first+m.count);i++){
      const v=indices[i],prev=seen[v];
      if(Math.abs(prev)===stamp)continue;
      if(prev){
        if(prev>0)rows[prev-1].sharedVertices++;
        row.sharedVertices++;
      }
      seen[v]=prev?-stamp:stamp;
      row.vertices++;
      const bounds=row.bounds??={min:[Infinity,Infinity,Infinity],max:[-Infinity,-Infinity,-Infinity]};
      for(let k=0;k<3;k++){
        const x=positions[3*v+k];
        bounds.min[k]=Math.min(x,bounds.min[k]);bounds.max[k]=Math.max(x,bounds.max[k]);
      }
    }
  }
  return rows;
}

function weightRows(model,materials,pinWeight){
  if(!Array.isArray(materials)||!materials.length||!materials.every(Number.isInteger)||
      new Set(materials).size!==materials.length)
    throw new Error('weights 需要非空且索引不重复的 materials。');
  const qualifies=pinThreshold(pinWeight);
  const ids=verticesFor(model,materials),rows=[],sums=new Map();
  for(const v of ids){
    for(const [index,entry] of vertexWeights(model,v,sums)){
      const row=rows[index]??={index,name:model.bones[index].name,vertices:0,qualifyingVertices:0};
      row.vertices++;
      if(qualifies(entry))row.qualifyingVertices++;
      if(!row.max||entry.sum>row.max.sum||
          (entry.sum===row.max.sum&&entry.first!==undefined&&row.max.first===undefined))row.max=entry;
    }
  }
  const sorted=rows.filter(Boolean).sort((a,b)=>
    b.qualifyingVertices-a.qualifyingVertices||b.vertices-a.vertices||a.index-b.index);
  for(const row of sorted){
    row.maxWeight=displayWeight(row.max);
    delete row.max;
  }
  return {selectedVertices:ids.length,rows:sorted};
}

// Match animator.update(): grants read translation or local rotation, not
// the source's world transform. A world transform needs both point and rotation.
const translation=1,rotation=2,point=4,world=point|rotation;
function boneInfluences({bones,skin}){
  const channels=new Uint8Array(bones.length),ik=new Uint8Array(bones.length);
  const queue=[],controllers=new Map();
  function mark(i,needed){
    if(!bones[i])return;
    const added=needed&~channels[i];
    if(!added)return;
    channels[i]|=added;
    if(added&world)queue.push([i,added]);
  }
  for(let i=0;i<skin.weights.length;i++)if(skin.weights[i]>0)mark(skin.links[i],world);
  bones.forEach((b,index)=>{
    const chain=b.ik;
    if(!chain||chain.loops<=0||Math.abs(chain.angle)<1e-7||!bones[chain.target])return;
    for(const link of chain.links){
      if(!controllers.has(link.id))controllers.set(link.id,[]);
      controllers.get(link.id).push(index);
    }
  });
  for(let n=0;n<queue.length;n++){
    const [i,added]=queue[n],b=bones[i];
    if(added&point){
      channels[i]|=translation;
      mark(b.parent,world);
      if((b.bits&0x200)&&b.grant?.factor)mark(b.grant.source,translation);
    }
    if(!(added&rotation))continue;
    if((b.bits&0x100)&&b.grant?.factor)mark(b.grant.source,rotation);
    // CCD writes the link's rotation. Its inputs are the link's world
    // transform and the two endpoints' positions, not their rotations.
    for(const id of controllers.get(i)??[]){
      ik[id]=1;mark(i,point);mark(id,point);mark(bones[id].ik.target,point);
    }
  }
  return {channels,ik};
}

function morphInfluences({bones,morphs,raw,layout,positions},channels,warnings){
  // An invalid nonzero branch aborts the whole morph in animator.pose().
  // Cache groups by depth so a group too deep in one tree still works alone.
  const invalid=-1,nonGeometric=1,matched=2;
  const cache=[],visiting=new Uint8Array(morphs.length);
  const costs=new Uint32Array(morphs.length),maxCost=5_000_000;
  function fail(reason){
    warnings.add('表情'+reason+'，请核对模型。');
    return invalid;
  }
  function morph(i,depth=0){
    const m=morphs[i];
    if(!m)return fail('依赖索引越界');
    if(visiting[i])return fail('依赖存在循环');
    if(depth>16)return fail('依赖超过解算器的 16 层上限');
    const state=cache[m.kind===0?depth:0]??=new Int8Array(morphs.length);
    if(state[i])return state[i];
    visiting[i]=1;
    state[i]=offsets(i,m,depth);
    visiting[i]=0;
    return state[i];
  }
  function offsets(i,m,depth){
    let status=nonGeometric,p=m.start,cost=1+m.length;
    if(cost>maxCost)return fail('依赖或偏移数量超限');
    for(let k=0;k<m.length;k++){
      if(m.kind===0){
        const child=raw.readIntLE(p,layout.morph);p+=layout.morph;
        const weight=raw.readFloatLE(p);p+=4;
        if(!Number.isFinite(weight))return fail('依赖权重包含非有限值');
        if(!weight)continue;
        const result=morph(child,depth+1);
        if(result===invalid)return invalid;
        // The solver pays for every reference, including reused subtrees.
        if((cost+=costs[child])>maxCost)return fail('依赖或偏移数量超限');
        if(result===matched)status=matched;
      }else if(m.kind===1){
        const id=raw.readUIntLE(p,layout.vertex);p+=layout.vertex;
        if(3*id>=positions.length)return fail('顶点索引越界');
        for(let j=0;j<3;j++){
          const x=raw.readFloatLE(p);p+=4;
          if(!Number.isFinite(x))return fail('偏移包含非有限值');
          if(x)status=matched;
        }
      }else if(m.kind===2){
        const id=raw.readIntLE(p,layout.bone);p+=layout.bone;
        if(!bones[id])return fail('骨骼索引越界');
        for(let j=0;j<7;j++){
          const x=raw.readFloatLE(p);p+=4;
          if(!Number.isFinite(x))return fail('偏移包含非有限值');
          // Validate quaternion w too, but only xyz can indicate a rotation.
          if(x&&j<6&&(channels[id]&(j<3?translation:rotation)))status=matched;
        }
      }else break;
    }
    costs[i]=cost;
    return status;
  }
  return index=>morph(index)===matched;
}

function influences(model,warnings){
  const {channels,ik}=boneInfluences(model),morph=morphInfluences(model,channels,warnings);
  return (section,index)=>section==='morphs'?morph(index):Boolean((section==='ik'?ik:channels)[index]);
}

function byName(items,section){
  const ids=new Map();
  items.forEach((item,i)=>{
    if(section==='ik'&&!item.ik)return;
    const old=ids.get(item.name);
    if(old===undefined)ids.set(item.name,i);
    else if(typeof old==='number')ids.set(item.name,{count:2,indices:[old,i]});
    else{
      old.count++;
      if(old.indices.length<8)old.indices.push(i);
    }
  });
  return ids;
}

function details(section,index,item,geometry){
  const row={index,name:item.name,geometry};
  if(section==='bones')return {...row,parent:item.parent,position:item.position,layer:item.layer,ik:!!item.ik};
  if(section==='ik')return {...row,target:item.ik.target,links:item.ik.links.length,loops:item.ik.loops};
  return {...row,kind:item.kind,offsets:item.length};
}

export function inspectMotion(model,motion,{section='summary',offset=0,limit=50,filter='',unmatchedOnly=false,
  materials:selected,pinWeight=.9}={}){
  const {bones,morphs,softMeshes,materials}=model,sections=['bones','morphs','ik'];
  const warnings=new Set(),items=[],query=filter.toLowerCase();
  let total=0;
  function include(name){
    if(query&&!name.toLowerCase().includes(query))return false;
    return total++>=offset&&items.length<limit;
  }
  const counts={name:model.name,version:model.version,vertices:model.positions.length/3,triangles:model.indices.length/3,
    materials:materials.length,bones:bones.length,morphs:morphs.length,ik:bones.reduce((n,b)=>n+!!b.ik,0),
    softBodies:softMeshes.length,rigidBodies:model.bodies.length,joints:model.joints.length};
  const summary=motion?{name:motion.name,firstKey:motion.first??motion.last,lastKey:motion.last,geometryRange:null}:null;
  const result={section,model:counts,motion:summary};
  if(section==='summary'||section==='materials'){
    const rows=materialRows(model);
    if(section==='summary')result.materials=rows.slice(0,8);
    else for(const row of rows)if(include(row.name))items.push(row);
  }else if(section==='weights'){
    const {selectedVertices,rows}=weightRows(model,selected,pinWeight);
    Object.assign(result,{selectedVertices,materials:[...selected],pinWeight});
    for(const row of rows)if(include(row.name))items.push(row);
  }else if(section==='softBodies'){
    softMeshes.forEach((s,index)=>{
      if(!include(s.name))return;
      const m=materials[s.material];
      items.push({index,name:s.name,shape:s.shape,material:s.material,materialName:m?.name??null,
        triangleMesh:s.shape===0&&triangleMesh(m),pins:s.pins.length,anchors:s.anchors.length,
        mass:s.mass,margin:s.margin});
    });
  }
  const affects=(motion||sections.includes(section))?influences(model,warnings):null;
  for(const kind of sections){
    if(!motion&&kind!==section)continue;
    const source=kind==='morphs'?morphs:bones,ids=byName(source,kind);
    if(!motion){
      source.forEach((m,index)=>{
        if((kind==='ik'&&!m.ik)||!include(m.name))return;
        const row=details(kind,index,m,affects(kind,index));
        items.push({...row,status:'model',sameNameCount:ids.get(m.name).count??1});
      });
      continue;
    }
    const tracks=kind==='ik'?motion.switches:motion[kind];
    const stats={tracks:tracks.size,matched:0,unmatched:0,ambiguous:0,nonGeometric:0};
    summary[kind]=stats;
    for(const [name,keys] of tracks){
      const id=ids.get(name),firstKey=keys[0].frame,lastKey=keys.at(-1).frame;
      const status=id===undefined?'unmatched':typeof id!=='number'?'ambiguous':affects(kind,id)?'matched':'nonGeometric';
      stats[status]++;
      summary.firstKey=Math.min(summary.firstKey,firstKey);
      if(status==='matched'){
        const range=summary.geometryRange??={start:firstKey,end:lastKey};
        range.start=Math.min(firstKey,range.start);range.end=Math.max(lastKey,range.end);
      }
      if(kind!==section||(unmatchedOnly&&status==='matched')||!include(name))continue;
      const row=typeof id==='number'?details(kind,id,source[id],status==='matched'):
        {name,index:null,...(id?{sameNameCount:id.count,indices:id.indices}:{})};
      items.push({...row,status,keys:keys.length,firstKey,lastKey});
    }
    if(stats.unmatched)warnings.add('存在未匹配的轨道，请核对 PMX 与 VMD 的名称及大小写。');
    if(stats.ambiguous)warnings.add('同名目标无法唯一匹配，解算器会跳过对应轨道。');
    if(stats.nonGeometric)warnings.add('部分轨道虽能匹配名称，但未找到可驱动几何的依赖。');
  }
  if(summary){
    if(!summary.bones.matched&&!summary.morphs.matched){
      warnings.add('没有可驱动几何的骨骼或表情轨道，IK 开关不能单独作为模型动作。');
    }
    if(summary.lastKey>=1800)warnings.add('从第 0 帧到最后一帧超过 1800 帧，请指定较短的检测区间。');
  }
  if(section!=='summary')Object.assign(result,{offset,limit,total,items,nextOffset:offset+items.length<total?offset+items.length:null});
  // Only shorten names once matching, duplicate detection and paging are
  // complete. Long names should not inflate an MCP response.
  for(const row of section==='summary'?result.materials:items){
    for(const key of ['name','materialName'])if(row[key]?.length>120){
      row[key]=row[key].slice(0,120).replace(/[\uD800-\uDBFF]$/,'');
      row[key+'Truncated']=true;
    }
  }
  result.warnings=[...warnings];
  return {result};
}
