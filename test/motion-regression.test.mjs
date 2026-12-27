import test from 'node:test';
import assert from 'node:assert/strict';
import {animator,parseMotion} from '../motion.mjs';
import {makeVmd} from '../vmd.mjs';

// A single vertex on the tip of a unit lever. The goal is reachable in four
// 45-degree steps even when it is directly behind the pivot.
function lever(position=[-1,0,0]){
  return {positions:Float32Array.of(1,0,0),morphs:[],
    skin:{kind:[0],weights:[1,0,0,0],links:[1,-1,-1,-1]},
    bones:[
      {name:'Pivot',parent:-1,position:[0,0,0]},
      {name:'Tip',parent:0,position:[1,0,0]},
      {name:'Goal',parent:-1,position,layer:1,bits:32,
        ik:{loops:4,angle:Math.PI/4,target:1,links:[{id:0}]}}
    ]};
}
function motion(switches=[]){
  const bones=[{name:'Pivot',frame:0,position:[0,0,0],quaternion:[0,0,0,1]}];
  const data=makeVmd({modelName:'Lever',bones,morphs:[],camera:[]});
  // Replace the empty VMD visibility/IK block with one switch per key.
  data.writeUInt32LE(switches.length,data.length-4);
  const keys=switches.map(([frame,label,enabled])=>{
    const key=Buffer.alloc(30);
    key.writeUInt32LE(frame);key[4]=1;key.writeUInt32LE(1,5);
    key.write(label,9,20,'ascii');key[29]=Number(enabled);
    return key;
  });
  return parseMotion(Buffer.concat([data,...keys]));
}
function near(actual,expected){
  assert.equal(actual.length,expected.length);
  expected.forEach((v,i)=>assert(Math.abs(actual[i]-v)<1e-6,actual+' differs from '+expected));
}

test('CCD turns an antiparallel tip and respects angular steps and one-way limits',()=>{
  const model=lever(),vmd=motion(),chain=model.bones[2].ik;
  near(animator(model,vmd).pose(0),[-1,0,0]);
  chain.loops=1;
  chain.links[0]={id:0,min:[0,0,-Math.PI],max:[0,0,0]};
  near(animator(model,vmd).pose(0),[Math.SQRT1_2,-Math.SQRT1_2,0]);
  chain.links[0].min=[0,0,0];
  near(animator(model,vmd).pose(0),[1,0,0]);
  near(animator(lever([0,0,0]),vmd).pose(0),[1,0,0]);
});

test('an antiparallel target respects a fixed axis and never twists an immovable lever',()=>{
  const model=lever(),vmd=motion();
  model.bones[0].axis=[0,0,1];
  near(animator(model,vmd).pose(0),[-1,0,0]);
  model.bones[0].axis=[1,0,0];
  const play=animator(model,vmd);
  near(play.pose(0),[1,0,0]);
  near(play.states[0].world.toArray(),[0,0,0,1]);
});

test('ambiguous IK switches cannot disable two chains and unmatched switches are reported',()=>{
  const model=lever([0,1,0]);
  model.bones.push({...model.bones[2]});
  const play=animator(model,motion([[0,'Goal',false],[1,'Missing',false]]));
  near(play.pose(1),[0,1,0]);
  assert.deepEqual(play.info.ambiguous,['Goal']);
  assert.deepEqual(play.info.ignored,['Missing']);
  assert.equal(play.info.ignoredCount,1);
});

test('unique IK switches hold until the next key and seeking backwards resets the solver',()=>{
  const vmd=motion([[5,'Goal',true],[2,'Goal',false]]),model=lever([0,1,0]);
  const play=animator(model,vmd);
  for(const frame of [1,2,4,5,0])near(play.pose(frame),frame>=2&&frame<5?[1,0,0]:[0,1,0]);
  near(animator(model,vmd,{ik:false}).pose(5),[1,0,0]);
});

test('group morph mixes a vertex and bone offset before skinning, invalid children fail',()=>{
  const model=lever(),raw=Buffer.alloc(52);
  model.bones.pop();
  model.layout={vertex:1,bone:1,morph:1};
  model.raw=raw;
  model.morphs=[
    {name:'Mix',kind:0,length:2,start:0},
    {name:'Slide',kind:1,length:1,start:10},
    {name:'Lift',kind:2,length:1,start:23}
  ];
  raw[0]=1;raw.writeFloatLE(1,1);
  raw[5]=2;raw.writeFloatLE(.5,6);
  raw.writeFloatLE(2,11); // vertex 0, delta X
  raw.writeFloatLE(4,28);raw.writeFloatLE(1,48); // bone 0, delta Y and identity rotation
  const morphs=[{name:'Mix',frame:0,weight:0},{name:'Mix',frame:10,weight:1}];
  const play=animator(model,parseMotion(makeVmd({modelName:'Lever',morphs,bones:[],camera:[]})));
  near(play.pose(5),[2,1,0]);
  near(play.pose(0),[1,0,0]);
  raw[5]=3;
  assert.throws(()=>play.pose(5),/表情依赖/);
});
