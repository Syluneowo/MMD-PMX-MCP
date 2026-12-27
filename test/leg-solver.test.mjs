import test from 'node:test';
import assert from 'node:assert/strict';
import {Quaternion,Vector3} from 'three';
import {solveLeg} from '../leg-solver.mjs';

const v=(...args)=>new Vector3(...args);
function close(a,b,tolerance=1e-10){
  assert.ok(Math.abs(a-b)<=tolerance,`${a} vs ${b}, tolerance ${tolerance}`);
}
function same(a,b,tolerance){
  close(a.distanceTo(b),0,tolerance);
}
function verify(hip,knee,ankle,goal,options={}){
  const inputs=[hip,knee,ankle,goal,options.pole,options.previousPole].filter(Boolean);
  const before=inputs.map(p=>p.clone());
  const result=solveLeg(hip,knee,ankle,goal,options);
  assert.deepEqual(inputs,before);
  const a=hip.distanceTo(knee),b=knee.distanceTo(ankle),tolerance=1e-10*Math.max(1,a+b);
  const radius=t=>Math.sqrt((a-b)**2+4*a*b*Math.cos(t/2)**2);
  const requested=hip.distanceTo(goal);
  const expected=Math.min(radius(options.minBend??0),Math.max(requested,radius(options.maxBend??Math.PI)));
  close(result.error,result.ankle.distanceTo(goal),tolerance);
  close(result.error,Math.abs(expected-requested),tolerance);
  close(hip.distanceTo(result.ankle),expected,tolerance);
  close(result.pole.length(),1);
  close(result.pole.dot(result.ankle.clone().sub(hip)),0,tolerance);
  for(const [rotation,source,target] of [
    [result.upper,knee.clone().sub(hip),result.knee.clone().sub(hip)],
    [result.lower,ankle.clone().sub(knee),result.ankle.clone().sub(result.knee)]
  ]){
    assert.ok(rotation instanceof Quaternion);
    close(rotation.length(),1);
    close(source.length(),target.length(),tolerance);
    same(source.clone().applyQuaternion(rotation),target,tolerance);
    // The independent shortest arcs have no twist around the old segments.
    close(v(rotation.x,rotation.y,rotation.z).dot(source),0,tolerance);
    if(source.lengthSq()&&target.lengthSq()){
      close(2*rotation.w**2-1,source.normalize().dot(target.normalize()),1e-9);
    }
  }
  return result;
}

test('a straight leg flexes toward -Z or the perpendicular part of the world-space pole',()=>{
  const hip=v(7,5,-3),knee=v(7,4,-3),ankle=v(7,3,-3),goal=v(7,4,-3);
  const implicit=verify(hip,knee,ankle,goal);
  same(implicit.knee,v(7,4.5,-3-Math.sqrt(.75)));
  const explicit=verify(hip,knee,ankle,goal,{pole:v(8,9,0),previousPole:v(0,0,1)});
  same(explicit.knee,v(7+Math.sqrt(.75),4.5,-3));
  same(explicit.pole,v(1,0,0));
});

test('slight flexion survives a solve in place, independent of the default forward axis',()=>{
  const hip=v(),knee=v(1e-4,-1,0),ankle=v(0,-2,0);
  const result=verify(hip,knee,ankle,ankle);
  same(result.knee,knee);
  same(result.pole,v(1,0,0));
  close(result.upper.w,1);
  close(result.lower.w,1);
  for(let i=1;i<=64;i++){
    const straight=v(1.2,-3.5,i/11),tip=straight.clone().multiplyScalar(1.7);
    same(verify(hip,straight,tip,tip).knee,straight);
  }
});

test('previous pole survives full extension and a singular or noisy hint',()=>{
  const leg=[v(),v(0,-1,0),v(0,-2,0)];
  let previousPole=v(-1,0,0);
  for(const [y,pole] of [[-1.8,undefined],[-2,v()],[-2.1,v(0,1,0)],[-1.9,v(0,1,1e-12)]]){
    const result=verify(...leg,v(0,y,0),{pole,previousPole});
    same(result.pole,v(-1,0,0));
    if(y>-2)assert.ok(result.knee.x<0);
    previousPole=result.pole;
  }
  const parallel=verify(...leg,v(0,0,-1),{pole:v(0,0,-1),previousPole:v(0,0,1)});
  same(parallel.pole,v(1,0,0));
});

test('unreachable and coincident goals respect both orders of unequal lengths',()=>{
  for(const a of [1,3]){
    const leg=[v(),v(0,-a,0),v(0,-4,0)];
    const far=verify(...leg,v(0,-9,0));
    same(far.ankle,v(0,-4,0));
    close(far.error,5);
    for(const goal of [v(),v(0,-1e-12,0),v(0,-1,0)]){
      const near=verify(...leg,goal);
      same(near.ankle,v(0,-2,0));
      same(near.knee,v(0,a===1?1:-3,0));
    }
  }
});

