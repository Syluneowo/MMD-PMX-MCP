import test from 'node:test';
import assert from 'node:assert/strict';
import {Quaternion,Vector3} from 'three';
import {bindLimit,localBasis} from '../ik-basis.mjs';

const bone={localAxes:{x:[0,0,-2],z:[0,3,1]}};
const axes=[new Vector3(0,0,-1),new Vector3(-1,0,0),new Vector3(0,1,0)];
const turn=(axis,angle)=>new Quaternion().setFromAxisAngle(axis,angle);
function near(actual,expected){
  assert.equal(actual.length,expected.length);
  for(let i=0;i<expected.length;i++)assert.ok(Math.abs(actual[i]-expected[i])<1e-10,actual+' vs '+expected);
}
function sameRotation(q,expected){
  assert.ok(Math.abs(q.length()-1)<1e-12);
  near(q.toArray(),expected.toArray().map(v=>q.dot(expected)<0?-v:v));
}

test('PMX local axes keep X and orthogonalize Z to give a right-handed local-to-model basis',()=>{
  const input={localAxes:{x:[3,4,0],z:[6,8,-5]}},before=structuredClone(input);
  const basis=localBasis(input);
  assert.ok(basis instanceof Quaternion);
  assert.ok(Math.abs(basis.length()-1)<1e-12);
  const [x,y,z]=[0,1,2].map(i=>new Vector3().setComponent(i,1).applyQuaternion(basis));
  near(x.toArray(),[.6,.8,0]);
  near(y.toArray(),[.8,-.6,0]);
  near(z.toArray(),[0,0,-1]);
  near(x.cross(y).toArray(),z.toArray());
  assert.deepEqual(input,before);
});

test('local limits reject missing, non-finite, degenerate and nearly parallel axes',()=>{
  const link={id:3,min:[-.5,0,0],max:[0,0,0]};
  for(const localAxes of [
    undefined,{}, {x:[0,1],z:[0,0,1]}, {x:[1,0,NaN],z:[0,0,1]}, {x:[1,0,0],z:[0,Infinity,0]},
    {x:[0,0,0],z:[0,0,1]}, {x:[1,0,0],z:[0,0,0]}, {x:[1,2,3],z:[-2,-4,-6]},
    {x:[1,0,0],z:[1e6,1e-6,0]}
  ]){
    assert.throws(()=>localBasis({localAxes}),/局部轴/);
    assert.throws(()=>bindLimit(link,{localAxes},'local'),/局部轴/);
  }
});

test('unlimited links skip the basis and model limits ignore PMX local axes',()=>{
  assert.equal(bindLimit({id:3},{},'local'),null);
  const link={id:3,min:[-.5,0,0],max:[0,0,0]};
  const expected=new Vector3(1,0,0);
  for(const bound of [bindLimit(link,bone),bindLimit(link,{},'model')]){
    sameRotation(bound.basis,new Quaternion());
    near(bound.axis.toArray(),expected.toArray());
    const q=turn(expected,-1);
    near(bound.project(q),[-.5,0,0]);
    sameRotation(q,turn(expected,-.5));
  }
  assert.throws(()=>bindLimit({id:3,min:link.min},bone),/上下限/);
  assert.throws(()=>bindLimit(link,bone,'world'),/坐标系/);
});

test('each local hinge direction is in model space while its angles stay in limit space',()=>{
  for(const [i,axis] of axes.entries()){
    const angles=value=>[0,1,2].map(j=>i===j?value:0);
    const link={id:3,min:angles(-.6),max:angles(.25)},before=structuredClone(link);
    const bound=bindLimit(link,bone,'local');
    assert.ok(bound.axis instanceof Vector3);
    near(bound.axis.toArray(),axis.toArray());
    let reference;
    for(const [input,expected] of [[1,.25],[-1,-.6],[.1,.1]]){
      const q=turn(axis,input);
      reference=bound.project(q,reference);
      near(reference,angles(expected));
      sameRotation(q,turn(axis,expected));
    }
    assert.deepEqual(link,before);
    near(bound.axis.toArray(),axis.toArray());
    sameRotation(bound.basis,localBasis(bone));
  }
});

test('a half-turn perpendicular to an oblique hinge keeps the previous local twist',()=>{
  const input={localAxes:{x:[3,4,0],z:[6,8,-5]}};
  const link={id:3,min:[-1,0,0],max:[1,0,0]},bound=bindLimit(link,input,'local');
  const axis=new Vector3(.6,.8,0),q=turn(axis,-.4),reference=bound.project(q);
  near(reference,[-.4,0,0]);
  const swing=turn(new Vector3(0,0,-1),Math.PI);
  near(bound.project(swing,reference),[-.4,0,0]);
  sameRotation(swing,turn(axis,-.4));
  const before=q.clone();
  assert.throws(()=>bound.project(q,[NaN,0,0]),/参考角/);
  assert.deepEqual(q,before);
});

test('mixed limits project in the selected frame and do not imply a hinge',()=>{
  for(const [min,max] of [
    [[0,0,0],[0,0,0]], [[-.2,.1,0],[.2,.1,0]], [[-.2,-.3,0],[.2,.3,0]]
  ])assert.equal(bindLimit({id:3,min,max},bone,'local').axis,null);

  const link={id:3,min:[-.2,-.3,-.4],max:[.5,.6,.7]};
  const model=bindLimit(link,bone),local=bindLimit(link,bone,'local');
  assert.equal(local.axis,null);
  // For this bone the vector part (x,y,z) becomes (-y,z,-x).
  const toModel=q=>new Quaternion(-q.y,q.z,-q.x,q.w);
  const original=new Quaternion(-.5,.1,.6,.7).normalize(),q=toModel(original);
  const reference=[-.1,.1,.3];
  near(local.project(q,reference),model.project(original,reference));
  sameRotation(q,toModel(original));
});
