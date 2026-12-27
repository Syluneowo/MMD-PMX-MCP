import {twistRigs} from './twist-rigs.mjs';
import {legRigs} from './leg-rigs.mjs';
import {hingeAxis,variableAxis} from './ik-limits.mjs';
import {localBasis} from './ik-basis.mjs';

const listLimit=16;
const integer=n=>Number.isSafeInteger(n)?n:null;
const validIndex=(bones,i)=>Number.isSafeInteger(i)&&i>=0&&i<bones.length&&!!bones[i];
const validAngle=n=>Number.isFinite(n)&&Number.isFinite(n*180);
const triple=v=>Array.isArray(v)&&v.length===3&&validAngle(v[0])&&validAngle(v[1])&&validAngle(v[2]);
// Keep float32 precision when displaying PMX radians, including tiny nonzero limits.
const degrees=n=>validAngle(n)?Number((n*180/Math.PI).toPrecision(7)):null;

function display(key,name){
  if(typeof name!=='string')return {[key]:null};
  const short=name.slice(0,120).replace(/[\uD800-\uDBFF]$/,'');
  return short===name?{[key]:short}:{[key]:short,[key+'Truncated']:true};
}

function boneRef(bones,key,i){
  const name=validIndex(bones,i)?bones[i].name:null;
  return {[key]:integer(i),...display(key==='index'?'name':key+'Name',name)};
}

function twistRow(bones,{side,segment,start,end,helpers,follows}){
  const row={side,segment,...boneRef(bones,'start',start),...boneRef(bones,'end',end),
    helperCount:helpers.length,followCount:follows.length,
    helpers:helpers.slice(0,listLimit).map(i=>boneRef(bones,'index',i)),
    follows:follows.slice(0,listLimit).map(i=>{
      const {source,factor}=bones[i].grant;
      return {...boneRef(bones,'index',i),...boneRef(bones,'source',source),factor};
    })};
  if(helpers.length>listLimit)row.helpersTruncated=true;
  if(follows.length>listLimit)row.followsTruncated=true;
  return row;
}

function legRow(bones,leg){
  const row={side:leg.side,length:leg.length};
  for(const key of ['hip','knee','ankle','toe','controller'])Object.assign(row,boneRef(bones,key,leg[key]));
  return row;
}

function ikRow(bones,controller,linkIndex,limited,axes){
  const {target,loops,angle,links}=bones[controller].ik;
  const {id,min,max}=links[linkIndex];
  const axis=limited?hingeAxis(min,max):-1;
  const offsetAxis=limited&&axis===-1?variableAxis(min,max):-1;
  const limitType=limited===null?'invalid':!limited?'free':axis>=0?'hinge':
    min.every((n,k)=>n===max[k])?'locked':'range';
  // ikOverrides.link is a bone number. linkIndex is only the order within this controller.
  return {...boneRef(bones,'controller',controller),...boneRef(bones,'target',target),
    ...boneRef(bones,'joint',id),link:integer(id),linkIndex,linkCount:links.length,
    loops:integer(loops),angleDegrees:degrees(angle),limited,limitType,hingeAxis:'xyz'[axis]??null,
    ...(offsetAxis>=0?{variableAxis:'xyz'[offsetAxis]}:{}),
    minDegrees:limited?min.map(degrees):null,maxDegrees:limited?max.map(degrees):null,
    hasLocalAxes:axes!==undefined,localAxesValid:axes??null};
}

export function inspectRig(model,{section='summary',offset=0,limit=50}={}){
  if(!['summary','twist','ik','legs'].includes(section))throw new Error('未知的骨架检查分区 section。');
  if(!Number.isSafeInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>100)
    throw new Error('offset 应为非负整数，limit 应为 1 至 100 的整数。');
  const bones=model?.bones;
  if(!Array.isArray(bones))throw new Error('骨架检查需要 PMX 骨骼数据。');
  const warnings=new Set(),items=[],axes=new Map();
  let ikControllers=0,limitedLinks=0,total=0;
  // Traverse in PMX order. Even a summary needs global counts, but a large
  // skeleton should only allocate display rows and labels for this page.
  for(let i=0;i<bones.length;i++){
    const b=bones[i];
    if(!b||typeof b.name!=='string')throw new Error('PMX 骨骼 '+i+' 数据无效。');
    const ik=b.ik;
    if(!ik)continue;
    ikControllers++;
    if(!Array.isArray(ik.links))throw new Error('PMX 骨骼 '+i+' 的 IK 链无效。');
    if(!validIndex(bones,ik.target))warnings.add('存在越界的 IK 目标骨骼索引。');
    if(ik.target===i)warnings.add('部分 IK 控制器以自身为目标。');
    if(!ik.links.length)warnings.add('存在没有链节的 IK 控制器。');
    if(!Number.isSafeInteger(ik.loops)||ik.loops<=0||!validAngle(ik.angle)||ik.angle===0)
      warnings.add('部分 IK 控制器的迭代次数或单步角度无效。');
    const seen=new Set();
    for(let k=0;k<ik.links.length;k++){
      const link=ik.links[k];
      if(!link||typeof link!=='object')throw new Error('PMX 骨骼 '+i+' 的 IK 链节 '+k+' 无效。');
      const {id,min,max}=link;
      if(seen.has(id))warnings.add('同一条 IK 链内存在重复关节，无法按骨号唯一指定限位。');
      seen.add(id);
      if(!validIndex(bones,id))warnings.add('存在越界的 IK 关节骨骼索引。');
      else if(bones[id]?.localAxes&&!axes.has(id)){
        try{localBasis(bones[id]);axes.set(id,true);}
        catch{axes.set(id,false);warnings.add('部分 IK 关节的局部轴退化或无效。');}
      }
      const limited=min===undefined&&max===undefined?false:triple(min)&&triple(max)?true:null;
      if(limited)limitedLinks++;
      if(limited===null)warnings.add('部分 IK 角度上下限缺失或无效，未计入有效限位。');
      if(section==='ik'&&total++>=offset&&items.length<limit)
        items.push(ikRow(bones,i,k,limited,axes.get(id)));
    }
  }
  const twist=twistRigs(model),legs=legRigs(model);
  for(const w of [...twist.warnings,...legs.warnings])warnings.add(w);
  if(section==='twist'||section==='legs'){
    const rows=section==='twist'?twist.chains:legs.legs;
    const format=section==='twist'?twistRow:legRow;
    total=rows.length;
    for(const row of rows.slice(offset,offset+limit))items.push(format(bones,row));
  }
  return {...display('name',model.name),bones:bones.length,twistChains:twist.chains.length,
    ikControllers,limitedLinks,legs:legs.legs.length,warnings:[...warnings],
    section,total,offset,limit,nextOffset:offset+items.length<total?offset+items.length:null,items};
}
