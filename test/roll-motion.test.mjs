import test from 'node:test';
import assert from 'node:assert/strict';
import {Vector3} from 'three';
import {animator,parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {retargetFixture} from './retarget-fixture.mjs';
import {rollMotion} from './roll-motion.mjs';

const pilot=parsePmx(retargetFixture().source,{deform:true,skeleton:true});
const ids=Object.fromEntries(pilot.bones.map(({name},i)=>[name,i]));
const bytes=rollMotion(),clip=parseMotion(bytes);
const rad=Math.PI/180;
const roll=q=>2*Math.atan2(q.x,q.w)/rad;
const near=(a,b,label)=>assert.ok(Math.abs(a-b)<1e-5,label+' expected '+b+', got '+a);

test('Pilot roll has four arm tracks and a small head turn across all 121 frames',()=>{
  assert.ok(Buffer.isBuffer(bytes));
  assert.deepEqual([clip.name,clip.first,clip.last,clip.morphs.size,clip.switches.size],['Pilot',0,120,0,0]);
  assert.deepEqual([...clip.bones.keys()].sort(),['Head','LeftArm','LeftForeArm','RightArm','RightForeArm']);
  assert.equal(animator(pilot,clip).info.ignoredCount,0);
  for(const [name,keys] of clip.bones){
    assert.deepEqual(keys.map(k=>k.frame),Array.from({length:121},(_,i)=>i),name);
    for(const {frame,position,rotation:q} of keys){
      assert.equal(position.lengthSq(),0,name);
      assert.equal(Math.hypot(q.z,name==='Head'?q.x:q.y),0,name);
      if(frame===0||frame===120)near(q.w,1,name);
      if(frame)assert.ok(q.dot(keys[frame-1].rotation)>0,name+' quaternion flip at '+frame);
    }
  }
  const gaze=clip.bones.get('Head').map(({rotation:q})=>2*Math.atan2(q.y,q.w)/rad);
  near(gaze[30],-6,'look left');
  near(gaze[84],6,'look right');
  for(const [frame,yaw] of gaze.entries()){
    assert.ok(Math.abs(yaw)<6.00001);
    if(frame)assert.ok(Math.abs(yaw-gaze[frame-1])<.5,'head turn at '+frame);
  }
});

// The signed half-angle distinguishes a +240 degree turn from a -120 degree
// turn with the same final orientation. Check each intermediate VMD sample.
for(const [name,start,peak,hold,stop,angle,speed] of [
  ['LeftArm',0,45,60,120,240,10],['LeftForeArm',4,54,54,108,-210,8],
  ['RightArm',6,51,66,120,-240,10],['RightForeArm',10,60,60,114,210,8]
]){
  test(name+' passes 180 degrees smoothly, holds its peak and unwinds',()=>{
    const keys=clip.bones.get(name),sign=Math.sign(angle);
    let last=0,velocity=0;
    for(const {frame,rotation} of keys){
      const value=roll(rotation),delta=value-last,label=name+' frame '+frame;
      if(frame<=start||frame>=stop)near(value,0,label);
      if(frame>=peak&&frame<=hold)near(value,angle,label);
      if(frame>start&&frame<=peak)assert.ok(sign*delta>0,label+' interrupted turn');
      if(frame>hold&&frame<=stop)assert.ok(sign*delta<0,label+' interrupted return');
      assert.ok(Math.abs(delta)<=speed,label+' speed '+delta);
      assert.ok(Math.abs(delta-velocity)<.7,label+' acceleration '+(delta-velocity));
      if([start,peak,hold,stop].includes(frame))assert.ok(Math.abs(delta)<.03,label+' abrupt stop');
      last=value;velocity=delta;
    }
  });
}

test('Pilot replay keeps the T-pose pivots and fingertips still while the wrists counter-rotate',()=>{
  const replay=animator(pilot,clip);
  const peaks={Left:{degrees:0},Right:{degrees:0}};
  // Include the interpolated half frames around both crossings of 180 degrees.
  for(let frame=0;frame<=120;frame+=.5){
    const states=replay.updateSkeleton(frame);
    for(const [i,{point,pivot}] of states.entries())
      assert.ok(point.distanceTo(pivot)<1e-6,pilot.bones[i].name+' moved at '+frame);
    for(const side of ['Left','Right']){
      const arm=states[ids[side+'Arm']],fore=states[ids[side+'ForeArm']];
      const id=ids[side+'Hand'],hand=states[id],label=side+' frame '+frame;
      const tip=new Vector3(...pilot.bones[id].tailOffset);
      const rest=tip.clone().add(hand.pivot);
      assert.ok(tip.applyQuaternion(hand.world).add(hand.point).distanceTo(rest)<1e-6,label+' fingertip');
      const degrees=roll(hand.world);
      near(degrees,roll(arm.local)+roll(fore.local),label);
      assert.ok(Math.abs(degrees)<90,label+' wrist '+degrees);
      if(Math.abs(degrees)>Math.abs(peaks[side].degrees))peaks[side]={frame,degrees};
    }
  }
  assert.deepEqual([peaks.Left.frame,peaks.Right.frame],[85,36]);
  near(peaks.Left.degrees,80.554055,'left wrist peak');
  near(peaks.Right.degrees,-76.763026,'right wrist peak');
});

test('Pilot sleeve and glove vertices follow the signed world roll at each forearm peak',()=>{
  const replay=animator(pilot,clip),{skin,positions}=pilot;
  for(const [side,frame,sign] of [['Left',54,1],['Right',60,-1]]){
    const posed=replay.pose(frame);
    for(const [part,angle] of [['Arm',240],['ForeArm',30],['Hand',30]]){
      const name=side+part,id=ids[name],[,y,z]=pilot.bones[id].position;
      const c=Math.cos(sign*angle*rad),s=Math.sin(sign*angle*rad);
      let moved=0;
      for(let v=0;v<skin.kind.length;v++){
        if(skin.links[4*v]!==id)continue;
        const i=3*v,dy=positions[i+1]-y,dz=positions[i+2]-z;
        near(posed[i],positions[i],name);
        near(posed[i+1],y+dy*c-dz*s,name);
        near(posed[i+2],z+dy*s+dz*c,name);
        if(Math.hypot(posed[i+1]-positions[i+1],posed[i+2]-positions[i+2])>.05)moved++;
      }
      assert.ok(moved>0,name+' has no visible turn');
    }
  }
});
