import test from 'node:test';
import assert from 'node:assert/strict';
import {Euler,Quaternion} from 'three';
import {constrainRotation,hingeAxis} from '../ik-limits.mjs';

const pi=Math.PI,tau=2*pi,zero=[0,0,0],low=[-pi,-pi,-pi],high=[pi,pi,pi];
const rotation=angles=>new Quaternion().setFromEuler(new Euler(...angles,'XYZ'));
function close(a,b,tolerance=1e-10){
  assert.equal(a.length,b.length);
  a.forEach((n,i)=>assert.ok(Math.abs(n-b[i])<=tolerance,a+' differs from '+b));
}
function same(q,r,tolerance){
  const sign=q.dot(r)<0?-1:1;
  close(q.toArray(),r.toArray().map(a=>a*sign),tolerance);
}
function apply(q,min,max,ref){
  const angles=constrainRotation(q,min,max,ref);
  same(q,rotation(angles));
  angles.forEach((a,i)=>{
    const lo=min[i],hi=max[i];
    assert.ok(lo<=hi?a>=lo&&a<=hi:a>=lo||a<=hi,
      [lo,a,hi]+' invalid axis '+i);
  });
  return angles;
}

test('only one movable axis with zero locks qualifies as an origin hinge',()=>{
  assert.equal(hingeAxis(),-1);
  assert.equal(hingeAxis(zero,zero),-1);
  assert.equal(hingeAxis([-.5,0,-.1],[0,0,0]),-1);
  assert.equal(hingeAxis([.5,0,-.1],[.5,0,0]),-1);
  assert.equal(hingeAxis([-.5,0,.1],[.5,0,.1]),-1);
  assert.equal(hingeAxis([pi,0,0],[-pi,0,0]),-1);
  assert.equal(hingeAxis([Math.fround(pi),0,0],[-Math.fround(pi),0,0]),-1);
  assert.equal(hingeAxis([-1,0,0],zero),0);
  assert.equal(hingeAxis([0,2,0],[0,-2,0]),1);
  assert.equal(hingeAxis(zero,[0,-0,pi]),2);
});

test('hinges remove swing, retain obtuse twists and use the reference for undefined twist',()=>{
  for(let i=0;i<3;i++){
    const min=[...zero],max=[...zero],twist=[...zero],swing=[...zero];
    min[i]=-2.6;max[i]=2.6;twist[i]=2.4;swing[(i+1)%3]=1.3;
    const q=rotation(swing).multiply(rotation(twist));
    for(const sign of [1,-1]){
      const scaled=new Quaternion(...q.toArray().map(x=>x*sign*2));
      close(apply(scaled,min,max),twist);
    }
    swing[(i+1)%3]=pi;
    close(apply(rotation(swing),min,max,twist),twist);
    close(apply(rotation(swing),min,max),zero);
    const beyond=[...twist];beyond[i]=pi;
    close(apply(rotation(beyond),min,max,min),min);
    close(apply(rotation(beyond),min,max,max),max);
  }
});

test('nonzero locks define the frame of the remaining twist and all-lock poses are exact',()=>{
  const locked=[.35,.4,-.25];
  close(apply(rotation([-.2,2.8,1]),locked,locked),locked);
  for(let i=0;i<3;i++){
    const min=locked.slice(),max=locked.slice(),expected=locked.slice();
    min[i]=.2;max[i]=2.5;expected[i]=1.9;
    const before=expected.map((v,k)=>k<i?v:0),after=expected.map((v,k)=>k>i?v:0);
    const swing=[...zero],twist=[...zero];
    swing[(i+1)%3]=1.5;twist[i]=1.9;
    const q=rotation(before).multiply(rotation(swing)).multiply(rotation(twist)).multiply(rotation(after));
    close(apply(q,min,max),expected);
  }
});

test('reversed limits form a seam-crossing arc and excluded angles reach the nearer endpoint',()=>{
  const min=[2.7,0,0],max=[-2.7,0,0];
  let ref;
  for(const x of [2.9,pi-.001,-pi+.001,-2.8]){
    const q=rotation([x,0,0]);
    ref=apply(q,min,max,ref);
    close(ref,[x,0,0]);
  }
  close(apply(rotation(zero),min,max,ref),max);
  close(apply(rotation(zero),min,max,min),min);
  close(apply(rotation([-.2,0,0]),min,max),max);
  close(apply(rotation([.2,0,0]),min,max),min);
  close(apply(rotation([pi-.01,0,0]),[-pi,0,0],[-.1,0,0]),[-pi,0,0]);
  close(apply(rotation([0,-2,0]),[0,pi,0],[0,2*pi,0]),[0,tau-2,0]);
  close(apply(rotation([pi,0,0]),min,max,max),[-pi,0,0]);
  close(apply(rotation([-pi,0,0]),min,max,min),[pi,0,0]);
});

