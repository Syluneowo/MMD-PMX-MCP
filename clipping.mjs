import {Vector3} from 'three';

const vector=()=>new Vector3();
const triangle=()=>[vector(),vector(),vector()];
const dotPlane=(p,normal,anchor)=>(p.x-anchor.x)*normal.x+(p.y-anchor.y)*normal.y+(p.z-anchor.z)*normal.z;
function distances(tri,normal,anchor,out){
  for(let i=0;i<3;i++)out[i]=dotPlane(tri[i],normal,anchor);
}
function straddles(d,eps){
  return Math.min(...d)<-eps && Math.max(...d)>eps;
}
// A strict plane crossing has two cut points, including the case where
// one endpoint is an original vertex. Tangent edges do not count.
function cut(tri,d,out){
  let n=0;
  for(let i=0;i<3;i++){
    const j=(i+1)%3;
    if(d[i]===0)out[n++].copy(tri[i]);
    else if(d[i]*d[j]<0)out[n++].lerpVectors(tri[i],tri[j],d[i]/(d[i]-d[j]));
  }
}

// Clip in the common plane. A polygon must have positive area, not just
// a shared edge. Retain its perimeter for the optional 3D inspection report.
function coplanarPolygon(a,b,normal,eps){
  let points=a.slice();
  for(let i=0;i<3 && points.length>=3;i++){
    const origin=b[i],end=b[(i+1)%3];
    const side=vector().subVectors(end,origin).cross(normal).normalize();
    if(dotPlane(b[(i+2)%3],side,origin)<0)side.negate();
    const next=[];
    for(let k=0;k<points.length;k++){
      const p=points[k],q=points[(k+1)%points.length];
      const x=dotPlane(p,side,origin),y=dotPlane(q,side,origin);
      if(x>=0)next.push(p);
      if(x*y<0)next.push(vector().lerpVectors(p,q,x/(x-y)));
    }
    points=next;
  }
  if(points.length<3)return;
  let area=0,perimeter=0;
  for(let i=0;i<points.length;i++){
    const p=points[i],q=points[(i+1)%points.length];
    perimeter+=p.distanceTo(q);
    area+=vector().subVectors(p,points[0]).cross(vector().subVectors(q,points[0])).length()/2;
  }
  if(area>eps*perimeter/2)return points;
}

function intersectionTest(eps,includeCoplanar){
  const ab=vector(),ac=vector(),na=vector(),nb=vector(),axis=vector();
  const da=[0,0,0],db=[0,0,0],sa=[vector(),vector()],sb=[vector(),vector()];
  function normal(tri,out){
    out.crossVectors(ab.subVectors(tri[1],tri[0]),ac.subVectors(tri[2],tri[0])).normalize();
  }
  return (a,b)=>{
    normal(a,na);
    distances(b,na,a[0],db);
    if(!straddles(db,eps)){
      if(!includeCoplanar || db.some(d=>Math.abs(d)>eps))return;
      normal(b,nb);
      distances(a,nb,b[0],da);
      if(da.some(d=>Math.abs(d)>eps))return;
      const points=coplanarPolygon(a,b,na,eps);
      if(points)return {type:'coplanar',points};
      return;
    }
    normal(b,nb);
    distances(a,nb,b[0],da);
    if(!straddles(da,eps))return;
    cut(a,da,sa);cut(b,db,sb);
    axis.subVectors(sa[1],sa[0]).normalize();
    const u=dotPlane(sb[0],axis,sa[0]),v=dotPlane(sb[1],axis,sa[0]);
    const start=Math.max(0,Math.min(u,v)),end=Math.min(sa[0].distanceTo(sa[1]),Math.max(u,v));
    if(end-start>eps)return {type:'crossing',points:[sa[0].clone().addScaledVector(axis,start),sa[0].clone().addScaledVector(axis,end)]};
  };
}

