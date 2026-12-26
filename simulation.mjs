import Ammo from 'ammojs-typed/wasm';
import {readFile} from 'node:fs/promises';
import {Vector3,Euler,Quaternion} from 'three';

const shapes=['sphere','box','capsule'];
const floor=-1,mesh=-2;
const quat=angles=>new Quaternion().setFromEuler(new Euler(...angles,'XYZ'));
const xyz=v=>[v.x(),v.y(),v.z()];
const xyzw=q=>[...xyz(q),q.w()];
const round=x=>Number(x.toFixed(6));

function addProbes(bodies,probes){
  return bodies.concat(probes.map((p,i)=>({...p,index:bodies.length+i,name:'Probe '+(i+1),
    shape:shapes.indexOf(p.shape),bone:-1,mode:1,mask:0xffff,linearDamping:0,angularDamping:0})));
}
function checkBody(b){
  const [x,y,z]=b.size;
  if(x<=0 || (b.shape===1&&(y<=0||z<=0)) || (b.shape===2&&y<0) ||
    b.mass<0 || b.restitution<0 || b.friction<0 || [b.linearDamping,b.angularDamping].some(d=>d<0||d>1))
    throw new Error('刚体尺寸、质量、摩擦、弹性或阻尼无效，索引 '+b.index);
}

