import test from 'node:test';
import assert from 'node:assert/strict';
import {matchSkeleton} from '../skeleton-match.mjs';

function random(seed){
  return n=>{
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return Math.floor(seed/2**32*n);
  };
}

// Return the old-to-new index map independently for each rig. A child may
// precede its parent in either PMX, including on the two sides of a fork.
function shuffle(bones,draw){
  const order=bones.map((_,i)=>i),index=[];
  for(let i=order.length-1;i>0;i--){
    const j=draw(i+1);
    [order[i],order[j]]=[order[j],order[i]];
  }
  order.forEach((old,i)=>{index[old]=i;});
  return {index,model:{bones:order.map(i=>{
    const bone=bones[i];
    return {...bone,parent:bone.parent===-1?-1:index[bone.parent]};
  })}};
}

// Each source has exactly one outcome, either [target, method] or a reason.
function check(source,target,options,expected){
  const result=matchSkeleton(source,target,options),actual=[],used=new Set();
  const assigned=result.pairs.map(p=>p.source);
  for(const indices of [assigned,result.ambiguous,result.excluded,result.unmatched])
    assert.deepEqual(indices,indices.toSorted((a,b)=>a-b));
  for(const {source:i,target:j,method,confidence} of result.pairs){
    assert.ok(Number.isInteger(j)&&j>=0&&j<target.bones.length&&!used.has(j));
    used.add(j);
    assert.ok(Number.isFinite(confidence)&&confidence>0&&confidence<=1);
    if(method==='manual'||method==='exact')assert.equal(confidence,1);
    actual[i]=[j,method];
  }
  for(const group of ['ambiguous','excluded','unmatched']){
    assigned.push(...result[group]);
    for(const i of result[group])actual[i]=group;
  }
  assert.deepEqual(assigned.sort((a,b)=>a-b),source.bones.map((_,i)=>i));
  assert.deepEqual(actual,expected);
}

test('permuted bilingual chains preserve side, matching stage, overrides and exclusions',()=>{
  const draw=random(0x1729);
  const rows=[
    [-1,'Root','Root','exact'],[0,'上半身','Spine','role'],[1,'首','Neck','role'],
    [2,'頭','Skull','alias','Skull']
  ];
  for(const [side,en,short] of [['左','Left','L'],['右','Right','R']]){
    const k=rows.length;
    rows.push([1,side+'肩',en+'Shoulder','role'],[k,side+'腕',en+'Arm','role'],
      [k+1,side+'ひじ',en+'Elbow','role'],[k+2,'Hand.'+short,en+'Hand','normalized'],
      [k+3,side+'親指０',en+'HandThumb1','role'],[k+3,side+'人指１',en+'HandIndex1','role']);
  }
  for(let trial=0;trial<40;trial++){
    const s=shuffle(rows.map(([parent,name,,,englishName])=>({name,englishName,parent})),draw);
    const t=shuffle(rows.map(([parent,,name])=>({name,parent})),draw);
    const manual=draw(rows.length),skip=(manual+1+draw(rows.length-1))%rows.length;
    const overrides=[{source:s.index[manual],target:t.index[manual]}],exclude=[s.index[skip]];
    const expected=[];
    rows.forEach(([,,,method],i)=>{
      expected[s.index[i]]=i===skip?'excluded':[t.index[i],i===manual?'manual':method];
    });
    check(s.model,t.model,{overrides,exclude,useGeometry:false},expected);
    const opposite={source:s.index[5],target:t.index[11]}; // 左腕 -> RightArm
    assert.throws(()=>matchSkeleton(s.model,t.model,{overrides:[opposite]}),/左右/);
  }
});

test('shared aliases agree with exhaustive reciprocal claims across side and IK groups',()=>{
  const draw=random(0x71c52);
  function build(prefix){
    return Array.from({length:12+draw(20)},(_,i)=>{
      const side=['','Left','Right'][draw(3)],key=draw(8),ik=draw(3)===0;
      return {side,key,ik,bone:{name:side+prefix+i,englishName:'Slot'+key,parent:-1,ik:ik?{}:null}};
    });
  }
  for(let trial=0;trial<80;trial++){
    const src=build('Quartz'),dst=build('Jade'),exclude=src.flatMap((_,i)=>draw(7)?[]:[i]);
    // Examine every edge directly. Primary names and roles are disjoint.
    const claims=src.map((a,i)=>exclude.includes(i)?[]:dst.flatMap((b,j)=>
      a.key===b.key&&a.ik===b.ik&&(!a.side||!b.side||a.side===b.side)?[j]:[]));
    const expected=claims.map((choices,i)=>{
      if(exclude.includes(i))return 'excluded';
      if(!choices.length)return 'unmatched';
      const [j]=choices;
      if(choices.length>1||claims.filter(row=>row.includes(j)).length>1)return 'ambiguous';
      return [j,'alias'];
    });
    check({bones:src.map(x=>x.bone)},{bones:dst.map(x=>x.bone)},{exclude,useGeometry:false},expected);
  }
});

test('geometry follows shuffled mirrored forks but rejects opposite labels and contested targets',()=>{
  const draw=random(0xb150);
  function fork(prefix,scale){
    return [[-1,0,0],[0,1,1],[1,2,1],[0,-1,1],[3,-2,1]].map(([parent,x,y],i)=>({
      name:i?prefix+i:'Root',parent,position:[x*scale,y*scale,0]
    }));
  }
  for(let trial=0;trial<24;trial++){
    const s=shuffle(fork('Quartz',1),draw),t=shuffle(fork('Jade',2+draw(8)),draw);
    const expected=[];
    s.index.forEach((i,k)=>{expected[i]=k?'unmatched':[t.index[0],'exact'];});
    check(s.model,t.model,{useGeometry:false},expected);
    for(let k=1;k<5;k++)expected[s.index[k]]=[t.index[k],'geometry'];
    check(s.model,t.model,{useGeometry:true},expected);
    s.model.bones[s.index[1]].name='LeftQuartz';
    t.model.bones[t.index[1]].name='RightJade';
    expected[s.index[1]]=expected[s.index[2]]='unmatched';
    check(s.model,t.model,{},expected);
    // Two other bones dispute the right tip by alias. Its geometrically
    // unique counterpart must not acquire that reserved target.
    t.model.bones[t.index[4]].englishName='Disputed';
    for(const name of ['First','Second']){
      s.model.bones.push({name,englishName:'Disputed',parent:-1,position:[0,0,0]});
      expected.push('ambiguous');
    }
    expected[s.index[4]]='unmatched';
    check(s.model,t.model,{},expected);
  }
});
