import test from 'node:test';
import assert from 'node:assert/strict';
import {twistGeometry,twistPath,twistRigs} from '../twist-rigs.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {retargetFixture} from './retarget-fixture.mjs';

const bone=(name,parent,x,fields={})=>({name,parent,position:[x,0,0],bits:0x1a,...fields});
const arm=()=>[bone('左腕',-1,0),bone('左腕捩',0,1),bone('左ひじ',1,2)];
const upper={side:'left',segment:'UpperArm',start:0,end:2,helpers:[1],follows:[]};
const append=(source,factor=.5)=>({grant:{source,factor},bits:0x102});

test('direct PMX limbs and twist bones on side branches do not create twist chains',()=>{
  const {source,target}=retargetFixture();
  for(const bytes of [source,target]){
    const model=parsePmx(bytes,{skeleton:true,deform:true});
    assert.deepEqual(twistRigs(model),{chains:[],warnings:[]});
  }
  const bones=arm();
  bones[2].parent=0;
  bones.push(bone('左腕捩１',0,.5,append(1)));
  assert.deepEqual(twistRigs({bones}),{chains:[],warnings:[]});
});

test('parent order wins over indices and numbering, with separate upper and lower arm axes',()=>{
  const bones=[
    bone('左手捩',5,3,{position:[3,1,0],bits:0x41a,axis:[0,-4,0]}),
    bone('左腕捩１',6,2),bone('左腕捩３',3,1.5,append(6)),bone('左腕',-1,0),
    bone('左手首',0,3,{position:[3,2,0]}),bone('左ひじ',1,3),
    bone('腕捩２',3,1,{englishName:'LeftUpperArmTwist2'}),
    bone('左腕捩４',6,2.5),bone('左手捩１',5,3,{...append(0),position:[3,.75,0]})
  ];
  const before=structuredClone(bones);
  assert.deepEqual(twistRigs({bones}),{chains:[
    {...upper,start:3,end:5,helpers:[6,1],follows:[2]},
    {side:'left',segment:'LowerArm',start:5,end:4,helpers:[0],follows:[8]}
  ],warnings:[]});
  assert.deepEqual(bones,before);
});

test('local and English names resolve both arms and legs, even with ordinary leg IK',()=>{
  const bones=[];
  for(const [jp,en] of [['左','Left'],['右','Right']]){
    const k=bones.length;
    bones.push(bone(jp+'上臂',-1,1),bone(jp+'臂扭转',k,2),bone(jp+'肘',k+1,3),
      bone(jp+'前臂扭转',k+2,4),bone(jp+'手腕',k+3,5),
      bone(jp+'起点',-1,9,{englishName:en+'Thigh'}),
      bone(jp+'轴甲',k+5,8,{englishName:en+'ThighTwist'}),
      bone(jp+'膝',k+6,7),bone(en+'CalfTwist',k+7,6),bone(jp+'脚踝',k+8,5),
      bone(jp+'足ＩＫ',-1,5,{ik:{target:k+9,links:[{id:k+7},{id:k+5}]}}));
  }
  const {chains,warnings}=twistRigs({bones});
  assert.deepEqual(warnings,[]);
  assert.deepEqual(chains.map(c=>[c.side,c.segment,c.start,c.helpers,c.end]),[
    ['left','UpperArm',0,[1],2],['left','LowerArm',2,[3],4],
    ['left','UpperLeg',5,[6],7],['left','LowerLeg',7,[8],9],
    ['right','UpperArm',11,[12],13],['right','LowerArm',13,[14],15],
    ['right','UpperLeg',16,[17],18],['right','LowerLeg',18,[19],20]
  ]);
});

test('an unnamed role requires an aligned fixed axis, never just a collinear offset',()=>{
  const bones=arm();
  bones[0].position=[7,-2,4];
  bones[2].position=[10,2,16];
  bones[1]=bone('軸甲',0,0,{position:[8.5,0,10.00001],bits:0x41a,axis:[-6,-8,-24]});
  assert.deepEqual(twistRigs({bones}),{chains:[upper],warnings:[]});
  bones[1].bits=0x1a;delete bones[1].axis;
  assert.deepEqual(twistRigs({bones}).chains,[]);
  bones[1].englishName='Twist';
  assert.deepEqual(twistRigs({bones}).chains,[upper]);
});

test('an aligned axis cannot revive rejected control labels or conflicting side tags',()=>{
  for(const name of ['LeftArmTwist_R','左腕捩ＩＫ','ctrl:LeftArmTwist','FootRoll.L','左手捩']){
    reject(b=>Object.assign(b[1],{name,bits:0x41a,axis:[1,0,0]}),/用途|冲突/);
  }
});

test('only rotation grants driven by a serial helper are reported as followers',()=>{
  const bones=[...arm(),bone('左腕捩１',0,.5,append(1,.25)),
    bone('左腕捩２',0,1,{...append(1),bits:0x302}),
    bone('左腕捩３',0,1.5,{...append(1),bits:0x202}),
    bone('左腕捩４',0,1,append(1,0)),bone('左腕捩５',0,1,append(0)),
    bone('右腕捩６',0,1,append(1)),bone('左手捩７',0,1,append(1)),
    bone('左腕捩８',0,1,append(1)),bone('Goal',-1,0,{ik:{target:2,links:[{id:10}]}})];
  assert.deepEqual(twistRigs({bones}),{chains:[{...upper,follows:[3,4]}],warnings:[]});
});

