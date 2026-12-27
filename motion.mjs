import iconv from 'iconv-lite';
import {Quaternion,Vector3,Euler,Matrix3} from 'three';
import {compileChain,solveChain} from './ik-solver.mjs';

export const maxMotionBytes=64*1048576;

const V=(a=[0,0,0])=>new Vector3(...a);
const Q=()=>new Quaternion();
function fail(message){throw new Error('VMD '+message);}
const fixed=(data,p,n)=>iconv.decode(data.subarray(p,p+n),'cp932').split('\0')[0];
function add(map,name,key){
  if(!map.has(name))map.set(name,[]);
  map.get(name).push(key);
}

export function parseMotion(data,{allowSwitchesOnly=false}={}){
  if(data.length<58||fixed(data,0,30)!=='Vocaloid Motion Data 0002')fail('需要 0002 格式的模型动作。');
  const name=fixed(data,30,20),bones=new Map(),morphs=new Map(),switches=new Map();
  let p=50,first=Infinity,last=0,namedSwitch=false;
  function recordFrame(frame){
    first=Math.min(first,frame);last=Math.max(last,frame);
  }
  function take(n){
    if(n<0||p+n>data.length)fail('区块截断。');
    const at=p;p+=n;return at;
  }
  const uint=()=>data.readUInt32LE(take(4));
  function count(max=500000){
    const n=uint();if(n>max)fail('关键帧数量超限。');return n;
  }
  function value(){
    const x=data.readFloatLE(take(4));
    if(!Number.isFinite(x)||Math.abs(x)>1e6)fail('关键帧数值异常。');
    return x;
  }
  for(let n=count();n>0;n--){
    const label=fixed(data,take(15),15),frame=uint();
    const position=new Vector3(value(),value(),value());
    const rotation=new Quaternion(value(),value(),value(),value());
    if(rotation.lengthSq()<1e-12)fail('旋转四元数无效。');
    const at=take(64);
    add(bones,label,{frame,position,rotation:rotation.normalize(),curve:data.subarray(at,at+16)});
    recordFrame(frame);
  }
  const morphStart=p,morphCount=count();
  for(let n=morphCount;n>0;n--){
    const label=fixed(data,take(15),15),frame=uint();
    add(morphs,label,{frame,weight:value()});recordFrame(frame);
  }
  const morphEnd=p;
  for(const size of [61,28,9])if(p<data.length)take(size*count());
  if(p<data.length)for(let n=count();n>0;n--){
    const frame=uint();take(1);
    for(let m=count(16384);m>0;m--){
      const label=fixed(data,take(20),20);
      if(!namedSwitch&&label.trim())namedSwitch=true;
      add(switches,label,{frame,enabled:!!data[take(1)]});
    }
    recordFrame(frame);
  }
  if(!bones.size&&!morphs.size&&!(allowSwitchesOnly===true&&namedSwitch))
    fail('没有骨骼或表情轨道，请使用模型动作。');
  for(const map of [bones,morphs,switches])for(const keys of map.values()){
    keys.sort((a,b)=>a.frame-b.frame);
    for(let i=1;i<keys.length;i++)if(keys[i].frame===keys[i-1].frame)fail('同一轨道存在重复帧。');
  }
  return {name,bones,morphs,switches,first,last,raw:data,morphStart,morphEnd,morphCount};
}

