import {Vector3} from 'three';
import {frameRange,recording} from './deformation.mjs';
import {verticesFor,fixedVertices,surface} from './surfaces.mjs';
import {detectClipping} from './clipping.mjs';
import {bakeCloth} from './cloth-bake.mjs';
import {pinThreshold,vertexWeights} from './pin-weight.mjs';

const round=n=>Number(n.toFixed(6));
const edgeKey=(a,b)=>a<b?a*100000+b:b*100000+a;
const vec=()=>new Vector3();

function bonePins(model,ids,bones,threshold=.9){
  if(!Array.isArray(bones)||!bones.length)throw new Error('pinBones 需要至少一个 PMX 骨骼索引。');
  for(const id of bones)if(!Number.isInteger(id)||!model.bones[id])
    throw new Error('pinBones 中的 PMX 骨骼索引不存在 '+id);
  const selected=new Set(bones),sums=new Map();
  const qualifies=pinThreshold(threshold),pins=[];
  for(const id of ids){
    let weight;
    for(const [index,entry] of vertexWeights(model,id,sums)){
      if(!selected.has(index))continue;
      weight=weight?{sum:weight.sum+entry.sum,slots:weight.slots+entry.slots}:entry;
    }
    if(weight&&qualifies(weight))pins.push(id);
  }
  if(!pins.length)throw new Error('布料内没有达到 pinWeight 的顶点，请检查 pinBones 或降低权重阈值。');
  return pins;
}

// An XPBD spring on each triangle edge resists stretch and shear. Connect
// opposite corners of adjacent triangles with a softer bending constraint.
function topology(model,materials,ids,points){
  const lookup=new Map(ids.map((v,i)=>[v,i])),edges=new Map(),bends=new Map();
  const area=new Float64Array(ids.length),u=vec(),v=vec();
  function create(a,b){return {a,b,rest:points[a].distanceTo(points[b]),lambda:0};}
  function edge(a,b,opposite){
    const key=edgeKey(a,b),neighbor=edges.get(key);
    if(!neighbor)edges.set(key,{...create(a,b),opposite});
    else if(opposite!==neighbor.opposite){
      const k=edgeKey(opposite,neighbor.opposite);
      if(!bends.has(k))bends.set(k,create(opposite,neighbor.opposite));
    }
  }
  for(const id of materials){
    const mat=model.materials[id];
    for(let j=3*mat.first;j<3*(mat.first+mat.count);j+=3){
      const a=lookup.get(model.indices[j]),b=lookup.get(model.indices[j+1]),c=lookup.get(model.indices[j+2]);
      const weight=u.subVectors(points[b],points[a]).cross(v.subVectors(points[c],points[a])).length()/6;
      if(weight<1e-12)continue;
      area[a]+=weight;area[b]+=weight;area[c]+=weight;
      edge(a,b,c);edge(b,c,a);edge(c,a,b);
    }
  }
  if(!edges.size)throw new Error('布料没有有效三角面。');
  for(const key of edges.keys())bends.delete(key);
  return {area,edges:[...edges.values()],bends:[...bends.values()].filter(b=>b.rest>1e-8),neighbors:edges};
}

function project(points,inv,links,alpha,delta){
  for(const link of links){
    const {a,b,rest,lambda}=link,weight=inv[a]+inv[b];
    if(!weight)continue;
    const distance=delta.subVectors(points[a],points[b]).length();
    if(distance<1e-10)continue;
    const dl=(-(distance-rest)-alpha*lambda)/(weight+alpha);
    link.lambda+=dl;
    points[a].addScaledVector(delta,inv[a]*dl/distance);
    points[b].addScaledVector(delta,-inv[b]*dl/distance);
  }
}

// Particle separation is optional. Skip direct neighbors, whose rest
// distance is set by the mesh even when it is smaller than the thickness.
function separate(points,inv,neighbors,diameter,delta){
  let hits=0,tests=0;
  const grid=new Map();
  for(let i=0;i<points.length;i++){
    const p=points[i],x=Math.floor(p.x/diameter),y=Math.floor(p.y/diameter),z=Math.floor(p.z/diameter);
    for(let a=-1;a<=1;a++)for(let b=-1;b<=1;b++)for(let c=-1;c<=1;c++){
      const bucket=grid.get([x+a,y+b,z+c].join());
      if(!bucket)continue;
      for(const j of bucket){
        if(++tests>3000000)throw new Error('自碰撞候选点过多，请减小厚度。');
        const sum=inv[i]+inv[j];
        if(!sum||neighbors.has(edgeKey(i,j)))continue;
        const d=delta.subVectors(p,points[j]).length();
        if(d>=diameter)continue;
        if(d<1e-10)delta.set(0,0,1);else delta.divideScalar(d);
        p.addScaledVector(delta,inv[i]*(diameter-d)/sum);
        points[j].addScaledVector(delta,-inv[j]*(diameter-d)/sum);
        hits++;
      }
    }
    const key=[x,y,z].join();
    if(!grid.has(key))grid.set(key,[]);
    grid.get(key).push(i);
  }
  return hits;
}