test('equal lengths fold to the hip and unfold without losing the chosen plane',()=>{
  const leg=[v(),v(0,-1,0),v(0,-2,0)],pole=v(1,0,0);
  for(const distance of [0,1e-14,1e-6]){
    const folded=verify(...leg,v(0,-distance,0),{pole});
    same(folded.knee,v(Math.sqrt(1-(distance/2)**2),-distance/2,0));
    const unfolded=verify(v(),folded.knee,folded.ankle,v(0,-1,0),{previousPole:folded.pole});
    same(unfolded.knee,v(Math.sqrt(.75),-.5,0));
  }
  const still=verify(v(),v(1,2,3),v(),v());
  same(still.knee,v(1,2,3));
  // With no hip-to-ankle axis, an arbitrary world direction is admissible.
  const folded=verify(...leg,v(),{pole:v(1,-1,0)});
  same(folded.knee,v(1,-1,0).normalize());
  const constrained=verify(v(),v(0,1,0),v(),v(),{maxBend:Math.PI/2});
  close(constrained.error,Math.SQRT2);
});

test('a reachable goal is returned exactly without aliasing inputs or the next frame',()=>{
  const goal=v(.3,-1.7,.1),pole=v(0,0,-1);
  const result=verify(v(),v(0,-1,0),v(0,-2,0),goal,{pole});
  assert.equal(result.error,0);
  assert.deepEqual(result.ankle,goal);
  result.ankle.set(7,8,9);
  result.pole.set(3,2,1);
  same(goal,v(.3,-1.7,.1));
  same(pole,v(0,0,-1));
  same(verify(v(),v(0,-1,0),v(0,-2,0),v(0,-1.7,0)).pole,pole);
});

test('exact and near half turns reproduce both original segments rotated independently',()=>{
  const axis=v(1,2,-3).normalize(),side=v(2,-1,0).normalize();
  for(const offset of [0,1e-11,1e-7,1e-5]){
    const goal=axis.clone().negate().addScaledVector(side,offset).multiplyScalar(8);
    verify(v(),axis,axis.clone().multiplyScalar(3),goal);
  }
});

test('bend constraints use radians from straight through fully folded',()=>{
  const leg=[v(),v(0,-2,0),v(0,-3,0)];
  for(const [minBend,maxBend,y,expected] of [
    [1e-8,Math.PI,-8,1e-8],[.2,2,-8,.2],[.2,2,0,2],[.7,.7,-2,.7],[0,0,0,0],
    [Math.PI,Math.PI,-4,Math.PI]
  ]){
    const result=verify(...leg,v(0,y,0),{minBend,maxBend});
    const u=result.knee,l=result.ankle.clone().sub(u);
    close(Math.atan2(u.clone().cross(l).length(),u.dot(l)),expected);
  }
  for(const options of [{minBend:-1},{maxBend:4},{minBend:1,maxBend:.9},{maxBend:NaN}]){
    assert.throws(()=>solveLeg(...leg,v(),options),RangeError);
  }
});

test('coincident joints do not produce a rotation for a zero-length segment',()=>{
  for(const [knee,ankle] of [[v(),v(0,-1,0)],[v(0,-1,0),v(0,-1,0)],[v(),v()]]){
    const solved=verify(v(),knee,ankle,v(1,2,3));
    if(knee.equals(v()))close(solved.upper.w,1);
    if(knee.equals(ankle))close(solved.lower.w,1);
  }
});

test('seeded arbitrary poses, lengths, targets and limits preserve the chain',()=>{
  let state=0xbebafe;
  const random=()=>((state=(Math.imul(state,1664525)+1013904223)>>>0)/2**32);
  const direction=()=>v(random()-.5,random()-.5,random()-.5).normalize();
  for(let i=0;i<2000;i++){
    const scale=10**(random()*6-3),hip=direction().multiplyScalar(4*scale);
    const knee=hip.clone().addScaledVector(direction(),(.1+random())*scale);
    const ankle=knee.clone().addScaledVector(direction(),(.1+random())*scale);
    const goal=hip.clone().addScaledVector(direction(),2.4*random()*scale);
    const minBend=i%2?random():0,maxBend=i%3?1+(Math.PI-1)*random():Math.PI;
    const pole=i%4?direction():undefined,previousPole=i%5?direction():undefined;
    const solved=verify(hip,knee,ankle,goal,{pole,previousPole,minBend,maxBend});
    if(pole)assert.ok(pole.dot(solved.pole)>0);
  }
});
