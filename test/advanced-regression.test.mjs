import test from 'node:test';
import assert from 'node:assert/strict';
import {Quaternion,Vector3} from 'three';
import {animator,parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {retargetMotion} from '../retarget.mjs';
import {makeVmd} from '../vmd.mjs';
import {intersectArcs} from '../ik-limits.mjs';
import {advancedFixture} from './advanced-fixture.mjs';

const bytes=advancedFixture();
const parse=raw=>parsePmx(raw,{deform:true,skeleton:true});
const rad=Math.PI/180;
const near=(a,b,eps=1e-5)=>assert.ok(Math.abs(a-b)<eps,a+' differs from '+b);

test('a mapped sleeve takes its PMX append factor after distribution, including manual weights',()=>{
  const model=parse(bytes.target);
  const axis=new Vector3(...model.bones[23].axis).normalize();
  const roll=angle=>new Quaternion().setFromAxisAngle(axis,angle*rad);
  const key=(index,angle)=>({name:model.bones[index].name,frame:0,position:[0,0,0],quaternion:roll(angle).toArray()});
  function replay(bones,options={}){
    const input=parseMotion(makeVmd({modelName:model.name,bones,morphs:[],camera:[]}));
    const {vmd}=retargetMotion(model,parse(bytes.target),input,{footLock:'off',...options});
    const output=parseMotion(vmd);
    return {tracks:output.bones,pose:animator(model,output).updateSkeleton(0)};
  }
  for(const weight of [.5,.75]){
    const options=weight===.5?{}:{twistChains:[{start:8,end:9,helpers:[{bone:23,weight}]}]};
    const {tracks,pose}=replay([key(8,90)],options);
    assert.ok(!tracks.has(model.bones[27].name));
    near(pose[23].world.angleTo(roll(90)),0);
    near(pose[27].world.angleTo(roll(90*(1-weight/2))),0);
  }
  const explicit=replay([key(8,90),key(27,-15)]);
  assert.ok(explicit.tracks.has(model.bones[27].name));
  near(explicit.pose[27].world.angleTo(roll(75)),0);
});

test('joint limits intersect on a circle including shared endpoints and a third resolving arc',()=>{
  const cases=[
    [[[170,-170],[150,-150]],[170,190]],
    [[[-170,170],[160,-160],[120,175]],[160,170]],
    [[[0,80],[-80,0]],[0,0]],
    [[[300,360],[-25,55]],[-25,0]],
    [[[-180,180],[15,75]],[15,75]],
    [[[-170,170],[160,-160]],null],
    [[[-150,-20],[30,100]],null]
  ];
  for(const [arcs,want] of cases)for(const order of [arcs,arcs.slice().reverse()]){
    const result=intersectArcs(order.map(pair=>pair.map(n=>n*rad)));
    if(want){near(result[0]/rad,want[0]);near(result[1]/rad,want[1]);}
    else assert.equal(result,null);
  }
});

test('a 3-to-1 serial twist chain keeps an existing match and folds both unmatched stretches',()=>{
  const source=parse(bytes.target),target=parse(bytes.target),bones=source.bones;
  const axis=new Vector3(...bones[23].axis).normalize();
  const roll=angle=>new Quaternion().setFromAxisAngle(axis,angle*rad);
  function helper(number,t,parent){
    const position=new Vector3(...bones[8].position).lerp(new Vector3(...bones[9].position),t).toArray();
    return {...bones[23],parent,position,name:'左腕捩'+number,englishName:'LeftArmTwist'+number};
  }
  bones.push(helper(2,.33,8),helper(3,.9,23));
  bones[23].parent=33;bones[9].parent=34;
  for(const middle of [0,30]){
    const keys=[[8,10],[33,20],[23,middle],[34,40]].filter(([,angle])=>angle)
      .map(([id,angle])=>({name:bones[id].name,frame:0,position:[0,0,0],quaternion:roll(angle).toArray()}));
    const motion=parseMotion(makeVmd({modelName:source.name,bones:keys,morphs:[],camera:[]}));
    const {vmd,result}=retargetMotion(source,target,motion,{strict:true,footLock:'off'});
    const pose=animator(target,parseMotion(vmd)).updateSkeleton(0);
    assert.equal(result.droppedBones,0);
    assert.deepEqual(result.twists.folded.map(c=>[c.target,c.helpers]),[[8,[33]],[23,[34]]]);
    near(pose[8].world.angleTo(roll(30)),0);
    near(pose[23].local.angleTo(roll(40+middle)),0);
    near(pose[9].world.angleTo(roll(70+middle)),0);
  }
});

test('two Atlas controllers can share an over-centre knee when baking FK',()=>{
  const source=parse(bytes.source),model=parse(bytes.target),motion=parseMotion(bytes.motion);
  model.bones.push({...structuredClone(model.bones[31]),name:'Spare',englishName:'Spare'});
  const rule=(controller,min,max)=>({model:'target',controller,link:12,min:[min,0,0],max:[max,0,0]});
  const bake=ikOverrides=>retargetMotion(source,model,motion,{footLock:'off',end:3,ikOverrides});
  const {vmd}=bake([rule(31,170,-170),rule(33,150,-150)]);
  const player=animator(model,parseMotion(vmd));
  for(let frame=0;frame<=3;frame++){
    const q=player.updateSkeleton(frame)[12].local;
    assert.ok(q.angleTo(new Quaternion())>=170*rad-1e-5);
  }
  assert.throws(()=>bake([rule(31,170,-170),rule(33,0,60)]),/限位无法合并/);
});

test('coincident IK goals still consume the per-frame limit projection budget',()=>{
  const joints=257;
  const bones=Array.from({length:joints+1},(_,i)=>({name:'B'+i,parent:i-1,position:[0,i,0]}));
  const links=Array.from({length:joints},(_,id)=>({id,min:[-1,0,0],max:[0,0,0]}));
  for(let i=0;i<32;i++)bones.push({name:'G'+i,parent:-1,layer:1,position:[0,joints,0],
    ik:{target:joints,links,angle:.5,loops:8}});
  const keys=[{name:'B0',frame:0,quaternion:[0,0,0,1],position:[0,0,0]}];
  const clip=parseMotion(makeVmd({modelName:'Chain',bones:keys,morphs:[],camera:[]}));
  const player=animator({bones,morphs:[]},clip);
  assert.throws(()=>player.updateSkeleton(0),/IK 链计算量过大/);
});

test('the reach used for foot locking includes knee extension, flexion and nonzero stops',()=>{
  const source=parse(bytes.source),target=parse(bytes.target);
  const bend=new Quaternion().setFromAxisAngle(new Vector3(1,0,0),-25*rad);
  const key=(name,frame,y=0,quaternion=[0,0,0,1])=>({name,frame,position:[0,y,0],quaternion});
  for(const [min,max,y] of [[-125,-25,.08],[-25,0,-.08],[-25,-25,.08],[-25,-25,-.08]]){
    const bones=[key('Center',0),key('Center',10,y),key('LeftLeg',0,0,bend.toArray())];
    const input=parseMotion(makeVmd({modelName:'Pilot',bones,morphs:[],camera:[]}));
    const opt={ikOverrides:[{model:'target',controller:31,link:12,min:[min,0,0],max:[max,0,0]}],
      footLock:'manual',footContacts:[{side:'left',start:0,end:10}]};
    const blocked=retargetMotion(source,target,input,{...opt,maxRootShift:0});
    assert.ok(blocked.result.feet.maxError>.1);
    const {vmd,result}=retargetMotion(source,target,input,opt);
    assert.ok(result.feet.maxRootShift>.1&&result.feet.maxRootShift<.12);
    const play=animator(target,parseMotion(vmd)),anchor=play.updateSkeleton(0)[13].point.clone();
    for(let frame=0;frame<=10;frame++){
      const state=play.updateSkeleton(frame);
      assert.ok(state[13].point.distanceTo(anchor)<1e-5);
      assert.ok(state[12].local.angleTo(bend)<1e-5);
    }
  }
});