test('multi-turn ranges select the equivalent pose near the previous turn without iteration',()=>{
  const expected=[2*tau+.1,-tau+.2,tau-.3];
  close(apply(rotation([.1,.2,-.3]),[-1e8,-1e8,-1e8],[1e8,1e8,1e8],expected),expected);
  close(apply(rotation([.2,0,0]),[1e7,0,0],[1e7+tau,0,0]),
    [Math.ceil((1e7-.2)/tau)*tau+.2,0,0],1e-8);
  for(const ref of [[tau,0,0],[tau,pi/2,tau]]){
    close(apply(rotation(ref),zero,[tau,tau,tau],ref),ref);
  }
});

test('both XYZ branches survive a pitch crossing and a reference can select either branch',()=>{
  for(const sign of [1,-1]){
    let ref=[.7,sign*1.5,-.4];
    for(const delta of [-.03,-1e-5,-1e-8,0,1e-8,1e-5,.03]){
      const expected=[.7,sign*(pi/2+delta),-.4],q=rotation(expected),original=q.clone();
      ref=apply(q,low,high,ref);
      close(ref,expected,5e-8);
      same(q,original);
    }
  }
  const a=[.2,.7,-.3],b=[.2-pi,pi-.7,pi-.3];
  for(const ref of [a,b])close(apply(rotation(a),low,high,ref),ref);
  close(apply(rotation(a),[-3,2,2.5],[-2.8,2.5,3]),b);
});

test('at either pole x±z is solved jointly, including nonzero locks and wrapped arcs',()=>{
  for(const sign of [1,-1]){
    const pitch=sign*pi/2,input=[.8,pitch,sign*.4],min=[.2,-2,-2],max=[.2,2,2];
    const q=rotation(input),original=q.clone();
    close(apply(q,min,max),[.2,pitch,sign]);
    same(q,original);
    close(apply(rotation(input),low,high,[.5,pitch,sign*.3]),[.7,pitch,sign*.5]);
    const wrapped=[-3,pitch,sign*.5];
    close(apply(rotation(wrapped),[2.7,-2,-1],[-2.7,2,1],wrapped),wrapped);
    const almost=rotation([.8,pitch-1e-6,sign*.4]),before=almost.clone();
    apply(almost,min,max);
    same(almost,before,1e-6);
  }
});

test('ordinary limits clamp the nearer XYZ branch without disturbing the other angles',()=>{
  const q=rotation([.9,-.8,1.3]);
  close(apply(q,[-.3,-1,-2],[.4,.2,1]),[.4,-.8,1]);
  const frozen=Object.freeze([.4,-.8,1]);
  close(apply(q,[-.3,-1,-2],[.4,.2,1],frozen),frozen);
});

test('mixed arcs and locked axes preserve feasible poses; projection is idempotent',()=>{
  let seed=1937;
  function random(){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return seed/2**32;
  }
  const wrap=x=>Math.atan2(Math.sin(x),Math.cos(x));
  for(let n=0;n<600;n++){
    const wanted=zero.map(()=>tau*random()-pi);
    if(n%3===0)wanted[1]=(n%2?1:-1)*pi/2;
    const size=zero.map(()=>random()<.25?0:pi*random());
    const min=wanted.map((a,i)=>wrap(a-size[i]*random()));
    const max=wanted.map((a,i)=>wrap(a+size[i]*random()));
    const q=rotation(wanted),before=q.clone();
    apply(q,min,max);
    same(q,before);

    const other=rotation(zero.map(()=>tau*random()-pi));
    const opposite=new Quaternion(...other.toArray().map(a=>-a));
    const chosen=apply(other,min,max,wanted);
    apply(opposite,min,max,wanted);
    same(opposite,other);
    const projected=other.clone();
    close(apply(other,min,max,chosen),chosen);
    same(other,projected);
  }
});

test('malformed limits, references and rotations fail before modifying the input',()=>{
  for(const bad of [[Infinity,0,0],[0,NaN,0],[0,0,-Infinity],[0,0],new Array(3),null]){
    const q=rotation([.1,.2,.3]),before=q.toArray();
    assert.throws(()=>hingeAxis(bad,high),/IK/);
    assert.throws(()=>constrainRotation(q,bad,high),/IK/);
    assert.throws(()=>constrainRotation(q,low,bad),/IK/);
    assert.throws(()=>constrainRotation(q,low,high,bad),/IK/);
    assert.deepEqual(q.toArray(),before);
  }
  for(const v of [0,NaN,Infinity,-Infinity])
    assert.throws(()=>constrainRotation(new Quaternion(v,0,0,0),low,high),/四元数/);
});
