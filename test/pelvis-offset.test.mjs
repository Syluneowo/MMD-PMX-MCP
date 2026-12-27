import test from 'node:test';
import assert from 'node:assert/strict';
import {Vector3} from 'three';
import {pelvisOffset} from '../pelvis-offset.mjs';

const v=(...xyz)=>new Vector3(...xyz);
function leg(center,reach,hip=v()){
  const goal=hip.clone().add(center);
  return Object.freeze({hip:Object.freeze(hip),goal:Object.freeze(goal),reach});
}
function check(legs,limit,expected,tolerance=1e-11){
  for(const input of [legs,[...legs].reverse()]){
    const offset=pelvisOffset(Object.freeze(input),limit);
    assert.ok(offset instanceof Vector3);
    assert.ok(offset.distanceTo(expected)<=tolerance,offset.toArray()+' vs '+expected.toArray());
    assert.ok(offset.length()<=limit+tolerance);
    for(const {hip,goal,reach} of input){
      const distance=hip.clone().add(offset).distanceTo(goal);
      assert.ok(distance<=Math.max(reach,hip.distanceTo(goal))+tolerance);
    }
  }
}

test('world-space projection leaves inputs untouched and respects zero and partial limits',()=>{
  const a=leg(v(3,-4,0),3,v(13,2,-7));
  check([],10,v());
  check([a],0,v());
  check([a],1,v(.6,-.8,0));
  check([a],10,v(1.2,-1.6,0));
  check([leg(v(),2),leg(v(3,-4,0),5)],10,v());
  check([a,leg(v(1,-1,0),1)],10,v(1.2,-1.6,0));
});

test('inner stops account for constrained knees without changing a reachable stance',()=>{
  const a={...leg(v(2,0,0),6),minReach:3};
  check([a],4,v(-1,0,0));
  check([a],.25,v(-.25,0,0));
  check([{...a,minReach:2}],4,v());
  check([{...leg(v(),4),minReach:2}],4,v(0,2,0));
  for(const minReach of [-1,Infinity,NaN,6.001])assert.throws(()=>pelvisOffset([{...a,minReach}],2),RangeError);
});

test('simultaneous inner and outer stops use the closest feasible circle in either order',()=>{
  const a={...leg(v(1,0,0),5),minReach:2},b={...leg(v(-1,0,0),5),minReach:2};
  check([a,b],3,v(0,Math.sqrt(3),0));
  const c={...leg(v(1,-1,0),4),minReach:Math.sqrt(5)};
  const d=leg(v(-1,-1,0),Math.sqrt(5));
  // The origin is too close to c. Its individual projection is feasible
  // for d, so moving both hips further would introduce needless motion.
  const distance=Math.sqrt(5/2)-1;
  check([c,d],3,v(-distance,distance,0));
  const e=leg(v(0,-1,0),Math.sqrt(2));
  // Subtracting the squared distance inequalities gives x <= -1.
  // Exactly (-1,0,0) lies on both boundaries.
  check([c,e],3,v(-1,0,0));
});

test('coincident centers, containment and internal tangency use the tighter ball',()=>{
  const a=leg(v(0,0,-5),2);
  for(const z of [-5,-4,-3])check([a,leg(v(0,0,z),4)],8,v(0,0,-3));
  check([a,a],8,v(0,0,-3));
});

test('two active contacts give the shortest translation even if one foot starts in reach',()=>{
  // The expected point is on both boundaries and is a positive combination
  // of the inward normals there, certifying the minimum by convexity.
  const axis=v(-2,1,4).normalize();
  for(const scale of [1e-6,1,1e6])for(const angle of [0,.72,2.1]){
    const a=v(3,0,0).multiplyScalar(scale).applyAxisAngle(axis,angle);
    const b=v(-4,3,0).multiplyScalar(scale).applyAxisAngle(axis,angle);
    const point=a.clone().multiplyScalar(2).addScaledVector(b,.5);
    const legs=[leg(a.add(point),3*scale),leg(b.add(point),5*scale)];
    assert.ok(legs[1].goal.length()<legs[1].reach);
    check(legs,10*scale,point,1e-11*scale);
    check(legs,point.length()/3,point.clone().divideScalar(3),1e-11*scale);
  }
});

test('approaching and crossing external tangency is continuous',()=>{
  for(const x of [1-1e-8,1-1e-13,1,1+1e-13,1+1e-8]){
    const expected=2-Math.sqrt(Math.max(0,(1-x)*(1+x)));
    check([leg(v(-x,2,0),1),leg(v(x,2,0),1)],4,v(0,expected,0));
  }
});

test('uniform changes of world units avoid overflow and underflow',()=>{
  for(const scale of [1e-200,1e200]){
    const legs=[leg(v(-3*scale,6*scale,0),5*scale),leg(v(3*scale,6*scale,0),5*scale)];
    const point=pelvisOffset(legs,10*scale);
    assert.ok(v(point.x/scale,point.y/scale,point.z/scale).distanceTo(v(0,2,0))<1e-12);
  }
});

test('disjoint targets share the gap without sacrificing either original contact',()=>{
  check([leg(v(4,4,0),1),leg(v(-4,4,0),2)],10,v(.5,4,0));
  check([leg(v(4,4,0),1),leg(v(-4,4,0),2)],1,v(.5,4,0).normalize());
  check([leg(v(5,0,0),1),leg(v(-1,0,0),2)],10,v(1,0,0));
  check([leg(v(5,0,0),1),leg(v(-3,0,0),2)],10,v());
});

test('invalid numbers cannot propagate to root keys',()=>{
  const a=leg(v(2,1,-4),2);
  for(const n of [NaN,Infinity,-1]){
    assert.throws(()=>pelvisOffset([a],n),RangeError);
    assert.throws(()=>pelvisOffset([a,{...a,reach:n}],3),RangeError);
  }
  for(const key of ['hip','goal'])assert.throws(()=>pelvisOffset([{...a,[key]:v(0,NaN,0)}],0),RangeError);
  assert.throws(()=>pelvisOffset([{...a,reach:0}],3),RangeError);
  assert.throws(()=>pelvisOffset([a,a,a],3),RangeError);
});
