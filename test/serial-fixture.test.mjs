import test from 'node:test';
import assert from 'node:assert/strict';
import {Quaternion,Vector3} from 'three';
import {animator} from '../motion.mjs';
import {inspectRig} from '../motion-rig.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {matchSkeleton} from '../skeleton-match.mjs';
import {serialFixture} from './advanced-fixture.mjs';

const {source,target}=serialFixture();
const read=data=>parsePmx(data,{deform:true,skeleton:true});
const pilot=read(source),relay=read(target),{bones,positions,indices,skin}=relay;
const rig=inspectRig(relay,{section:'twist'});
const point=i=>new Vector3(...bones[i].position);
const segments=[[8,23],[9,24],[16,25],[17,26]];
const rings=(base,first)=>[base,first+4,first,first+14,first+10];

test('Relay preserves the Pilot mapping and exposes four two-rotor chains with eight followers',()=>{
  assert.deepEqual([pilot.name,relay.name,relay.version,relay.layout.encoding],['Pilot','Relay',2,'utf16le']);
  assert.deepEqual(matchSkeleton(pilot,relay).pairs.map(p=>[p.source,p.target]),
    Array.from({length:23},(_,i)=>[i,i]));
  assert.deepEqual([rig.bones,rig.twistChains,rig.ikControllers,rig.legs,rig.warnings],[41,4,2,2,[]]);
  assert.deepEqual(bones.slice(31,33).map(b=>[b.name,b.ik.target]),[['左足ＩＫ',13],['右足ＩＫ',21]]);
  for(const [i,[base,first]] of segments.entries()){
    const {start,end,helpers,follows}=rig.items[i];
    assert.deepEqual([start,end],[base,base+1]);
    assert.deepEqual(helpers.map(h=>h.index),[first,first+10]);
    assert.deepEqual(follows.map(f=>[f.index,f.source,f.factor]),[[first+4,first,.5],[first+14,first+10,.5]]);
    assert.equal(bones[end].parent,first+10);
    for(const [id,parent] of [[first,base],[first+10,first]]){
      assert.equal(bones[id].parent,parent);
      assert.equal(bones[id+4].parent,parent);
      assert.ok(new Vector3(...bones[id].axis).distanceTo(point(end).sub(point(start)).normalize())<1e-6);
    }
  }
  for(const [id,b] of bones.entries())for(const dep of [b.parent,b.grant?.source]){
    if(dep===undefined||dep===-1)continue;
    assert.ok(bones[dep].layer<b.layer||(bones[dep].layer===b.layer&&dep<id),b.name);
  }
});

test('each triangle is rigid and each sleeve has five separate forward-facing amber lenses',()=>{
  const amber=relay.materials.find(m=>m.name==='Amber'),lenses=new Map();
  const a=new Vector3(),b=new Vector3(),c=new Vector3();
  assert.ok(skin.kind.every(k=>k===0));
  for(let i=0;i<indices.length;i+=3){
    const x=indices[i],y=indices[i+1],z=indices[i+2],id=skin.links[4*x];
    assert.ok(bones[id]&&id===skin.links[4*y]&&id===skin.links[4*z]);
    a.fromArray(positions,3*x);
    b.fromArray(positions,3*y).sub(a);
    c.fromArray(positions,3*z).sub(a);
    assert.ok(b.cross(c).lengthSq()>1e-14);
    if(i/3<amber.first||i/3>=amber.first+amber.count)continue;
    if(!lenses.has(id))lenses.set(id,new Set());
    lenses.get(id).add(x).add(y).add(z);
  }
  assert.equal(lenses.size,20);
  for(const [base,first] of segments){
    const origin=point(base),axis=point(base+1).sub(origin).normalize();
    let last=0;
    for(const id of rings(base,first)){
      let min=Infinity,max=0;
      for(const v of lenses.get(id)){
        const p=a.fromArray(positions,3*v).sub(origin),t=p.dot(axis);
        assert.ok(p.z<-.4);
        min=Math.min(min,t);
        max=Math.max(max,t);
      }
      assert.ok(min>last&&max<point(base+1).distanceTo(origin));
      last=max;
    }
  }
});

test('a 240 degree twist and opposing forearm twist keep rigid bands at the expected angles',()=>{
  const tracks=new Map(),step=80*Math.PI/180;
  for(const [base,first] of segments){
    const axis=new Vector3(...bones[first].axis).normalize();
    const rotation=new Quaternion().setFromAxisAngle(axis,base%2?-step:step);
    for(const id of [base,first,first+10])
      tracks.set(bones[id].name,[{frame:0,position:new Vector3(),rotation,curve:Buffer.alloc(16)}]);
  }
  const player=animator(relay,{bones:tracks,morphs:new Map(),switches:new Map()});
  assert.ok(player.pose(0).every(Number.isFinite));
  for(const [base,first] of segments){
    const axis=new Vector3(...bones[first].axis).normalize();
    for(const [i,id] of rings(base,first).entries()){
      const angle=step*(base%2?2-i/2:1+i/2);
      const expected=new Quaternion().setFromAxisAngle(axis,angle);
      assert.ok(expected.angleTo(player.states[id].world)<2e-6,bones[id].name);
    }
    assert.ok(player.states[base+1].point.distanceTo(point(base+1))<2e-6);
  }
});
