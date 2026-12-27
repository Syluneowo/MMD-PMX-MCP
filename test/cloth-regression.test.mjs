import test from 'node:test';
import assert from 'node:assert/strict';
import {simulateCloth} from '../cloth.mjs';
import {animator,parseMotion} from '../motion.mjs';
import {parsePmx} from '../pmx-reader.mjs';
import {tools} from '../tools.mjs';
import {makeVmd} from '../vmd.mjs';

const parse=bytes=>parsePmx(bytes,{deform:true});
const options=tools.get('pmx_simulate_cloth').schema.parse({
  materials:[0],start:5,end:6,bakePath:'fold.pmx',reportPath:'fold.html'
});

// A single PMX triangle. The top two vertices follow Rail. The free corner
// lies at the pivot and blends Rail and Twist equally (BDEF2).
function triangle(){
  const data=Buffer.alloc(1024);
  let p=0;
  const bytes=(...xs)=>{p+=Buffer.from(xs).copy(data,p);};
  const int=n=>{p=data.writeInt32LE(n,p);};
  const floats=(...xs)=>{for(const x of xs)p=data.writeFloatLE(x,p);};
  const str=s=>{const b=Buffer.from(s,'utf16le');int(b.length);p+=b.copy(data,p);};
  bytes(...Buffer.from('PMX '));floats(2);bytes(8,0,0,1,1,1,1,1,1);
  str('Fold');str('');str('');str('');
  int(3);
  for(const [x,y] of [[0,1],[1,1],[0,0]]){
    floats(x,y,0,0,0,-1,x,y);
    if(y)bytes(0,0);
    else {bytes(1,0,1);floats(.5);}
    floats(1);
  }
  int(3);bytes(0,1,2);int(0);int(1);
  str('Panel');str('');floats(1,1,1,1,0,0,0,1,0,0,0);
  bytes(1);floats(0,0,0,1,1);bytes(255,255,0,1,0);str('');int(3);
  int(2);
  for(const name of ['Rail','Twist']){
    str(name);str('');floats(0,0,0);bytes(255);int(0);bytes(30,0);floats(0,1,0);
  }
  // The source motion also controls a vertex morph on the first pin.
  int(1);str('Lift');str('');bytes(4,1);int(1);bytes(0);floats(0,.2,0);
  int(2);str('Root');str('');bytes(1);int(1);bytes(0,0);
  str('表情');str('Exp');bytes(1);int(1);bytes(1,0);
  int(0);int(0);
  return parse(data.subarray(0,p));
}

function fold(singularFrame){
  const bones=[5,6].flatMap(frame=>[
    {name:'Rail',frame,position:[(frame-5)*.1,0,0],quaternion:[0,0,0,1]},
    {name:'Twist',frame,position:[0,0,0],quaternion:frame===singularFrame?[0,0,1,0]:[0,0,0,1]}
  ]);
  const morphs=[5,6].map(frame=>({name:'Lift',frame,weight:frame-5}));
  const motion=parseMotion(makeVmd({modelName:'Fold',bones,morphs,camera:[]}));
  const model=triangle(),animation=animator(model,motion);
  return {model,motion,animation};
}

test('an unchanged singular pose can start a cloth bake, with moving pins and a reset key',()=>{
  const {model,motion,animation}=fold(5);
  const {result,sequence,output,vmd}=simulateCloth(model,animation,motion,options);
  assert.equal(result.pinCount,2);
  assert.equal(result.rows[0].maxTravel,0);
  assert(result.rows[1].maxTravel>0);
  const baked=parse(output),tracks=parseMotion(vmd),replay=animator(baked,tracks);
  assert.deepEqual(tracks.morphs.get('Lift'),motion.morphs.get('Lift'));
  assert.deepEqual(baked.morphs.map(m=>m.length),[1,0,1]);
  for(const f of [4,5,7])assert.deepEqual(replay.pose(f),animation.pose(f));
  const solved=replay.pose(6),bounds=sequence.bounds[1],corner=sequence.coords.slice(-3);
  assert.deepEqual(solved.slice(0,6),animation.pose(6).slice(0,6));
  for(let k=0;k<3;k++){
    const expected=bounds[k]+corner[k]*(bounds[k+3]-bounds[k])/65535;
    assert(Math.abs(solved[6+k]-expected)<2e-5);
  }
});

test('a nonzero displacement still requires an invertible skin transform',()=>{
  const {model,motion,animation}=fold(6);
  const preview=simulateCloth(model,animation,motion,{...options,bakePath:undefined});
  assert(preview.result.rows[1].maxTravel>0);
  assert.throws(()=>simulateCloth(model,animation,motion,options),/奇异/);
});
