import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectMotion} from '../motion-inspection.mjs';
import {animator,parseMotion} from '../motion.mjs';
import {makeVmd} from '../vmd.mjs';

// One vertex follows Skin. Source and Parent have no direct skin weights.
function rig(bits,...entries){
  const raw=Buffer.alloc(128);
  let p=0;
  const morphs=entries.map(([name,kind,...offsets])=>{
    const start=p;
    for(const [id,...values] of offsets){
      raw[p++]=id;
      for(const x of values)p=raw.writeFloatLE(x,p);
    }
    return {name,kind,start,length:offsets.length};
  });
  return {name:'Rig',version:2,positions:Float32Array.of(1,0,0),indices:[],
    materials:[],softMeshes:[],bodies:[],joints:[],raw,morphs,layout:{morph:1,bone:1,vertex:1},
    skin:{kind:[0],links:[0,-1,-1,-1],weights:[1,0,0,0]},
    bones:[
      {name:'Skin',parent:-1,position:[0,0,0],bits,grant:{source:1,factor:1}},
      {name:'Source',parent:2,position:[0,0,0]},
      {name:'Parent',parent:-1,position:[0,0,0]}
    ]};
}
const slide=['Slide',1,[0,1,0,0]];
const action=(...names)=>parseMotion(makeVmd({modelName:'Rig',camera:[],bones:[],
  morphs:names.map((name,frame)=>({name,frame,weight:1}))}));
const inspect=(model,vmd,section='morphs')=>inspectMotion(model,vmd,{section}).result;

test('a valid first offset cannot hide a later invalid group dependency',()=>{
  const vmd=action('Group');
  for(const [last,warning] of [[[0,1],/循环/],[[2,1],/越界/],[[1,NaN],/非有限/]]){
    const model=rig(0x300,['Group',0,[1,1],last],slide);
    assert.throws(()=>animator(model,vmd).pose(0),/表情/);
    const r=inspect(model,vmd);
    assert.match(r.warnings.join(' '),warning);
    assert.equal(r.items[0].status,'nonGeometric');
    assert.equal(r.motion.geometryRange,null);
  }
  const model=rig(0x300,['Group',0,[1,1],[2,0]],slide);
  assert.equal(animator(model,vmd).pose(0)[0],2);
  const r=inspect(model,vmd);
  assert.equal(r.items[0].status,'matched');assert.deepEqual(r.warnings,[]);
});

test('a shared cyclic dependency gives the same diagnosis in either track order',()=>{
  const model=rig(0x300,['Group',0,[1,1],[2,1]],['Back',0,[0,1]],slide,['Other',0,[1,1]]);
  function statuses(...names){
    const r=inspect(model,action(...names));
    assert.ok(r.warnings.some(w=>w.includes('循环')));
    return Object.fromEntries(r.items.map(({name,status})=>[name,status]));
  }
  const forward=statuses('Group','Other');
  assert.deepEqual(statuses('Other','Group'),forward);
  assert.deepEqual(forward,{Group:'nonGeometric',Other:'nonGeometric'});
});

test('bone morph offsets only drive the inherited grant channels',()=>{
  for(const bits of [0x100,0x200,0x300]){
    const model=rig(bits,['Move',2,[1,1,0,0,0,0,0,1]],['Turn',2,[1,0,0,0,0,0,1,0]]);
    for(const [name,channel,x] of [['Move',0x200,2],['Turn',0x100,-1]]){
      const vmd=action(name),drives=!!(bits&channel);
      assert.equal(animator(model,vmd).pose(0)[0],drives?x:1);
      assert.equal(inspect(model,vmd).items[0].geometry,drives);
    }
    assert.deepEqual(inspect(model,null,'bones').items.map(b=>b.geometry),[true,true,false]);
  }
});

test('IK and its pivot parent reach Skin through a rotation grant only',()=>{
  const vmd=parseMotion(makeVmd({modelName:'Rig',camera:[],morphs:[],bones:[
    {name:'Parent',frame:0,position:[0,0,1],quaternion:[0,0,0,1]},
    {name:'Goal',frame:1,position:[0,0,0],quaternion:[0,0,0,1]}
  ]}));
  vmd.switches.set('Goal',[{frame:0,enabled:true},{frame:1,enabled:false}]);
  for(const bits of [0x200,0x100]){
    const model=rig(bits),rotates=bits===0x100;
    model.bones.push({name:'Tip',parent:1,position:[1,0,0]},
      {name:'Goal',parent:-1,position:[0,1,0],bits:32,layer:1,
        ik:{target:3,loops:2,angle:Math.PI/2,links:[{id:1}]}});
    // Parent moves the pivot to (0,0,1). The goal direction is now (0,1,-1).
    const play=animator(model,vmd),pose=play.pose(0);
    const expected=rotates?[0,Math.SQRT1_2,-Math.SQRT1_2]:model.positions;
    expected.forEach((x,i)=>assert.ok(Math.abs(pose[i]-x)<1e-6));
    assert.deepEqual(play.pose(1),model.positions);
    assert.deepEqual(inspect(model,vmd,'bones').items.map(b=>b.geometry),[rotates,rotates]);
    assert.equal(inspect(model,vmd,'ik').items[0].geometry,rotates);
  }
});