// The parent worker owns one complete WASM instance. Never keep native
// pointers on the MCP thread, including after an exception or timeout.
export async function simulate(model,options){
  const {frames,substeps,gravity,floorY,colliderMaterials,probes,velocities,sampleEvery,limit}=options;
  const bodies=addProbes(model.bodies,probes);
  const moving=b=>b.mode!==0 && b.mass>0;
  const dynamic=bodies.filter(moving);
  if(!dynamic.length)throw new Error('没有可运动的刚体。可将 colliderMaterials 作为静态碰撞面，再用 probes 添加临时测试刚体。');
  if(bodies.length>512 || model.joints.length>2048 || frames*substeps*bodies.length>2_000_000)
    throw new Error('单次最多 512 个刚体、2048 个关节和 200 万个刚体子步，请减少帧数或子步。');
  bodies.forEach(checkBody);
  const tracked=options.trackBodies??dynamic.slice(0,3).map(b=>b.index);
  if(tracked.some(i=>!bodies[i]))throw new Error('轨迹刚体索引越界。');
  if(tracked.length*(1+Math.ceil(frames/sampleEvery))>512)throw new Error('轨迹样本超过 512 个，请增大 sampleEvery。');
  const initial=new Map(velocities.map(v=>[v.body,v]));
  for(const i of initial.keys())if(!model.bodies[i]||!moving(bodies[i]))throw new Error('初速度需要可运动的 PMX 刚体索引。');
  const surfaces=[];
  let triangleCount=0;
  for(const i of colliderMaterials??[]){
    const m=model.materials[i];
    if(!m || !m.count || (m.flags&0xc0))throw new Error('无效的静态碰撞材质 '+i);
    surfaces.push(m);
    triangleCount+=m.count;
  }
  if(triangleCount>200000)throw new Error('静态碰撞面超过 20 万，请缩小 colliderMaterials。');
  const warnings=[];
  if(model.softBodies)warnings.push('未模拟 PMX 2.1 软体。');
  if(bodies.some(b=>b.mode===2))warnings.push('模式 2 作为动态刚体计算，不执行骨骼位置回写。');
  if(bodies.some(b=>b.mode!==0&&!b.mass))warnings.push('零质量刚体保持固定。');

  const wasmBinary=await readFile(new URL(import.meta.resolve('ammojs-typed/ammo.wasm.wasm')));
  const A=await Ammo({wasmBinary});
  const vec=p=>new A.btVector3(...p);
  function transform(p,q){
    const t=new A.btTransform();t.setIdentity();
    t.setOrigin(vec(p));t.setRotation(new A.btQuaternion(...q.toArray()));
    return t;
  }
  const config=new A.btDefaultCollisionConfiguration();
  const dispatcher=new A.btCollisionDispatcher(config);
  const world=new A.btDiscreteDynamicsWorld(dispatcher,new A.btDbvtBroadphase(),new A.btSequentialImpulseConstraintSolver(),config);
  world.setGravity(vec(gravity));
  function rigid(shape,t,id,mass,group,mask,friction,restitution){
    const inertia=vec([0,0,0]);
    if(mass)shape.calculateLocalInertia(mass,inertia);
    const state=new A.btDefaultMotionState(t);
    const info=new A.btRigidBodyConstructionInfo(mass,state,shape,inertia);
    const obj=new A.btRigidBody(info);
    obj.setUserIndex(id);obj.setFriction(friction);obj.setRestitution(restitution);
    world.addRigidBody(obj,1<<group,mask);
    return obj;
  }
  const objects=bodies.map(b=>{
    const [x,y,z]=b.size;
    const shape=b.shape===0?new A.btSphereShape(x):b.shape===1?new A.btBoxShape(vec(b.size)):new A.btCapsuleShape(x,y);
    if(b.shape===1)shape.setMargin(Math.min(0.01,x/3,y/3,z/3));
    const t=transform(b.position,quat(b.rotation));
    const body=rigid(shape,t,b.index,moving(b)?b.mass:0,b.group,b.mask,b.friction,b.restitution);
    body.setDamping(b.linearDamping,b.angularDamping);
    if(moving(b)){
      const radius=b.shape===1?Math.min(x,y,z):x;
      body.setCcdMotionThreshold(radius/2);
      body.setCcdSweptSphereRadius(radius*0.8);
      const start=initial.get(b.index)??b;
      if(start.velocity)body.setLinearVelocity(vec(start.velocity));
      if(start.angularVelocity)body.setAngularVelocity(vec(start.angularVelocity));
    }
    return body;
  });

  const identity=()=>transform([0,0,0],new Quaternion());
  if(floorY!==undefined)rigid(new A.btStaticPlaneShape(vec([0,1,0]),floorY),identity(),floor,0,0,0xffff,0.6,1);
  if(surfaces.length){
    const triangles=new A.btTriangleMesh(true,true);
    const tri=[0,1,2].map(()=>vec([0,0,0]));
    const {positions,indices}=model;
    for(const mat of surfaces)for(let i=mat.first;i<mat.first+mat.count;i++){
      for(let k=0;k<3;k++){
        const p=3*indices[3*i+k];
        tri[k].setValue(positions[p],positions[p+1],positions[p+2]);
      }
      triangles.addTriangle(...tri,false);
    }
    const shape=new A.btBvhTriangleMeshShape(triangles,true,true);
    shape.setMargin(0.001);
    rigid(shape,identity(),mesh,0,0,0xffff,0.6,1);
  }
  // PMX joint anchors are in world space. Convert each anchor and basis
  // into both rigid bodies' local frames before setting the six limits.
  function frameFor(j,b){
    const inverse=quat(b.rotation).invert();
    const offset=new Vector3(...j.position).sub(new Vector3(...b.position)).applyQuaternion(inverse);
    return transform(offset.toArray(),inverse.multiply(quat(j.rotation)));
  }
  const ignoredJoints=[];
  let constraints=0;
  for(const j of model.joints){
    const a=bodies[j.a],b=bodies[j.b];
    if(!model.bodies[j.a]||!model.bodies[j.b]||j.a===j.b||j.kind>2||(!moving(a)&&!moving(b))){
      ignoredJoints.push(j.index);continue;
    }
    const ta=frameFor(j,a),tb=frameFor(j,b);
    let joint;
    if(j.kind===2){
      joint=new A.btPoint2PointConstraint(objects[j.a],objects[j.b],ta.getOrigin(),tb.getOrigin());
    }else{
      const Constraint=j.kind===0?A.btGeneric6DofSpringConstraint:A.btGeneric6DofConstraint;
      joint=new Constraint(objects[j.a],objects[j.b],ta,tb,true);
      joint.setLinearLowerLimit(vec(j.minMove));joint.setLinearUpperLimit(vec(j.maxMove));
      joint.setAngularLowerLimit(vec(j.minAngle));joint.setAngularUpperLimit(vec(j.maxAngle));
      if(j.kind===0){
        [...j.linearSpring,...j.angularSpring].forEach((k,i)=>{
          if(k!==0){joint.enableSpring(i,true);joint.setStiffness(i,k);}
        });
        joint.setEquilibriumPoint();
      }
    }
    world.addConstraint(joint,true);constraints++;
  }
  if(ignoredJoints.length)warnings.push('跳过无效、仅固定端或未支持的关节，详见 ignoredJoints。');

  const contacts=new Map(),samples=[],poses=options.reportPath?new Float32Array((frames+1)*7*bodies.length):null;
  const marks=options.reportPath?Array.from({length:frames+1},()=>[]):null;
  let firstContact=null,contactFrames=0,maxPenetration=0,peakImpulse=0,lastContact=-1;
  function collect(frame){
    for(let i=0;i<dispatcher.getNumManifolds();i++){
      const manifold=dispatcher.getManifoldByIndexInternal(i);
      const id0=manifold.getBody0().getUserIndex(),id1=manifold.getBody1().getUserIndex();
      const a=Math.min(id0,id1),b=Math.max(id0,id1),key=a*1024+b;
      for(let k=0;k<manifold.getNumContacts();k++){
        const p=manifold.getContactPoint(k);
        const distance=p.getDistance(),impulse=p.getAppliedImpulse();
        // CCD can resolve an imminent hit with a positive separation. Keep
        // these impulses but never count the separation as penetration.
        if(distance>0 && impulse<=0)continue;
        const depth=Math.max(0,-distance);
        if(!Number.isFinite(depth+impulse))throw new Error('接触计算发散，请检查物理参数。');
        firstContact??=frame;
        if(lastContact!==frame){contactFrames++;lastContact=frame;}
        let row=contacts.get(key);
        if(!row){
          row={a,b,firstFrame:frame,lastFrame:-1,contactFrames:0,maxPenetration:0,peakImpulse:0};
          contacts.set(key,row);
        }
        if(row.lastFrame!==frame){row.lastFrame=frame;row.contactFrames++;}
        if(!row.point || depth>row.maxPenetration){
          row.point=xyz(p.getPositionWorldOnB()).map(round);row.deepestFrame=frame;row.maxPenetration=depth;
        }
        row.peakImpulse=Math.max(row.peakImpulse,impulse);
        maxPenetration=Math.max(maxPenetration,depth);peakImpulse=Math.max(peakImpulse,impulse);
        if(marks && marks[frame].length<3*128)marks[frame].push(...xyz(p.getPositionWorldOnB()));
      }
    }
  }
  const dt=1/(30*substeps);
  for(let frame=0;frame<=frames;frame++){
    if(frame)for(let step=0;step<substeps;step++){
      world.stepSimulation(dt,0);collect(frame);
    }
    for(let i=0;i<objects.length;i++){
      const state=objects[i].getWorldTransform(),p=xyz(state.getOrigin()),q=xyzw(state.getRotation());
      if(!p.every(x=>Number.isFinite(x)&&Math.abs(x)<1e7)||!q.every(Number.isFinite))
        throw new Error('模拟发散，刚体 '+i+'，帧 '+frame);
      if(poses){
        const at=7*(frame*objects.length+i);
        poses.set(p,at);poses.set(q,at+3);
      }
    }
    if(frame%sampleEvery===0||frame===frames){
      samples.push({frame,bodies:tracked.map(index=>{
        const body=objects[index],t=body.getWorldTransform();
        return {index,position:xyz(t.getOrigin()).map(round),quaternion:xyzw(t.getRotation()).map(round),
          velocity:xyz(body.getLinearVelocity()).map(round)};
      })});
    }
  }
  const label=i=>i===floor?'floor':i===mesh?'mesh':bodies[i].name;
  const pairs=[...contacts.values()].sort((a,b)=>b.maxPenetration-a.maxPenetration||a.firstFrame-b.firstFrame);
  const result={engine:'Bullet / Ammo.js',frames,fps:30,substeps,gravity,floorY,triangleCount,
    modelBodies:model.bodies.length,probeCount:probes.length,dynamic:dynamic.length,constraints,
    ignoredJoints:ignoredJoints.slice(0,100),ignoredJointCount:ignoredJoints.length,warnings,
    firstContact,contactFrames,pairCount:pairs.length,maxPenetration:round(maxPenetration),peakImpulse:round(peakImpulse),
    contacts:pairs.slice(0,limit).map(p=>({...p,nameA:label(p.a),nameB:label(p.b),
      maxPenetration:round(p.maxPenetration),peakImpulse:round(p.peakImpulse)})),samples};
  return {result,poses,marks,bodies,visible:surfaces.map(m=>m.index)};
}
