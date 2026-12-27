import test from 'node:test';
import assert from 'node:assert/strict';
import {Quaternion,Vector3} from 'three';
import {splitTwist} from '../twist-math.mjs';

const axis=new Vector3(2,-3,6),across=new Vector3(3,2,0);
const rotation=(v,a)=>new Quaternion().setFromAxisAngle(v.clone().normalize(),a);
const negated=q=>new Quaternion(-q.x,-q.y,-q.z,-q.w);
function near(a,b,tolerance=1e-12){
  assert.ok(Math.abs(a-b)<tolerance,a+' vs '+b);
}
function sameRotation(a,b){
  const sign=a.dot(b)<0?-1:1;
  for(const k of ['x','y','z','w'])near(a[k],sign*b[k]);
}
function check(q,direction,previous){
  const before=[q.toArray(),direction.toArray()];
  const {swing,angle}=splitTwist(q,direction,previous);
  assert.deepEqual([q.toArray(),direction.toArray()],before);
  assert.notEqual(swing,q);
  near(swing.length(),1);
  sameRotation(swing.clone().multiply(rotation(direction,angle)),q);
  return {swing,angle};
}

test('first twist takes the short arc and respects axis direction and quaternion sign',()=>{
  const bend=rotation(across,1.3);
  for(const a of [0,.45,-1.8,4.2,-5.9]){
    const q=bend.clone().multiply(rotation(axis,a));
    for(const input of [q,negated(q)])for(const direction of [1,-1]){
      const {swing,angle}=check(input,axis.clone().multiplyScalar(direction));
      near(angle,direction*Math.atan2(Math.sin(a),Math.cos(a)));
      sameRotation(swing,bend);
    }
  }
});

test('exact half turns choose a consistent tie, with or without a reference',()=>{
  const x=new Vector3(1,0,0);
  for(const s of [-1,1]){
    const q=new Quaternion(s,0,0,0);
    assert.equal(check(q,x).angle,Math.PI);
    assert.equal(check(q,x,-3).angle,-Math.PI);
    assert.equal(check(q,x,3).angle,Math.PI);
  }
});

test('unwrap in both directions across multiple turns with moving swing and alternating signs',()=>{
  for(const direction of [-1,1]){
    let previous;
    for(let i=0;i<=180;i++){
      const expected=direction*i*Math.PI/18,bend=rotation(across,2*Math.sin(i/13));
      const q=bend.clone().multiply(rotation(axis,expected));
      const {swing,angle}=check(i%2?q:negated(q),axis,previous);
      near(angle,expected);
      sameRotation(swing,bend);
      previous=angle;
    }
  }
});

test('opposite and nearly opposite swings hold twist without losing the residual rotation',()=>{
  const previous=8*Math.PI+.35;
  for(const offset of [0,1e-8,-1e-8]){
    const q=rotation(across,Math.PI+offset).multiply(rotation(axis,-2.5));
    for(const input of [q,negated(q)]){
      assert.equal(check(input,axis,previous).angle,previous);
      assert.equal(check(input,axis).angle,0);
    }
  }
  const recovered=rotation(across,Math.PI+1e-5).multiply(rotation(axis,.4));
  near(check(recovered,axis,previous).angle,8*Math.PI+.4,1e-9);
});

test('axis scale does not change the result and invalid inputs fail explicitly',()=>{
  const q=rotation(axis,-1.7);
  for(const scale of [1e-200,1e200])near(splitTwist(q,axis.clone().multiplyScalar(scale)).angle,-1.7);
  for(const n of [0,NaN,Infinity]){
    assert.throws(()=>splitTwist(q,new Vector3(n,0,0)),RangeError);
    assert.throws(()=>splitTwist(new Quaternion(0,0,0,n),axis),RangeError);
  }
  assert.throws(()=>splitTwist(q,axis,NaN),RangeError);
});
