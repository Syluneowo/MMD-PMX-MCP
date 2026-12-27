import test from 'node:test';
import assert from 'node:assert/strict';
import {legRigs} from '../leg-rigs.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {retargetFixture} from './retarget-fixture.mjs';

const bone=(name,parent,y,z=0,englishName='')=>({name,englishName,parent,position:[1,y,z]});
const ik=(target,...links)=>({target,links:links.map(id=>({id})),loops:10,angle:.5});
const left=()=>[bone('左足',-1,6),bone('左ひざ',0,3,4),bone('左足首',1,0)];
const leg={side:'left',hip:0,knee:1,ankle:2,toe:null,length:10,controller:null};

test('both PMX flight suits resolve bilateral FK legs, including bilingual labels',()=>{
  const {source,target}=retargetFixture();
  for(const [bytes,length] of [[source,6],[target,9]]){
    const model=parsePmx(bytes,{deform:true,skeleton:true});
    const {legs,warnings}=legRigs(model);
    assert.deepEqual(warnings,[]);
    assert.deepEqual(legs.map(l=>l.side),['left','right']);
    for(const l of legs){
      assert.ok(Math.abs(l.length-length)<1e-5);
      assert.equal(l.controller,null);
      assert.deepEqual([l.hip,l.knee,l.ankle,l.toe].map(i=>model.bones[i].englishName),
        ['UpLeg','Leg','Foot','ToeBase'].map(name=>(l.side==='left'?'Left':'Right')+name));
    }
  }
});

test('a single bent leg uses its two rest lengths, independent of storage order or helper offsets',()=>{
  const bones=[
    bone('Bip001 R Toe0',1,0,-1),bone('BallHelper.R',2,.4),
    bone('Boot',3,0,0,'mixamorig:RightFoot'),bone('すね補助',4,15),
    bone('J_Bip_R_LowerLeg',5,3,4),bone('ThighTwist.R',6,9),
    bone('Pivot',7,6,0,'DEF-thigh.R'),bone('骨盆',-1,7)
  ];
  const before=structuredClone(bones);
  assert.deepEqual(legRigs({bones}),{legs:[{side:'right',hip:6,knee:4,ankle:2,toe:0,
    length:10,controller:null}],warnings:[]});
  assert.deepEqual(bones,before);
});

test('D bones, grants, IK bones and helpers copying English labels cannot displace ordinary joints',()=>{
  const bones=[...left(),bone('左足D',-1,9,0,'LeftUpLeg'),bone('左ひざＤ',3,6,0,'LeftLeg'),
    bone('左足首D',4,2,0,'LeftFoot'),bone('左足ＩＫ',-1,1,0,'LeftFoot'),
    {...bone('Drive',-1,1,0,'LeftLeg'),bits:32},
    {...bone('Copy',1,1,0,'LeftFoot'),grant:{source:2,factor:1}},
    {...bone('Aim',-1,2,0,'LeftUpLeg'),ik:ik(5,4,3)}];
  assert.deepEqual(legRigs({bones}),{legs:[leg],warnings:[]});
  for(const change of [{name:'左足首D',englishName:'LeftFoot'},{ik:ik(5,4,3)},{bits:32}]){
    const only=left();
    Object.assign(only[2],change);
    assert.deepEqual(legRigs({bones:only}).legs,[]);
  }
});

test('duplicate local names, role claims and inconsistent sides or meanings skip only that leg',()=>{
  for(const change of [
    b=>b.push(bone('左足首',-1,1)),b=>b.push(bone('Spare',-1,1,0,'LeftFoot')),
    b=>{b[1].name='Joint';b[1].englishName='LeftKnee';b.push(bone('Joint',-1,0));},
    b=>{b[2].englishName='RightFoot';},b=>{b[0].englishName='RightSocket';},
    b=>{b[1].englishName='LeftHand';}
  ]){
    const bones=[...left(),bone('右足',-1,6),bone('右膝',3,3),bone('右足首',4,0)];
    change(bones);
    const {legs,warnings}=legRigs({bones});
    assert.deepEqual(legs,[{side:'right',hip:3,knee:4,ankle:5,toe:null,length:6,controller:null}]);
    assert.equal(warnings.length,1);
    assert.match(warnings[0],/左腿.*(重名|冲突)/);
  }
});

