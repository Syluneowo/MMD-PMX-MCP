import {boneRole,boneSide,isAuxiliaryBone} from './bone-names.mjs';

// Compare local PMX bind segments. Never search the model for the nearest
// point. A dense fan (hair, fabric, etc.) is left for explicit mapping.
const maxFan=16;
const angleTolerance=1-Math.cos(15*Math.PI/180),lengthTolerance=Math.log(1.25);

function hierarchy({bones}){
  const nodes=bones.map((bone,index)=>({bone,index,children:[],claims:0})),order=[];
  for(const node of nodes){
    const {position,parent}=node.bone;
    if(!position||![position[0],position[1],position[2]].every(Number.isFinite))return;
    if(parent===-1){order.push(node);continue;}
    const p=nodes[parent];
    if(!Number.isInteger(parent)||!p?.bone.position)return;
    node.parent=p;p.children.push(node);
    const origin=p.bone.position;
    const x=position[0]-origin[0],y=position[1]-origin[1],z=position[2]-origin[2];
    const d=Math.hypot(x,y,z);
    if(d>1e-8&&Number.isFinite(d))node.edge={x:x/d,y:y/d,z:z/d,size:Math.log(d)};
  }
  // Parents may be stored after their children. No root reaches a cycle.
  for(const node of order)for(const child of node.children)order.push(child);
  if(order.length===nodes.length)return {nodes,order};
}

function identity({name,englishName,bits,ik,grant}){
  const labels=[name,englishName].filter(x=>typeof x==='string'&&x.trim());
  const roles=new Set(labels.map(boneRole).filter(Boolean)),sides=new Set(labels.map(boneSide).filter(Boolean));
  return {role:[...roles][0],side:[...sides][0],conflict:roles.size>1||sides.size>1,
    auxiliary:labels.some(isAuxiliaryBone),ik:!!(ik||bits&0x20),grant:!!grant,flags:bits&0x1300};
}

function compatible(a,b){
  if((a.pair||b.pair)&&a.pair!==b)return false;
  const x=a.identity??=identity(a.bone),y=b.identity??=identity(b.bone);
  return !x.conflict&&!y.conflict&&x.ik===y.ik&&x.auxiliary===y.auxiliary&&
    x.grant===y.grant&&x.flags===y.flags&&(!x.role||!y.role||x.role===y.role)&&
    (!x.side||!y.side||x.side===y.side);
}

function enable(nodes,available){
  const ordinary=new Map(),ik=new Map();
  for(const node of nodes){
    if(node.pair||!available(node.index))continue;
    const {bone}=node,seen=bone.ik?ik:ordinary;
    const name=bone.name?.trim()?bone.name:bone.englishName;
    if(!name?.trim())continue;
    const other=seen.get(name);
    if(other){other.enabled=false;continue;}
    seen.set(name,node);
    // Similar-looking controls may drive entirely different chains. Require
    // their dependencies to have been resolved before the geometry pass.
    if(bone.ik||bone.grant){
      const refs=[];
      if(bone.grant)refs.push(nodes[bone.grant.source]);
      if(bone.ik){
        const {target,links}=bone.ik;
        if(!links?.length||links.length>maxFan)continue;
        refs.push(nodes[target],...links.map(link=>nodes[link.id]));
      }
      if(refs.some(ref=>!ref?.pair))continue;
      node.refs=refs;
    }
    node.enabled=true;
  }
}

// Log-length differences remove a uniform change of units. Prefer the
// paired parent segment, then a paired sibling or the median of both fans.
function median(values){
  values.sort((a,b)=>a-b);
  return (values[(values.length-1)>>1]+values[values.length>>1])/2;
}
function localScale(a,b){
  if(a.edge&&b.edge&&a.parent.pair===b.parent)return b.edge.size-a.edge.size;
  const samples=[];
  for(const c of a.children)if(c.edge&&c.pair?.edge&&c.pair.parent===b)
    samples.push(c.pair.edge.size-c.edge.size);
  if(samples.length)return median(samples);
  const sizes=node=>node.children.filter(c=>c.edge).map(c=>c.edge.size);
  const x=sizes(a),y=sizes(b);
  if(x.length>=2&&x.length===y.length)return median(y)-median(x);
}

function segmentError(a,b,scale){
  if(!a||!b)return Infinity;
  if(a.x*b.x<0&&Math.min(Math.abs(a.x),Math.abs(b.x))>.04)return Infinity;
  const direction=(1-(a.x*b.x+a.y*b.y+a.z*b.z))/angleTolerance;
  const length=scale===undefined?0:Math.abs(b.size-a.size-scale)/lengthTolerance;
  return Math.max(direction,length);
}

function confidence(a,b,scale){
  if(a.children.length!==b.children.length||a.children.length>maxFan||!compatible(a,b))return;
  if(a.refs?.length!==b.refs?.length||a.refs?.some((ref,i)=>ref.pair!==b.refs[i]))return;
  // A lone leaf below a single anchor has no independent scale evidence.
  if(!a.children.length&&scale===undefined)return;
  let worst=segmentError(a.edge,b.edge,scale);
  if(worst>1)return;
  const ratio=b.edge.size-a.edge.size;
  // Check the next fork and its outgoing directions, independent of PMX
  // index order. Unresolved siblings must never decide a parent's match.
  const used=new Set();
  for(const child of a.children){
    let match;
    for(const other of b.children){
      if(child.children.length!==other.children.length||!compatible(child,other))continue;
      const difference=segmentError(child.edge,other.edge,ratio);
      if(difference>1)continue;
      if(match||used.has(other))return;
      match=other;worst=Math.max(worst,difference);
    }
    if(!match)return;
    used.add(match);
  }
  // Geometry ranks below the matcher's named humanoid roles.
  return Math.round((.84-.16*worst)*1000)/1000;
}

export function geometryPairs(source,target,pairs,available,blockedTargets=new Set()){
  if(!pairs.length||!available.length)return [];
  const from=hierarchy(source),to=hierarchy(target);
  if(!from||!to)return [];
  const added=[],allowed=new Set(available);
  function link(a,b){
    a.pair=b;b.pair=a;
  }
  for(const {source:i,target:j} of pairs){
    if(!Number.isInteger(i)||!Number.isInteger(j))return [];
    const a=from.nodes[i],b=to.nodes[j];
    if(!a||!b||a.pair||b.pair)return [];
    link(a,b);
  }
  enable(from.nodes,i=>allowed.has(i));enable(to.nodes,i=>!blockedTargets.has(i));
  // Process ancestors first even when a deeper anchor was supplied first.
  for(const parent of from.order){
    const other=parent.pair;
    if(!other||!parent.children.length||!other.children.length||parent.children.length>maxFan||
        other.children.length>maxFan||!compatible(parent,other))continue;
    const scale=localScale(parent,other),candidates=[];
    for(const a of parent.children)if(a.enabled)for(const b of other.children)if(b.enabled){
      const score=confidence(a,b,scale);
      if(score===undefined)continue;
      a.claims++;b.claims++;candidates.push({a,b,score});
    }
    // Count both directions before reserving anything. A tie stays unresolved
    // even if an earlier candidate would have removed one of the competitors.
    for(const {a,b,score} of candidates)if(a.claims===1&&b.claims===1){
      link(a,b);
      added[a.index]={source:a.index,target:b.index,confidence:score};
    }
  }
  return added.filter(Boolean);
}