export function simulateCloth(model,animation,motion,options){
  const {substeps,iterations,floorY,against=[],softBody}=options;
  const soft=model.softMeshes[softBody];
  if(softBody!==undefined&&!soft)throw new Error('PMX 2.1 软体索引越界。');
  if(soft?.shape)throw new Error('仅支持三角网格软体，不支持绳索。');
  const materials=soft?[soft.material]:options.materials;
  if(against.some(i=>materials.includes(i)))throw new Error('布料和碰撞材质不能重叠。');
  const ids=verticesFor(model,materials),count=ids.length;
  if(count>60000)throw new Error('布料最多支持 60000 个顶点，请缩小范围。');
  const range=frameRange(options,animation,Math.min(999999,options.start+90));
  const {simulationStart=range.start,warmupFrames=0}=options;
  if(!Number.isInteger(simulationStart)||simulationStart<0||simulationStart>range.start)
    throw new Error('simulationStart 必须是 0 到 start 之间的整数帧。');
  if(!Number.isInteger(warmupFrames)||warmupFrames<0||warmupFrames>300)
    throw new Error('warmupFrames 必须是 0 到 300 之间的整数帧。');
  const prerollFrames=range.start-simulationStart;
  if(warmupFrames+prerollFrames+range.frames>1800)
    throw new Error('静止预热、动作前段和输出区间合计最多 1800 帧，请减少预热、推迟 simulationStart 或缩短输出区间。');
  if(options.bakePath&&count*range.frames>2_000_000)throw new Error('烘焙超过 200 万个顶点帧，请缩小范围。');
  const warnings=[];
  const weighted=options.pinBones===undefined?[]:bonePins(model,ids,options.pinBones,options.pinWeight);
  const pins=[...(options.pins??soft?.pins??[]),...(soft?.anchors.map(a=>a.vertex)??[]),...weighted];
  if(soft?.anchors.length)warnings.push('软体锚点按蒙皮顶点固定，不参与刚体双向耦合。');
  if(!soft&&!options.pins&&!weighted.length){
    let top=-Infinity,bottom=Infinity;
    for(const v of ids){
      top=Math.max(top,model.positions[3*v+1]);bottom=Math.min(bottom,model.positions[3*v+1]);
    }
    for(const v of ids)if(model.positions[3*v+1]>=top-(top-bottom)*.04)pins.push(v);
    warnings.push('已自动固定静止姿态顶部 4% 高度范围内的顶点。');
  }
  const set=new Set(ids);
  if(pins.some(v=>!set.has(v)))throw new Error('固定点或锚点不在布料材质内。');
  const fixed=fixedVertices(model,materials,pins);
  const points=ids.map(i=>vec().fromArray(model.positions,3*i));
  const {edges,bends,area,neighbors}=topology(model,materials,ids,points);
  const mass=options.mass??soft?.mass??1,thickness=options.thickness??soft?.margin??.04;
  if(!(mass>0&&mass<=1e5&&thickness>0&&thickness<=10))throw new Error('请指定正值的布料 mass 和 thickness。');
  const total=area.reduce((a,b)=>a+b,0);
  const inv=area.map((a,i)=>fixed.has(ids[i])||!a?0:total/(a*mass));
  const pinCount=inv.filter(w=>!w).length;
  if(pinCount===count)throw new Error('布料没有自由顶点，请检查固定点和共享材质边界。');
  const step=1/(30*substeps),damping=options.damping??Math.min(1,Math.max(0,soft?.config[1]??.05));
  const drag=(1-damping)**(1/substeps);
  const stretch=options.stretchCompliance??(soft?Math.max(0,1-soft.stiffness[0])*.002:.00002);
  const bend=options.bendCompliance??(soft?Math.max(0,1-soft.stiffness[1])*.2:.12);
  const acc=vec().fromArray(options.gravity).add(vec().fromArray(options.wind));
  const velocity=ids.map(vec),previous=ids.map(vec),delta=vec(),base=vec();
  const collider=against.length?surface(model,against,options.side):null;
  const visible=[...materials,...against];
  const replay=recording(model,visible,range.frames,options.reportPath);
  const baked=[],rows=[],cache=new Map(),contacts=new Set();
  const resultPositions=new Float32Array(model.positions.length);
  let pose=animation?animation.pose(simulationStart):model.positions;
  for(let i=0;i<count;i++)points[i].fromArray(pose,3*ids[i]);
  function checkPositions(){
    for(const p of points)if(!Number.isFinite(p.x+p.y+p.z)||p.lengthSq()>1e16)
      throw new Error('解算发散，请增加子步或降低外力。');
  }
  function advance(frame){
    contacts.clear();
    let selfContacts=0;
    for(let sub=1;sub<=substeps;sub++){
      if(animation&&frame>simulationStart){
        pose=animation.pose(frame-1+sub/substeps);
        collider?.update(pose);
      }
      for(let i=0;i<count;i++){
        previous[i].copy(points[i]);
        if(!inv[i])points[i].fromArray(pose,3*ids[i]);
        else points[i].addScaledVector(velocity[i].multiplyScalar(drag).addScaledVector(acc,step),step);
      }
      for(const link of edges)link.lambda=0;
      for(const link of bends)link.lambda=0;
      const touching=new Set();
      for(let it=0;it<iterations;it++){
        project(points,inv,edges,stretch/(step*step),delta);
        project(points,inv,bends,bend/(step*step),delta);
        if(it===iterations-1&&options.selfCollision)selfContacts+=separate(points,inv,neighbors,2*thickness,delta);
        if(it!==iterations-1&&it!==Math.floor(iterations/2))continue;
        for(let i=0;i<count;i++)if(inv[i]){
          const p=points[i];
          if(collider){
            const hit=collider.closest(p,thickness*3+p.distanceTo(previous[i])+options.contactRange);
            if(hit&&hit.signed<thickness&&hit.distance<=Math.abs(hit.signed)+thickness){
              p.addScaledVector(hit.direction,thickness-hit.signed);
              touching.add(i);
            }
          }
          if(floorY!==undefined&&p.y<floorY+thickness){p.y=floorY+thickness;touching.add(i);}
        }
      }
      for(let i=0;i<count;i++)if(inv[i]){
        velocity[i].subVectors(points[i],previous[i]).divideScalar(step);
        if(touching.has(i)){
          contacts.add(i);velocity[i].multiplyScalar(1-options.friction);
        }
      }
    }
    checkPositions();
    return selfContacts;
  }
  // Hold the initial VMD pose for warm-up, including its pins and colliders.
  // Continue with the same positions and velocities through the motion prefix.
  checkPositions();
  if(warmupFrames&&animation)collider?.update(pose);
  for(let i=0;i<warmupFrames;i++)advance(simulationStart);
  contacts.clear();
  let contactFrames=0,peakStrain=0,peakTravel=0,firstContact=null,peakContacts=0,affectedFrames=0;
  for(let frame=simulationStart;frame<=range.end;frame++){
    const selfContacts=frame===simulationStart?0:advance(frame);
    if(frame<range.start)continue;
    let strain=0,travel=0;
    for(const e of edges)strain=Math.max(strain,Math.abs(points[e.a].distanceTo(points[e.b])/e.rest-1));
    resultPositions.set(pose);
    const offsets=options.bakePath?new Float32Array(count*3):null;
    for(let i=0;i<count;i++){
      const p=points[i],id=ids[i];
      p.toArray(resultPositions,3*id);
      delta.subVectors(p,base.fromArray(pose,3*id));
      const distance=delta.length();
      travel=Math.max(travel,distance);
      // No morph is needed for an unchanged point, even if its blended
      // skin transform is singular in this pose.
      if(offsets&&inv[i]&&distance>0){
        if(animation)animation.toBind(id,delta);
        delta.toArray(offsets,3*i);
      }
    }
    if(offsets)baked.push(offsets);
    const markers=[];
    if(options.reportPath)for(const i of contacts){
      if(markers.length>=3*200)break;
      markers.push(...points[i].toArray());
    }
    replay.add(resultPositions,markers);
    const crossing=collider?detectClipping({...model,positions:resultPositions},{
      materials,against,includeHidden:true,includeSelf:false,epsilon:1e-5,limit:0,cache
    }).result.crossing:null;
    if(crossing)affectedFrames++;
    if(contacts.size){contactFrames++;firstContact??=frame;}
    peakContacts=Math.max(peakContacts,contacts.size);
    peakTravel=Math.max(peakTravel,travel);peakStrain=Math.max(peakStrain,strain);
    rows.push({frame,contacts:contacts.size,selfContacts,crossing,maxStrain:round(strain),maxTravel:round(travel)});
  }
  if(affectedFrames)warnings.push('检测到剩余交叉，请缩小步长、调整厚度或先修复初始姿态。');
  if(options.bakePath&&model.softMeshes.some(s=>materials.includes(s.material)))
    warnings.push('烘焙保留原生软体，在支持软体的播放器中请避免重复解算。');
  if(options.bakePath&&model.layout.encoding==='utf8')
    warnings.push('副本保留 UTF-8 编码。若 MMD 无法读取，请先用 PMXEditor 另存为 UTF-16LE。');
  const bake=options.bakePath?bakeCloth(model,motion,ids,baked,range.start):{};
  return {...bake,visible,sequence:replay.sequence,result:{...range,materials,against,softBody,softName:soft?.name,
    simulationStart,warmupFrames,prerollFrames,
    particles:count,pinCount,bonePinCount:weighted.length,pinExamples:ids.filter((_,i)=>!inv[i]).slice(0,options.limit),
    stretchConstraints:edges.length,bendConstraints:bends.length,substeps,iterations,mass,thickness,damping,
    stretchCompliance:stretch,bendCompliance:bend,firstContact,contactFrames,peakContacts,
    peakStrain:round(peakStrain),peakTravel:round(peakTravel),affectedFrames:collider?affectedFrames:null,
    rows,warnings,motion:animation?.info,bakedMorphs:options.bakePath?baked.length:undefined}};
}