function reject(change,reason){
  const bones=arm();
  change(bones);
  const {chains,warnings}=twistRigs({bones});
  assert.deepEqual(chains,[]);
  assert.match(warnings.join(''),reason);
}

test('IK, grant and non-rotatable intermediate bones cannot be keyed or silently bypassed',()=>{
  for(const fields of [append(0),{bits:0x202},{bits:0x20},{ik:{}},{bits:0x2002},{bits:0x18}]){
    reject(b=>{
      b.push(bone('左腕捩１',1,1.5,fields));
      b[2].parent=3;
    },/IK|不可旋转/);
  }
  for(const ik of [{target:2,links:[{id:1}]},{target:1,links:[]}]){
    reject(b=>b.push(bone('Goal',-1,0,{ik})),/IK/);
  }
});

test('a constrained elbow can end an upper-arm chain but cannot carry forearm swing',()=>{
  for(const fields of [{bits:0x18},{bits:0x2002},{bits:0x402,axis:[0,1,0]}]){
    const bones=[...arm(),bone('左手捩',2,3),bone('左手首',3,4)];
    Object.assign(bones[2],fields);
    const {chains,warnings}=twistRigs({bones});
    assert.deepEqual(chains,[upper]);
    assert.equal(warnings.length,1);
    assert.match(warnings[0],/左前臂.*主骨/);
  }
});

test('ambiguous or contradictory joint and helper labels leave the segment unresolved',()=>{
  for(const change of [
    b=>b.push(bone('LeftUpperArm',-1,1)),b=>b.push(bone('左腕捩',0,1,append(1))),
    b=>b.push(bone('左ひじ',-1,2,{bits:32})),b=>{b[0].englishName='RightArm';},
    b=>{b[2].englishName='RightPivot';},b=>{b[1].englishName='RightArmTwist';},
    b=>{b[1].englishName='LeftForearmTwist';},b=>{b[1].name='右腕捩';},
    b=>{b[1].name='左腕捩１';b[1].englishName='LeftUpperArmTwist2';}
  ])reject(change,/重名|冲突/);
});

test('collapsed segments, non-finite coordinates, displaced pivots and skew axes are unsafe',()=>{
  for(const position of [[0,0,0],[NaN,0,0],[0,0],[Infinity,0,0]])
    reject(b=>{b[2].position=position;},/长度|坐标/);
  for(const position of [[1,.01,0],[1,0,NaN],[-1,0,0],[3,0,0]])
    reject(b=>{b[1].position=position;},/同轴/);
  for(const axis of [[0,0,0],[0,1,0],[1,0,.01],[Infinity,0,0],undefined])
    reject(b=>Object.assign(b[1],{bits:0x41a,axis}),/同轴/);
});

test('disconnected joints, invalid indices and cycles above or inside the segment are rejected',()=>{
  for(const change of [
    b=>{b[0].parent=2;},b=>{b[1].parent=1;},b=>{b[1].parent=-1;},b=>{b[1].parent=99;},
    b=>{b[0].parent=3;b.push(bone('Root',3,-1));}
  ])reject(change,/父子|循环/);
});

test('shared path and geometry checks also work on custom joints without name matching',()=>{
  const bones=[bone('A',2,1),bone('B',0,2),bone('C',-1,0)];
  assert.deepEqual(twistPath(bones,2,1),[0]);
  assert.deepEqual(twistPath(bones,2,0),[]);
  for(const [a,b] of [[0,0],[0,2],[2,4],['2',0],[null,1],[1.5,2]])
    assert.equal(twistPath(bones,a,b),null);
  const check=twistGeometry(bones[2],bones[1]);
  assert.equal(twistGeometry(bones[2],bones[2]),undefined);
  assert.equal(twistGeometry(bones[2],{position:[null,1,2]}),undefined);
  for(const fields of [{position:[1,null,0]},{axis:[1,0,null]},{axis:[0,0,0]},{axis:[0,1,0]}]){
    assert.equal(check({...bones[0],...fields}),false);
    assert.equal(check(bones[0]),true);
  }
});

test('a maximum-size PMX chain and grant fan use iterative walks',()=>{
  const n=16383,bones=[bone('LeftArm',-1,0)];
  for(let i=1;i<=n;i++)bones.push(bone('左腕捩'+i,i-1,i));
  bones.push(bone('LeftForeArm',n,n+1));
  for(let i=1;i<=n;i++)bones.push(bone('Weight'+i,0,i,append(i)));
  const {chains,warnings}=twistRigs({bones});
  assert.equal(bones.length,32768);
  assert.deepEqual(warnings,[]);
  assert.equal(chains.length,1);
  assert.deepEqual(chains[0].helpers,Array.from({length:n},(_,i)=>i+1));
  assert.deepEqual(chains[0].follows,Array.from({length:n},(_,i)=>i+n+2));
});
