import test from 'node:test';
import assert from 'node:assert/strict';
import {animator,parseMotion} from '../motion.mjs';
import {makeVmd} from '../vmd.mjs';

const pi=Math.PI,half=pi/2;
const X=0,Y=1,Z=2;
const along=(axis,value)=>[0,1,2].map(i=>i===axis?value:0);

// A unit lever starts on +Y for an X hinge, +Z for Y and +X for Z.
// Its endpoint traces a circle in the other two coordinates.
function tip(axis,angle){
  const p=[0,0,0];
  p[(axis+1)%3]=Math.cos(angle);
  p[(axis+2)%3]=Math.sin(angle);
  return p;
}

function lever(axis,min,max,goal,{loops=16,keys=[],switches=[],ik=true}={}){
  const position=tip(axis,0);
  const link={id:0,min:along(axis,min),max:along(axis,max)};
  const model={morphs:[],positions:Float32Array.from(position),
    skin:{kind:[0],links:[1,-1,-1,-1],weights:[1,0,0,0]},
    bones:[
      {name:'Pivot',parent:-1,position:[0,0,0]},
      {name:'Tip',parent:0,position},
      {name:'Goal',parent:-1,position:[0,0,0],bits:32,layer:1,
        ik:{target:1,links:[link],loops,angle:pi/6}}
    ]};
  const bones=[[0,goal],...keys].map(([frame,position])=>({name:'Goal',frame,position,quaternion:[0,0,0,1]}));
  const motion=parseMotion(makeVmd({modelName:'Lever',bones,morphs:[],camera:[]}));
  if(switches.length)motion.switches.set('Goal',switches);
  return animator(model,motion,{ik,ikLimits:'auto'});
}

function check(play,axis,angle,frame=0){
  const [pivot,end]=play.updateSkeleton(frame);
  const expected=tip(axis,angle);
  // Allow for VMD float32 coordinates and the CCD endpoint stopping distance.
  const tolerance=5e-5;
  function point(actual,label){
    const error=Math.hypot(...expected.map((x,i)=>x-actual[i]));
    assert.ok(error<tolerance,`frame ${frame} ${label}: got ${actual}, expected ${expected}`);
  }
  point(end.point.toArray(),'tip');
  const q=pivot.world;
  const alignment=q.toArray()[axis]*Math.sin(angle/2)+q.w*Math.cos(angle/2);
  const error=2*Math.acos(Math.min(1,Math.abs(alignment)));
  assert.ok(Math.abs(q.length()-1)<tolerance&&error<tolerance,
    `frame ${frame} world rotation differs from ${angle} rad by ${error} rad`);
  point(play.pose(frame),'skinned vertex');
}

for(const axis of [X,Y,Z]){
  test(`auto IK reaches both signs of 120 degrees about ${'XYZ'[axis]} with raw PMX limits`,()=>{
    // XYZ Euler clamping previously folded a 120-degree Y bend back to 60.
    for(const sign of [1,-1]){
      const angle=sign*2*pi/3;
      const play=lever(axis,sign>0?0:-pi,sign>0?pi:0,tip(axis,angle));
      check(play,axis,angle);
    }
  });
}

test('a vertical goal is reachable or stops at the upper limit of a Z hinge',()=>{
  check(lever(Z,0,pi,[0,1,0]),Z,half);
  check(lever(Z,0,pi/4,[0,1,0]),Z,pi/4);
});

test('auto IK stays on the correct side of the Y singularity',()=>{
  for(const angle of [half-.001,half,half+.001,-half-.001]){
    check(lever(Y,-pi,pi,tip(Y,angle)),Y,angle);
  }
});

test('a negative Y hinge takes the permitted step and reaches an exactly opposite goal',()=>{
  check(lever(Y,-pi,0,[0,0,-1],{loops:1}),Y,-pi/6);
  check(lever(Y,-pi,0,[0,0,-1]),Y,-pi);
});

test('a fixed nonzero PMX angle also applies when the initial tip coincides with the goal',()=>{
  const play=lever(Z,pi/6,pi/6,[1,0,0],{switches:[{frame:1,enabled:false}]});
  check(play,Z,pi/6);
  check(play,Z,0,1);
  check(play,Z,pi/6);
});

test('an unreachable off-plane target selects the nearest point on the hinge circle',()=>{
  // The axial component cannot move the tip. The projected target is on -Z.
  check(lever(X,-pi,0,[7,0,-3]),X,-half);
});

test('an unreachable goal across the angle wrap selects the nearer boundary',()=>{
  // Across the angle wrap, +170 is 15 degrees from -175, while zero is 175 away.
  check(lever(Z,0,170*pi/180,tip(Z,-175*pi/180)),Z,170*pi/180);
});

test('IK switches and out-of-order seeks reset the hinge for skeleton and skinning',()=>{
  const options={keys:[[5,[1,0,0]],[10,[0,0,-1]]],
    switches:[{frame:3,enabled:false},{frame:8,enabled:true}]};
  const play=lever(Y,0,pi,tip(Y,2*pi/3),options);
  // The midpoint of the first chord points halfway between 120 and 90 degrees.
  for(const [frame,angle] of [[0,2*pi/3],[10,pi],[3,0],[2.5,7*pi/12],[7.5,0],[10,pi],[0,2*pi/3]]){
    check(play,Y,angle,frame);
  }
  check(lever(Y,0,pi,tip(Y,2*pi/3),{...options,ik:false}),Y,0,10);
});