function overlap(a,i,b,j,eps){
  for(let k=0;k<3;k++)if(a[i+k]>b[j+k+3]+eps || b[j+k]>a[i+k+3]+eps)return false;
  return true;
}
export function tree(ids,boxes){
  function node(start,end){
    const box=[Infinity,Infinity,Infinity,-Infinity,-Infinity,-Infinity];
    for(let i=start;i<end;i++){
      const p=6*ids[i];
      for(let k=0;k<3;k++){
        box[k]=Math.min(box[k],boxes[p+k]);box[k+3]=Math.max(box[k+3],boxes[p+k+3]);
      }
    }
    const result={ids,start,end,box};
    if(end-start>8){
      const widths=box.slice(3).map((v,i)=>v-box[i]);
      const axis=widths.indexOf(Math.max(...widths));
      const center=i=>boxes[6*i+axis]+boxes[6*i+axis+3];
      ids.subarray(start,end).sort((i,j)=>center(i)-center(j));
      const mid=(start+end)>>>1;
      result.left=node(start,mid);result.right=node(mid,end);
    }
    return result;
  }
  return node(0,ids.length);
}

export function refit(node,boxes){
  const {box,left,right,ids,start,end}=node;
  if(left){
    refit(left,boxes);refit(right,boxes);
    for(let j=0;j<3;j++){
      box[j]=Math.min(left.box[j],right.box[j]);
      box[j+3]=Math.max(left.box[j+3],right.box[j+3]);
    }
  }else{
    for(let k=0;k<3;k++){
      let lo=Infinity,hi=-Infinity;
      for(let i=start;i<end;i++){
        const p=6*ids[i]+k;
        lo=Math.min(lo,boxes[p]);hi=Math.max(hi,boxes[p+3]);
      }
      box[k]=lo;box[k+3]=hi;
    }
  }
}