// VMD stores each interval's four independent cubic curves on its destination key.
export function curveAt(curve,k,t){
  const x1=curve[k]/127,y1=curve[k+4]/127,x2=curve[k+8]/127,y2=curve[k+12]/127;
  if(t<=0||t>=1||(x1===y1&&x2===y2))return t;
  const f=(v,a,b)=>v*(3*(1-v)*((1-v)*a+v*b)+v*v);
  let lo=0,hi=1;
  for(let i=0;i<20;i++){
    const m=(lo+hi)/2;
    if(f(m,x1,x2)<t)lo=m;else hi=m;
  }
  return f((lo+hi)/2,y1,y2);
}
function interval(keys,frame){
  let l=0,h=keys.length-1;
  if(frame<=keys[l].frame)return [keys[l],keys[l],0];
  if(frame>=keys[h].frame)return [keys[h],keys[h],0];
  while(h-l>1){
    const m=(h+l)>>1;
    if(keys[m].frame<=frame)l=m;else h=m;
  }
  return [keys[l],keys[h],(frame-keys[l].frame)/(keys[h].frame-keys[l].frame)];
}
function match(names,tracks){
  const ids=new Map(),used=[],missing=[],duplicates=[];
  names.forEach(({name},i)=>ids.set(name,ids.has(name)?-1:i));
  for(const [name,keys] of tracks){
    const id=ids.get(name);
    if(id===undefined)missing.push(name);
    else if(id<0)duplicates.push(name);
    else used.push([id,keys]);
  }
  return {used,missing,duplicates};
}

// Opposite directions have no unique cross-product axis. Pick a stable
// perpendicular and use the permitted bend direction for a one-way hinge.
function oppositeAxis(u,rotation,link,fixed){
  const angles=link.min&&new Euler().setFromQuaternion(rotation,'XYZ').toArray();
  const axis=V();
  if(fixed&&V(fixed).cross(u).lengthSq()<1e-15)return axis;
  let best=0;
  for(let i=0;i<3;i++){
    const positive=angles?link.max[i]-angles[i]:1,negative=angles?angles[i]-link.min[i]:1;
    if(Math.max(positive,negative)<=0)continue;
    const d=u.getComponent(i),score=fixed?Math.abs(fixed[i]):1-d*d;
    if(score<=best)continue;
    best=score;
    if(fixed)axis.fromArray(fixed).multiplyScalar(Math.sign(fixed[i]));
    else axis.copy(u).multiplyScalar(-d).setComponent(i,1-d*d);
    if(negative>positive)axis.negate();
  }
  return axis;
}

// Evaluate hierarchy order once. Grant sources are dependencies too.
export function orderBones(bones){
  const children=bones.map(()=>[]),pending=bones.map(()=>0),order=[];
  bones.forEach((b,i)=>{
    for(const j of new Set([b.parent,b.grant?.source])){
      if(j===undefined||j===-1)continue;
      if(!bones[j])throw new Error('PMX 骨骼依赖越界 '+i);
      children[j].push(i);pending[i]++;
    }
    if(!pending[i])order.push(i);
  });
  for(let i=0;i<order.length;i++)for(const j of children[order[i]])if(!--pending[j])order.push(j);
  if(order.length!==bones.length)throw new Error('PMX 父骨或追加变形存在循环。');
  return order;
}

function morphOffsets(model,active,states,checkedVertices){
  const {raw,layout,morphs}=model;
  let budget=5000000;
  function apply(id,w,depth){
    const m=morphs[id];
    if(w===0)return;
    if(!m||!Number.isFinite(w)||depth>16||(budget-=1+m.length)<0)throw new Error('PMX 表情依赖或偏移数量异常。');
    if(![0,1,2].includes(m.kind))return;
    // Vertex offsets never affect a bone. On skeleton-only samples, validate
    // each active vertex morph once without allocating a deformed mesh.
    if(!active&&m.kind===1&&checkedVertices.has(id))return;
    let p=m.start;
    const f=()=>{const x=raw.readFloatLE(p);p+=4;if(!Number.isFinite(x))throw new Error('表情偏移无效。');return x;};
    for(let j=0;j<m.length;j++){
      if(m.kind===0){
        const child=raw.readIntLE(p,layout.morph);p+=layout.morph;apply(child,w*f(),depth+1);
      }else if(m.kind===1){
        const v=raw.readUIntLE(p,layout.vertex);p+=layout.vertex;
        if(3*v>=model.positions.length)throw new Error('表情顶点索引无效。');
        for(let k=0;k<3;k++){
          const value=f();
          if(active)active[3*v+k]+=w*value;
        }
      }else{
        const b=states[raw.readIntLE(p,layout.bone)];p+=layout.bone;
        if(!b)throw new Error('表情骨骼索引无效。');
        b.translation.addScaledVector(new Vector3(f(),f(),f()),w);
        b.rotation.multiply(Q().slerp(new Quaternion(f(),f(),f(),f()).normalize(),w));
      }
    }
    if(!active&&m.kind===1)checkedVertices.add(id);
  }
  return (id,w)=>apply(id,w,0);
}

