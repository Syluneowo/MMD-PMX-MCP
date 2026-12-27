import test from 'node:test';
import assert from 'node:assert/strict';
import {animator,parseMotion} from '../motion.mjs';
import {makeVmd} from '../vmd.mjs';

// One skinned tip, an IK pivot, and a follower that inherits half the
// driver's translation and rotation in addition to its parent's transform.
function fixture(){
  const raw=Buffer.alloc(57);
  const model={
    raw,layout:{morph:1,vertex:1,bone:1},
    positions:Float32Array.of(1,0,0),
    skin:{kind:[0],links:[1,-1,-1,-1],weights:[1,0,0,0]},
    bones:[
      {name:'Pivot',parent:-1,position:[0,0,0]},
      {name:'Tip',parent:0,position:[1,0,0]},
      {name:'Goal',parent:-1,position:[0,1,0],bits:32,layer:1,
        ik:{target:1,links:[{id:0}],loops:4,angle:Math.PI/4}},
      {name:'Driver',parent:-1,position:[2,0,0]},
      {name:'Follower',parent:0,position:[2,0,0],bits:0x300,grant:{source:3,factor:.5}}
    ],
    morphs:[
      {name:'Mix',kind:0,length:2,start:0},
      {name:'Nested',kind:0,length:1,start:10},
      {name:'Slide',kind:1,length:1,start:15},
      {name:'Lift',kind:2,length:1,start:28}
    ]
  };
  raw[0]=2;raw.writeFloatLE(1,1);  // Slide
  raw[5]=1;raw.writeFloatLE(.5,6); // Nested
  raw[10]=3;raw.writeFloatLE(1,11); // Lift
  raw.writeFloatLE(2,16); // vertex 0, delta X
  raw[28]=3;raw.writeFloatLE(4,33);raw.writeFloatLE(1,49); // Driver, delta Y and 180 degrees around Z
  const bones=[0,10].map(frame=>({name:'Driver',frame,position:[0,0,frame/5],quaternion:[0,0,0,1]}));
  const morphs=[0,10].map(frame=>({name:'Mix',frame,weight:frame/10}));
  const motion=parseMotion(makeVmd({modelName:'Arm',bones,morphs,camera:[]}));
  motion.switches.set('Goal',[{frame:5,enabled:false},{frame:12,enabled:true}]);
  return {model,motion};
}

function near(actual,expected){
  expected.forEach((x,i)=>assert.ok(Math.abs(actual[i]-x)<1e-6,actual+' differs from '+expected));
}

test('skeleton seeks share pose transforms, nested bone morphs, grants and IK switches',()=>{
  const {model,motion}=fixture();
  for(const ik of [true,false]){
    const full=animator(model,motion,{ik}),play=animator(model,motion,{ik});
    for(const frame of [0,4.5,5,10,12,8.75,0]){
      const states=play.updateSkeleton(frame);
      assert.equal(states,play.states);
      const positions=full.pose(frame);
      assert.deepEqual(states,full.states);
      near(states[1].point.toArray(),ik&&(frame<5||frame>=12)?[0,1,0]:[1,0,0]);
      assert.deepEqual(play.pose(frame),positions);
    }
    const states=play.updateSkeleton(10);
    near(states[3].point.toArray(),[2,2,2]);
    near(states[4].point.toArray(),[2,1,1]);
    near(states[4].world.toArray(),[0,0,Math.sin(Math.PI/8),Math.cos(Math.PI/8)]);
    near(play.pose(10,Float32Array.of(2,0,0)),[4,0,0]);
    near(play.pose(10),[3,0,0]);
  }
});

test('vertex-only tracks validate once without reading base coordinates or skinning',()=>{
  const {model,motion}=fixture();
  motion.bones.clear();
  motion.morphs=new Map([['Slide',[{frame:0,weight:1}]]]);
  model.positions={length:3,get 0(){assert.fail('read base mesh');}};
  model.skin={get kind(){assert.fail('called skinning');}};
  const read=model.raw.readUIntLE.bind(model.raw);
  let checks=0;
  model.raw.readUIntLE=(...args)=>{checks++;return read(...args);};
  const play=animator(model,motion,{ik:false});
  for(const frame of [10,2,0])near(play.updateSkeleton(frame)[1].point.toArray(),[1,0,0]);
  assert.equal(checks,1);
});

test('skeleton sampling checks active morph dependencies, indices and IK links',()=>{
  for(const [change,error] of [
    [m=>{m.raw[5]=0;},/表情依赖/],
    [m=>{m.raw[10]=4;},/表情依赖/],
    [m=>{m.raw[15]=1;},/表情顶点索引/],
    [m=>{m.raw.writeFloatLE(Infinity,16);},/表情偏移/],
    [m=>{m.raw[28]=5;},/表情骨骼索引/],
    [m=>{m.bones[2].ik.target=5;},/IK 目标索引/],
    [m=>{m.bones[2].ik.links[0].id=5;},/IK 链索引/],
    [m=>{m.bones[4].grant.source=4;},/循环/]
  ]){
    const {model,motion}=fixture();
    change(model);
    assert.throws(()=>animator(model,motion).updateSkeleton(12),error);
  }
});

test('IK-only, empty and unmatched tracks still cannot animate a model',()=>{
  const {model,motion}=fixture();
  motion.bones.clear();motion.morphs.clear();
  assert.throws(()=>animator(model,motion),/没有匹配/);
  motion.switches.clear();
  assert.throws(()=>animator(model,motion),/没有匹配/);
  motion.morphs.set('Unknown',[{frame:0,weight:1}]);
  assert.throws(()=>animator(model,motion),/没有匹配/);
});