export function detectClipping(model,options){
  const {indices,positions,materials}=model;
  const {epsilon,includeSelf,includeHidden,includeCoplanar,limit}=options;
  const selected=options.materials&&new Set(options.materials);
  const against=options.against&&new Set(options.against);
  for(const set of [selected,against])if(set)for(const i of set){
    if(!materials[i])throw new Error('材质索引越界 '+i);
  }
  const eligible=(i,j)=>(!selected||selected.has(i))&&(!against||against.has(j));
  const boxes=new Float32Array(2*indices.length);
  const a=triangle(),b=triangle(),edge=vector(),other=vector(),cross=vector();
  const intersect=intersectionTest(epsilon,includeCoplanar);
  const load=(tri,id)=>{
    for(let i=0;i<3;i++)tri[i].fromArray(positions,3*indices[3*id+i]);
  };
  const roots=[],skipped=[],pairs=[],samples=[],lines=[],ranges={};
  let triangles=0,degenerate=0;
  for(const mat of materials){
    const {index,first,count}=mat;
    if(selected&&!selected.has(index)&&against&&!against.has(index))continue;
    if(!count || (!includeHidden&&mat.alpha<=0) || (mat.flags&0xc0)){
      skipped.push(index);continue;
    }
    const ids=new Uint32Array(count);
    let n=0;
    for(let id=first;id<first+count;id++){
      load(a,id);
      edge.subVectors(a[1],a[0]);other.subVectors(a[2],a[0]);
      const longest=Math.max(edge.lengthSq(),other.lengthSq(),a[1].distanceToSquared(a[2]));
      if(cross.crossVectors(edge,other).lengthSq()<=epsilon*epsilon*longest){degenerate++;continue;}
      ids[n++]=id;
      const p=6*id;
      for(let k=0;k<3;k++){
        const x=a[0].getComponent(k),y=a[1].getComponent(k),z=a[2].getComponent(k);
        boxes[p+k]=Math.min(x,y,z);boxes[p+k+3]=Math.max(x,y,z);
      }
    }
    triangles+=n;
    if(n){
      // Only reuse topology when every face is still active. Shape changes
      // refit the boxes; a newly degenerate face rebuilds the affected tree.
      let root=n===count&&options.cache?.get(index);
      if(root)refit(root,boxes);
      else{
        root=tree(ids.subarray(0,n),boxes);
        if(n===count)options.cache?.set(index,root);
      }
      roots.push({index,root});
    }else if(options.cache){
      // A morph can collapse a whole material for just one frame. Keep
      // the replay's vertex layout stable until its triangles reappear.
      roots.push({index,root:null});
    }
  }
  let crossing=0,coplanar=0,candidates=0,boxTests=0,checkedPairs=0,omittedSegments=0;
  const faceInfo=(material,face)=>({material,face,vertices:Array.from(indices.subarray(3*face,3*face+3))});
  function test(i,j,pair){
    if(++boxTests>60_000_000)throw new Error('候选面过多，请用 materials 和 against 限定范围。');
    if(!overlap(boxes,6*i,boxes,6*j,epsilon))return;
    if(++candidates>5_000_000)throw new Error('重叠区域过密，请缩小材质范围。');
    load(a,i);load(b,j);
    const hit=intersect(a,b);
    if(!hit)return;
    const {type,points}=hit;
    options.onHit?.(pair.a,i,pair.b,j,hit);
    if(type==='crossing')crossing++;else coplanar++;
    pair[type]++;
    if(samples.length<limit)samples.push({type,a:faceInfo(pair.a,i),b:faceInfo(pair.b,j),points:points.map(p=>p.toArray())});
    if(options.reportPath){
      for(let k=0;k<(points.length===2?1:points.length);k++){
        if(lines.length>=6*(options.segmentLimit??60000)){omittedSegments++;continue;}
        lines.push(...points[k].toArray(),...points[(k+1)%points.length].toArray());
      }
    }
  }
  // Visit an unordered pair of leaves once, including when comparing a tree with itself.
  function visit(x,y,pair){
    if(!overlap(x.box,0,y.box,0,epsilon))return;
    if(x===y && x.left){
      visit(x.left,x.left,pair);visit(x.left,x.right,pair);visit(x.right,x.right,pair);
    }else if(x.left && (!y.left || x.end-x.start>=y.end-y.start)){
      visit(x.left,y,pair);visit(x.right,y,pair);
    }else if(y.left){
      visit(x,y.left,pair);visit(x,y.right,pair);
    }else{
      for(let i=x.start;i<x.end;i++)for(let j=x===y?i+1:y.start;j<y.end;j++)test(x.ids[i],y.ids[j],pair);
    }
  }
  for(let i=0;i<roots.length;i++)for(let j=includeSelf?i:i+1;j<roots.length;j++){
    const x=roots[i],y=roots[j];
    if(!eligible(x.index,y.index)&&!eligible(y.index,x.index))continue;
    checkedPairs++;
    if(!x.root||!y.root)continue;
    const pair={a:x.index,b:y.index,crossing:0,coplanar:0};
    const start=lines.length/3;
    visit(x.root,y.root,pair);
    if(pair.crossing+pair.coplanar){
      if(options.reportPath)ranges[pair.a+'/'+pair.b]=[start,lines.length/3-start];
      if(pairs.length>=50000)throw new Error('相交材质对过多，请缩小材质范围。');
      pairs.push({...pair,nameA:materials[pair.a].name,nameB:materials[pair.b].name});
    }
  }
  if(!checkedPairs)throw new Error('没有可比较的三角面材质对，请检查范围、隐藏材质和 includeSelf。');
  pairs.sort((x,y)=>y.crossing-x.crossing||y.coplanar-x.coplanar);
  // A pair outside the static top 100 can recur throughout a motion.
  options.onPairs?.(pairs);
  const result={triangles,degenerate,skippedMaterials:skipped,checkedPairs,candidates,crossing,coplanar,
    includeCoplanar,epsilon,affectedPairs:pairs.length,pairs:pairs.slice(0,100),samples};
  if(options.reportPath)result.omittedSegments=omittedSegments;
  return {result,lines,ranges,visible:roots.map(x=>x.index)};
}