export function animator(model,motion,{ik=true,ikLimits='auto',ikControllers}={}){
  if(!['auto','legacy','off'].includes(ikLimits))throw new Error('ikLimits 参数无效。');
  const {bones,morphs,skin}=model;
  const boneTracks=match(bones,motion.bones),morphTracks=match(morphs,motion.morphs);
  if(!boneTracks.used.length&&!morphTracks.used.length)fail('与模型没有匹配的骨骼或表情，请核对名称。');
  const order=orderBones(bones);
  const states=bones.map(b=>({pivot:V(b.position),translation:V(),rotation:Q(),local:Q(),world:Q(),offset:V(),point:V()}));
  const chains=ik?bones.map((b,id)=>({...b,id})).filter(b=>b.ik&&(!ikControllers||ikControllers.has(b.id)))
    .sort((a,b)=>a.layer-b.layer||a.id-b.id):[];
  if(ikLimits!=='legacy'){
    if(chains.reduce((n,c)=>n+c.ik.links.length,0)>32768)
      throw new Error('IK 链节总数过大，请检查模型或禁用 ik。');
    for(const chain of chains)chain.prepared=compileChain(bones,chain.ik,ikLimits);
  }
  const switchTracks=match(chains,ik?motion.switches:[]),duplicateSwitches=new Set(switchTracks.duplicates);
  const ignored=[...boneTracks.missing,...morphTracks.missing,...switchTracks.missing];
  const ambiguous=[...boneTracks.duplicates,...morphTracks.duplicates,...switchTracks.duplicates];
  const warnings=[];
  if(ignored.length||ambiguous.length)warnings.push('未匹配或重名的轨道已跳过。');
  if(bones.some(b=>b.bits&0x2000))warnings.push('未应用外部亲骨变换。');
  if(morphTracks.used.some(([i])=>![0,1,2].includes(morphs[i].kind)))warnings.push('仅应用顶点、骨骼和组合表情。');
  if(chains.length)warnings.push('使用限次 CCD 与关节约束近似 IK，未模拟 MMD 物理后变形。');
  const info={name:motion.name,lastKey:motion.last,boneTracks:boneTracks.used.length,morphTracks:morphTracks.used.length,
    ignoredCount:ignored.length,ignored:ignored.slice(0,24),ambiguous:ambiguous.slice(0,24),ikChains:chains.length,warnings};
  const temp=V(),extra=Q();
  function update(){
    for(const i of order){
      const s=states[i],b=bones[i],parent=states[b.parent],grant=states[b.grant?.source];
      s.point.copy(s.pivot).add(s.translation);s.local.copy(s.rotation);
      if(grant){
        if(b.bits&0x100)s.local.multiply(extra.identity().slerp(grant.local,b.grant.factor));
        if(b.bits&0x200)s.point.addScaledVector(grant.translation,b.grant.factor);
      }
      if(b.axis){
        const axis=temp.fromArray(b.axis).normalize(),q=s.local;
        axis.multiplyScalar(q.x*axis.x+q.y*axis.y+q.z*axis.z);
        q.set(axis.x,axis.y,axis.z,q.w).normalize();
      }
      s.world.copy(s.local);
      if(parent){
        s.world.premultiply(parent.world);
        s.point.applyQuaternion(parent.world).add(parent.offset);
      }
      s.offset.copy(s.point).sub(temp.copy(s.pivot).applyQuaternion(s.world));
    }
  }
  function solveIK(frame){
    let steps=0;
    for(const chain of chains){
      const {name,id,ik}=chain;
      const keys=duplicateSwitches.has(name)?undefined:motion.switches.get(name);
      if(keys&&keys[0].frame<=frame&&!interval(keys,frame)[0].enabled)continue;
      if(chain.prepared){
        steps=solveChain(chain,bones,states,update,oppositeAxis,steps);
        continue;
      }
      const goal=states[id].point.clone(),end=states[ik.target];
      if(!end)throw new Error('IK 目标索引无效。');
      for(let n=0;n<Math.min(ik.loops,32)&&goal.distanceToSquared(end.point)>1e-10;n++){
        let moved=false;
        for(const link of ik.links){
          if(++steps>8192)throw new Error('IK 链计算量过大，请检查模型或禁用 ik。');
          const s=states[link.id];if(!s)throw new Error('IK 链索引无效。');
          const inverse=s.world.clone().invert();
          const u=end.point.clone().sub(s.point).applyQuaternion(inverse).normalize();
          const v=goal.clone().sub(s.point).applyQuaternion(inverse).normalize();
          const dot=u.dot(v),angle=Math.min(Math.abs(ik.angle),Math.acos(Math.max(-1,Math.min(1,dot))));
          let axis=temp.crossVectors(u,v);
          if(dot<0&&axis.lengthSq()<1e-15)axis=oppositeAxis(u,s.rotation,link,bones[link.id].axis);
          if(angle<1e-7||axis.lengthSq()<1e-15)continue;
          s.rotation.multiply(Q().setFromAxisAngle(axis.normalize(),angle)).normalize();
          if(link.min){
            const angles=new Euler().setFromQuaternion(s.rotation,'XYZ');
            for(const [i,key] of ['x','y','z'].entries())angles[key]=Math.max(link.min[i],Math.min(link.max[i],angles[key]));
            s.rotation.setFromEuler(angles);
          }
          update();moved=true;
        }
        if(!moved)break;
      }
    }
  }
  const checkedVertices=new Set();
  let morphed;
  function evaluate(frame,active){
    for(const s of states){s.translation.set(0,0,0);s.rotation.identity();}
    for(const [i,keys] of boneTracks.used){
      const [a,b,t]=interval(keys,frame),s=states[i];
      for(let k=0;k<3;k++){
        const start=a.position.getComponent(k);
        s.translation.setComponent(k,start+(b.position.getComponent(k)-start)*curveAt(b.curve,k,t));
      }
      s.rotation.slerpQuaternions(a.rotation,b.rotation,curveAt(b.curve,3,t));
    }
    const apply=morphOffsets(model,active,states,checkedVertices);
    for(const [id,keys] of morphTracks.used){
      const [a,b,t]=interval(keys,frame);apply(id,a.weight+(b.weight-a.weight)*t);
    }
    update();solveIK(frame);
  }
  // The returned states are shared with pose() and updated in place on seek.
  function updateSkeleton(frame){
    evaluate(frame);
    for(const {point,world,offset} of states){
      if(!Number.isFinite(point.x+point.y+point.z+world.x+world.y+world.z+world.w+offset.x+offset.y+offset.z))
        throw new Error('骨骼变换结果异常。');
    }
    return states;
  }
  function pose(frame,base=model.positions){
    morphed??=new Float32Array(model.positions.length);
    morphed.set(base);
    evaluate(frame,morphed);
    return skinPoints(skin,states,morphed);
  }
  // The translation and morph terms cancel when moving a posed vertex by
  // a displacement. Invert only the linear part of its actual skinning map.
  function toBind(v,delta){
    const base=v*4;
    if(skin.kind[v]===3){
      const q=Q().slerpQuaternions(states[skin.links[base]].world,states[skin.links[base+1]].world,1-skin.weights[base]);
      return delta.applyQuaternion(q.invert());
    }
    if(skin.kind[v]===0)return delta.applyQuaternion(Q().copy(states[skin.links[base]].world).invert());
    const sumQ=new Quaternion(0,0,0,0),matrix=new Matrix3().set(0,0,0,0,0,0,0,0,0);
    let first,total=0;
    for(let k=0;k<4;k++){
      const w=skin.weights[base+k];if(!w)continue;
      const q=states[skin.links[base+k]].world;
      if(skin.kind[v]===4){
        first??=q;
        const f=first.dot(q)<0?-w:w;
        for(const key of ['x','y','z','w'])sumQ[key]+=f*q[key];
      }else{
        for(let j=0;j<3;j++){
          const x=V().setComponent(j,1).applyQuaternion(q);
          for(let i=0;i<3;i++)matrix.elements[j*3+i]+=w*x.getComponent(i);
        }
        total+=w;
      }
    }
    if(skin.kind[v]===4)return delta.applyQuaternion(sumQ.normalize().invert());
    if(Math.abs(matrix.determinant())<1e-7)throw new Error('蒙皮矩阵接近奇异，无法还原顶点 '+v);
    return delta.applyMatrix3(matrix.invert()).multiplyScalar(total);
  }
  return {pose,updateSkeleton,info,states,toBind};
}