test('disconnected, cross-limb, cyclic or degenerate main chains are never used',()=>{
  for(const change of [
    b=>b.splice(2,1),b=>{b[2].parent=0;},b=>{b[1].parent=20;},b=>{b[0].parent=2;},
    b=>{b[0].parent=3;b.push(bone('Loop',3,10));},
    b=>{b[1].parent=3;b.push(bone('右足補助',0,4));},
    b=>{b[1].parent=3;b.push(bone('左手首',0,4));},
    b=>{b[2].parent=3;b.push({...bone('Drive',1,1),ik:ik(2,1,0)});},
    b=>{b[0].position=b[1].position;},b=>{b[1].position=b[2].position;},
    b=>{b[2].position[2]=NaN;},b=>{b[0].position=[0,1];}
  ]){
    const bones=left();
    change(bones);
    const {legs,warnings}=legRigs({bones});
    assert.deepEqual(legs,[]);
    assert.match(warnings.join(''),/左腿/);
  }
});

test('ambiguous, disconnected, cyclic or collapsed toes keep the valid leg',()=>{
  for(const change of [
    b=>b.push(bone('LeftToeBase',2,0,-2)),b=>{b[3].englishName='RightToe';},
    b=>{b[3].parent=1;},b=>{b[3].parent=3;},b=>{b[3].position=b[2].position;}
  ]){
    const bones=[...left(),bone('左つま先',2,0,-1)];
    change(bones);
    const {legs,warnings}=legRigs({bones});
    assert.deepEqual(legs,[leg]);
    assert.match(warnings.join(''),/脚趾/);
  }
});

test('IK selection follows the target and the two distinct links, including controller index zero',()=>{
  const bones=[{...bone('Goal.L',5,0),ik:ik(3,2,1)},bone('LeftUpLeg',-1,6),
    bone('LeftLeg',1,3,4),bone('LeftFoot',2,0),bone('LeftToeBase',3,0,-1),
    bone('左足ＩＫ親',-1,0),{...bone('左つま先ＩＫ',0,0,-1),ik:ik(4,3)}];
  for(const links of [[2,1],[1,2]]){
    bones[0].ik=ik(3,...links);
    assert.deepEqual(legRigs({bones}),{legs:[{...leg,hip:1,knee:2,ankle:3,toe:4,controller:0}],warnings:[]});
  }
});

test('ambiguous, malformed or dependent foot IK leaves the FK leg available',()=>{
  for(const change of [
    b=>b.push({...bone('Other',-1,0),ik:ik(2,1,0)}),b=>b.push(bone('Goal',-1,0)),
    b=>{b[3].ik=ik(2,1);},b=>{b[3].ik=ik(2,1,0,3);},b=>{b[3].ik=ik(2,1,1);},
    b=>{b[3].ik=ik(2,0,9);},b=>{b[3].englishName='右足IK';},
    b=>{b[3].parent=2;},b=>{b[3].parent=3;},b=>{b[0].parent=3;},
    b=>{b[3].ik.loops=0;},b=>{b[3].ik.angle=0;}
  ]){
    const bones=[...left(),{...bone('Goal',-1,0),ik:ik(2,1,0)}];
    change(bones);
    const {legs,warnings}=legRigs({bones});
    assert.deepEqual(legs,[leg]);
    assert.match(warnings.join(''),/IK/);
  }
});

test('deep chains are iterative and unrelated duplicate or cyclic bones stay silent',()=>{
  const bones=Array.from({length:12000},(_,i)=>bone('Ribbon',i,0));
  assert.deepEqual(legRigs({bones}),{legs:[],warnings:[]});
  bones.push(...left());
  bones[12001].parent=11999;
  bones[12002].parent=12001;
  for(let i=0;i<12000;i++)bones[i].parent=i?i-1:12000;
  assert.deepEqual(legRigs({bones}),{legs:[{...leg,hip:12000,knee:12001,ankle:12002}],warnings:[]});
  bones[0].parent=11999;
  const result=legRigs({bones});
  assert.deepEqual(result.legs,[]);
  assert.equal(result.warnings.length,1);
});

test('large groups of shared aliases produce at most one ambiguity warning per affected leg',()=>{
  const bones=Array.from({length:2048},(_,i)=>bone('Joint'+i,-1,0,0,'LeftFoot'));
  assert.deepEqual(legRigs({bones}),{legs:[],warnings:[]});
  const result=legRigs({bones:[...left(),...bones]});
  assert.deepEqual(result.legs,[]);
  assert.equal(result.warnings.length,1);
  assert.match(result.warnings[0],/左腿/);
});
