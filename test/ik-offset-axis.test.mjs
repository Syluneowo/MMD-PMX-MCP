import test from 'node:test';
import assert from 'node:assert/strict';
import {Euler,Quaternion,Vector3} from 'three';
import {animator,parseMotion} from '../motion.mjs';
import {inspectRig} from '../motion-rig.mjs';
import {makeVmd} from '../vmd.mjs';

const rad=Math.PI/180;
const rot=a=>new Quaternion().setFromEuler(new Euler(...a,'XYZ'));

// The tip lies close to the rotation axis. Aligning the full 3D vectors
// and clamping two coordinates after each step barely advances this lever.
for(const space of ['model','local'])for(const axis of [0,1,2]){
  test('offset '+space+' XYZ joint with a single moving '+'XYZ'[axis]+' channel',()=>{
    const fixed=[28*rad,21*rad,-32*rad],angles=t=>fixed.map((v,i)=>i===axis?t*rad:v);
    const basis=space==='local'?new Quaternion().setFromAxisAngle(new Vector3(0,0,1),Math.PI/4):new Quaternion();
    const orientation=t=>basis.clone().multiply(rot(angles(t))).multiply(basis.clone().invert());
    const tip=new Vector3(.25,.35,.20).setComponent(axis,1.7)
      .applyQuaternion(rot(fixed.map((v,i)=>i>axis?v:0)).invert()).applyQuaternion(basis);
    const link={id:0,min:angles(-167),max:angles(167),space};
    const model={name:'Offset',bones:[
      {name:'Pivot',position:[0,0,0],parent:-1,localAxes:{x:[1,1,0],z:[0,0,2]}},
      {name:'Tip',position:tip.toArray(),parent:0},
      {name:'Handle',position:[0,0,0],parent:-1,layer:1,bits:32,
        ik:{target:1,loops:32,angle:Math.PI/6,links:[link]}}
    ],morphs:[]};
    const item=inspectRig(model,{section:'ik'}).items[0];
    assert.equal(item.variableAxis,'xyz'[axis]);
    assert.equal(item.hingeAxis,null);
    const targets=[80,120,-110,160,-155,176,-177];
    const bones=targets.map((t,frame)=>({name:'Handle',frame,quaternion:[0,0,0,1],
      position:tip.clone().applyQuaternion(orientation(t)).toArray()}));
    const clip=parseMotion(makeVmd({modelName:model.name,bones,morphs:[],camera:[]}));
    const player=animator(model,clip);
    for(const frame of [5,3,1,2,4,6,0,3]){
      const t=Math.min(167,Math.max(-167,targets[frame]));
      const [pivot,point]=player.updateSkeleton(frame);
      assert.ok(pivot.local.angleTo(orientation(t))<2e-6,'angle at '+frame);
      assert.ok(point.point.distanceTo(tip.clone().applyQuaternion(orientation(t)))<1e-6,'tip at '+frame);
    }
  });
}
