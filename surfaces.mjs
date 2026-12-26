import {Vector3,Triangle} from 'three';
import {tree,refit} from './clipping.mjs';

export function verticesFor(model,materials){
  const ids=new Set();
  for(const id of materials){
    const m=model.materials[id];
    if(!m||m.flags&0xc0||!m.count)throw new Error('需要有效的三角面材质 '+id);
    for(let i=m.first*3;i<3*(m.first+m.count);i++)ids.add(model.indices[i]);
  }
  return [...ids];
}
export function fixedVertices(model,materials,pins=[]){
  const set=new Set(materials),fixed=new Set(pins);
  for(const m of model.materials)if(!set.has(m.index))
    for(let i=m.first*3;i<3*(m.first+m.count);i++)fixed.add(model.indices[i]);
  return fixed;
}
function lowerBound(box,p){
  const x=Math.max(0,box[0]-p.x,p.x-box[3]);
  const y=Math.max(0,box[1]-p.y,p.y-box[4]);
  const z=Math.max(0,box[2]-p.z,p.z-box[5]);
  return x*x+y*y+z*z;
}

// A refittable triangle tree shared by the repair and cloth solvers.
// Choose face orientation from authored PMX normals in the bind pose,
// then carry that orientation through the actual animated triangle.
export function surface(model,materials,side='auto'){
  verticesFor(model,materials);
  const {indices,skin}=model;
  const ids=[],sign=new Int8Array(indices.length/3),boxes=new Float32Array(indices.length*2);
  const tri=new Triangle(),normal=new Vector3(),v=new Vector3(),avg=new Vector3(),q=new Vector3();
  let root,points;
  function load(i){
    tri.a.fromArray(points,3*indices[3*i]);
    tri.b.fromArray(points,3*indices[3*i+1]);
    tri.c.fromArray(points,3*indices[3*i+2]);
  }
  points=model.positions;
  for(const mat of materials){
    const m=model.materials[mat];
    for(let i=m.first;i<m.first+m.count;i++){
      load(i);tri.getNormal(normal);
      if(!normal.lengthSq())continue;
      avg.set(0,0,0);
      for(let j=0;j<3;j++)avg.add(v.fromArray(skin.normals,3*indices[3*i+j]));
      sign[i]=side==='flip'?-1:side==='auto'&&normal.dot(avg)<0?-1:1;
      ids.push(i);
    }
  }
  if(!ids.length)throw new Error('碰撞面全部退化。');
  function update(positions){
    points=positions;
    for(const i of ids){
      const x=3*indices[3*i],y=3*indices[3*i+1],z=3*indices[3*i+2];
      for(let k=0;k<3;k++){
        boxes[6*i+k]=Math.min(points[x+k],points[y+k],points[z+k]);
        boxes[6*i+k+3]=Math.max(points[x+k],points[y+k],points[z+k]);
      }
    }
    if(root)refit(root,boxes);else root=tree(Uint32Array.from(ids),boxes);
  }
  update(points);
  const near=new Vector3(),direction=new Vector3(),hit={near,direction};
  let query,best,found;
  function search(node){
    if(node.left){
      let a=node.left,b=node.right,da=lowerBound(a.box,query),db=lowerBound(b.box,query);
      if(da>db){[a,b]=[b,a];[da,db]=[db,da];}
      if(da<=best)search(a);if(db<=best)search(b);
      return;
    }
    for(let j=node.start;j<node.end;j++){
      const i=node.ids[j];load(i);
      tri.closestPointToPoint(query,q);
      const d=q.distanceToSquared(query);
      if(d>best || !tri.getNormal(normal).lengthSq())continue;
      best=d;found=true;near.copy(q);direction.copy(normal).multiplyScalar(sign[i]);hit.face=i;
    }
  }
  function closest(p,radius){
    query=p;best=radius*radius;found=false;
    if(lowerBound(root.box,p)<=best)search(root);
    if(!found)return null;
    hit.distance=Math.sqrt(best);
    hit.signed=v.subVectors(p,near).dot(direction);
    return hit;
  }
  return {closest,update};
}