// SDEF uses two corrected centres plus spherical rotation. QDEF blends
// rigid transforms as dual quaternions, keeping all real parts in one hemisphere.
function skinPoints(skin,states,base){
  const out=new Float32Array(base.length);
  const p=V(),a=V(),b=V(),result=V(),q=Q(),dual=Q(),d=Q(),inv=Q();
  for(let v=0;v<base.length/3;v++){
    p.fromArray(base,3*v);
    const id=4*v;
    if(skin.kind[v]===3){
      const left=states[skin.links[id]],right=states[skin.links[id+1]];
      if(!left||!right)throw new Error('SDEF 骨骼索引无效。');
      const w=skin.weights[id],t=1-w,[c,r0,r1]=skin.sdef.get(v);
      const center=result.fromArray(c);
      a.fromArray(r0).sub(b.fromArray(r1));
      b.copy(a).multiplyScalar(-w/2).add(center).applyQuaternion(right.world).add(right.offset);
      a.multiplyScalar(t/2).add(center).applyQuaternion(left.world).add(left.offset);
      p.sub(center).applyQuaternion(q.slerpQuaternions(left.world,right.world,t));
      result.copy(p).addScaledVector(a,w).addScaledVector(b,t);
    }else{
      const dq=skin.kind[v]===4;
      let sum=0,first;
      result.set(0,0,0);
      if(dq){q.set(0,0,0,0);dual.set(0,0,0,0);}
      for(let j=0;j<4;j++){
        const w=skin.weights[id+j];if(!w)continue;
        const s=states[skin.links[id+j]];
        if(!s||w<0)throw new Error('顶点权重或骨骼引用无效，索引 '+v);
        sum+=w;
        if(!dq)result.addScaledVector(a.copy(p).applyQuaternion(s.world).add(s.offset),w);
        else{
          first??=s.world;
          const factor=first.dot(s.world)<0?-w:w;
          d.set(s.offset.x,s.offset.y,s.offset.z,0).multiply(s.world);
          for(const k of ['x','y','z','w']){q[k]+=factor*s.world[k];dual[k]+=factor*d[k];}
        }
      }
      if(sum<1e-8)throw new Error('顶点没有有效蒙皮权重 '+v);
      if(dq){
        const len=q.length();if(len<1e-8)throw new Error('QDEF 旋转无效。');
        q.normalize();dual.multiply(inv.copy(q).conjugate());
        result.copy(p).applyQuaternion(q).addScaledVector(a.set(dual.x,dual.y,dual.z),1/len);
      }else result.divideScalar(sum);
    }
    if(!Number.isFinite(result.x+result.y+result.z))throw new Error('蒙皮结果异常。');
    result.toArray(out,3*v);
  }
  return out;
}
